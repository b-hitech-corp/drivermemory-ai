import sqlite3
import pytest
from bhitech_core.audit import AuditEvent, SQLiteAuditStore
from bhitech_core.consent import ConsentGrant, ConsentPurpose, SQLiteConsentStore
from bhitech_core.identity import pseudonymize_identifier


def test_pseudonymization_is_deterministic_and_namespaced():
    a = pseudonymize_identifier("VIN123", salt="salt", namespace="tesla_vehicle")
    b = pseudonymize_identifier("VIN123", salt="salt", namespace="tesla_vehicle")
    c = pseudonymize_identifier("VIN123", salt="salt", namespace="other")
    assert a == b and a != c and "VIN123" not in a


def test_consent_grant_revoke_and_persistence(tmp_path):
    path = tmp_path / "control.sqlite3"
    store = SQLiteConsentStore(path)
    grant = store.grant(ConsentGrant(subject_id="driver-1", purpose=ConsentPurpose.TELEMETRY_INGEST))
    assert store.has_active("driver-1", ConsentPurpose.TELEMETRY_INGEST)
    reopened = SQLiteConsentStore(path)
    revoked = reopened.revoke(grant.grant_id)
    assert revoked is not None and revoked.revoked_at is not None
    assert not reopened.has_active("driver-1", ConsentPurpose.TELEMETRY_INGEST)


def test_audit_ledger_is_append_only(tmp_path):
    path = tmp_path / "audit.sqlite3"
    store = SQLiteAuditStore(path)
    store.append(AuditEvent(actor="test", action="telemetry.ingest", subject_id="driver-1", resource="telemetry", outcome="success"))
    with sqlite3.connect(path) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("UPDATE audit_events SET action = 'tampered'")
