from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient


def _app(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(tmp_path / "control.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-api-pepper")
    monkeypatch.setenv("DRIVERMEMORY_SESSION_PEPPER", "test-session-pepper")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    monkeypatch.setenv("DRIVERMEMORY_COOKIE_SECURE", "false")
    from drivermemory.saas_api import create_saas_app

    return create_saas_app()


def _register_owner(client: TestClient) -> str:
    response = client.post(
        "/v1/auth/register",
        json={
            "email": "owner@example.com",
            "name": "Owner User",
            "password": "very-strong-password",
            "workspace_name": "Acme Mobility",
            "workspace_slug": "acme-mobility",
        },
    )
    assert response.status_code == 200
    return response.json()["csrf_token"]


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _issue(client: TestClient, csrf: str, *, driver_id: str = "driver-a", scopes=None):
    body = {
        "driver_id": driver_id,
        "name": "iPhone pilot",
        "ttl_minutes": 15,
    }
    if scopes is not None:
        body["scopes"] = scopes
    response = client.post(
        "/v1/tenant/driver-credentials",
        headers={"X-CSRF-Token": csrf},
        json=body,
    )
    assert response.status_code == 200
    return response.json()


def test_short_lived_driver_credential_is_bound_to_one_driver(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)

    grant = client.post(
        "/v1/drivers/driver-a/consents",
        headers={"X-CSRF-Token": csrf},
        json={"purpose": "telemetry_ingest", "grantee": "drivermemory"},
    )
    assert grant.status_code == 200

    credential = _issue(client, csrf)
    token = credential["token"]
    assert token.startswith("dm_driver_")
    assert credential["driver_id"] == "driver-a"
    assert credential["scopes"] == [
        "consent:read",
        "profile:read",
        "telemetry:write",
    ]

    consent_write = client.post(
        "/v1/drivers/driver-a/consents",
        headers=_bearer(token),
        json={"purpose": "insurance_analytics", "grantee": "insurer"},
    )
    assert consent_write.status_code == 403

    telemetry = client.post(
        "/v1/drivers/driver-a/telemetry",
        headers=_bearer(token),
        json={
            "samples": [
                {
                    "speed_mps": 10,
                    "longitudinal_accel_mps2": 0.25,
                    "lateral_accel_mps2": 0.1,
                    "driving_mode": "human",
                    "source": "phone_gnss_pilot",
                }
            ]
        },
    )
    assert telemetry.status_code == 200
    assert telemetry.json()["accepted"] == 1

    profile = client.get("/v1/drivers/driver-a/profile", headers=_bearer(token))
    assert profile.status_code == 200
    assert profile.json()["driver_id"] == "driver-a"

    cross_driver = client.get("/v1/drivers/driver-b/profile", headers=_bearer(token))
    assert cross_driver.status_code == 403

    tenant_admin = client.get("/v1/tenant", headers=_bearer(token))
    assert tenant_admin.status_code == 403

    revoked = client.delete(
        f"/v1/tenant/driver-credentials/{credential['credential_id']}",
        headers={"X-CSRF-Token": csrf},
    )
    assert revoked.status_code == 200
    assert revoked.json()["revoked_at"] is not None
    assert client.get("/v1/drivers/driver-a/profile", headers=_bearer(token)).status_code == 401


def test_driver_credential_cannot_receive_privileged_or_consent_write_scopes(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)

    response = client.post(
        "/v1/tenant/driver-credentials",
        headers={"X-CSRF-Token": csrf},
        json={
            "driver_id": "driver-a",
            "name": "over-scoped device",
            "scopes": ["telemetry:write", "consent:write", "tenant:admin", "audit:read"],
            "ttl_minutes": 15,
        },
    )
    assert response.status_code == 400
    assert "cannot grant scopes" in response.json()["detail"].lower()


def test_explicit_empty_driver_scopes_do_not_gain_default_access(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    credential = _issue(client, csrf, scopes=[])
    assert credential["scopes"] == []
    token = credential["token"]

    assert client.get("/v1/drivers/driver-a/profile", headers=_bearer(token)).status_code == 403
    assert client.post(
        "/v1/drivers/driver-a/telemetry",
        headers=_bearer(token),
        json={"samples": [{"speed_mps": 1, "longitudinal_accel_mps2": 0, "lateral_accel_mps2": 0}]},
    ).status_code == 403


def test_driver_credential_does_not_bypass_ingest_consent(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    token = _issue(client, csrf)["token"]

    denied = client.post(
        "/v1/drivers/driver-a/telemetry",
        headers=_bearer(token),
        json={"samples": [{"speed_mps": 8, "longitudinal_accel_mps2": 0.1, "lateral_accel_mps2": 0.1}]},
    )
    assert denied.status_code == 403


def test_expired_driver_credential_is_rejected(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    token = _issue(client, csrf)["token"]

    expired_at = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    with sqlite3.connect(tmp_path / "control.sqlite3") as conn:
        conn.execute("UPDATE driver_credentials SET expires_at = ?", (expired_at,))

    response = client.get("/v1/drivers/driver-a/profile", headers=_bearer(token))
    assert response.status_code == 401
    assert "expired" in response.json()["detail"].lower()
