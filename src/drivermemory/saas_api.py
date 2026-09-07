from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

from bhitech_core.audit import SQLiteAuditStore
from bhitech_core.consent import SQLiteConsentStore

from .api import create_app
from .scoring import build_profile
from .store import SQLiteTelemetryStore
from .tenant_ids import scoped_driver_id
from .tenancy import IssuedTenantApiKey, Tenant, TenantApiKey, TenantAuthenticationError, TenantPrincipal, TenantStore


class TenantApiKeyCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    scopes: list[str] = Field(default_factory=lambda: ["telemetry:write", "profile:read", "consent:read", "consent:write", "audit:read", "tenant:read"])


class TenantDriverSummary(BaseModel):
    driver_id: str
    total_samples: int
    human_samples: int
    ads_samples: int
    driver_assist_samples: int
    overall_confidence: float
    ready_for_personalization: bool
    last_seen_at: datetime | None = None


class TenantSummary(BaseModel):
    tenant_id: UUID
    tenant_slug: str
    plan: str
    status: str
    drivers: int
    telemetry_events: int
    human_samples: int
    ads_samples: int
    personalization_ready_profiles: int
    storage: str


def _required_scope(method: str, path: str) -> str | None:
    if path == "/v1/tenant" or path == "/v1/tenant/summary": return "tenant:read"
    if path == "/v1/tenant/drivers": return "profile:read"
    if path.startswith("/v1/tenant/api-keys"): return "tenant:admin"
    if path.startswith("/v1/demo/drivers/"): return "demo:write"
    if path.startswith("/v1/integrations/tesla/fleet-telemetry/"): return "telemetry:write"
    if not path.startswith("/v1/drivers/"): return None
    if path.endswith("/telemetry"): return "telemetry:write"
    if "/consents" in path: return "consent:read" if method == "GET" else "consent:write"
    if path.endswith("/audit"): return "audit:read"
    if path.endswith("/behavior") or path.endswith("/profile"): return "profile:read"
    return None


def _rewrite_driver_path(path: str, tenant_id: UUID) -> tuple[str, str | None, str | None]:
    for marker in ("/v1/drivers/", "/v1/demo/drivers/", "/v1/integrations/tesla/fleet-telemetry/"):
        if not path.startswith(marker): continue
        suffix = path[len(marker):]
        external_id, separator, rest = suffix.partition("/")
        internal_id = scoped_driver_id(tenant_id, external_id)
        return marker + internal_id + (separator + rest if separator else ""), external_id, internal_id
    return path, None, None


def _rewrite_value(value, internal_id: str, external_id: str):
    if isinstance(value, str): return value.replace(internal_id, external_id)
    if isinstance(value, list): return [_rewrite_value(item, internal_id, external_id) for item in value]
    if isinstance(value, dict): return {key: _rewrite_value(item, internal_id, external_id) for key, item in value.items()}
    return value


class TenantIsolationMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, tenant_store) -> None:
        super().__init__(app); self.tenant_store = tenant_store

    async def dispatch(self, request: Request, call_next):
        original_path = request.url.path
        if request.method == "OPTIONS" or not original_path.startswith("/v1/"):
            return await call_next(request)
        authorization = request.headers.get("authorization", "")
        if not authorization.lower().startswith("bearer "):
            return Response(content=json.dumps({"detail": "Bearer tenant API key required"}), status_code=401, media_type="application/json", headers={"WWW-Authenticate": "Bearer"})
        token = authorization.split(" ", 1)[1].strip()
        try: principal = self.tenant_store.authenticate(token)
        except TenantAuthenticationError as exc:
            return Response(content=json.dumps({"detail": str(exc)}), status_code=401, media_type="application/json", headers={"WWW-Authenticate": "Bearer"})
        scope = _required_scope(request.method, original_path)
        if scope and not principal.has_scope(scope):
            return Response(content=json.dumps({"detail": f"Missing API key scope: {scope}"}), status_code=403, media_type="application/json")
        assert principal.tenant_id is not None
        request.state.tenant_principal = principal
        rewritten_path, external_id, internal_id = _rewrite_driver_path(original_path, principal.tenant_id)
        request.scope["path"] = rewritten_path; request.scope["raw_path"] = rewritten_path.encode("utf-8")
        if original_path.startswith("/v1/integrations/tesla/fleet-telemetry/"):
            raw_body = await request.body()
            if raw_body:
                try:
                    payload = json.loads(raw_body)
                    for record in payload.get("records", []):
                        if "vehicle_id" in record: record["vehicle_id"] = f"tenant:{principal.tenant_id}:{record['vehicle_id']}"
                    rewritten_body = json.dumps(payload, separators=(",", ":")).encode(); consumed = False
                    async def receive():
                        nonlocal consumed
                        if consumed: return {"type": "http.request", "body": b"", "more_body": False}
                        consumed = True; return {"type": "http.request", "body": rewritten_body, "more_body": False}
                    request._receive = receive
                except (TypeError, ValueError, json.JSONDecodeError): pass
        response = await call_next(request); response.headers["X-DriverMemory-Tenant"] = principal.tenant_slug
        if not internal_id or not external_id or response.headers.get("content-type", "").split(";", 1)[0] != "application/json": return response
        body = b"".join([chunk async for chunk in response.body_iterator])
        try: body = json.dumps(_rewrite_value(json.loads(body), internal_id, external_id), separators=(",", ":")).encode()
        except (TypeError, ValueError, json.JSONDecodeError): pass
        headers = dict(response.headers); headers.pop("content-length", None)
        return Response(content=body, status_code=response.status_code, headers=headers, media_type=response.media_type, background=response.background)


def _build_stores():
    control_db = Path(os.getenv("DRIVERMEMORY_CONTROL_DB_PATH", "data/drivermemory-control.sqlite3"))
    pepper = os.getenv("DRIVERMEMORY_API_KEY_PEPPER")
    if not pepper: raise RuntimeError("DRIVERMEMORY_API_KEY_PEPPER is required for the SaaS API")
    database_url = os.getenv("DRIVERMEMORY_DATABASE_URL", "").strip()
    if database_url:
        from .postgres import PostgresAuditStore, PostgresConsentStore, PostgresTelemetryStore, PostgresTenantStore
        return PostgresTenantStore(database_url, key_pepper=pepper), PostgresTelemetryStore(database_url), PostgresConsentStore(database_url), PostgresAuditStore(database_url), "postgresql"
    return TenantStore(control_db, key_pepper=pepper), SQLiteTelemetryStore(), SQLiteConsentStore(control_db), SQLiteAuditStore(control_db), "sqlite"


def create_saas_app():
    tenants, telemetry, consents, audits, storage_name = _build_stores()
    app = create_app(telemetry_store=telemetry, consent_store=consents, audit_store=audits)
    app.title = "DriverMemory AI SaaS"; app.version = "0.7.0"
    app.add_middleware(TenantIsolationMiddleware, tenant_store=tenants)

    def _principal(request: Request) -> TenantPrincipal:
        principal = getattr(request.state, "tenant_principal", None)
        if principal is None: raise HTTPException(status_code=401, detail="Tenant authentication required")
        return principal

    def _tenant(request: Request):
        principal = _principal(request); assert principal.tenant_id is not None
        tenant = tenants.get_tenant(principal.tenant_id)
        if tenant is None: raise HTTPException(status_code=404, detail="Tenant not found")
        return principal, tenant

    def _driver_summaries(tenant_id: UUID, limit: int = 100) -> list[TenantDriverSummary]:
        summaries = []
        for external_id in telemetry.list_driver_ids(tenant_id, limit=limit):
            samples = telemetry.get(scoped_driver_id(tenant_id, external_id))
            if not samples: continue
            profile = build_profile(external_id, samples)
            summaries.append(TenantDriverSummary(driver_id=external_id,total_samples=len(samples),human_samples=sum(s.driving_mode=="human" for s in samples),ads_samples=sum(s.driving_mode=="ads" for s in samples),driver_assist_samples=sum(s.driving_mode=="driver_assist" for s in samples),overall_confidence=profile.behavioral_embedding.confidence if profile.behavioral_embedding else 0.0,ready_for_personalization=profile.ready_for_personalization,last_seen_at=max(s.timestamp for s in samples)))
        return summaries

    @app.get("/v1/tenant", response_model=Tenant)
    def get_tenant(request: Request) -> Tenant: return _tenant(request)[1]

    @app.get("/v1/tenant/summary", response_model=TenantSummary)
    def get_tenant_summary(request: Request) -> TenantSummary:
        principal, tenant = _tenant(request); assert principal.tenant_id is not None
        drivers = _driver_summaries(principal.tenant_id, limit=1000)
        return TenantSummary(tenant_id=tenant.tenant_id,tenant_slug=tenant.slug,plan=tenant.plan,status=tenant.status,drivers=len(drivers),telemetry_events=telemetry.tenant_event_count(principal.tenant_id),human_samples=sum(d.human_samples for d in drivers),ads_samples=sum(d.ads_samples for d in drivers),personalization_ready_profiles=sum(d.ready_for_personalization for d in drivers),storage=storage_name)

    @app.get("/v1/tenant/drivers", response_model=list[TenantDriverSummary])
    def list_tenant_drivers(request: Request, limit: int = 100):
        principal = _principal(request); assert principal.tenant_id is not None
        return _driver_summaries(principal.tenant_id, limit=max(1, min(limit, 500)))

    @app.get("/v1/tenant/api-keys", response_model=list[TenantApiKey])
    def list_api_keys(request: Request):
        principal = _principal(request); assert principal.tenant_id is not None
        return tenants.list_api_keys(principal.tenant_id)

    @app.post("/v1/tenant/api-keys", response_model=IssuedTenantApiKey)
    def issue_api_key(request: Request, body: TenantApiKeyCreateRequest):
        principal = _principal(request); assert principal.tenant_id is not None
        if "*" not in principal.scopes:
            escalated = [scope for scope in body.scopes if scope not in principal.scopes]
            if escalated: raise HTTPException(status_code=403, detail="Cannot grant scopes not held by the current key")
        return tenants.issue_api_key(principal.tenant_id, name=body.name, scopes=body.scopes)

    @app.delete("/v1/tenant/api-keys/{key_id}", response_model=TenantApiKey)
    def revoke_api_key(key_id: UUID, request: Request):
        principal = _principal(request); assert principal.tenant_id is not None
        revoked = tenants.revoke_api_key(principal.tenant_id, key_id)
        if revoked is None: raise HTTPException(status_code=404, detail="API key not found")
        return revoked
    return app


app = create_saas_app()
