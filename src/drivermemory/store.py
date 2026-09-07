from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Protocol
from uuid import UUID

from .models import TelemetrySample


class TelemetryStore(Protocol):
    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int: ...
    def get(self, driver_id: str) -> list[TelemetrySample]: ...
    def count(self, driver_id: str) -> int: ...
    def delete(self, driver_id: str) -> int: ...
    def list_driver_ids(self, tenant_id: UUID | str, *, limit: int = 100) -> list[str]: ...
    def tenant_event_count(self, tenant_id: UUID | str) -> int: ...


class SQLiteTelemetryStore:
    """Small durable telemetry store for local development and POC use."""

    def __init__(self, path: str | Path | None = None) -> None:
        configured = path or os.getenv("DRIVERMEMORY_DB_PATH", "data/drivermemory.sqlite3")
        self.path = Path(configured)
        if str(self.path) != ":memory:": self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path)); conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON"); conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _initialize(self) -> None:
        with self._connect() as conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS telemetry_events (
                    event_id TEXT PRIMARY KEY, driver_id TEXT NOT NULL, timestamp TEXT NOT NULL,
                    trip_id TEXT, vehicle_id_hash TEXT, speed_mps REAL NOT NULL CHECK (speed_mps >= 0),
                    longitudinal_accel_mps2 REAL NOT NULL, lateral_accel_mps2 REAL NOT NULL,
                    accelerator_position REAL, accelerator_position_raw REAL, brake_active INTEGER,
                    brake_pressure_normalized REAL, brake_pressure_raw REAL, latitude REAL, longitude REAL,
                    heading_deg REAL, driving_mode TEXT NOT NULL, road_context TEXT NOT NULL,
                    weather_context TEXT NOT NULL, source TEXT NOT NULL, source_version TEXT,
                    provenance_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_telemetry_driver_timestamp ON telemetry_events(driver_id, timestamp);
                CREATE INDEX IF NOT EXISTS idx_telemetry_vehicle_timestamp ON telemetry_events(vehicle_id_hash, timestamp);
                CREATE INDEX IF NOT EXISTS idx_telemetry_driver_mode ON telemetry_events(driver_id, driving_mode);
            """)

    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int:
        rows=[]
        for sample in samples:
            p=sample.model_dump(mode="json")
            rows.append((p["event_id"],driver_id,p["timestamp"],p["trip_id"],p["vehicle_id_hash"],p["speed_mps"],p["longitudinal_accel_mps2"],p["lateral_accel_mps2"],p["accelerator_position"],p["accelerator_position_raw"],None if p["brake_active"] is None else int(p["brake_active"]),p["brake_pressure_normalized"],p["brake_pressure_raw"],p["latitude"],p["longitude"],p["heading_deg"],p["driving_mode"],p["road_context"],p["weather_context"],p["source"],p["source_version"],json.dumps(p["provenance"],separators=(",",":"),sort_keys=True)))
        with self._connect() as conn:
            conn.executemany("INSERT OR IGNORE INTO telemetry_events (event_id,driver_id,timestamp,trip_id,vehicle_id_hash,speed_mps,longitudinal_accel_mps2,lateral_accel_mps2,accelerator_position,accelerator_position_raw,brake_active,brake_pressure_normalized,brake_pressure_raw,latitude,longitude,heading_deg,driving_mode,road_context,weather_context,source,source_version,provenance_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",rows)
        return self.count(driver_id)

    def get(self, driver_id: str) -> list[TelemetrySample]:
        with self._connect() as conn:
            rows=conn.execute("SELECT * FROM telemetry_events WHERE driver_id = ? ORDER BY timestamp ASC, event_id ASC",(driver_id,)).fetchall()
        return [TelemetrySample(event_id=r["event_id"],timestamp=r["timestamp"],trip_id=r["trip_id"],vehicle_id_hash=r["vehicle_id_hash"],speed_mps=r["speed_mps"],longitudinal_accel_mps2=r["longitudinal_accel_mps2"],lateral_accel_mps2=r["lateral_accel_mps2"],accelerator_position=r["accelerator_position"],accelerator_position_raw=r["accelerator_position_raw"],brake_active=None if r["brake_active"] is None else bool(r["brake_active"]),brake_pressure_normalized=r["brake_pressure_normalized"],brake_pressure_raw=r["brake_pressure_raw"],latitude=r["latitude"],longitude=r["longitude"],heading_deg=r["heading_deg"],driving_mode=r["driving_mode"],road_context=r["road_context"],weather_context=r["weather_context"],source=r["source"],source_version=r["source_version"],provenance=json.loads(r["provenance_json"] or "{}")) for r in rows]

    def count(self, driver_id: str) -> int:
        with self._connect() as conn: row=conn.execute("SELECT COUNT(*) AS n FROM telemetry_events WHERE driver_id = ?",(driver_id,)).fetchone()
        return int(row["n"])

    def delete(self, driver_id: str) -> int:
        with self._connect() as conn:
            row=conn.execute("SELECT COUNT(*) AS n FROM telemetry_events WHERE driver_id = ?",(driver_id,)).fetchone(); deleted=int(row["n"])
            conn.execute("DELETE FROM telemetry_events WHERE driver_id = ?",(driver_id,))
        return deleted

    def list_driver_ids(self, tenant_id: UUID | str, *, limit: int = 100) -> list[str]:
        bounded=max(1,min(int(limit),1000)); prefix=f"tenant:{tenant_id}:driver:"
        with self._connect() as conn:
            rows=conn.execute("SELECT driver_id, MAX(timestamp) AS last_seen FROM telemetry_events WHERE driver_id LIKE ? GROUP BY driver_id ORDER BY last_seen DESC, driver_id ASC LIMIT ?",(prefix+"%",bounded)).fetchall()
        return [str(r["driver_id"])[len(prefix):] for r in rows]

    def tenant_event_count(self, tenant_id: UUID | str) -> int:
        prefix=f"tenant:{tenant_id}:driver:"
        with self._connect() as conn: row=conn.execute("SELECT COUNT(*) AS n FROM telemetry_events WHERE driver_id LIKE ?",(prefix+"%",)).fetchone()
        return int(row["n"])


class InMemoryTelemetryStore(SQLiteTelemetryStore):
    def __init__(self) -> None:
        import tempfile
        handle=tempfile.NamedTemporaryFile(prefix="drivermemory-",suffix=".sqlite3",delete=False); handle.close(); self._temporary_path=handle.name
        super().__init__(self._temporary_path)
