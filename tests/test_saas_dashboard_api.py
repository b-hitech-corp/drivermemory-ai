from __future__ import annotations

from fastapi.testclient import TestClient
from drivermemory.tenancy import TenantStore


def _h(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_tenant_summary_and_driver_list_are_isolated(tmp_path, monkeypatch):
    control = tmp_path / "control.sqlite3"
    telemetry = tmp_path / "telemetry.sqlite3"
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(control))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(telemetry))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-pepper")
    monkeypatch.setenv("DRIVERMEMORY_ENABLE_DEMO", "true")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    monkeypatch.delenv("DRIVERMEMORY_DATABASE_URL", raising=False)

    from drivermemory.saas_api import create_saas_app

    tenants = TenantStore(control, key_pepper="test-pepper")
    alpha = tenants.create_tenant(slug="alpha-dash", name="Alpha Dashboard")
    beta = tenants.create_tenant(slug="beta-dash", name="Beta Dashboard")
    alpha_key = tenants.issue_api_key(alpha.tenant_id, name="admin", scopes=["*"])
    beta_key = tenants.issue_api_key(beta.tenant_id, name="admin", scopes=["*"])
    client = TestClient(create_saas_app())

    assert client.post("/v1/demo/drivers/a1/seed", json={"scenario":"balanced","human_samples":120,"ads_samples":10}, headers=_h(alpha_key.token)).status_code == 200
    assert client.post("/v1/demo/drivers/a2/seed", json={"scenario":"calm","human_samples":100,"ads_samples":0}, headers=_h(alpha_key.token)).status_code == 200
    assert client.post("/v1/demo/drivers/b1/seed", json={"scenario":"assertive","human_samples":140,"ads_samples":20}, headers=_h(beta_key.token)).status_code == 200

    summary = client.get("/v1/tenant/summary", headers=_h(alpha_key.token)).json()
    assert summary["tenant_slug"] == "alpha-dash"
    assert summary["drivers"] == 2
    assert summary["telemetry_events"] == 230
    assert summary["human_samples"] == 220
    assert summary["ads_samples"] == 10
    assert summary["storage"] == "sqlite"

    drivers = client.get("/v1/tenant/drivers", headers=_h(alpha_key.token)).json()
    assert {driver["driver_id"] for driver in drivers} == {"a1", "a2"}


def test_dashboard_scope_checks(tmp_path, monkeypatch):
    control = tmp_path / "control.sqlite3"
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(control))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-pepper")
    monkeypatch.delenv("DRIVERMEMORY_DATABASE_URL", raising=False)

    from drivermemory.saas_api import create_saas_app

    tenants = TenantStore(control, key_pepper="test-pepper")
    tenant = tenants.create_tenant(slug="scoped-dash", name="Scoped Dashboard")
    profile_key = tenants.issue_api_key(tenant.tenant_id, name="profile", scopes=["profile:read"])
    tenant_key = tenants.issue_api_key(tenant.tenant_id, name="tenant", scopes=["tenant:read"])
    client = TestClient(create_saas_app())

    assert client.get("/v1/tenant/drivers", headers=_h(profile_key.token)).status_code == 200
    assert client.get("/v1/tenant/summary", headers=_h(profile_key.token)).status_code == 403
    assert client.get("/v1/tenant/summary", headers=_h(tenant_key.token)).status_code == 200
    assert client.get("/v1/tenant/drivers", headers=_h(tenant_key.token)).status_code == 403
