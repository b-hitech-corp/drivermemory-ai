from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from drivermemory.api import create_app
from drivermemory.store import SQLiteTelemetryStore


def test_behavior_endpoint_reads_only_approved_persisted_telemetry(tmp_path):
    store = SQLiteTelemetryStore(tmp_path / "telemetry.sqlite3")
    app = create_app(telemetry_store=store, require_ingest_consent=False)
    client = TestClient(app)
    base = datetime(2026, 9, 6, 12, 0, tzinfo=timezone.utc)

    payload = {
        "samples": [
            {
                "timestamp": (base + timedelta(seconds=index)).isoformat(),
                "speed_mps": 12 + (index % 3),
                "longitudinal_accel_mps2": 0.5 if index % 2 else -0.4,
                "lateral_accel_mps2": 0.15,
                "driving_mode": "human",
                "road_context": "urban" if index < 60 else "highway",
                "weather_context": "dry",
            }
            for index in range(120)
        ]
    }
    ingested = client.post("/v1/drivers/driver-1/telemetry", json=payload)
    assert ingested.status_code == 200
    assert ingested.json()["accepted"] == 120

    response = client.get("/v1/drivers/driver-1/behavior")
    assert response.status_code == 200
    body = response.json()
    assert body["coverage"]["eligible_human_samples"] == 120
    assert set(body["contexts"]) == {"urban:dry", "highway:dry"}
    assert body["embedding"]["embedding_version"] == "dm-behavior-8-v0.1"
    assert body["overall_confidence"] > 0

    profile = client.get("/v1/drivers/driver-1/profile")
    assert profile.status_code == 200
    assert profile.json()["behavioral_embedding"]["embedding_version"] == "dm-behavior-8-v0.1"
