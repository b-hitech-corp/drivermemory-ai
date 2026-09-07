from fastapi.testclient import TestClient


def _app(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(tmp_path / "control.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-api-pepper")
    monkeypatch.setenv("DRIVERMEMORY_SESSION_PEPPER", "test-session-pepper")
    monkeypatch.setenv("DRIVERMEMORY_ENABLE_DEMO", "true")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    monkeypatch.setenv("DRIVERMEMORY_COOKIE_SECURE", "false")
    from drivermemory.saas_api import create_saas_app
    return create_saas_app()


def test_register_session_and_csrf(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    registered = client.post("/v1/auth/register", json={
        "email": "owner@example.com", "name": "Owner User", "password": "very-strong-password",
        "workspace_name": "Acme Mobility", "workspace_slug": "acme-mobility",
    })
    assert registered.status_code == 200
    csrf = registered.json()["csrf_token"]
    assert "dm_session" in client.cookies

    me = client.get("/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["role"] == "owner"
    assert me.json()["tenant"]["slug"] == "acme-mobility"

    denied = client.post("/v1/tenant/invitations", json={"email": "member@example.com", "role": "viewer"})
    assert denied.status_code == 403
    allowed = client.post("/v1/tenant/invitations", headers={"X-CSRF-Token": csrf}, json={"email": "member@example.com", "role": "viewer"})
    assert allowed.status_code == 200
    assert allowed.json()["token"].startswith("dm_invite_")


def test_invite_accept_and_viewer_permissions(tmp_path, monkeypatch):
    owner = TestClient(_app(tmp_path, monkeypatch))
    registered = owner.post("/v1/auth/register", json={
        "email": "owner@example.com", "name": "Owner User", "password": "very-strong-password",
        "workspace_name": "Acme Mobility", "workspace_slug": "acme-mobility",
    })
    csrf = registered.json()["csrf_token"]
    invited = owner.post("/v1/tenant/invitations", headers={"X-CSRF-Token": csrf}, json={"email": "viewer@example.com", "role": "viewer"})
    assert invited.status_code == 200
    token = invited.json()["token"]

    viewer = TestClient(_app(tmp_path, monkeypatch))
    accepted = viewer.post("/v1/auth/invitations/accept", json={"token": token, "name": "Viewer User", "password": "another-strong-password"})
    assert accepted.status_code == 200
    assert accepted.json()["role"] == "viewer"
    viewer_csrf = accepted.json()["csrf_token"]

    assert viewer.get("/v1/tenant/summary").status_code == 200
    assert viewer.get("/v1/tenant/api-keys").status_code == 403
    assert viewer.post("/v1/drivers/x/telemetry", headers={"X-CSRF-Token": viewer_csrf}, json={"samples": [{"speed_mps": 1, "longitudinal_accel_mps2": 0, "lateral_accel_mps2": 0}]}).status_code == 403


def test_login_restores_session(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    client.post("/v1/auth/register", json={
        "email": "owner@example.com", "name": "Owner User", "password": "very-strong-password",
        "workspace_name": "Acme Mobility", "workspace_slug": "acme-mobility",
    })
    client.cookies.clear()
    login = client.post("/v1/auth/login", json={"email": "owner@example.com", "password": "very-strong-password", "workspace_slug": "acme-mobility"})
    assert login.status_code == 200
    assert login.json()["role"] == "owner"
    assert client.get("/v1/auth/me").status_code == 200
