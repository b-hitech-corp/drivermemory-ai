"""Runs in the full repository after pip install -e '.[dev]'."""
from drivermemory.models import TelemetrySample
from scripts.import_mobile_trip import normalize_trip, SCHEMA, CONSENT_VERSION


def test_phone_batch_matches_current_core_contract():
    t0 = 1788955200000
    trip = {"schema": SCHEMA, "trip_id": "b8bb580b-18a3-4328-a3dc-772012e07140", "demo": True,
            "role": "driver", "driving_mode": "human", "started_at_ms": t0, "ended_at_ms": t0 + 1000,
            "consent": {"telemetry": True, "version": CONSENT_VERSION},
            "samples": [{"t_ms": t0, "speed_mps": 10, "accuracy_m": 5, "heading_deg": 90},
                        {"t_ms": t0 + 1000, "speed_mps": 10.1, "accuracy_m": 5, "heading_deg": 91}]}
    batch = normalize_trip(trip, allow_demo=True)
    assert len(batch["samples"]) == 1
    sample = TelemetrySample.model_validate(batch["samples"][0])
    assert sample.driving_mode == "unknown"
    assert sample.accelerator_position is None
    assert sample.provenance["estimated"] is True
