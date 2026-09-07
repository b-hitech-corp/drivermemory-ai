from datetime import datetime, timedelta, timezone

import pytest

from bhitech_core.agents import AgentContext
from drivermemory.behavior import EMBEDDING_DIMENSIONS, EMBEDDING_VERSION, DriverBehaviorAgent
from drivermemory.models import TelemetrySample


def _sample(index: int, *, road="urban", weather="dry", mode="human", accel=0.4, lateral=0.1):
    return TelemetrySample(
        timestamp=datetime(2026, 9, 6, 12, 0, tzinfo=timezone.utc) + timedelta(seconds=index),
        speed_mps=10 + (index % 4) * 0.2,
        longitudinal_accel_mps2=accel if index % 3 else -0.3,
        lateral_accel_mps2=lateral if index % 2 else -lateral,
        driving_mode=mode,
        road_context=road,
        weather_context=weather,
        source="test",
    )


def test_behavior_agent_segments_contexts_and_emits_versioned_embedding():
    samples = [
        *[_sample(i, road="urban", weather="dry") for i in range(80)],
        *[_sample(100 + i, road="highway", weather="rain", accel=0.7, lateral=0.2) for i in range(40)],
    ]
    agent = DriverBehaviorAgent()
    analysis = agent.analyze("driver-1", samples)

    assert set(analysis.contexts) == {"highway:rain", "urban:dry"}
    assert analysis.contexts["urban:dry"].samples == 80
    assert analysis.contexts["highway:rain"].coverage == pytest.approx(40 / 120)
    assert analysis.embedding.embedding_version == EMBEDDING_VERSION
    assert analysis.embedding.dimension_names == EMBEDDING_DIMENSIONS
    assert len(analysis.embedding.vector) == 8
    assert all(0 <= value <= 1 for value in analysis.embedding.vector)
    assert analysis.coverage.eligible_human_samples == 120
    assert analysis.coverage.known_joint_context_ratio == 1.0


def test_ads_and_unknown_samples_do_not_train_human_embedding():
    human = [_sample(i, mode="human", accel=0.2) for i in range(30)]
    excluded = [_sample(100 + i, mode="ads", accel=2.8, lateral=2.5) for i in range(30)] + [
        _sample(200 + i, mode="unknown", accel=2.8, lateral=2.5) for i in range(30)
    ]
    agent = DriverBehaviorAgent()

    human_only = agent.analyze("driver-1", human)
    mixed = agent.analyze("driver-1", human + excluded)

    assert mixed.embedding.vector == human_only.embedding.vector
    assert mixed.coverage.eligible_human_samples == 30
    assert mixed.coverage.excluded_nonhuman_or_unknown_samples == 60
    assert mixed.coverage.human_attribution_ratio == pytest.approx(1 / 3)


def test_confidence_increases_with_more_sequential_human_samples():
    agent = DriverBehaviorAgent()
    low = agent.analyze("driver-1", [_sample(i) for i in range(20)])
    high = agent.analyze("driver-1", [_sample(i) for i in range(300)])
    assert high.overall_confidence > low.overall_confidence
    assert high.contexts["urban:dry"].confidence > low.contexts["urban:dry"].confidence


def test_agent_contract_returns_evidence_and_advisory_result():
    samples = [_sample(i) for i in range(15)]
    result = DriverBehaviorAgent().run(AgentContext(subject_id="driver-1"), {"samples": samples})
    assert result.advisory_only is True
    assert result.evidence[0].source == "approved_telemetry"
    assert result.evidence[0].metadata["eligible_human_samples"] == 15
    assert result.output["embedding"]["embedding_version"] == EMBEDDING_VERSION
