from bhitech_core.audit import SQLiteAuditStore
from bhitech_core.consent import ConsentGrant, ConsentPurpose, SQLiteConsentStore
from drivermemory.ingestion import ConsentRequiredError, DriverMemoryIngestionService
from drivermemory.models import TelemetrySample
from drivermemory.store import SQLiteTelemetryStore
from drivermemory.trust import build_driver_trust_pipeline


def test_consent_and_trust_ingestion(tmp_path):
    control = tmp_path / "control.sqlite3"
    consents = SQLiteConsentStore(control)
    service = DriverMemoryIngestionService(telemetry_store=SQLiteTelemetryStore(tmp_path / "telemetry.sqlite3"), trust_pipeline=build_driver_trust_pipeline(), consent_store=consents, audit_store=SQLiteAuditStore(control), require_ingest_consent=True)
    sample = TelemetrySample(speed_mps=10, longitudinal_accel_mps2=0.2, lateral_accel_mps2=0.1)
    try:
        service.ingest("driver-1", [sample], actor="test", resource="telemetry")
        assert False, "expected consent denial"
    except ConsentRequiredError:
        pass
    consents.grant(ConsentGrant(subject_id="driver-1", purpose=ConsentPurpose.TELEMETRY_INGEST))
    result = service.ingest("driver-1", [sample], actor="test", resource="telemetry")
    assert result.accepted == 1 and result.quarantined == 0


def test_trust_gate_quarantines_non_finite_motion(tmp_path):
    service = DriverMemoryIngestionService(telemetry_store=SQLiteTelemetryStore(tmp_path / "telemetry.sqlite3"), trust_pipeline=build_driver_trust_pipeline(), require_ingest_consent=False)
    sample = TelemetrySample(speed_mps=10, longitudinal_accel_mps2=float("nan"), lateral_accel_mps2=0.1)
    result = service.ingest("driver-1", [sample], actor="test", resource="telemetry")
    assert result.accepted == 0 and result.quarantined == 1
