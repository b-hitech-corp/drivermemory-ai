from __future__ import annotations

import datetime as dt
import time

import jwt
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fastapi.testclient import TestClient

from drivermemory.firebase_auth import FirebaseAuthError, FirebaseTokenVerifier
from drivermemory.mobile_accounts import pseudonymous_driver_id

from test_mobile_trip_api import _trip

PROJECT = "drivermemory-test"
KID = "test-kid"


def _keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "securetoken")])
    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(1).not_valid_before(now - dt.timedelta(days=1)).not_valid_after(now + dt.timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    return key, cert.public_bytes(serialization.Encoding.PEM).decode()


PRIVATE_KEY, CERT_PEM = _keypair()
OTHER_KEY, _ = _keypair()


def _verifier(**kwargs) -> FirebaseTokenVerifier:
    return FirebaseTokenVerifier(PROJECT, cert_fetcher=lambda: ({KID: CERT_PEM}, 3600), **kwargs)


def _token(uid="firebase-user-1", *, key=PRIVATE_KEY, kid=KID, aud=PROJECT, iss=None, exp_delta=3600, **extra) -> str:
    now = int(time.time())
    claims = {
        "iss": iss or f"https://securetoken.google.com/{PROJECT}",
        "aud": aud,
        "sub": uid,
        "iat": now,
        "auth_time": now,
        "exp": now + exp_delta,
        "email": "driver@example.com",
        "email_verified": True,
        "firebase": {"sign_in_provider": "password"},
        **extra,
    }
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": kid})


def test_verifier_accepts_valid_firebase_token():
    identity = _verifier().verify(_token())
    assert identity.uid == "firebase-user-1"
    assert identity.email_verified is True
    assert identity.sign_in_provider == "password"


@pytest.mark.parametrize(
    "token",
    [
        _token(aud="other-project"),
        _token(iss="https://securetoken.google.com/other-project"),
        _token(exp_delta=-3600),
        _token(key=OTHER_KEY),
        _token(kid="unknown-kid"),
        "not-a-jwt",
    ],
)
def test_verifier_rejects_bad_tokens(token):
    with pytest.raises(FirebaseAuthError):
        _verifier().verify(token)


def test_verifier_can_require_verified_email():
    with pytest.raises(FirebaseAuthError):
        _verifier(require_verified_email=True).verify(_token(email_verified=False))


def test_driver_pseudonym_is_stable_and_pepper_bound():
    a = pseudonymous_driver_id("uid-1", "pepper-a")
    assert a == pseudonymous_driver_id("uid-1", "pepper-a")
    assert a != pseudonymous_driver_id("uid-1", "pepper-b")
    assert a != pseudonymous_driver_id("uid-2", "pepper-a")
    assert "uid-1" not in a


class FakeArchive:
    def __init__(self):
        self.objects: dict[str, dict] = {}

    def put_phone_trip(self, scoped_driver_id, trip):
        self.objects[f"{scoped_driver_id}/{trip['trip_id']}"] = trip
        return "key"

    def delete_driver(self, scoped_driver_id):
        keys = [k for k in self.objects if k.startswith(scoped_driver_id + "/")]
        for key in keys:
            del self.objects[key]
        return len(keys)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(tmp_path / "control.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-api-pepper")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    import drivermemory.saas_api as saas_api

    archive = FakeArchive()
    monkeypatch.setattr(saas_api, "verifier_from_env", lambda: _verifier())
    monkeypatch.setattr(saas_api, "raw_archive_from_env", lambda: archive)
    test_client = TestClient(saas_api.create_saas_app())
    test_client.archive = archive
    return test_client


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _session(client, uid="firebase-user-1", consent=True):
    response = client.post("/v1/mobile/session", headers=_auth(_token(uid)), json={"grant_telemetry_consent": consent, "platform": "ios"})
    assert response.status_code == 200, response.text
    return response.json()


def test_mobile_session_requires_valid_firebase_token(client):
    assert client.post("/v1/mobile/session", json={}).status_code == 401
    assert client.post("/v1/mobile/session", headers=_auth(_token(aud="other")), json={}).status_code == 401


def test_signed_in_user_can_sync_trip_and_read_profile(client):
    session = _session(client)
    assert session["consent_active"] is True
    assert session["token"].startswith("dm_driver_")
    assert session["driver_id"].startswith("m") and "firebase-user-1" not in session["driver_id"]

    driver = session["driver_id"]
    synced = client.post(f"/v1/drivers/{driver}/phone-trip/telemetry", headers=_auth(session["token"]), json=_trip())
    assert synced.status_code == 200, synced.text
    assert synced.json()["accepted_samples"] > 0
    assert len(client.archive.objects) == 1

    profile = client.get(f"/v1/drivers/{driver}/profile", headers=_auth(session["token"]))
    assert profile.status_code == 200
    assert profile.json()["driver_id"] == driver
    history = client.get(f"/v1/drivers/{driver}/trips", headers=_auth(session["token"]))
    assert history.status_code == 200
    assert history.json()["count"] == 1

    # Same Firebase user always maps to the same driver; consent is not duplicated.
    again = _session(client)
    assert again["driver_id"] == driver and again["consent_active"] is True


def test_sync_is_refused_without_consent(client):
    session = _session(client, consent=False)
    assert session["consent_active"] is False
    response = client.post(f"/v1/drivers/{session['driver_id']}/phone-trip/telemetry", headers=_auth(session["token"]), json=_trip())
    assert response.status_code == 403


def test_users_cannot_reach_each_other(client):
    alice = _session(client, uid="alice")
    bob = _session(client, uid="bob")
    response = client.get(f"/v1/drivers/{alice['driver_id']}/profile", headers=_auth(bob["token"]))
    assert response.status_code == 403


def test_account_deletion_removes_synced_data_and_revokes_access(client):
    session = _session(client)
    driver, token = session["driver_id"], session["token"]
    assert client.post(f"/v1/drivers/{driver}/phone-trip/telemetry", headers=_auth(token), json=_trip()).status_code == 200

    deleted = client.delete("/v1/mobile/account", headers=_auth(_token()))
    assert deleted.status_code == 200, deleted.text
    body = deleted.json()
    assert body["deleted_samples"] > 0
    assert body["deleted_trips"] == 1
    assert body["deleted_raw_objects"] == 1
    assert body["revoked_consents"] == 1
    assert client.archive.objects == {}
    assert client.get(f"/v1/drivers/{driver}/profile", headers=_auth(token)).status_code == 401


def test_consent_revocation_blocks_further_sync(client):
    session = _session(client)
    assert client.delete("/v1/mobile/consent", headers=_auth(_token())).status_code == 200
    fresh = _session(client, consent=False)
    assert fresh["consent_active"] is False
    response = client.post(f"/v1/drivers/{fresh['driver_id']}/phone-trip/telemetry", headers=_auth(fresh["token"]), json=_trip())
    assert response.status_code == 403
    assert session["driver_id"] == fresh["driver_id"]
