from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from enum import StrEnum
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator


class ConsentPurpose(StrEnum):
    TELEMETRY_INGEST = "telemetry_ingest"
    PERSONALIZATION = "personalization"
    INSURANCE_ANALYTICS = "insurance_analytics"
    OEM_PERSONALIZATION = "oem_personalization"
    RESEARCH = "research"


class ConsentGrant(BaseModel):
    grant_id: UUID = Field(default_factory=uuid4)
    subject_id: str = Field(min_length=1)
    purpose: ConsentPurpose
    grantee: str = Field(default="drivermemory", min_length=1)
    granted_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    expires_at: datetime | None = None
    revoked_at: datetime | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("granted_at", "expires_at", "revoked_at")
    @classmethod
    def normalize_time(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def is_active(self, at: datetime | None = None) -> bool:
        now = at or datetime.now(timezone.utc)
        if now.tzinfo is None:
            now = now.replace(tzinfo=timezone.utc)
        if self.revoked_at is not None:
            return False
        return self.expires_at is None or self.expires_at > now


class ConsentStore(Protocol):
    def grant(self, grant: ConsentGrant) -> ConsentGrant: ...
    def get(self, grant_id: UUID | str) -> ConsentGrant | None: ...
    def revoke(self, grant_id: UUID | str) -> ConsentGrant | None: ...
    def has_active(self, subject_id: str, purpose: ConsentPurpose, grantee: str = "drivermemory") -> bool: ...
    def list_for_subject(self, subject_id: str, *, active_only: bool = False) -> list[ConsentGrant]: ...


class SQLiteConsentStore:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _initialize(self) -> None:
        with self._connect() as conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS consent_grants (
                    grant_id TEXT PRIMARY KEY, subject_id TEXT NOT NULL,
                    purpose TEXT NOT NULL, grantee TEXT NOT NULL,
                    granted_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT,
                    metadata_json TEXT NOT NULL DEFAULT '{}'
                );
                CREATE INDEX IF NOT EXISTS idx_consent_subject_purpose
                    ON consent_grants(subject_id, purpose, grantee);
            """)

    def grant(self, grant: ConsentGrant) -> ConsentGrant:
        payload = grant.model_dump(mode="json")
        with self._connect() as conn:
            conn.execute("""
                INSERT INTO consent_grants (
                    grant_id, subject_id, purpose, grantee, granted_at,
                    expires_at, revoked_at, metadata_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (payload["grant_id"], payload["subject_id"], payload["purpose"], payload["grantee"], payload["granted_at"], payload["expires_at"], payload["revoked_at"], json.dumps(payload["metadata"], separators=(",", ":"), sort_keys=True)))
        return grant

    def get(self, grant_id: UUID | str) -> ConsentGrant | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM consent_grants WHERE grant_id = ?", (str(grant_id),)).fetchone()
        return _grant_from_row(row) if row else None

    def revoke(self, grant_id: UUID | str) -> ConsentGrant | None:
        current = self.get(grant_id)
        if current is None:
            return None
        if current.revoked_at is not None:
            return current
        with self._connect() as conn:
            conn.execute("UPDATE consent_grants SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL", (datetime.now(timezone.utc).isoformat(), str(grant_id)))
        return self.get(grant_id)

    def has_active(self, subject_id: str, purpose: ConsentPurpose, grantee: str = "drivermemory") -> bool:
        return any(g.is_active() for g in self.list_for_subject(subject_id) if g.purpose == purpose and g.grantee == grantee)

    def list_for_subject(self, subject_id: str, *, active_only: bool = False) -> list[ConsentGrant]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM consent_grants WHERE subject_id = ? ORDER BY granted_at DESC, grant_id DESC", (subject_id,)).fetchall()
        grants = [_grant_from_row(row) for row in rows]
        return [g for g in grants if g.is_active()] if active_only else grants


def _grant_from_row(row: sqlite3.Row) -> ConsentGrant:
    return ConsentGrant(grant_id=row["grant_id"], subject_id=row["subject_id"], purpose=row["purpose"], grantee=row["grantee"], granted_at=row["granted_at"], expires_at=row["expires_at"], revoked_at=row["revoked_at"], metadata=json.loads(row["metadata_json"] or "{}"))
