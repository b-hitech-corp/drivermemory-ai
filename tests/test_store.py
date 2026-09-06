from datetime import datetime, timezone

from drivermemory.models import TelemetrySample
from drivermemory.store import SQLiteTelemetryStore


def test_sqlite_store_persists_across_instances(tmp_path):
    db = tmp_path / "telemetry.sqlite3"
    first = SQLiteTelemetryStore(db)
    sample = TelemetrySample(
        timestamp=datetime(2026, 9, 6, tzinfo=timezone.utc),
        speed_mps=12.0,
        longitudinal_accel_mps2=0.4,
        lateral_accel_mps2=0.1,
        driving_mode="human",
        source="test",
    )

    assert first.add("driver-1", [sample]) == 1
    assert first.add("driver-1", [sample]) == 1  # idempotent retry

    second = SQLiteTelemetryStore(db)
    loaded = second.get("driver-1")
    assert len(loaded) == 1
    assert loaded[0].event_id == sample.event_id
    assert loaded[0].driving_mode == "human"
