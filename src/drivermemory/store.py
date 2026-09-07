from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Protocol

from .models import TelemetrySample


class TelemetryStore(Protocol):
    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int: ...

    def get(self, driver_id: str) -> list[TelemetrySample]: ...

    def count(self, driver_id: str) -> int: ...

    def delete(self, driver_id: str) -> int: ...


class SQLiteTelemetryStore:
    """Small durable telemetry store for the MVP.

    SQLite gives the first prototype crash/restart persistence, transactional
    writes, and a straightforward path to PostgreSQL/Timescale later without
    introducing an external service in P0.
    """

    def __init__(self, path: str | Path | None = None) -> None:
        configured = path or os.getenv("DRIVERMEMORY_DB_PATH", "data/drivermemory.sqlite3")
        self.path = Path(configured)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _initialize(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS telemetry_events (
                    event_id TEXT PRIMARY KEY,
                    driver_id TEXT NOT NULL,
                    timestamp TEXT NOT NULL,
                    trip_id TEXT,
                    vehicle_id_hash TEXT,
                    speed_mps REAL NOT NULL CHECK (speed_mps >= 0),
                    longitudinal_accel_mps2 REAL NOT NULL,
                    lateral_accel_mps2 REAL NOT NULL,
                    accelerator_position REAL,
                    accelerator_position_raw REAL,
                    brake_active INTEGER,
                    brake_pressure_normalized REAL,
                    brake_pressure_raw REAL,
                    latitude REAL,
                    longitude REAL,
                    heading_deg REAL,
                    driving_mode TEXT NOT NULL,
                    road_context TEXT NOT NULL,
                    weather_context TEXT NOT NULL,
                    source TEXT NOT NULL,
                    source_version TEXT,
                    provenance_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_telemetry_driver_timestamp
                    ON telemetry_events(driver_id, timestamp);
                CREATE INDEX IF NOT EXISTS idx_telemetry_vehicle_timestamp
                    ON telemetry_events(vehicle_id_hash, timestamp);
                CREATE INDEX IF NOT EXISTS idx_telemetry_driver_mode
                    ON telemetry_events(driver_id, driving_mode);
                """
            )

    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int:
        rows = []
        for sample in samples:
            payload = sample.model_dump(mode="json")
            rows.append(
                (
                    payload["event_id"],
                    driver_id,
                    payload["timestamp"],
                    payload["trip_id"],
                    payload["vehicle_id_hash"],
                    payload["speed_mps"],
                    payload["longitudinal_accel_mps2"],
                    payload["lateral_accel_mps2"],
                    payload["accelerator_position"],
                    payload["accelerator_position_raw"],
                    None if payload["brake_active"] is None else int(payload["brake_active"]),
                    payload["brake_pressure_normalized"],
                    payload["brake_pressure_raw"],
                    payload["latitude"],
                    payload["longitude"],
                    payload["heading_deg"],
                    payload["driving_mode"],
                    payload["road_context"],
                    payload["weather_context"],
                    payload["source"],
                    payload["source_version"],
                    json.dumps(payload["provenance"], separators=(",", ":"), sort_keys=True),
                )
            )

        with self._connect() as conn:
            conn.executemany(
                """
                INSERT OR IGNORE INTO telemetry_events (
                    event_id, driver_id, timestamp, trip_id, vehicle_id_hash,
                    speed_mps, longitudinal_accel_mps2, lateral_accel_mps2,
                    accelerator_position, accelerator_position_raw,
                    brake_active, brake_pressure_normalized, brake_pressure_raw,
                    latitude, longitude, heading_deg, driving_mode,
                    road_context, weather_context, source, source_version,
                    provenance_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
        return self.count(driver_id)

    def get(self, driver_id: str) -> list[TelemetrySample]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM telemetry_events
                WHERE driver_id = ?
                ORDER BY timestamp ASC, event_id ASC
                """,
                (driver_id,),
            ).fetchall()

        return [
            TelemetrySample(
                event_id=row["event_id"],
                timestamp=row["timestamp"],
                trip_id=row["trip_id"],
                vehicle_id_hash=row["vehicle_id_hash"],
                speed_mps=row["speed_mps"],
                longitudinal_accel_mps2=row["longitudinal_accel_mps2"],
                lateral_accel_mps2=row["lateral_accel_mps2"],
                accelerator_position=row["accelerator_position"],
                accelerator_position_raw=row["accelerator_position_raw"],
                brake_active=None if row["brake_active"] is None else bool(row["brake_active"]),
                brake_pressure_normalized=row["brake_pressure_normalized"],
                brake_pressure_raw=row["brake_pressure_raw"],
                latitude=row["latitude"],
                longitude=row["longitude"],
                heading_deg=row["heading_deg"],
                driving_mode=row["driving_mode"],
                road_context=row["road_context"],
                weather_context=row["weather_context"],
                source=row["source"],
                source_version=row["source_version"],
                provenance=json.loads(row["provenance_json"] or "{}"),
            )
            for row in rows
        ]

    def count(self, driver_id: str) -> int:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM telemetry_events WHERE driver_id = ?",
                (driver_id,),
            ).fetchone()
        return int(row["n"])

    def delete(self, driver_id: str) -> int:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM telemetry_events WHERE driver_id = ?",
                (driver_id,),
            ).fetchone()
            deleted = int(row["n"])
            conn.execute("DELETE FROM telemetry_events WHERE driver_id = ?", (driver_id,))
        return deleted


class InMemoryTelemetryStore(SQLiteTelemetryStore):
    """Backward-compatible test helper backed by SQLite in-memory storage.

    A dedicated temporary on-disk store is preferred for tests that verify
    persistence across store instances.
    """

    def __init__(self) -> None:
        import tempfile

        handle = tempfile.NamedTemporaryFile(prefix="drivermemory-", suffix=".sqlite3", delete=False)
        handle.close()
        self._temporary_path = handle.name
        super().__init__(self._temporary_path)
