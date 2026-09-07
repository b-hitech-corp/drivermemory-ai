from fastapi.testclient import TestClient
from bhitech_core.audit import SQLiteAuditStore
from bhitech_core.consent import SQLiteConsentStore
from drivermemory.api import create_app
from drivermemory.store import SQLiteTelemetryStore


def test_strict_api_consent_flow(tmp_path):
    control = tmp_path / "control.sqlite3"
    app = create_app(telemetry_store=SQLiteTelemetryStore(tmp_path / "telemetry.sqlite3"), consent_store=SQLiteConsentStore(control), audit_store=SQLiteAuditStore(control), require_ingest_consent=True)
    client = TestClient(app)
    payload = {"samples": [{"speed_mps": 10, "longitudinal_accel_mps2": 0.3, "lateral_accel_mps2": 0.1}]}
    assert client.post("/v1/drivers/driver-1/telemetry", json=payload).status_code == 403
    grant = client.post("/v1/drivers/driver-1/consents", json={"purpose": "telemetry_ingest", "grantee": "drivermemory"})
    assert grant.status_code == 200
    accepted = client.post("/v1/drivers/driver-1/telemetry", json=payload)
    assert accepted.status_code == 200 and accepted.json()["accepted"] == 1
    assert client.delete(f"/v1/drivers/driver-1/consents/{grant.json()['grant_id']}").status_code == 200
    assert client.post("/v1/drivers/driver-1/telemetry", json=payload).status_code == 403
