from __future__ import annotations

from collections import Counter

from .behavior import DriverBehaviorAgent
from .models import DriverBehaviorProfile, Metric, TelemetrySample


def build_profile(
    driver_id: str,
    samples: list[TelemetrySample],
    behavior_agent: DriverBehaviorAgent | None = None,
) -> DriverBehaviorProfile:
    """Build the compatibility profile from the explainable behavior agent."""

    agent = behavior_agent or DriverBehaviorAgent()
    analysis = agent.analyze(driver_id, samples)
    contexts = Counter(f"{sample.road_context}:{sample.weather_context}" for sample in samples)
    modes = Counter(sample.driving_mode for sample in samples)

    if analysis.coverage.eligible_human_samples:
        values = dict(zip(analysis.embedding.dimension_names, analysis.embedding.vector))
        overall_samples = analysis.coverage.eligible_human_samples
        overall_conf = analysis.overall_confidence
        acceleration = Metric(value=values["acceleration_assertiveness"], confidence=overall_conf, samples=overall_samples)
        braking = Metric(value=values["braking_assertiveness"], confidence=overall_conf, samples=overall_samples)
        longitudinal = Metric(value=values["longitudinal_smoothness"], confidence=overall_conf, samples=overall_samples)
        lateral = Metric(value=values["lateral_smoothness"], confidence=overall_conf, samples=overall_samples)
    else:
        acceleration = Metric(value=0.0, confidence=0.0, samples=0)
        braking = Metric(value=0.0, confidence=0.0, samples=0)
        longitudinal = Metric(value=0.5, confidence=0.0, samples=0)
        lateral = Metric(value=0.5, confidence=0.0, samples=0)

    return DriverBehaviorProfile(
        driver_id=driver_id,
        acceleration_assertiveness=acceleration,
        braking_assertiveness=braking,
        longitudinal_smoothness=longitudinal,
        lateral_smoothness=lateral,
        observed_contexts=dict(contexts),
        observed_driving_modes=dict(modes),
        verified_samples=len(samples),
        ready_for_personalization=(
            analysis.coverage.eligible_human_samples >= 100 and analysis.overall_confidence >= 0.1
        ),
        behavioral_embedding=analysis.embedding,
        context_profiles=analysis.contexts,
        coverage=analysis.coverage,
        data_gaps=analysis.data_gaps,
    )
