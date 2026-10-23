import math
from uuid import uuid4

from drivermemory.mobile_trip import normalize_phone_trip
from drivermemory.trip_history import SQLiteTripStore, build_trip_summary


def _trip(trip_id: str, *, start: int = 1_789_000_000_000) -> dict:
    samples = [
        {
            "t_ms": start + index * 1_000,
            "speed_mps": 12 + 2 * math.sin(index / 5),
            "accuracy_m": 4,
            "heading_deg": (90 + index * 0.4) % 360,
            "accel_phone_mps2": {"x": 0.1, "y": 0.2, "z": 0.3},
            "gyro_phone_rad_s": {"x": 0.01, "y": 0.02, "z": 0.03},
        }
        for index in range(121)
    ]
    return {
        "schema": "drivermemory.phone-trip/1",
        "trip_id": trip_id,
        "demo": False,
        "role": "driver",
        "driving_mode": "human",
        "started_at_ms": start,
        "ended_at_ms": samples[-1]["t_ms"],
        "consent": {"telemetry": True, "version": "2026-09-09"},
        "mounting": {"fixed": True, "confirmation": "driver_self_reported_before_trip"},
        "samples": samples,
    }


def test_trip_summary_is_versioned_and_scoreable():
    trip = _trip(str(uuid4()))
    normalized = normalize_phone_trip(trip)
    summary = build_trip_summary("driver-a", trip, normalized, raw_archive_key="raw/trip.json.gz")

    assert summary["status"] == "ready"
    assert 0 <= summary["score"] <= 100
    assert summary["score_version"] == "phone_gnss_v1"
    assert summary["components"]["braking"] is not None
    assert summary["components"]["acceleration"] is not None
    assert summary["components"]["cornering"] is not None
    assert summary["distance_m"] > 1_000
    assert summary["reliable_coverage"] == 1
    assert summary["raw_archive_status"] == "stored"


def test_sqlite_trip_store_upserts_lists_and_deletes(tmp_path):
    store = SQLiteTripStore(tmp_path / "trips.sqlite3")
    first_trip = _trip(str(uuid4()))
    second_trip = _trip(str(uuid4()), start=first_trip["started_at_ms"] + 200_000)
    first = build_trip_summary("driver-a", first_trip, normalize_phone_trip(first_trip))
    second = build_trip_summary("driver-a", second_trip, normalize_phone_trip(second_trip))

    store.upsert("driver-a", first)
    store.upsert("driver-a", second)
    store.upsert("driver-a", {**first, "score": 77})

    assert [item["trip_id"] for item in store.list("driver-a")] == [second["trip_id"], first["trip_id"]]
    assert [item["trip_id"] for item in store.list("driver-a", limit=1, offset=1)] == [first["trip_id"]]
    assert store.count("driver-a") == 2
    assert store.get("driver-a", first["trip_id"])["score"] == 77
    assert store.list("driver-b") == []
    assert store.delete_driver("driver-a") == 2
    assert store.list("driver-a") == []
