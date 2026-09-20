"""Transport tests use real ASGI responses, not a mocked browser fetch."""
from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from drivermemory.cors import CorsFastAPI, cors_origins

ORIGIN = "https://app.drivermemory.com"


class EarlyResponseMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if request.url.path == "/early/401":
            return JSONResponse({"detail": "Authentication required"}, status_code=401)
        if request.url.path == "/early/403":
            return JSONResponse({"detail": "CSRF token required"}, status_code=403)
        if request.url.path == "/early/500":
            raise RuntimeError("private exception detail")
        return await call_next(request)


def make_app(origins=None):
    app = CorsFastAPI(allowed_origins=[ORIGIN] if origins is None else origins)
    # Mirrors SaaS registration AFTER the core application has been constructed.
    app.add_middleware(EarlyResponseMiddleware)

    @app.get("/ok")
    def ok():
        return {"status": "ok"}

    @app.get("/route/403")
    def forbidden():
        raise HTTPException(403, "Forbidden")

    @app.get("/route/500")
    def broken():
        raise RuntimeError("private exception detail")

    return app


def assert_cors(response, origin=ORIGIN):
    assert response.headers.get_list("access-control-allow-origin") == [origin]
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "origin" in response.headers["vary"].lower()


@pytest.mark.parametrize("path,status", [
    ("/ok", 200), ("/early/401", 401), ("/early/403", 403),
    ("/early/500", 500), ("/route/403", 403), ("/route/500", 500),
    ("/missing", 404),
])
def test_cors_covers_success_auth_errors_and_server_errors(path, status):
    with TestClient(make_app(), raise_server_exceptions=False) as client:
        response = client.get(path, headers={"Origin": ORIGIN})
    assert response.status_code == status
    assert_cors(response)
    assert "private exception detail" not in response.text


def test_preflight_runs_before_authentication():
    with TestClient(make_app()) as client:
        response = client.options("/early/401", headers={
            "Origin": ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-csrf-token, authorization",
        })
    assert response.status_code == 200
    assert_cors(response)
    assert "x-csrf-token" in response.headers["access-control-allow-headers"].lower()


@pytest.mark.parametrize("origin", [
    "https://untrusted.example", "https://app.drivermemory.com.untrusted.example",
    "http://app.drivermemory.com", "https://app.drivermemory.com:8443", "null",
])
def test_unlisted_origins_cannot_read_credentialed_responses(origin):
    with TestClient(make_app()) as client:
        response = client.get("/early/401", headers={"Origin": origin})
        preflight = client.options("/early/401", headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
        })
    assert response.status_code == 401
    assert "access-control-allow-origin" not in response.headers
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers


def test_requests_without_origin_remain_unauthenticated():
    with TestClient(make_app()) as client:
        response = client.get("/early/401")
    assert response.status_code == 401
    assert "access-control-allow-origin" not in response.headers


def test_default_allowlist_includes_console(monkeypatch):
    monkeypatch.delenv("DRIVERMEMORY_CORS_ORIGINS", raising=False)
    assert ORIGIN in cors_origins()
    assert "*" not in cors_origins()


def test_explicit_allowlist_is_not_silently_expanded(monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CORS_ORIGINS", " https://staging.example/ , https://staging.example ")
    assert cors_origins() == ["https://staging.example"]
    with TestClient(make_app(cors_origins())) as client:
        assert "access-control-allow-origin" not in client.get("/ok", headers={"Origin": ORIGIN}).headers
    monkeypatch.setenv("DRIVERMEMORY_CORS_ORIGINS", "")
    assert cors_origins() == []


def test_wildcard_credentials_fail_closed(monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CORS_ORIGINS", "*")
    with pytest.raises(ValueError, match="explicit"):
        cors_origins()
    with pytest.raises(ValueError, match="explicit"):
        make_app(["*"])


def test_factory_interface_openapi_and_lifespan_remain_available():
    events = []

    @asynccontextmanager
    async def lifespan(app):
        events.append("start")
        app.state.ready = True
        yield
        events.append("stop")

    app = CorsFastAPI(allowed_origins=[ORIGIN], title="CORS test", lifespan=lifespan)
    assert isinstance(app, FastAPI)
    assert app.openapi()["info"]["title"] == "CORS test"
    with TestClient(app) as client:
        assert app.state.ready is True
        response = client.get("/openapi.json", headers={"Origin": ORIGIN})
        assert_cors(response)
    assert events == ["start", "stop"]
