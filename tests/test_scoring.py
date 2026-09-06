from drivermemory.models import TelemetrySample
from drivermemory.scoring import build_profile


def test_profile_builds_and_is_not_insurance_ready_by_default():
    samples = [
        TelemetrySample(
            speed_mps=20,
            longitudinal_accel_mps2=0.8,
            lateral_accel_mps2=0.2,
            road_context="urban",
            weather_context="dry",
        )
        for _ in range(120)
    ]
    profile = build_profile("driver-1", samples)
    assert profile.verified_samples == 120
    assert profile.ready_for_personalization is True
    assert profile.ready_for_insurance_use is False
    assert 0 <= profile.acceleration_assertiveness.value <= 1
