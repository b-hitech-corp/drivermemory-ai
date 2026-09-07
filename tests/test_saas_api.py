from __future__ import annotations

from fastapi.testclient import TestClient

from drivermemory.tenancy import TenantStore


def _headers(token: str):
    return {"Authorization": f"Bearer {token}"}


def test_saas_isolates_same_driver_id_between_tenants(tmp_path, monkeypatch):
    control = tmp_path / "control.sqlite3"
    telemetry = tmp_path / "telemetry.sqlite3"
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(control))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(telemetry))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-pepper")
    monkeypatch.setenv("DRIVERMEMORY_ENABLE_DEMO", "true")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")

    from drivermemory.saas_api import create_saas_app

    tenants = TenantStore(control, key_pepper="test-pepper")
    alpha = tenants.create_tenant(slug="alpha", name="Alpha Mobility")
    beta = tenants.create_tenant(slug="beta", name="Beta Fleet")
    alpha_key = tenants.issue_api_key(alpha.tenant_id, name="admin", scopes=["*"])
    beta_key = tenants.issue_api_key(beta.tenant_id, name="admin", scopes=["*"])

    client = TestClient(create_saas_app())
    assert client.get("/v1/tenant").status_code == 401

    assert client.post(
        "/v1/demo/drivers/shared/seed",
        json={"scenario": "calm", "human_samples": 120, "ads_samples": 0},
        headers=_headers(alpha_key.token),
    ).status_code == 200
    assert client.post(
        "/v1/demo/drivers/shared/seed",
        json={"scenario": "assertive", "human_samples": 240, "ads_samples": 30},
        headers=_headers(beta_key.token),
    ).status_code == 200

    alpha_profile = client.get("/v1/drivers/shared/profile", headers=_headers(alpha_key.token))
    beta_profile = client.get("/v1/drivers/shared/profile", headers=_headers(beta_key.token))
    assert alpha_profile.status_code == 200
    assert beta_profile.status_code == 200
    assert alpha_profile.json()["driver_id"] == "shared"
    assert beta_profile.json()["driver_id"] == "shared"
    assert alpha_profile.json()["verified_samples"] == 120
    assert beta_profile.json()["verified_samples"] == 270


def test_saas_scopes_block_writes(tmp_path, monkeypatch):
    control = tmp_path / "control.sqlite3"
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(control))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-pepper")
    from drivermemory.saas_api import create_saas_app

    tenants = TenantStore(control, key_pepper="test-pepper")
    tenant = tenants.create_tenant(slug="reader", name="Reader Org")
    key = tenants.issue_api_key(tenant.tenant_id, name="reader", scopes=["profile:read"])
    client = TestClient(create_saas_app())

    denied = client.post(
        "/v1/drivers/driver-1/telemetry",
        json={"samples": [{"speed_mps": 5, "longitudinal_accel_mps2": 0, "lateral_accel_mps2": 0}]},
        headers=_headers(key.token),
    )
    assert denied.status_code == 403


def test_saas_allows_cors_preflight_without_api_key(tmp_path, monkeypatch):
    control = tmp_path / "control.sqlite3"
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(control))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-pepper")
    monkeypatch.setenv("DRIVERMEMORY_CORS_ORIGINS", "http://localhost:3000")
    from drivermemory.saas_api import create_saas_app

    client = TestClient(create_saas_app())
    response = client.options(
        "/v1/drivers/driver-1/profile",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"
