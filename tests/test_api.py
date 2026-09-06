from fastapi.testclient import TestClient

from drivermemory.api import create_app
from drivermemory.connectors.tesla import TeslaFleetTelemetryNormalizer
from drivermemory.store import SQLiteTelemetryStore


def test_normalized_and_tesla_ingestion_share_persistent_store(tmp_path):
    store = SQLiteTelemetryStore(tmp_path / "api.sqlite3")
    app = create_app(store, TeslaFleetTelemetryNormalizer(vehicle_hash_salt="test"))
    client = TestClient(app)

    response = client.post(
        "/v1/drivers/driver-1/telemetry",
        json={
            "samples": [
                {
                    "speed_mps": 10,
                    "longitudinal_accel_mps2": 0.3,
                    "lateral_accel_mps2": 0.1,
                    "driving_mode": "human"
                }
            ]
        },
    )
    assert response.status_code == 200
    assert response.json()["total_samples"] == 1

    tesla = client.post(
        "/v1/integrations/tesla/fleet-telemetry/driver-1",
        json={
            "records": [
                {
                    "vehicle_id": "5YJ_TEST",
                    "signals": {
                        "VehicleSpeed": 45,
                        "LongitudinalAcceleration": 0.5,
                        "LateralAcceleration": 0.2
                    }
                }
            ]
        },
    )
    assert tesla.status_code == 200
    assert tesla.json()["emitted_samples"] == 1
    assert tesla.json()["total_samples"] == 2

    profile = client.get("/v1/drivers/driver-1/profile")
    assert profile.status_code == 200
    body = profile.json()
    assert body["verified_samples"] == 2
    assert body["observed_driving_modes"]["human"] == 1
    assert body["observed_driving_modes"]["unknown"] == 1
