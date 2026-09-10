from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator

from .tenancy import TenantPrincipal


DRIVER_CREDENTIAL_SCOPES = {
    "telemetry:write",
    "profile:read",
    "consent:read",
    "consent:write",
}
_DRIVER_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


class DriverCredentialPrincipal(TenantPrincipal):
    credential_id: UUID
    driver_id: str
    expires_at: datetime


class DriverCredential(BaseModel):
    credential_id: UUID
    tenant_id: UUID
    driver_id: str
    name: str
    prefix: str
    scopes: list[str]
    created_at: datetime
    expires_at: datetime
    last_used_at: datetime | None = None
    revoked_at: datetime | None = None

    @field_validator("created_at", "expires_at", "last_used_at", "revoked_at")
    @classmethod
    def normalize_time(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class IssuedDriverCredential(DriverCredential):
    token: str = Field(
        description="Shown once. Store it only in a secure device credential store; DriverMemory retains only a keyed digest."
    )


class DriverCredentialAuthenticationError(PermissionError):
    pass


class DriverCredentialStore:
    """Hashed, expiring credentials bound to one external driver ID.

    SQLite uses the existing control database. PostgreSQL expects the
    `driver_credentials` table created by migration 004.
    """

    def __init__(
        self,
        path: str | Path,
        *,
        key_pepper: str,
        database_url: str = "",
    ) -> None:
        if not key_pepper:
            raise ValueError("key_pepper is required")
        self.path = Path(path)
        self.database_url = database_url.strip()
        self.key_pepper = key_pepper.encode("utf-8")
        if self.database_url and not self.database_url.startswith(("postgresql://", "postgres://")):
            raise ValueError("A PostgreSQL database URL is required")
        if not self.database_url:
            if str(self.path) != ":memory:":
                self.path.parent.mkdir(parents=True, exist_ok=True)
            self._initialize_sqlite()

    def _connect_sqlite(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _initialize_sqlite(self) -> None:
        with self._connect_sqlite() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS driver_credentials (
                    credential_id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    driver_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    prefix TEXT NOT NULL UNIQUE,
                    token_digest TEXT NOT NULL,
                    scopes_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    last_used_at TEXT,
                    revoked_at TEXT,
                    FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_driver_credentials_tenant
                    ON driver_credentials(tenant_id, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_driver_credentials_driver
                    ON driver_credentials(tenant_id, driver_id, expires_at);
                """
            )

    def _connect_postgres(self):
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise RuntimeError(
                "PostgreSQL support requires psycopg. Install the project dependencies first."
            ) from exc
        return psycopg.connect(self.database_url, row_factory=dict_row)

    def issue(
        self,
        tenant_id: UUID | str,
        *,
        driver_id: str,
        name: str,
        scopes: list[str] | None = None,
        ttl_minutes: int = 15,
    ) -> IssuedDriverCredential:
        if not _DRIVER_ID.fullmatch(driver_id):
            raise ValueError("Invalid external driver ID")
        if not name.strip() or len(name.strip()) > 80:
            raise ValueError("Credential name must be between 1 and 80 characters")
        if not 5 <= int(ttl_minutes) <= 24 * 60:
            raise ValueError("Driver credential TTL must be between 5 minutes and 24 hours")
        granted = sorted(set(DRIVER_CREDENTIAL_SCOPES if scopes is None else scopes))
        invalid = [scope for scope in granted if scope not in DRIVER_CREDENTIAL_SCOPES]
        if invalid:
            raise ValueError(f"Driver credentials cannot grant scopes: {', '.join(invalid)}")

        credential_id = uuid4()
        prefix = secrets.token_hex(5)
        secret = secrets.token_urlsafe(32)
        token = f"dm_driver_{prefix}.{secret}"
        now = datetime.now(timezone.utc)
        expires = now + timedelta(minutes=int(ttl_minutes))
        digest = self._digest(token)

        if self.database_url:
            with self._connect_postgres() as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO driver_credentials (
                        credential_id, tenant_id, driver_id, name, prefix,
                        token_digest, scopes_json, created_at, expires_at,
                        last_used_at, revoked_at
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,NULL,NULL)
                    """,
                    (
                        credential_id,
                        str(tenant_id),
                        driver_id,
                        name.strip(),
                        prefix,
                        digest,
                        json.dumps(granted, separators=(",", ":")),
                        now,
                        expires,
                    ),
                )
        else:
            with self._connect_sqlite() as conn:
                conn.execute(
                    """
                    INSERT INTO driver_credentials (
                        credential_id, tenant_id, driver_id, name, prefix,
                        token_digest, scopes_json, created_at, expires_at,
                        last_used_at, revoked_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL)
                    """,
                    (
                        str(credential_id),
                        str(tenant_id),
                        driver_id,
                        name.strip(),
                        prefix,
                        digest,
                        json.dumps(granted, separators=(",", ":")),
                        now.isoformat(),
                        expires.isoformat(),
                    ),
                )

        return IssuedDriverCredential(
            credential_id=credential_id,
            tenant_id=tenant_id,
            driver_id=driver_id,
            name=name.strip(),
            prefix=prefix,
            scopes=granted,
            created_at=now,
            expires_at=expires,
            token=token,
        )

    def authenticate(self, token: str) -> DriverCredentialPrincipal:
        prefix = _token_prefix(token)
        if prefix is None:
            raise DriverCredentialAuthenticationError("Invalid driver credential format")
        now = datetime.now(timezone.utc)

        if self.database_url:
            with self._connect_postgres() as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT c.*, t.slug AS tenant_slug, t.status AS tenant_status
                    FROM driver_credentials c
                    JOIN tenants t ON t.tenant_id = c.tenant_id
                    WHERE c.prefix = %s
                    """,
                    (prefix,),
                )
                row = cur.fetchone()
                self._validate_row(row, token, now)
                cur.execute(
                    "UPDATE driver_credentials SET last_used_at = %s WHERE credential_id = %s",
                    (now, row["credential_id"]),
                )
        else:
            with self._connect_sqlite() as conn:
                row = conn.execute(
                    """
                    SELECT c.*, t.slug AS tenant_slug, t.status AS tenant_status
                    FROM driver_credentials c
                    JOIN tenants t ON t.tenant_id = c.tenant_id
                    WHERE c.prefix = ?
                    """,
                    (prefix,),
                ).fetchone()
                self._validate_row(row, token, now)
                conn.execute(
                    "UPDATE driver_credentials SET last_used_at = ? WHERE credential_id = ?",
                    (now.isoformat(), row["credential_id"]),
                )

        return DriverCredentialPrincipal(
            tenant_id=row["tenant_id"],
            tenant_slug=row["tenant_slug"],
            scopes=_scopes(row["scopes_json"]),
            credential_id=row["credential_id"],
            driver_id=row["driver_id"],
            expires_at=row["expires_at"],
        )

    def _validate_row(self, row, token: str, now: datetime) -> None:
        if row is None or row["revoked_at"] is not None:
            raise DriverCredentialAuthenticationError("Invalid or revoked driver credential")
        if row["tenant_status"] != "active":
            raise DriverCredentialAuthenticationError("Tenant is suspended")
        expires = _time(row["expires_at"])
        if expires <= now:
            raise DriverCredentialAuthenticationError("Driver credential has expired")
        if not hmac.compare_digest(row["token_digest"], self._digest(token)):
            raise DriverCredentialAuthenticationError("Invalid driver credential")

    def list_for_tenant(self, tenant_id: UUID | str) -> list[DriverCredential]:
        if self.database_url:
            with self._connect_postgres() as conn, conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = %s ORDER BY created_at DESC, credential_id DESC",
                    (str(tenant_id),),
                )
                rows = cur.fetchall()
        else:
            with self._connect_sqlite() as conn:
                rows = conn.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = ? ORDER BY created_at DESC, credential_id DESC",
                    (str(tenant_id),),
                ).fetchall()
        return [_credential(row) for row in rows]

    def revoke(
        self, tenant_id: UUID | str, credential_id: UUID | str
    ) -> DriverCredential | None:
        now = datetime.now(timezone.utc)
        if self.database_url:
            with self._connect_postgres() as conn, conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = %s AND credential_id = %s",
                    (str(tenant_id), str(credential_id)),
                )
                row = cur.fetchone()
                if row is None:
                    return None
                if row["revoked_at"] is None:
                    cur.execute(
                        "UPDATE driver_credentials SET revoked_at = %s WHERE tenant_id = %s AND credential_id = %s AND revoked_at IS NULL",
                        (now, str(tenant_id), str(credential_id)),
                    )
                cur.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = %s AND credential_id = %s",
                    (str(tenant_id), str(credential_id)),
                )
                updated = cur.fetchone()
        else:
            with self._connect_sqlite() as conn:
                row = conn.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = ? AND credential_id = ?",
                    (str(tenant_id), str(credential_id)),
                ).fetchone()
                if row is None:
                    return None
                if row["revoked_at"] is None:
                    conn.execute(
                        "UPDATE driver_credentials SET revoked_at = ? WHERE tenant_id = ? AND credential_id = ? AND revoked_at IS NULL",
                        (now.isoformat(), str(tenant_id), str(credential_id)),
                    )
                updated = conn.execute(
                    "SELECT * FROM driver_credentials WHERE tenant_id = ? AND credential_id = ?",
                    (str(tenant_id), str(credential_id)),
                ).fetchone()
        return _credential(updated)

    def _digest(self, token: str) -> str:
        return hmac.new(self.key_pepper, token.encode("utf-8"), hashlib.sha256).hexdigest()


def _token_prefix(token: str) -> str | None:
    if not token.startswith("dm_driver_") or "." not in token:
        return None
    prefix, secret = token[len("dm_driver_") :].split(".", 1)
    if len(prefix) < 6 or not secret:
        return None
    return prefix


def _time(value) -> datetime:
    if isinstance(value, datetime):
        result = value
    else:
        result = datetime.fromisoformat(str(value))
    if result.tzinfo is None:
        return result.replace(tzinfo=timezone.utc)
    return result.astimezone(timezone.utc)


def _scopes(value) -> list[str]:
    if isinstance(value, list):
        return [str(item) for item in value]
    if isinstance(value, str):
        return [str(item) for item in json.loads(value or "[]")]
    return [str(item) for item in (value or [])]


def _credential(row) -> DriverCredential:
    return DriverCredential(
        credential_id=row["credential_id"],
        tenant_id=row["tenant_id"],
        driver_id=row["driver_id"],
        name=row["name"],
        prefix=row["prefix"],
        scopes=_scopes(row["scopes_json"]),
        created_at=row["created_at"],
        expires_at=row["expires_at"],
        last_used_at=row["last_used_at"],
        revoked_at=row["revoked_at"],
    )
