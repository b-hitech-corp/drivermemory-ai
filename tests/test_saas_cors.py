"""Full SaaS wiring checks; uses isolated SQLite stores and no live accounts."""
import pytest
from fastapi.testclient import TestClient

from drivermemory.tenancy import TenantStore

ORIGIN = "https://app.drivermemory.com"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("DRIVERMEMORY_DATABASE_URL", raising=False)
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(tmp_path / "control.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "cors-test-api-pepper")
    monkeypatch.setenv("DRIVERMEMORY_SESSION_PEPPER", "cors-test-session-pepper")
    monkeypatch.setenv("DRIVERMEMORY_COOKIE_SECURE", "true")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    monkeypatch.setenv("DRIVERMEMORY_ENABLE_DEMO", "false")
    monkeypatch.delenv("DRIVERMEMORY_CORS_ORIGINS", raising=False)
    from drivermemory.saas_api import create_saas_app
    return create_saas_app()


def assert_cors(response):
    assert response.headers.get_list("access-control-allow-origin") == [ORIGIN]
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "origin" in response.headers["vary"].lower()


@pytest.mark.parametrize("headers", [
    {}, {"Cookie": "dm_session=invalid-session"},
    {"Authorization": "Bearer invalid-tenant-key"},
    {"Authorization": "Bearer dm_driver_invalid.secret"},
])
def test_anonymous_or_invalid_credentials_return_readable_401(app, headers):
    with TestClient(app, base_url="https://api.drivermemory.test") as client:
        response = client.get("/v1/auth/me", headers={"Origin": ORIGIN, **headers})
    assert response.status_code == 401
    assert_cors(response)


def test_register_cookie_restore_csrf_and_logout_have_cors(app):
    with TestClient(app, base_url="https://api.drivermemory.test", headers={"Origin": ORIGIN}) as client:
        preflight = client.options("/v1/auth/register", headers={
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-csrf-token",
        })
        assert preflight.status_code == 200
        assert_cors(preflight)
        registered = client.post("/v1/auth/register", json={
            "email": "cors-test@example.com", "name": "CORS Test",
            "password": "test-only-strong-password", "workspace_name": "CORS Workspace",
            "workspace_slug": "cors-workspace",
        })
        assert registered.status_code == 200
        assert_cors(registered)
        cookie = registered.headers["set-cookie"].lower()
        assert "httponly" in cookie and "secure" in cookie
        assert "dm_session" in client.cookies
        restored = client.get("/v1/auth/me")
        assert restored.status_code == 200
        assert restored.json()["user"]["email"] == "cors-test@example.com"
        assert_cors(restored)
        denied = client.post("/v1/tenant/invitations", json={"email": "invitee@example.com", "role": "viewer"})
        assert denied.status_code == 403
        assert denied.json()["detail"] == "CSRF token required"
        assert_cors(denied)
        allowed = client.post("/v1/tenant/invitations", headers={"X-CSRF-Token": registered.json()["csrf_token"]},
                              json={"email": "invitee@example.com", "role": "viewer"})
        assert allowed.status_code == 200
        assert_cors(allowed)
        logged_out = client.post("/v1/auth/logout", headers={"X-CSRF-Token": registered.json()["csrf_token"]})
        assert logged_out.status_code == 200
        assert_cors(logged_out)
        expired = client.get("/v1/auth/me")
        assert expired.status_code == 401
        assert_cors(expired)


def test_scope_denial_keeps_cors_and_does_not_gain_access(app, tmp_path):
    tenants = TenantStore(tmp_path / "control.sqlite3", key_pepper="cors-test-api-pepper")
    tenant = tenants.create_tenant(slug="cors-reader", name="CORS Reader")
    key = tenants.issue_api_key(tenant.tenant_id, name="reader", scopes=["profile:read"])
    with TestClient(app) as client:
        response = client.get("/v1/tenant/api-keys", headers={"Origin": ORIGIN, "Authorization": f"Bearer {key.token}"})
    assert response.status_code == 403
    assert_cors(response)


def test_untrusted_origin_is_not_granted_cors(app):
    with TestClient(app) as client:
        response = client.get("/v1/auth/me", headers={"Origin": "https://untrusted.example"})
        preflight = client.options("/v1/auth/login", headers={
            "Origin": "https://untrusted.example", "Access-Control-Request-Method": "POST",
        })
    assert response.status_code == 401
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in response.headers
    assert "access-control-allow-origin" not in preflight.headers


def test_unhandled_error_in_full_stack_is_readable_without_leaking_traceback(app):
    @app.get("/cors-test-unhandled")
    def broken():
        raise RuntimeError("private test exception")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/cors-test-unhandled", headers={"Origin": ORIGIN})
    assert response.status_code == 500
    assert_cors(response)
    assert "private test exception" not in response.text
