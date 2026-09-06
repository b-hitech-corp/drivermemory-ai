from __future__ import annotations

from collections import Counter
from statistics import mean

from .models import DriverBehaviorProfile, Metric, TelemetrySample


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


def _confidence(sample_count: int, target: int = 500) -> float:
    return _clamp01(sample_count / target)


def _assertiveness_from_positive_accel(samples: list[TelemetrySample]) -> float:
    vals = [s.longitudinal_accel_mps2 for s in samples if s.longitudinal_accel_mps2 > 0.1]
    if not vals:
        return 0.0
    # MVP normalization only; replace with cohort/context calibration before production use.
    return _clamp01(mean(vals) / 3.0)


def _braking_assertiveness(samples: list[TelemetrySample]) -> float:
    vals = [abs(s.longitudinal_accel_mps2) for s in samples if s.longitudinal_accel_mps2 < -0.1]
    if not vals:
        return 0.0
    return _clamp01(mean(vals) / 4.0)


def _smoothness(samples: list[TelemetrySample], axis: str, scale: float) -> float:
    if not samples:
        return 0.0
    vals = [abs(getattr(s, axis)) for s in samples]
    return _clamp01(1.0 - mean(vals) / scale)


def build_profile(driver_id: str, samples: list[TelemetrySample]) -> DriverBehaviorProfile:
    n = len(samples)
    contexts = Counter(f"{s.road_context}:{s.weather_context}" for s in samples)
    modes = Counter(s.driving_mode for s in samples)
    conf = _confidence(n)

    return DriverBehaviorProfile(
        driver_id=driver_id,
        acceleration_assertiveness=Metric(
            value=_assertiveness_from_positive_accel(samples), confidence=conf, samples=n
        ),
        braking_assertiveness=Metric(
            value=_braking_assertiveness(samples), confidence=conf, samples=n
        ),
        longitudinal_smoothness=Metric(
            value=_smoothness(samples, "longitudinal_accel_mps2", 4.0), confidence=conf, samples=n
        ),
        lateral_smoothness=Metric(
            value=_smoothness(samples, "lateral_accel_mps2", 3.0), confidence=conf, samples=n
        ),
        observed_contexts=dict(contexts),
        observed_driving_modes=dict(modes),
        verified_samples=n,
        ready_for_personalization=n >= 100,
    )
