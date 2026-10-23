"""Self-service mobile accounts backed by Firebase Authentication.

Flow:
    app signs in with Firebase  ->  POST /v1/mobile/session (Bearer <Firebase ID token>)
    server verifies the token, maps the Firebase uid to a pseudonymous driver ID
    in the public pilot tenant, records telemetry consent when the user grants it,
    and returns a short-lived driver-scoped `dm_driver_...` credential.

The existing driver routes (`/v1/drivers/{driver_id}/...`) are then used with that
credential, so tenant isolation, scopes and consent enforcement are unchanged.
The Firebase uid and email are never stored; only the keyed pseudonym is.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from bhitech_core.audit import AuditEvent
from bhitech_core.consent import ConsentGrant, ConsentPurpose

from .firebase_auth import FirebaseAuthError, FirebaseTokenVerifier
from .tenant_ids import scoped_driver_id

log = logging.getLogger("drivermemory.mobile_accounts")
MOBILE_PREFIX = "/v1/mobile/"
SESSION_TTL_MINUTES = 60
CONSENT_VERSION = "mobile-telemetry-2026-10"


class MobileSessionRequest(BaseModel):
    grant_telemetry_consent: bool = False
    consent_version: str = Field(default=CONSENT_VERSION, max_length=64)
    app_version: str | None = Field(default=None, max_length=32)
    platform: str | None = Field(default=None, pattern=r"^(ios|android|web)$")


def pseudonymous_driver_id(uid: str, pepper: str) -> str:
    digest = hmac.new(pepper.encode("utf-8"), f"firebase:{uid}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"m{digest[:40]}"


def verifier_from_env() -> FirebaseTokenVerifier | None:
    project_id = os.getenv("DRIVERMEMORY_FIREBASE_PROJECT_ID", "").strip()
    if not project_id:
        return None
    require_verified = os.getenv("DRIVERMEMORY_FIREBASE_REQUIRE_VERIFIED_EMAIL", "false").lower() in {"1", "true", "yes", "on"}
    return FirebaseTokenVerifier(project_id, require_verified_email=require_verified)


def register_mobile_routes(
    app: FastAPI,
    *,
    verifier: FirebaseTokenVerifier | None,
    tenants,
    telemetry,
    consents,
    audits,
    driver_credentials,
    trips=None,
    id_pepper: str,
    tenant_slug: str,
    raw_archive=None,
) -> None:
    def _identity(request: Request):
        if verifier is None:
            raise HTTPException(503, "Mobile sign-in is not configured on this server")
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            raise HTTPException(401, "Sign in required")
        try:
            return verifier.verify(header.split(" ", 1)[1].strip())
        except FirebaseAuthError as exc:
            raise HTTPException(401, str(exc)) from exc

    def _tenant():
        tenant = tenants.get_tenant_by_slug(tenant_slug)
        if tenant is None:
            try:
                tenant = tenants.create_tenant(slug=tenant_slug, name="DriverMemory Mobile Pilot", plan="pilot")
            except ValueError:  # created concurrently
                tenant = tenants.get_tenant_by_slug(tenant_slug)
        if tenant is None or tenant.status != "active":
            raise HTTPException(503, "Mobile pilot workspace is unavailable")
        return tenant

    def _audit(action: str, subject: str, outcome: str = "success", **metadata: Any) -> None:
        audits.append(AuditEvent(actor="mobile_app", action=action, subject_id=subject, resource="mobile_account", outcome=outcome, metadata=metadata))

    def _revoke_ingest_consents(subject: str) -> int:
        revoked = 0
        for grant in consents.list_for_subject(subject, active_only=True):
            if grant.purpose == ConsentPurpose.TELEMETRY_INGEST:
                consents.revoke(grant.grant_id)
                revoked += 1
        return revoked

    def _revoke_credentials(tenant_id, driver_id: str) -> int:
        revoked = 0
        for credential in driver_credentials.list_for_tenant(tenant_id):
            if credential.driver_id == driver_id and credential.revoked_at is None:
                driver_credentials.revoke(tenant_id, credential.credential_id)
                revoked += 1
        return revoked

    @app.post("/v1/mobile/session")
    def mobile_session(body: MobileSessionRequest, request: Request) -> dict[str, Any]:
        identity = _identity(request)
        tenant = _tenant()
        driver_id = pseudonymous_driver_id(identity.uid, id_pepper)
        subject = scoped_driver_id(tenant.tenant_id, driver_id)
        consent_active = consents.has_active(subject, ConsentPurpose.TELEMETRY_INGEST)
        if body.grant_telemetry_consent and not consent_active:
            grant = consents.grant(ConsentGrant(
                subject_id=subject,
                purpose=ConsentPurpose.TELEMETRY_INGEST,
                metadata={
                    "source": "mobile_app",
                    "consent_version": body.consent_version,
                    "platform": body.platform,
                    "app_version": body.app_version,
                    "sign_in_provider": identity.sign_in_provider,
                },
            ))
            _audit("consent.grant", subject, purpose="telemetry_ingest", grant_id=str(grant.grant_id))
            consent_active = True
        issued = driver_credentials.issue(tenant.tenant_id, driver_id=driver_id, name="mobile-app", ttl_minutes=SESSION_TTL_MINUTES)
        _audit("mobile.session", subject, platform=body.platform, app_version=body.app_version)
        return {
            "driver_id": driver_id,
            "token": issued.token,
            "expires_at": issued.expires_at.isoformat(),
            "scopes": issued.scopes,
            "consent_active": consent_active,
            "email_verified": identity.email_verified,
        }

    @app.delete("/v1/mobile/consent")
    def revoke_mobile_consent(request: Request) -> dict[str, Any]:
        identity = _identity(request)
        tenant = _tenant()
        driver_id = pseudonymous_driver_id(identity.uid, id_pepper)
        subject = scoped_driver_id(tenant.tenant_id, driver_id)
        revoked = _revoke_ingest_consents(subject)
        credentials = _revoke_credentials(tenant.tenant_id, driver_id)
        _audit("consent.revoke", subject, purpose="telemetry_ingest", revoked=revoked)
        return {"consent_active": False, "revoked_consents": revoked, "revoked_credentials": credentials}

    @app.delete("/v1/mobile/account")
    def delete_mobile_account(request: Request) -> dict[str, Any]:
        """Delete the caller's synced data. The app deletes the Firebase user afterwards."""
        identity = _identity(request)
        tenant = _tenant()
        driver_id = pseudonymous_driver_id(identity.uid, id_pepper)
        subject = scoped_driver_id(tenant.tenant_id, driver_id)
        revoked = _revoke_ingest_consents(subject)
        credentials = _revoke_credentials(tenant.tenant_id, driver_id)
        deleted_samples = telemetry.delete(subject)
        deleted_trips = trips.delete_driver(subject) if trips is not None else 0
        deleted_raw = raw_archive.delete_driver(subject) if raw_archive is not None else 0
        _audit(
            "account.delete",
            subject,
            deleted_samples=deleted_samples,
            deleted_trips=deleted_trips,
            deleted_raw_objects=deleted_raw,
        )
        return {
            "deleted": True,
            "deleted_samples": deleted_samples,
            "deleted_trips": deleted_trips,
            "deleted_raw_objects": deleted_raw,
            "revoked_consents": revoked,
            "revoked_credentials": credentials,
        }
