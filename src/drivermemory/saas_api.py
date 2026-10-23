from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException, Request, Response as FastAPIResponse
from pydantic import BaseModel, EmailStr, Field
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

from bhitech_core.audit import SQLiteAuditStore
from bhitech_core.consent import SQLiteConsentStore

from .api import create_app
from .auth import AuthStore, AuthenticationError, IssuedInvitation, PostgresAuthStore, SessionPrincipal, UserRole
from .mobile_accounts import MOBILE_PREFIX, register_mobile_routes, verifier_from_env
from .raw_archive import raw_archive_from_env
from .settings import database_url as _database_url
from .driver_credentials import (
    DriverCredential,
    DriverCredentialAuthenticationError,
    DriverCredentialPrincipal,
    DriverCredentialStore,
    IssuedDriverCredential,
)
from .scoring import build_profile
from .store import SQLiteTelemetryStore
from .trip_history import PostgresTripStore, SQLiteTripStore
from .tenant_ids import scoped_driver_id
from .tenancy import IssuedTenantApiKey, Tenant, TenantApiKey, TenantAuthenticationError, TenantPrincipal, TenantStore

SESSION_COOKIE = "dm_session"
PUBLIC_AUTH_PATHS = {"/v1/auth/register", "/v1/auth/login", "/v1/auth/invitations/accept"}


class TenantApiKeyCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    scopes: list[str] = Field(default_factory=lambda: ["telemetry:write", "profile:read", "consent:read", "consent:write", "audit:read", "tenant:read"])


class DriverCredentialCreateRequest(BaseModel):
    driver_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
    name: str = Field(default="mobile-device", min_length=1, max_length=80)
    scopes: list[str] = Field(default_factory=lambda: ["telemetry:write", "profile:read", "consent:read"])
    ttl_minutes: int = Field(default=15, ge=5, le=24 * 60)


class RegisterRequest(BaseModel):
    email: EmailStr
    name: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=10, max_length=200)
    workspace_name: str = Field(min_length=2, max_length=120)
    workspace_slug: str = Field(min_length=2, max_length=63, pattern=r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")


class LoginRequest(BaseModel):
    email: EmailStr
    password: str
    workspace_slug: str | None = None


class AcceptInvitationRequest(BaseModel):
    token: str
    name: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=10, max_length=200)


class InvitationCreateRequest(BaseModel):
    email: EmailStr
    role: UserRole = "viewer"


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
    if path in {"/v1/auth/me", "/v1/auth/logout"}:
        return None
    if path in {"/v1/tenant", "/v1/tenant/summary"}:
        return "tenant:read"
    if path == "/v1/tenant/drivers":
        return "profile:read"
    if path.startswith("/v1/tenant/api-keys") or path.startswith("/v1/tenant/driver-credentials"):
        return "tenant:admin"
    if path.startswith("/v1/tenant/members") or path.startswith("/v1/tenant/invitations"):
        return "members:read" if method == "GET" else "members:write"
    if path.startswith("/v1/demo/drivers/"):
        return "demo:write"
    if path.startswith("/v1/integrations/tesla/fleet-telemetry/"):
        return "telemetry:write"
    if not path.startswith("/v1/drivers/"):
        return None
    if path.endswith("/telemetry"):
        return "telemetry:write"
    if "/trips" in path:
        return "profile:read" if method == "GET" else "telemetry:write"
    if "/consents" in path:
        return "consent:read" if method == "GET" else "consent:write"
    if path.endswith("/audit"):
        return "audit:read"
    if path.endswith("/behavior") or path.endswith("/profile"):
        return "profile:read"
    return None


def _rewrite_driver_path(path: str, tenant_id: UUID) -> tuple[str, str | None, str | None]:
    for marker in ("/v1/drivers/", "/v1/demo/drivers/", "/v1/integrations/tesla/fleet-telemetry/"):
        if path.startswith(marker):
            suffix = path[len(marker):]
            external_id, separator, rest = suffix.partition("/")
            internal_id = scoped_driver_id(tenant_id, external_id)
            return marker + internal_id + (separator + rest if separator else ""), external_id, internal_id
    return path, None, None


def _rewrite_value(value, internal_id: str, external_id: str):
    if isinstance(value, str):
        return value.replace(internal_id, external_id)
    if isinstance(value, list):
        return [_rewrite_value(item, internal_id, external_id) for item in value]
    if isinstance(value, dict):
        return {key: _rewrite_value(item, internal_id, external_id) for key, item in value.items()}
    return value


class TenantIsolationMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, tenant_store, auth_store, driver_credential_store) -> None:
        super().__init__(app)
        self.tenant_store = tenant_store
        self.auth_store = auth_store
        self.driver_credential_store = driver_credential_store

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if request.method == "OPTIONS" or not path.startswith("/v1/") or path in PUBLIC_AUTH_PATHS or path.startswith(MOBILE_PREFIX):
            return await call_next(request)

        principal: TenantPrincipal | SessionPrincipal | DriverCredentialPrincipal
        authorization = request.headers.get("authorization", "")
        if authorization.lower().startswith("bearer "):
            bearer = authorization.split(" ", 1)[1].strip()
            if bearer.startswith("dm_driver_"):
                try:
                    principal = self.driver_credential_store.authenticate(bearer)
                except DriverCredentialAuthenticationError as exc:
                    return Response(json.dumps({"detail": str(exc)}), status_code=401, media_type="application/json")
            else:
                try:
                    principal = self.tenant_store.authenticate(bearer)
                except TenantAuthenticationError as exc:
                    return Response(json.dumps({"detail": str(exc)}), status_code=401, media_type="application/json")
        else:
            token = request.cookies.get(SESSION_COOKIE)
            if not token:
                return Response(json.dumps({"detail": "Authentication required"}), status_code=401, media_type="application/json")
            try:
                principal = self.auth_store.authenticate_session(token, self.tenant_store.get_tenant)
            except AuthenticationError as exc:
                return Response(json.dumps({"detail": str(exc)}), status_code=401, media_type="application/json")
            if request.method in {"POST", "PUT", "PATCH", "DELETE"} and path != "/v1/auth/logout":
                if request.headers.get("x-csrf-token") != principal.csrf_token:
                    return Response(json.dumps({"detail": "CSRF token required"}), status_code=403, media_type="application/json")

        scope = _required_scope(request.method, path)
        if scope and not principal.has_scope(scope):
            return Response(json.dumps({"detail": f"Missing scope: {scope}"}), status_code=403, media_type="application/json")

        assert principal.tenant_id is not None
        rewritten_path, external_id, internal_id = _rewrite_driver_path(path, principal.tenant_id)
        if isinstance(principal, DriverCredentialPrincipal):
            if not path.startswith("/v1/drivers/") or external_id != principal.driver_id:
                return Response(
                    json.dumps({"detail": "Driver credential is restricted to its bound driver"}),
                    status_code=403,
                    media_type="application/json",
                )

        request.state.tenant_principal = principal
        request.scope["path"] = rewritten_path
        request.scope["raw_path"] = rewritten_path.encode()

        if path.startswith("/v1/integrations/tesla/fleet-telemetry/"):
            raw_body = await request.body()
            if raw_body:
                try:
                    payload = json.loads(raw_body)
                    for record in payload.get("records", []):
                        if "vehicle_id" in record:
                            record["vehicle_id"] = f"tenant:{principal.tenant_id}:{record['vehicle_id']}"
                    rewritten_body = json.dumps(payload, separators=(",", ":")).encode()
                    consumed = False

                    async def receive():
                        nonlocal consumed
                        if consumed:
                            return {"type": "http.request", "body": b"", "more_body": False}
                        consumed = True
                        return {"type": "http.request", "body": rewritten_body, "more_body": False}

                    request._receive = receive
                except (TypeError, ValueError, json.JSONDecodeError):
                    pass

        response = await call_next(request)
        response.headers["X-DriverMemory-Tenant"] = principal.tenant_slug
        if not internal_id or not external_id or response.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            return response
        body = b"".join([chunk async for chunk in response.body_iterator])
        try:
            body = json.dumps(_rewrite_value(json.loads(body), internal_id, external_id), separators=(",", ":")).encode()
        except Exception:
            pass
        headers = dict(response.headers)
        headers.pop("content-length", None)
        return Response(content=body, status_code=response.status_code, headers=headers, media_type=response.media_type, background=response.background)


def _build_stores():
    control_db = Path(os.getenv("DRIVERMEMORY_CONTROL_DB_PATH", "data/drivermemory-control.sqlite3"))
    pepper = os.getenv("DRIVERMEMORY_API_KEY_PEPPER")
    if not pepper:
        raise RuntimeError("DRIVERMEMORY_API_KEY_PEPPER is required for the SaaS API")
    session_pepper = os.getenv("DRIVERMEMORY_SESSION_PEPPER") or pepper
    database_url = _database_url()
    if database_url:
        from .postgres import PostgresAuditStore, PostgresConsentStore, PostgresTelemetryStore, PostgresTenantStore
        tenants = PostgresTenantStore(database_url, key_pepper=pepper)
        return (
            tenants,
            PostgresTelemetryStore(database_url),
            PostgresTripStore(database_url),
            PostgresConsentStore(database_url),
            PostgresAuditStore(database_url),
            PostgresAuthStore(database_url, session_pepper=session_pepper),
            DriverCredentialStore(control_db, key_pepper=pepper, database_url=database_url),
            "postgresql",
        )
    tenants = TenantStore(control_db, key_pepper=pepper)
    telemetry = SQLiteTelemetryStore()
    return (
        tenants,
        telemetry,
        SQLiteTripStore(telemetry.path),
        SQLiteConsentStore(control_db),
        SQLiteAuditStore(control_db),
        AuthStore(control_db, session_pepper=session_pepper),
        DriverCredentialStore(control_db, key_pepper=pepper),
        "sqlite",
    )


def _cookie_settings() -> tuple[bool, str]:
    secure = os.getenv("DRIVERMEMORY_COOKIE_SECURE", "false").lower() in {"1", "true", "yes", "on"}
    same_site = os.getenv("DRIVERMEMORY_COOKIE_SAMESITE", "lax").strip().lower()
    if same_site not in {"lax", "strict", "none"}:
        raise RuntimeError("DRIVERMEMORY_COOKIE_SAMESITE must be lax, strict, or none")
    if same_site == "none" and not secure:
        raise RuntimeError("DRIVERMEMORY_COOKIE_SAMESITE=none requires DRIVERMEMORY_COOKIE_SECURE=true")
    return secure, same_site


def _set_session_cookie(response: FastAPIResponse, token: str) -> None:
    secure, same_site = _cookie_settings()
    response.set_cookie(SESSION_COOKIE, token, httponly=True, secure=secure, samesite=same_site, max_age=7 * 24 * 3600, path="/")


def create_saas_app():
    tenants, telemetry, trips, consents, audits, auth, driver_credentials, storage_name = _build_stores()
    raw_archive = raw_archive_from_env()
    app = create_app(
        telemetry_store=telemetry,
        consent_store=consents,
        audit_store=audits,
        raw_archive=raw_archive,
        trip_store=trips,
        storage_name=storage_name,
    )
    app.title = "DriverMemory AI SaaS"
    app.version = "0.9.0"
    app.add_middleware(
        TenantIsolationMiddleware,
        tenant_store=tenants,
        auth_store=auth,
        driver_credential_store=driver_credentials,
    )

    def _principal(request: Request):
        principal = getattr(request.state, "tenant_principal", None)
        if principal is None:
            raise HTTPException(status_code=401, detail="Authentication required")
        return principal

    def _tenant(request: Request):
        principal = _principal(request)
        tenant = tenants.get_tenant(principal.tenant_id)
        if tenant is None:
            raise HTTPException(status_code=404, detail="Tenant not found")
        return principal, tenant

    def _driver_summaries(tenant_id: UUID, limit: int = 100):
        summaries = []
        for external_id in telemetry.list_driver_ids(tenant_id, limit=limit):
            samples = telemetry.get(scoped_driver_id(tenant_id, external_id))
            if not samples:
                continue
            profile = build_profile(external_id, samples)
            summaries.append(TenantDriverSummary(
                driver_id=external_id,
                total_samples=len(samples),
                human_samples=sum(s.driving_mode == "human" for s in samples),
                ads_samples=sum(s.driving_mode == "ads" for s in samples),
                driver_assist_samples=sum(s.driving_mode == "driver_assist" for s in samples),
                overall_confidence=profile.behavioral_embedding.confidence if profile.behavioral_embedding else 0.0,
                ready_for_personalization=profile.ready_for_personalization,
                last_seen_at=max(s.timestamp for s in samples),
            ))
        return summaries

    @app.post("/v1/auth/register")
    def register(body: RegisterRequest, response: FastAPIResponse):
        if auth.get_user_by_email(str(body.email)):
            raise HTTPException(409, "Account already exists")
        tenant = tenants.create_tenant(slug=body.workspace_slug, name=body.workspace_name, plan="pilot")
        try:
            user = auth.create_user(email=str(body.email), name=body.name, password=body.password)
            auth.add_membership(tenant.tenant_id, user.user_id, "owner")
            token, principal = auth.create_session(user_id=user.user_id, tenant_id=tenant.tenant_id)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        _set_session_cookie(response, token)
        return {"user": user, "tenant": tenant, "role": "owner", "csrf_token": principal.csrf_token}

    @app.post("/v1/auth/login")
    def login(body: LoginRequest, response: FastAPIResponse):
        try:
            user = auth.verify_password(str(body.email), body.password)
        except AuthenticationError as exc:
            raise HTTPException(401, str(exc)) from exc
        memberships = auth.list_memberships_for_user(user.user_id)
        if body.workspace_slug:
            tenant = tenants.get_tenant_by_slug(body.workspace_slug)
            if tenant is None or not any(m.tenant_id == tenant.tenant_id for m in memberships):
                raise HTTPException(403, "No access to that workspace")
        elif len(memberships) == 1:
            tenant = tenants.get_tenant(memberships[0].tenant_id)
        else:
            choices = [tenants.get_tenant(m.tenant_id).slug for m in memberships if tenants.get_tenant(m.tenant_id)]
            raise HTTPException(409, detail={"message": "Choose a workspace", "workspaces": choices})
        token, principal = auth.create_session(user_id=user.user_id, tenant_id=tenant.tenant_id)
        _set_session_cookie(response, token)
        return {"user": user, "tenant": tenant, "role": principal.role, "csrf_token": principal.csrf_token}

    @app.post("/v1/auth/invitations/accept")
    def accept_invite(body: AcceptInvitationRequest, response: FastAPIResponse):
        try:
            user, membership, tenant_id = auth.accept_invitation(token=body.token, name=body.name, password=body.password)
        except (AuthenticationError, ValueError) as exc:
            raise HTTPException(400, str(exc)) from exc
        tenant = tenants.get_tenant(tenant_id)
        token, principal = auth.create_session(user_id=user.user_id, tenant_id=tenant_id)
        _set_session_cookie(response, token)
        return {"user": user, "tenant": tenant, "role": membership.role, "csrf_token": principal.csrf_token}

    @app.get("/v1/auth/me")
    def me(request: Request):
        principal = _principal(request)
        _, tenant = _tenant(request)
        if not isinstance(principal, SessionPrincipal):
            return {"auth_type": "api_key", "tenant": tenant, "scopes": principal.scopes}
        return {"auth_type": "session", "user": {"user_id": principal.user_id, "email": principal.email, "name": principal.name}, "tenant": tenant, "role": principal.role, "scopes": principal.scopes, "csrf_token": principal.csrf_token}

    @app.post("/v1/auth/logout")
    def logout(request: Request, response: FastAPIResponse):
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            auth.revoke_session(token)
        response.delete_cookie(SESSION_COOKIE, path="/")
        return {"status": "ok"}

    @app.get("/v1/tenant", response_model=Tenant)
    def get_tenant(request: Request):
        return _tenant(request)[1]

    @app.get("/v1/tenant/summary", response_model=TenantSummary)
    def get_tenant_summary(request: Request):
        principal, tenant = _tenant(request)
        drivers = _driver_summaries(principal.tenant_id, 1000)
        return TenantSummary(tenant_id=tenant.tenant_id, tenant_slug=tenant.slug, plan=tenant.plan, status=tenant.status, drivers=len(drivers), telemetry_events=telemetry.tenant_event_count(principal.tenant_id), human_samples=sum(d.human_samples for d in drivers), ads_samples=sum(d.ads_samples for d in drivers), personalization_ready_profiles=sum(d.ready_for_personalization for d in drivers), storage=storage_name)

    @app.get("/v1/tenant/drivers", response_model=list[TenantDriverSummary])
    def list_tenant_drivers(request: Request, limit: int = 100):
        return _driver_summaries(_principal(request).tenant_id, max(1, min(limit, 500)))

    @app.get("/v1/tenant/members")
    def list_members(request: Request):
        return auth.list_members(_principal(request).tenant_id)

    @app.get("/v1/tenant/invitations")
    def list_invitations(request: Request):
        return auth.list_invitations(_principal(request).tenant_id)

    @app.post("/v1/tenant/invitations", response_model=IssuedInvitation)
    def invite_member(request: Request, body: InvitationCreateRequest):
        principal = _principal(request)
        if not isinstance(principal, SessionPrincipal):
            raise HTTPException(403, "User session required to invite members")
        if body.role == "owner":
            raise HTTPException(400, "Owner role cannot be granted by invitation")
        return auth.issue_invitation(tenant_id=principal.tenant_id, email=str(body.email), role=body.role, created_by=principal.user_id)

    @app.get("/v1/tenant/api-keys", response_model=list[TenantApiKey])
    def list_api_keys(request: Request):
        return tenants.list_api_keys(_principal(request).tenant_id)

    @app.post("/v1/tenant/api-keys", response_model=IssuedTenantApiKey)
    def issue_api_key(request: Request, body: TenantApiKeyCreateRequest):
        principal = _principal(request)
        if "*" not in principal.scopes:
            escalated = [scope for scope in body.scopes if scope not in principal.scopes]
            if escalated:
                raise HTTPException(403, "Cannot grant scopes not held by current principal")
        return tenants.issue_api_key(principal.tenant_id, name=body.name, scopes=body.scopes)

    @app.delete("/v1/tenant/api-keys/{key_id}", response_model=TenantApiKey)
    def revoke_api_key(key_id: UUID, request: Request):
        revoked = tenants.revoke_api_key(_principal(request).tenant_id, key_id)
        if revoked is None:
            raise HTTPException(404, "API key not found")
        return revoked

    @app.get("/v1/tenant/driver-credentials", response_model=list[DriverCredential])
    def list_driver_credentials(request: Request):
        return driver_credentials.list_for_tenant(_principal(request).tenant_id)

    @app.post("/v1/tenant/driver-credentials", response_model=IssuedDriverCredential)
    def issue_driver_credential(request: Request, body: DriverCredentialCreateRequest):
        principal = _principal(request)
        if "*" not in principal.scopes:
            escalated = [scope for scope in body.scopes if scope not in principal.scopes]
            if escalated:
                raise HTTPException(403, "Cannot grant scopes not held by current principal")
        try:
            return driver_credentials.issue(
                principal.tenant_id,
                driver_id=body.driver_id,
                name=body.name,
                scopes=body.scopes,
                ttl_minutes=body.ttl_minutes,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.delete("/v1/tenant/driver-credentials/{credential_id}", response_model=DriverCredential)
    def revoke_driver_credential(credential_id: UUID, request: Request):
        revoked = driver_credentials.revoke(_principal(request).tenant_id, credential_id)
        if revoked is None:
            raise HTTPException(404, "Driver credential not found")
        return revoked

    register_mobile_routes(
        app,
        verifier=verifier_from_env(),
        tenants=tenants,
        telemetry=telemetry,
        trips=trips,
        consents=consents,
        audits=audits,
        driver_credentials=driver_credentials,
        id_pepper=os.getenv("DRIVERMEMORY_DRIVER_ID_PEPPER") or os.environ["DRIVERMEMORY_API_KEY_PEPPER"],
        tenant_slug=os.getenv("DRIVERMEMORY_MOBILE_TENANT_SLUG", "mobile-pilot"),
        raw_archive=raw_archive,
    )

    return app


app = create_saas_app()
