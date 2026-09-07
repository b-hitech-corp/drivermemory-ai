from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator

AuditOutcome = Literal["success", "denied", "failure"]


class AuditEvent(BaseModel):
    event_id: UUID = Field(default_factory=uuid4)
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    actor: str = Field(min_length=1)
    action: str = Field(min_length=1)
    subject_id: str = Field(min_length=1)
    resource: str = Field(min_length=1)
    outcome: AuditOutcome
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("timestamp")
    @classmethod
    def normalize_time(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class AuditStore(Protocol):
    def append(self, event: AuditEvent) -> AuditEvent: ...
    def list_for_subject(self, subject_id: str, *, limit: int = 100) -> list[AuditEvent]: ...


class SQLiteAuditStore:
    """Append-only audit ledger with database-level mutation protection."""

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
                CREATE TABLE IF NOT EXISTS audit_events (
                    event_id TEXT PRIMARY KEY, timestamp TEXT NOT NULL,
                    actor TEXT NOT NULL, action TEXT NOT NULL,
                    subject_id TEXT NOT NULL, resource TEXT NOT NULL,
                    outcome TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}'
                );
                CREATE INDEX IF NOT EXISTS idx_audit_subject_timestamp
                    ON audit_events(subject_id, timestamp);
                CREATE TRIGGER IF NOT EXISTS audit_events_no_update
                BEFORE UPDATE ON audit_events BEGIN
                    SELECT RAISE(ABORT, 'audit_events are immutable');
                END;
                CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
                BEFORE DELETE ON audit_events BEGIN
                    SELECT RAISE(ABORT, 'audit_events are immutable');
                END;
            """)

    def append(self, event: AuditEvent) -> AuditEvent:
        payload = event.model_dump(mode="json")
        with self._connect() as conn:
            conn.execute("INSERT INTO audit_events (event_id, timestamp, actor, action, subject_id, resource, outcome, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (payload["event_id"], payload["timestamp"], payload["actor"], payload["action"], payload["subject_id"], payload["resource"], payload["outcome"], json.dumps(payload["metadata"], separators=(",", ":"), sort_keys=True)))
        return event

    def list_for_subject(self, subject_id: str, *, limit: int = 100) -> list[AuditEvent]:
        bounded_limit = max(1, min(limit, 1000))
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM audit_events WHERE subject_id = ? ORDER BY timestamp DESC, event_id DESC LIMIT ?", (subject_id, bounded_limit)).fetchall()
        return [AuditEvent(event_id=row["event_id"], timestamp=row["timestamp"], actor=row["actor"], action=row["action"], subject_id=row["subject_id"], resource=row["resource"], outcome=row["outcome"], metadata=json.loads(row["metadata_json"] or "{}")) for row in rows]
