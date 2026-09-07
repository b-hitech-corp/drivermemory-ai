from __future__ import annotations

from fastapi.testclient import TestClient

from bhitech_core.audit import SQLiteAuditStore
from bhitech_core.consent import SQLiteConsentStore
from drivermemory.api import create_app
from drivermemory.store import SQLiteTelemetryStore


def _client(tmp_path, monkeypatch, *, require_consent: bool = True) -> TestClient:
    monkeypatch.setenv("DRIVERMEMORY_ENABLE_DEMO", "true")
    telemetry_path = tmp_path / "telemetry.sqlite3"
    control_path = tmp_path / "control.sqlite3"
    app = create_app(
        telemetry_store=SQLiteTelemetryStore(telemetry_path),
        consent_store=SQLiteConsentStore(control_path),
        audit_store=SQLiteAuditStore(control_path),
        require_ingest_consent=require_consent,
    )
    return TestClient(app)


def test_demo_seed_builds_profile_and_excludes_ads(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)

    seed = client.post(
        "/v1/demo/drivers/demo-driver/seed",
        json={"scenario": "balanced", "human_samples": 600, "ads_samples": 60},
    )
    assert seed.status_code == 200
    body = seed.json()
    assert body["accepted"] == 660
    assert body["consent_created"] is True

    behavior = client.get("/v1/drivers/demo-driver/behavior")
    assert behavior.status_code == 200
    analysis = behavior.json()
    assert analysis["coverage"]["eligible_human_samples"] == 600
    assert analysis["coverage"]["excluded_nonhuman_or_unknown_samples"] == 60
    assert analysis["embedding"]["embedding_version"] == "dm-behavior-8-v0.1"
    assert set(analysis["contexts"]) >= {"urban:dry", "highway:dry", "urban:rain"}

    profile = client.get("/v1/drivers/demo-driver/profile")
    assert profile.status_code == 200
    assert profile.json()["ready_for_personalization"] is True

    audit = client.get("/v1/drivers/demo-driver/audit")
    assert audit.status_code == 200
    assert any(event["action"] == "behavior.analyze" for event in audit.json())


def test_demo_reset_clears_telemetry(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch, require_consent=False)
    client.post(
        "/v1/demo/drivers/demo-driver/seed",
        json={"scenario": "calm", "human_samples": 120, "ads_samples": 0},
    )

    reset = client.delete("/v1/demo/drivers/demo-driver")
    assert reset.status_code == 200
    assert reset.json()["deleted_samples"] == 120
    assert client.get("/v1/drivers/demo-driver/profile").status_code == 404


def test_demo_endpoint_is_off_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("DRIVERMEMORY_ENABLE_DEMO", raising=False)
    telemetry_path = tmp_path / "telemetry.sqlite3"
    control_path = tmp_path / "control.sqlite3"
    app = create_app(
        telemetry_store=SQLiteTelemetryStore(telemetry_path),
        consent_store=SQLiteConsentStore(control_path),
        audit_store=SQLiteAuditStore(control_path),
    )
    client = TestClient(app)

    response = client.post("/v1/demo/drivers/demo-driver/seed", json={})
    assert response.status_code == 404
