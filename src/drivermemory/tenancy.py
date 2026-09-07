from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator


TenantPlan = Literal["pilot", "starter", "growth", "enterprise"]
TenantStatus = Literal["active", "suspended"]


class Tenant(BaseModel):
    tenant_id: UUID = Field(default_factory=uuid4)
    slug: str = Field(min_length=2, max_length=63, pattern=r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")
    name: str = Field(min_length=2, max_length=120)
    plan: TenantPlan = "pilot"
    status: TenantStatus = "active"
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @field_validator("created_at")
    @classmethod
    def normalize_time(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class TenantPrincipal(BaseModel):
    tenant_id: UUID | None = None
    tenant_slug: str = "default"
    api_key_id: UUID | None = None
    scopes: list[str] = Field(default_factory=lambda: ["*"])

    def has_scope(self, scope: str) -> bool:
        return "*" in self.scopes or scope in self.scopes


class TenantApiKey(BaseModel):
    key_id: UUID
    tenant_id: UUID
    name: str
    prefix: str
    scopes: list[str]
    created_at: datetime
    last_used_at: datetime | None = None
    revoked_at: datetime | None = None


class IssuedTenantApiKey(TenantApiKey):
    token: str = Field(description="Shown once. Store it securely; DriverMemory does not retain the plaintext token.")


class TenantAuthenticationError(PermissionError):
    pass


class TenantStore:
    """SQLite tenant registry + hashed API keys for the first SaaS deployment.

    API key secrets are random high-entropy tokens and are stored only as an
    HMAC-SHA256 digest keyed by DRIVERMEMORY_API_KEY_PEPPER.
    """

    def __init__(self, path: str | Path, *, key_pepper: str) -> None:
        if not key_pepper:
            raise ValueError("key_pepper is required")
        self.path = Path(path)
        self.key_pepper = key_pepper.encode("utf-8")
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _initialize(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS tenants (
                    tenant_id TEXT PRIMARY KEY,
                    slug TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    plan TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tenant_api_keys (
                    key_id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    prefix TEXT NOT NULL UNIQUE,
                    token_digest TEXT NOT NULL,
                    scopes_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    last_used_at TEXT,
                    revoked_at TEXT,
                    FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
                );
                CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_tenant
                    ON tenant_api_keys(tenant_id, created_at);
                """
            )

    def create_tenant(self, *, slug: str, name: str, plan: TenantPlan = "pilot") -> Tenant:
        tenant = Tenant(slug=slug, name=name, plan=plan)
        payload = tenant.model_dump(mode="json")
        with self._connect() as conn:
            try:
                conn.execute(
                    "INSERT INTO tenants (tenant_id, slug, name, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        payload["tenant_id"], payload["slug"], payload["name"],
                        payload["plan"], payload["status"], payload["created_at"],
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError(f"Tenant slug already exists: {slug}") from exc
        return tenant

    def get_tenant(self, tenant_id: UUID | str) -> Tenant | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM tenants WHERE tenant_id = ?", (str(tenant_id),)).fetchone()
        return _tenant_from_row(row) if row else None

    def get_tenant_by_slug(self, slug: str) -> Tenant | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM tenants WHERE slug = ?", (slug,)).fetchone()
        return _tenant_from_row(row) if row else None

    def set_status(self, tenant_id: UUID | str, status: TenantStatus) -> Tenant | None:
        with self._connect() as conn:
            conn.execute("UPDATE tenants SET status = ? WHERE tenant_id = ?", (status, str(tenant_id)))
        return self.get_tenant(tenant_id)

    def issue_api_key(
        self,
        tenant_id: UUID | str,
        *,
        name: str,
        scopes: list[str] | None = None,
    ) -> IssuedTenantApiKey:
        tenant = self.get_tenant(tenant_id)
        if tenant is None:
            raise ValueError("Tenant not found")
        if tenant.status != "active":
            raise ValueError("Tenant is not active")

        key_id = uuid4()
        prefix = secrets.token_hex(5)
        secret = secrets.token_urlsafe(32)
        token = f"dm_live_{prefix}.{secret}"
        granted_scopes = sorted(set(scopes or ["*"]))
        now = datetime.now(timezone.utc)
        digest = self._digest(token)

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO tenant_api_keys (
                    key_id, tenant_id, name, prefix, token_digest, scopes_json,
                    created_at, last_used_at, revoked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
                """,
                (
                    str(key_id), str(tenant.tenant_id), name, prefix, digest,
                    json.dumps(granted_scopes, separators=(",", ":")), now.isoformat(),
                ),
            )

        return IssuedTenantApiKey(
            key_id=key_id,
            tenant_id=tenant.tenant_id,
            name=name,
            prefix=prefix,
            scopes=granted_scopes,
            created_at=now,
            token=token,
        )

    def authenticate(self, token: str) -> TenantPrincipal:
        prefix = _token_prefix(token)
        if prefix is None:
            raise TenantAuthenticationError("Invalid API key format")

        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT k.*, t.slug AS tenant_slug, t.status AS tenant_status
                FROM tenant_api_keys k
                JOIN tenants t ON t.tenant_id = k.tenant_id
                WHERE k.prefix = ?
                """,
                (prefix,),
            ).fetchone()
            if row is None or row["revoked_at"] is not None:
                raise TenantAuthenticationError("Invalid or revoked API key")
            if row["tenant_status"] != "active":
                raise TenantAuthenticationError("Tenant is suspended")
            if not hmac.compare_digest(row["token_digest"], self._digest(token)):
                raise TenantAuthenticationError("Invalid API key")
            now = datetime.now(timezone.utc).isoformat()
            conn.execute("UPDATE tenant_api_keys SET last_used_at = ? WHERE key_id = ?", (now, row["key_id"]))

        return TenantPrincipal(
            tenant_id=row["tenant_id"],
            tenant_slug=row["tenant_slug"],
            api_key_id=row["key_id"],
            scopes=json.loads(row["scopes_json"] or "[]"),
        )

    def list_api_keys(self, tenant_id: UUID | str) -> list[TenantApiKey]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM tenant_api_keys WHERE tenant_id = ? ORDER BY created_at DESC, key_id DESC",
                (str(tenant_id),),
            ).fetchall()
        return [_api_key_from_row(row) for row in rows]

    def revoke_api_key(self, tenant_id: UUID | str, key_id: UUID | str) -> TenantApiKey | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM tenant_api_keys WHERE tenant_id = ? AND key_id = ?",
                (str(tenant_id), str(key_id)),
            ).fetchone()
            if row is None:
                return None
            if row["revoked_at"] is None:
                conn.execute(
                    "UPDATE tenant_api_keys SET revoked_at = ? WHERE tenant_id = ? AND key_id = ?",
                    (datetime.now(timezone.utc).isoformat(), str(tenant_id), str(key_id)),
                )
            updated = conn.execute(
                "SELECT * FROM tenant_api_keys WHERE tenant_id = ? AND key_id = ?",
                (str(tenant_id), str(key_id)),
            ).fetchone()
        return _api_key_from_row(updated)

    def _digest(self, token: str) -> str:
        return hmac.new(self.key_pepper, token.encode("utf-8"), hashlib.sha256).hexdigest()


def _token_prefix(token: str) -> str | None:
    if not token.startswith("dm_live_") or "." not in token:
        return None
    prefix, _ = token[len("dm_live_"):].split(".", 1)
    if len(prefix) < 6:
        return None
    return prefix


def _tenant_from_row(row: sqlite3.Row) -> Tenant:
    return Tenant(
        tenant_id=row["tenant_id"],
        slug=row["slug"],
        name=row["name"],
        plan=row["plan"],
        status=row["status"],
        created_at=row["created_at"],
    )


def _api_key_from_row(row: sqlite3.Row) -> TenantApiKey:
    return TenantApiKey(
        key_id=row["key_id"],
        tenant_id=row["tenant_id"],
        name=row["name"],
        prefix=row["prefix"],
        scopes=json.loads(row["scopes_json"] or "[]"),
        created_at=row["created_at"],
        last_used_at=row["last_used_at"],
        revoked_at=row["revoked_at"],
    )
