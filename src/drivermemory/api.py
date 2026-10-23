from __future__ import annotations

import os
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import UUID

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from bhitech_core.agents import AgentContext
from bhitech_core.audit import AuditEvent, AuditStore, SQLiteAuditStore
from bhitech_core.consent import ConsentGrant, ConsentPurpose, ConsentStore, SQLiteConsentStore

from .behavior import DriverBehaviorAgent
from .connectors.tesla import TeslaFleetTelemetryBatch, TeslaFleetTelemetryNormalizer
from .cors import CorsFastAPI, cors_origins as _cors_origins
from .demo import DemoScenario, generate_demo_samples
from .ingestion import ConsentRequiredError, DriverMemoryIngestionService
from .mobile_trip import normalize_phone_trip, validate_phone_trip
from .raw_archive import RawArchive
from .models import DriverBehaviorAnalysis, DriverBehaviorProfile, TelemetrySample
from .scoring import build_profile
from .store import SQLiteTelemetryStore, TelemetryStore
from .trip_history import SQLiteTripStore, TripStore, build_trip_summary
from .trust import build_driver_trust_pipeline


class TelemetryBatch(BaseModel):
    samples: list[TelemetrySample] = Field(min_length=1, max_length=10_000)


class ConsentGrantRequest(BaseModel):
    purpose: ConsentPurpose
    grantee: str = Field(default="drivermemory", min_length=1)
    expires_at: datetime | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DemoSeedRequest(BaseModel):
    scenario: DemoScenario = "balanced"
    human_samples: int = Field(default=600, ge=30, le=5_000)
    ads_samples: int = Field(default=60, ge=0, le=1_000)
    reset_existing: bool = True
    grant_ingest_consent: bool = True


def _env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def create_app(
    telemetry_store: TelemetryStore | None = None,
    tesla_normalizer: TeslaFleetTelemetryNormalizer | None = None,
    consent_store: ConsentStore | None = None,
    audit_store: AuditStore | None = None,
    require_ingest_consent: bool | None = None,
    behavior_agent: DriverBehaviorAgent | None = None,
    raw_archive: "RawArchive | None" = None,
    trip_store: TripStore | None = None,
    storage_name: str = "sqlite",
) -> FastAPI:
    app = CorsFastAPI(
        allowed_origins=_cors_origins(),
        title="DriverMemory AI",
        version="0.5.0",
        description="Portable driver behavioral identity and mobility risk data layer",
    )
    store = telemetry_store or SQLiteTelemetryStore()
    normalizer = tesla_normalizer or TeslaFleetTelemetryNormalizer()
    behavior = behavior_agent or DriverBehaviorAgent()
    trips = trip_store or SQLiteTripStore(getattr(store, "path", None))

    control_db = Path(os.getenv("DRIVERMEMORY_CONTROL_DB_PATH", "data/drivermemory-control.sqlite3"))
    consents = consent_store or SQLiteConsentStore(control_db)
    audits = audit_store or SQLiteAuditStore(control_db)
    consent_enforced = (
        _env_bool("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", False)
        if require_ingest_consent is None
        else require_ingest_consent
    )
    ingestion = DriverMemoryIngestionService(
        telemetry_store=store,
        trust_pipeline=build_driver_trust_pipeline(),
        consent_store=consents,
        audit_store=audits,
        require_ingest_consent=consent_enforced,
    )

    @app.get("/")
    def root() -> dict[str, str]:
        return {
            "service": "DriverMemory AI API",
            "status": "ok",
            "docs": "/docs",
            "health": "/health",
        }

    @app.get("/health")
    def health() -> dict[str, str | bool]:
        return {
            "status": "ok",
            "storage": storage_name,
            "platform_core": "bhitech_core",
            "behavior_agent": behavior.analysis_version,
            "embedding_version": behavior.embedding_version,
            "consent_enforced": consent_enforced,
            "demo_enabled": _env_bool("DRIVERMEMORY_ENABLE_DEMO", False),
        }

    @app.post("/v1/drivers/{driver_id}/consents", response_model=ConsentGrant)
    def grant_consent(driver_id: str, request: ConsentGrantRequest) -> ConsentGrant:
        grant = consents.grant(
            ConsentGrant(
                subject_id=driver_id,
                purpose=request.purpose,
                grantee=request.grantee,
                expires_at=request.expires_at,
                metadata=request.metadata,
            )
        )
        audits.append(
            AuditEvent(
                actor="api",
                action="consent.grant",
                subject_id=driver_id,
                resource=str(grant.grant_id),
                outcome="success",
                metadata={"purpose": grant.purpose.value, "grantee": grant.grantee},
            )
        )
        return grant

    @app.get("/v1/drivers/{driver_id}/consents", response_model=list[ConsentGrant])
    def list_consents(driver_id: str, active_only: bool = False) -> list[ConsentGrant]:
        return consents.list_for_subject(driver_id, active_only=active_only)

    @app.delete("/v1/drivers/{driver_id}/consents/{grant_id}", response_model=ConsentGrant)
    def revoke_consent(driver_id: str, grant_id: UUID) -> ConsentGrant:
        current = consents.get(grant_id)
        if current is None or current.subject_id != driver_id:
            raise HTTPException(status_code=404, detail="Consent grant not found")
        revoked = consents.revoke(grant_id)
        assert revoked is not None
        audits.append(
            AuditEvent(
                actor="api",
                action="consent.revoke",
                subject_id=driver_id,
                resource=str(grant_id),
                outcome="success",
                metadata={"purpose": revoked.purpose.value, "grantee": revoked.grantee},
            )
        )
        return revoked

    @app.post("/v1/drivers/{driver_id}/telemetry")
    def ingest_telemetry(driver_id: str, batch: TelemetryBatch) -> dict[str, int | str | dict]:
        try:
            result = ingestion.ingest(
                driver_id,
                batch.samples,
                actor="api",
                resource="normalized_telemetry",
            )
        except ConsentRequiredError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        return {
            "driver_id": driver_id,
            "accepted": result.accepted,
            "quarantined": result.quarantined,
            "total_samples": result.total_samples,
            "issue_counts": result.issue_counts,
        }

    @app.post("/v1/drivers/{driver_id}/phone-trip/telemetry")
    def ingest_phone_trip(driver_id: str, trip: dict[str, Any]) -> dict[str, Any]:
        try:
            validate_phone_trip(trip)
            samples = normalize_phone_trip(trip)
        except (TypeError, ValueError, KeyError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            if samples:
                result = ingestion.ingest(
                    driver_id,
                    samples,
                    actor="phone_pilot",
                    resource="phone_trip_normalized_telemetry",
                )
            else:
                # Preserve short and low-quality trips in history while still
                # enforcing server-side telemetry consent.
                if consent_enforced and not consents.has_active(driver_id, ConsentPurpose.TELEMETRY_INGEST):
                    raise ConsentRequiredError("Active telemetry_ingest consent is required")
                result = None
        except ConsentRequiredError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        archive_key = raw_archive.put_phone_trip(driver_id, trip) if raw_archive is not None else None
        summary = build_trip_summary(driver_id, trip, samples, raw_archive_key=archive_key)
        trips.upsert(driver_id, summary)
        return {
            "driver_id": driver_id,
            "trip_id": trip["trip_id"],
            "normalized_samples": len(samples),
            "accepted_samples": result.accepted if result else 0,
            "quarantined_samples": result.quarantined if result else 0,
            "total_samples": result.total_samples if result else 0,
            "issue_counts": result.issue_counts if result else {},
            "retry_safe": True,
            "raw_phone_axes_persisted": archive_key is not None,
            "trip": summary,
        }

    @app.get("/v1/drivers/{driver_id}/trips")
    def list_trips(driver_id: str, limit: int = 50, offset: int = 0) -> dict[str, Any]:
        bounded = max(1, min(limit, 100))
        start = max(0, offset)
        items = trips.list(driver_id, limit=bounded, offset=start)
        total = trips.count(driver_id)
        next_offset = start + len(items) if start + len(items) < total else None
        return {"driver_id": driver_id, "items": items, "count": len(items), "total": total, "next_offset": next_offset}

    @app.get("/v1/drivers/{driver_id}/trips/{trip_id}")
    def get_trip(driver_id: str, trip_id: UUID) -> dict[str, Any]:
        item = trips.get(driver_id, str(trip_id))
        if item is None:
            raise HTTPException(status_code=404, detail="Trip not found")
        return item

    @app.post("/v1/integrations/tesla/fleet-telemetry/{driver_id}")
    def ingest_tesla_fleet_telemetry(
        driver_id: str, batch: TeslaFleetTelemetryBatch
    ) -> dict[str, int | str | dict]:
        samples = normalizer.normalize_batch(batch.records)
        try:
            result = ingestion.ingest(
                driver_id,
                samples,
                actor="tesla_fleet_telemetry",
                resource="tesla_fleet_telemetry",
            )
        except ConsentRequiredError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        return {
            "driver_id": driver_id,
            "accepted_records": len(batch.records),
            "emitted_samples": len(samples),
            "accepted_samples": result.accepted,
            "quarantined_samples": result.quarantined,
            "total_samples": result.total_samples,
            "issue_counts": result.issue_counts,
        }

    @app.get("/v1/drivers/{driver_id}/audit", response_model=list[AuditEvent])
    def list_audit_events(driver_id: str, limit: int = 100) -> list[AuditEvent]:
        return audits.list_for_subject(driver_id, limit=limit)

    @app.post("/v1/demo/drivers/{driver_id}/seed")
    def seed_demo_driver(driver_id: str, request: DemoSeedRequest) -> dict[str, Any]:
        if not _env_bool("DRIVERMEMORY_ENABLE_DEMO", False):
            raise HTTPException(status_code=404, detail="Demo endpoints are disabled")

        deleted = store.delete(driver_id) if request.reset_existing else 0

        consent_created = False
        if request.grant_ingest_consent and not consents.has_active(
            driver_id, ConsentPurpose.TELEMETRY_INGEST
        ):
            consents.grant(
                ConsentGrant(
                    subject_id=driver_id,
                    purpose=ConsentPurpose.TELEMETRY_INGEST,
                    grantee="drivermemory",
                    metadata={"synthetic_demo": True},
                )
            )
            consent_created = True

        samples = generate_demo_samples(
            driver_id=driver_id,
            scenario=request.scenario,
            human_samples=request.human_samples,
            ads_samples=request.ads_samples,
        )
        try:
            result = ingestion.ingest(
                driver_id,
                samples,
                actor="demo_seed",
                resource="synthetic_demo_telemetry",
            )
        except ConsentRequiredError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

        return {
            "driver_id": driver_id,
            "scenario": request.scenario,
            "deleted_existing_samples": deleted,
            "generated_human_samples": request.human_samples,
            "generated_ads_samples": request.ads_samples,
            "accepted": result.accepted,
            "quarantined": result.quarantined,
            "total_samples": result.total_samples,
            "consent_created": consent_created,
            "behavior_url": f"/v1/drivers/{driver_id}/behavior",
            "profile_url": f"/v1/drivers/{driver_id}/profile",
            "audit_url": f"/v1/drivers/{driver_id}/audit",
        }

    @app.delete("/v1/demo/drivers/{driver_id}")
    def reset_demo_driver(driver_id: str) -> dict[str, int | str]:
        if not _env_bool("DRIVERMEMORY_ENABLE_DEMO", False):
            raise HTTPException(status_code=404, detail="Demo endpoints are disabled")
        deleted = store.delete(driver_id)
        audits.append(
            AuditEvent(
                actor="demo_seed",
                action="demo.reset",
                subject_id=driver_id,
                resource="synthetic_demo_telemetry",
                outcome="success",
                metadata={"deleted_samples": deleted},
            )
        )
        return {"driver_id": driver_id, "deleted_samples": deleted}

    def _load_samples(driver_id: str) -> list[TelemetrySample]:
        samples = store.get(driver_id)
        if not samples:
            raise HTTPException(status_code=404, detail="No telemetry for this driver")
        return samples

    @app.get("/v1/drivers/{driver_id}/behavior", response_model=DriverBehaviorAnalysis)
    def get_behavior(driver_id: str) -> DriverBehaviorAnalysis:
        samples = _load_samples(driver_id)
        result = behavior.run(
            AgentContext(subject_id=driver_id, metadata={"resource": "approved_telemetry"}),
            {"samples": samples},
        )
        analysis = DriverBehaviorAnalysis.model_validate(result.output)
        audits.append(
            AuditEvent(
                actor="driver_behavior_agent",
                action="behavior.analyze",
                subject_id=driver_id,
                resource="driver_behavior_analysis",
                outcome="success",
                metadata={
                    "stored_samples": len(samples),
                    "eligible_human_samples": analysis.coverage.eligible_human_samples,
                    "confidence": analysis.overall_confidence,
                    "embedding_version": analysis.embedding.embedding_version,
                },
            )
        )
        return analysis

    @app.get("/v1/drivers/{driver_id}/profile", response_model=DriverBehaviorProfile)
    def get_profile(driver_id: str) -> DriverBehaviorProfile:
        samples = _load_samples(driver_id)
        profile = build_profile(driver_id, samples, behavior)
        audits.append(
            AuditEvent(
                actor="api",
                action="profile.read",
                subject_id=driver_id,
                resource="driver_behavior_profile",
                outcome="success",
                metadata={
                    "samples": len(samples),
                    "eligible_human_samples": profile.coverage.eligible_human_samples
                    if profile.coverage
                    else 0,
                    "embedding_version": profile.behavioral_embedding.embedding_version
                    if profile.behavioral_embedding
                    else None,
                },
            )
        )
        return profile

    return app


app = create_app()
