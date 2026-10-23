from __future__ import annotations

from copy import deepcopy

from fastapi.testclient import TestClient

from drivermemory.mobile_trip import normalize_phone_trip


TRIP_ID = "4e08b9c6-9c38-4d95-bafb-8fd6e24af922"


def _trip(*, demo: bool = False, role: str = "driver") -> dict:
    t0 = 1_789_000_000_000
    return {
        "schema": "drivermemory.phone-trip/1",
        "trip_id": TRIP_ID,
        "demo": demo,
        "role": role,
        "driving_mode": "human",
        "started_at_ms": t0,
        "ended_at_ms": t0 + 2_000,
        "consent": {"telemetry": True, "version": "2026-09-09"},
        "mounting": {"fixed": True, "confirmation": "driver_self_reported_before_trip"},
        "interruption": None,
        "samples": [
            {
                "t_ms": t0,
                "speed_mps": 10.0,
                "accuracy_m": 5.0,
                "heading_deg": 90.0,
                "accel_phone_mps2": {"x": 0.1, "y": 0.2, "z": 0.3},
                "gyro_phone_rad_s": {"x": 0.01, "y": 0.02, "z": 0.03},
            },
            {
                "t_ms": t0 + 1_000,
                "speed_mps": 10.5,
                "accuracy_m": 5.0,
                "heading_deg": 91.0,
                "accel_phone_mps2": {"x": 0.1, "y": 0.2, "z": 0.3},
                "gyro_phone_rad_s": {"x": 0.01, "y": 0.02, "z": 0.03},
            },
            {
                "t_ms": t0 + 2_000,
                "speed_mps": 11.0,
                "accuracy_m": 5.0,
                "heading_deg": 92.0,
                "accel_phone_mps2": {"x": 0.1, "y": 0.2, "z": 0.3},
                "gyro_phone_rad_s": {"x": 0.01, "y": 0.02, "z": 0.03},
            },
        ],
        "annotations": [],
        "clip": {
            "started_at_ms": t0,
            "ended_at_ms": t0 + 2_000,
            "sync": "approximate_device_clock",
            "video_included": False,
        },
    }


def _app(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_CONTROL_DB_PATH", str(tmp_path / "control.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_DB_PATH", str(tmp_path / "telemetry.sqlite3"))
    monkeypatch.setenv("DRIVERMEMORY_API_KEY_PEPPER", "test-api-pepper")
    monkeypatch.setenv("DRIVERMEMORY_SESSION_PEPPER", "test-session-pepper")
    monkeypatch.setenv("DRIVERMEMORY_REQUIRE_INGEST_CONSENT", "true")
    monkeypatch.setenv("DRIVERMEMORY_COOKIE_SECURE", "false")
    from drivermemory.saas_api import create_saas_app

    return create_saas_app()


def _register_owner(client: TestClient) -> str:
    response = client.post(
        "/v1/auth/register",
        json={
            "email": "owner@example.com",
            "name": "Owner User",
            "password": "very-strong-password",
            "workspace_name": "Acme Mobility",
            "workspace_slug": "acme-mobility",
        },
    )
    assert response.status_code == 200
    return response.json()["csrf_token"]


def _grant_ingest(client: TestClient, csrf: str, driver_id: str = "driver-a") -> None:
    response = client.post(
        f"/v1/drivers/{driver_id}/consents",
        headers={"X-CSRF-Token": csrf},
        json={"purpose": "telemetry_ingest", "grantee": "drivermemory"},
    )
    assert response.status_code == 200


def _issue_driver_token(
    client: TestClient,
    csrf: str,
    *,
    driver_id: str = "driver-a",
    scopes: list[str] | None = None,
) -> str:
    body = {
        "driver_id": driver_id,
        "name": "phone sync test",
        "ttl_minutes": 15,
    }
    if scopes is not None:
        body["scopes"] = scopes
    response = client.post(
        "/v1/tenant/driver-credentials",
        headers={"X-CSRF-Token": csrf},
        json=body,
    )
    assert response.status_code == 200
    return response.json()["token"]


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_phone_trip_normalization_is_deterministic_and_drops_raw_phone_axes():
    first = normalize_phone_trip(_trip())
    second = normalize_phone_trip(deepcopy(_trip()))

    assert len(first) == 2
    assert [sample.event_id for sample in first] == [sample.event_id for sample in second]
    assert all(sample.source == "phone_gnss_pilot" for sample in first)
    assert all(sample.latitude is None and sample.longitude is None for sample in first)
    assert all(sample.provenance["phone_axes_used_as_vehicle_axes"] is False for sample in first)
    assert all(sample.provenance["insurance_eligible"] is False for sample in first)
    assert "accel_phone_mps2" not in first[0].model_dump()
    assert "gyro_phone_rad_s" not in first[0].model_dump()


def test_phone_trip_endpoint_is_storage_idempotent_on_retry(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    _grant_ingest(client, csrf)
    token = _issue_driver_token(client, csrf)
    headers = _bearer(token)

    first = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=headers,
        json=_trip(),
    )
    assert first.status_code == 200
    assert first.json()["normalized_samples"] == 2
    assert first.json()["accepted_samples"] == 2
    assert first.json()["total_samples"] == 2
    assert first.json()["retry_safe"] is True
    assert first.json()["raw_phone_axes_persisted"] is False
    assert first.json()["trip"]["status"] == "insufficient_data"

    retry = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=headers,
        json=_trip(),
    )
    assert retry.status_code == 200
    assert retry.json()["normalized_samples"] == 2
    assert retry.json()["total_samples"] == 2

    history = client.get("/v1/drivers/driver-a/trips", headers=headers)
    assert history.status_code == 200
    assert history.json()["count"] == 1
    assert history.json()["items"][0]["trip_id"] == TRIP_ID

    detail = client.get(f"/v1/drivers/driver-a/trips/{TRIP_ID}", headers=headers)
    assert detail.status_code == 200
    assert detail.json()["normalized_sample_count"] == 2

    profile = client.get("/v1/drivers/driver-a/profile", headers=headers)
    assert profile.status_code == 200
    assert profile.json()["driver_id"] == "driver-a"
    assert profile.json()["verified_samples"] == 2


def test_phone_trip_upload_requires_server_side_ingest_consent(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    token = _issue_driver_token(client, csrf)

    response = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=_bearer(token),
        json=_trip(),
    )
    assert response.status_code == 403
    assert "telemetry_ingest consent" in response.json()["detail"]


def test_phone_trip_upload_rejects_demo_and_cross_driver_use(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    _grant_ingest(client, csrf)
    token = _issue_driver_token(client, csrf)

    demo = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=_bearer(token),
        json=_trip(demo=True),
    )
    assert demo.status_code == 422
    assert "Synthetic phone trips" in demo.json()["detail"]

    cross_driver = client.post(
        "/v1/drivers/driver-b/phone-trip/telemetry",
        headers=_bearer(token),
        json=_trip(),
    )
    assert cross_driver.status_code == 403


def test_phone_trip_route_requires_telemetry_write_scope(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    _grant_ingest(client, csrf)
    token = _issue_driver_token(client, csrf, scopes=["profile:read"])

    response = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=_bearer(token),
        json=_trip(),
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Missing scope: telemetry:write"


def test_phone_trip_preserves_unscored_trips_with_insufficient_evidence(tmp_path, monkeypatch):
    client = TestClient(_app(tmp_path, monkeypatch))
    csrf = _register_owner(client)
    _grant_ingest(client, csrf)
    token = _issue_driver_token(client, csrf)

    passenger = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=_bearer(token),
        json=_trip(role="passenger"),
    )
    assert passenger.status_code == 200
    assert passenger.json()["trip"]["status"] == "insufficient_data"

    poor_gnss = _trip()
    for sample in poor_gnss["samples"]:
        sample["accuracy_m"] = 50.0
    unusable = client.post(
        "/v1/drivers/driver-a/phone-trip/telemetry",
        headers=_bearer(token),
        json=poor_gnss,
    )
    assert unusable.status_code == 200
    assert unusable.json()["trip"]["status"] == "insufficient_data"
