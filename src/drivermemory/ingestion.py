from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field

from bhitech_core.audit import AuditEvent, AuditStore
from bhitech_core.consent import ConsentPurpose, ConsentStore
from bhitech_core.trust import TrustPipeline
from .models import TelemetrySample
from .store import TelemetryStore


class ConsentRequiredError(PermissionError):
    pass


@dataclass(frozen=True)
class IngestionResult:
    accepted: int
    quarantined: int
    total_samples: int
    issue_counts: dict[str, int] = field(default_factory=dict)


class DriverMemoryIngestionService:
    """Consent, trust, persistence, and audit orchestration for canonical events."""

    def __init__(self, *, telemetry_store: TelemetryStore, trust_pipeline: TrustPipeline, consent_store: ConsentStore | None = None, audit_store: AuditStore | None = None, require_ingest_consent: bool = False) -> None:
        self.telemetry_store = telemetry_store
        self.trust_pipeline = trust_pipeline
        self.consent_store = consent_store
        self.audit_store = audit_store
        self.require_ingest_consent = require_ingest_consent

    def ingest(self, driver_id: str, samples: list[TelemetrySample], *, actor: str, resource: str) -> IngestionResult:
        if self.require_ingest_consent and not self._has_ingest_consent(driver_id):
            self._audit(actor=actor, action="telemetry.ingest", subject_id=driver_id, resource=resource, outcome="denied", metadata={"reason": "missing_active_telemetry_ingest_consent"})
            raise ConsentRequiredError("Active telemetry_ingest consent is required")
        approved: list[TelemetrySample] = []
        issue_counts: Counter[str] = Counter()
        for sample in samples:
            decision = self.trust_pipeline.evaluate(sample)
            if decision.approved:
                approved.append(sample)
            else:
                issue_counts.update(issue.code for issue in decision.issues)
        total = self.telemetry_store.add(driver_id, approved) if approved else self.telemetry_store.count(driver_id)
        quarantined = len(samples) - len(approved)
        self._audit(actor=actor, action="telemetry.ingest", subject_id=driver_id, resource=resource, outcome="success", metadata={"accepted": len(approved), "quarantined": quarantined, "issue_counts": dict(issue_counts), "consent_enforced": self.require_ingest_consent})
        return IngestionResult(accepted=len(approved), quarantined=quarantined, total_samples=total, issue_counts=dict(issue_counts))

    def _has_ingest_consent(self, driver_id: str) -> bool:
        return self.consent_store is not None and self.consent_store.has_active(driver_id, ConsentPurpose.TELEMETRY_INGEST)

    def _audit(self, *, actor: str, action: str, subject_id: str, resource: str, outcome: str, metadata: dict) -> None:
        if self.audit_store is not None:
            self.audit_store.append(AuditEvent(actor=actor, action=action, subject_id=subject_id, resource=resource, outcome=outcome, metadata=metadata))
