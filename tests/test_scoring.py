from datetime import datetime, timedelta, timezone

from drivermemory.behavior import EMBEDDING_VERSION
from drivermemory.models import TelemetrySample
from drivermemory.scoring import build_profile


def test_profile_builds_and_is_not_insurance_ready_by_default():
    base = datetime(2026, 9, 6, tzinfo=timezone.utc)
    samples = [
        TelemetrySample(
            timestamp=base + timedelta(seconds=index),
            speed_mps=20,
            longitudinal_accel_mps2=0.8 if index % 2 else -0.4,
            lateral_accel_mps2=0.2,
            driving_mode="human",
            road_context="urban",
            weather_context="dry",
        )
        for index in range(120)
    ]
    profile = build_profile("driver-1", samples)
    assert profile.verified_samples == 120
    assert profile.ready_for_personalization is True
    assert profile.ready_for_insurance_use is False
    assert 0 <= profile.acceleration_assertiveness.value <= 1
    assert profile.behavioral_embedding is not None
    assert profile.behavioral_embedding.embedding_version == EMBEDDING_VERSION
    assert profile.coverage is not None
    assert profile.coverage.eligible_human_samples == 120
    assert "urban:dry" in profile.context_profiles
