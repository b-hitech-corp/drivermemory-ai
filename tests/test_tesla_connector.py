from datetime import datetime, timezone

import pytest

from drivermemory.connectors.tesla import (
    MPH_TO_MPS,
    TeslaFleetTelemetryNormalizer,
    TeslaFleetTelemetryRecord,
)


def test_tesla_normalizer_converts_units_hashes_vehicle_and_preserves_raw_signals():
    normalizer = TeslaFleetTelemetryNormalizer(vehicle_hash_salt="test-salt")
    record = TeslaFleetTelemetryRecord(
        vehicle_id="5YJ_TEST_VIN",
        timestamp=datetime(2026, 9, 6, tzinfo=timezone.utc),
        signals={
            "VehicleSpeed": 60,
            "LongitudinalAcceleration": 1.2,
            "LateralAcceleration": -0.4,
            "PedalPosition": 17.5,
            "BrakePedal": False,
            "BrakePedalPos": 0.0,
            "Location": {"latitude": 40.7128, "longitude": -74.0060},
            "GpsHeading": 370,
        },
        driving_mode="unknown",
    )

    sample = normalizer.normalize_record(record)
    assert sample is not None
    assert sample.speed_mps == pytest.approx(60 * MPH_TO_MPS)
    assert sample.accelerator_position is None
    assert sample.accelerator_position_raw == 17.5
    assert sample.brake_pressure_normalized is None
    assert sample.brake_pressure_raw == 0.0
    assert sample.vehicle_id_hash != record.vehicle_id
    assert record.vehicle_id not in str(sample.model_dump())
    assert sample.heading_deg == 10.0


def test_tesla_normalizer_handles_change_based_sparse_records():
    normalizer = TeslaFleetTelemetryNormalizer(vehicle_hash_salt="test-salt")
    base = {"vehicle_id": "vehicle-1", "timestamp": datetime(2026, 9, 6, tzinfo=timezone.utc)}

    assert normalizer.normalize_record(
        TeslaFleetTelemetryRecord(**base, signals={"VehicleSpeed": 20})
    ) is None
    assert normalizer.normalize_record(
        TeslaFleetTelemetryRecord(**base, signals={"LongitudinalAcceleration": 0.2})
    ) is None
    sample = normalizer.normalize_record(
        TeslaFleetTelemetryRecord(**base, signals={"LateralAcceleration": 0.1})
    )

    assert sample is not None
    assert sample.speed_mps == pytest.approx(20 * MPH_TO_MPS)
