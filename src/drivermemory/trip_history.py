from __future__ import annotations

import json
import math
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from .models import TelemetrySample
from .tenant_ids import split_scoped_driver_id


class TripStore(Protocol):
    def upsert(self, driver_id: str, trip: dict[str, Any]) -> dict[str, Any]: ...
    def get(self, driver_id: str, trip_id: str) -> dict[str, Any] | None: ...
    def list(self, driver_id: str, *, limit: int = 50, offset: int = 0) -> list[dict[str, Any]]: ...
    def count(self, driver_id: str) -> int: ...
    def delete_driver(self, driver_id: str) -> int: ...


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, math.floor(percentile * (len(ordered) - 1)))]


def _component(values: list[float], reference: float = 2.0) -> int | None:
    value = _percentile(values, 0.9)
    if value is None:
        return None
    return round(max(0, min(100, 100 - max(0, value - reference) * 20)))


def build_trip_summary(
    driver_id: str,
    trip: dict[str, Any],
    normalized: list[TelemetrySample],
    *,
    raw_archive_key: str | None = None,
) -> dict[str, Any]:
    """Build the versioned, user-facing record for one synced phone trip."""
    started_ms = int(trip["started_at_ms"])
    ended_ms = int(trip["ended_at_ms"])
    raw_samples = trip["samples"]
    duration_seconds = max(0, round((ended_ms - started_ms) / 1000))
    reliable_coverage = len(normalized) / max(1, len(raw_samples) - 1)

    distance_m = 0.0
    valid_speeds: list[float] = []
    for first, second in zip(raw_samples, raw_samples[1:]):
        dt = (second["t_ms"] - first["t_ms"]) / 1000
        speeds = (first.get("speed_mps"), second.get("speed_mps"))
        accuracies = (first.get("accuracy_m"), second.get("accuracy_m"))
        if (
            0.5 <= dt <= 5
            and all(isinstance(value, (int, float)) and value >= 0 for value in speeds)
            and all(isinstance(value, (int, float)) and value <= 20 for value in accuracies)
        ):
            distance_m += (float(speeds[0]) + float(speeds[1])) / 2 * dt
            valid_speeds.extend(float(value) for value in speeds)

    acceleration = [sample.longitudinal_accel_mps2 for sample in normalized if sample.longitudinal_accel_mps2 > 0]
    braking = [-sample.longitudinal_accel_mps2 for sample in normalized if sample.longitudinal_accel_mps2 < 0]
    lateral = [abs(sample.lateral_accel_mps2) for sample in normalized]
    components = {
        "braking": _component(braking),
        "acceleration": _component(acceleration),
        "cornering": _component(lateral) if len(lateral) >= 20 else None,
    }

    events: list[dict[str, Any]] = []
    last_by_type: dict[str, datetime] = {}
    for sample in normalized:
        candidates = (
            ("hard_braking", -sample.longitudinal_accel_mps2),
            ("rapid_acceleration", sample.longitudinal_accel_mps2),
            ("sharp_corner", abs(sample.lateral_accel_mps2)),
        )
        for event_type, magnitude in candidates:
            previous = last_by_type.get(event_type)
            if magnitude < 3 or (previous and (sample.timestamp - previous).total_seconds() < 6):
                continue
            last_by_type[event_type] = sample.timestamp
            events.append(
                {
                    "type": event_type,
                    "recorded_at": sample.timestamp.isoformat(),
                    "offset_seconds": max(0, round((sample.timestamp.timestamp() * 1000 - started_ms) / 1000)),
                    "estimated_mps2": round(magnitude, 2),
                    "confidence": "provisional",
                }
            )

    available = [value for value in components.values() if value is not None]
    eligible = (
        trip["role"] == "driver"
        and trip["driving_mode"] == "human"
        and (trip.get("mounting") or {}).get("fixed") is True
        and len(normalized) >= 60
        and reliable_coverage >= 0.6
        and duration_seconds >= 60
        and len(available) >= 2
    )
    event_rate = len(events) / (duration_seconds / 60) * 10 if duration_seconds else 0
    score = (
        round(max(0, min(100, sum(available) / len(available) - min(25, event_rate * 3))))
        if eligible
        else None
    )

    return {
        "trip_id": trip["trip_id"],
        "driver_id": driver_id,
        "started_at": datetime.fromtimestamp(started_ms / 1000, timezone.utc).isoformat(),
        "ended_at": datetime.fromtimestamp(ended_ms / 1000, timezone.utc).isoformat(),
        "duration_seconds": duration_seconds,
        "distance_m": round(distance_m, 1),
        "driving_mode": trip["driving_mode"],
        "role": trip["role"],
        "status": "ready" if score is not None else "insufficient_data",
        "score": score,
        "score_version": "phone_gnss_v1",
        "components": components,
        "events": events,
        "event_count": len(events),
        "raw_sample_count": len(raw_samples),
        "normalized_sample_count": len(normalized),
        "reliable_coverage": round(reliable_coverage, 3),
        "mean_speed_kph": round(sum(valid_speeds) / len(valid_speeds) * 3.6, 1) if valid_speeds else None,
        "max_speed_kph": round(max(valid_speeds) * 3.6, 1) if valid_speeds else None,
        "raw_archive_status": "stored" if raw_archive_key else "not_configured_or_pending",
        "synced_at": datetime.now(timezone.utc).isoformat(),
    }


class SQLiteTripStore:
    def __init__(self, path: str | Path | None = None) -> None:
        configured = path or os.getenv("DRIVERMEMORY_DB_PATH", "data/drivermemory.sqlite3")
        self.path = Path(configured)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS driver_trips (
                    driver_id TEXT NOT NULL,
                    trip_id TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT NOT NULL,
                    status TEXT NOT NULL,
                    summary_json TEXT NOT NULL,
                    raw_archive_key TEXT,
                    synced_at TEXT NOT NULL,
                    PRIMARY KEY (driver_id, trip_id)
                );
                CREATE INDEX IF NOT EXISTS idx_driver_trips_history
                    ON driver_trips(driver_id, started_at DESC, trip_id DESC);
                """
            )

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(str(self.path))
        connection.row_factory = sqlite3.Row
        return connection

    def upsert(self, driver_id: str, trip: dict[str, Any]) -> dict[str, Any]:
        payload = json.dumps(trip, separators=(",", ":"), sort_keys=True)
        with self._connect() as connection:
            connection.execute(
                """INSERT INTO driver_trips
                (driver_id, trip_id, started_at, ended_at, status, summary_json, raw_archive_key, synced_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(driver_id, trip_id) DO UPDATE SET
                    started_at=excluded.started_at, ended_at=excluded.ended_at,
                    status=excluded.status, summary_json=excluded.summary_json,
                    raw_archive_key=COALESCE(excluded.raw_archive_key, driver_trips.raw_archive_key),
                    synced_at=excluded.synced_at""",
                (
                    driver_id,
                    trip["trip_id"],
                    trip["started_at"],
                    trip["ended_at"],
                    trip["status"],
                    payload,
                    trip.get("raw_archive_key"),
                    trip["synced_at"],
                ),
            )
        return trip

    def get(self, driver_id: str, trip_id: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT summary_json FROM driver_trips WHERE driver_id=? AND trip_id=?",
                (driver_id, trip_id),
            ).fetchone()
        return json.loads(row["summary_json"]) if row else None

    def list(self, driver_id: str, *, limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
        bounded = max(1, min(int(limit), 100))
        start = max(0, int(offset))
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT summary_json FROM driver_trips WHERE driver_id=? ORDER BY started_at DESC, trip_id DESC LIMIT ? OFFSET ?",
                (driver_id, bounded, start),
            ).fetchall()
        return [json.loads(row["summary_json"]) for row in rows]

    def count(self, driver_id: str) -> int:
        with self._connect() as connection:
            row = connection.execute("SELECT COUNT(*) AS n FROM driver_trips WHERE driver_id=?", (driver_id,)).fetchone()
        return int(row["n"])

    def delete_driver(self, driver_id: str) -> int:
        with self._connect() as connection:
            row = connection.execute("SELECT COUNT(*) AS n FROM driver_trips WHERE driver_id=?", (driver_id,)).fetchone()
            connection.execute("DELETE FROM driver_trips WHERE driver_id=?", (driver_id,))
        return int(row["n"])


class PostgresTripStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def _connect(self, tenant_id):
        from psycopg import connect
        from psycopg.rows import dict_row

        connection = connect(self.database_url, row_factory=dict_row)
        connection.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        return connection

    def upsert(self, driver_id: str, trip: dict[str, Any]) -> dict[str, Any]:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        payload = json.dumps(trip, separators=(",", ":"), sort_keys=True)
        with self._connect(tenant_id) as connection, connection.cursor() as cursor:
            cursor.execute(
                """INSERT INTO driver_trips
                (tenant_id, trip_id, driver_id, started_at, ended_at, status, summary_json, raw_archive_key, synced_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                ON CONFLICT (tenant_id, driver_id, trip_id) DO UPDATE SET
                    started_at=EXCLUDED.started_at, ended_at=EXCLUDED.ended_at,
                    status=EXCLUDED.status, summary_json=EXCLUDED.summary_json,
                    raw_archive_key=COALESCE(EXCLUDED.raw_archive_key, driver_trips.raw_archive_key),
                    synced_at=EXCLUDED.synced_at""",
                (
                    tenant_id,
                    trip["trip_id"],
                    external_driver_id,
                    trip["started_at"],
                    trip["ended_at"],
                    trip["status"],
                    payload,
                    trip.get("raw_archive_key"),
                    trip["synced_at"],
                ),
            )
        return trip

    def get(self, driver_id: str, trip_id: str) -> dict[str, Any] | None:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id) as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT summary_json FROM driver_trips WHERE tenant_id=%s AND driver_id=%s AND trip_id=%s",
                (tenant_id, external_driver_id, trip_id),
            )
            row = cursor.fetchone()
        return dict(row["summary_json"]) if row else None

    def list(self, driver_id: str, *, limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        bounded = max(1, min(int(limit), 100))
        start = max(0, int(offset))
        with self._connect(tenant_id) as connection, connection.cursor() as cursor:
            cursor.execute(
                """SELECT summary_json FROM driver_trips
                WHERE tenant_id=%s AND driver_id=%s
                ORDER BY started_at DESC, trip_id DESC LIMIT %s OFFSET %s""",
                (tenant_id, external_driver_id, bounded, start),
            )
            rows = cursor.fetchall()
        return [dict(row["summary_json"]) for row in rows]

    def count(self, driver_id: str) -> int:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id) as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) AS n FROM driver_trips WHERE tenant_id=%s AND driver_id=%s",
                (tenant_id, external_driver_id),
            )
            row = cursor.fetchone()
        return int(row["n"])

    def delete_driver(self, driver_id: str) -> int:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id) as connection, connection.cursor() as cursor:
            cursor.execute(
                "DELETE FROM driver_trips WHERE tenant_id=%s AND driver_id=%s RETURNING trip_id",
                (tenant_id, external_driver_id),
            )
            return len(cursor.fetchall())
