from __future__ import annotations

from collections import Counter
from statistics import mean
from typing import Iterable

from bhitech_core.agents import AgentContext, AgentEvidence, AgentResult

from .models import (
    BehaviorCoverage,
    BehaviorEmbedding,
    ContextBehaviorProfile,
    DriverBehaviorAnalysis,
    Metric,
    TelemetrySample,
)


EMBEDDING_VERSION = "dm-behavior-8-v0.1"
EMBEDDING_DIMENSIONS = [
    "acceleration_assertiveness",
    "braking_assertiveness",
    "longitudinal_smoothness",
    "lateral_smoothness",
    "speed_stability",
    "acceleration_engagement",
    "braking_engagement",
    "lateral_intensity",
]


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


def _sample_confidence(sample_count: int, target: int) -> float:
    if target <= 0:
        return 0.0
    return _clamp01(sample_count / target)


def _mean_or(values: Iterable[float], default: float) -> float:
    items = list(values)
    return mean(items) if items else default


def _valid_pairs(samples: list[TelemetrySample]) -> list[tuple[TelemetrySample, TelemetrySample, float]]:
    ordered = sorted(samples, key=lambda sample: sample.timestamp)
    pairs: list[tuple[TelemetrySample, TelemetrySample, float]] = []
    for previous, current in zip(ordered, ordered[1:]):
        dt = (current.timestamp - previous.timestamp).total_seconds()
        if 0.05 <= dt <= 5.0:
            pairs.append((previous, current, dt))
    return pairs


def _event_metric(values: list[float], *, normalizer: float, context_samples: int, target: int) -> Metric:
    value = _clamp01(_mean_or(values, 0.0) / normalizer)
    return Metric(value=value, confidence=_sample_confidence(context_samples, target), samples=len(values))


def _frequency_metric(matches: int, *, total: int, target: int) -> Metric:
    value = (matches / total) if total else 0.0
    return Metric(value=_clamp01(value), confidence=_sample_confidence(total, target), samples=total)


def _derivative_smoothness_metric(
    samples: list[TelemetrySample],
    *,
    attribute: str,
    jerk_scale: float,
    target: int,
) -> Metric:
    pairs = _valid_pairs(samples)
    if not pairs:
        return Metric(value=0.5, confidence=0.0, samples=0)
    jerks = [
        abs(getattr(current, attribute) - getattr(previous, attribute)) / dt
        for previous, current, dt in pairs
    ]
    return Metric(
        value=_clamp01(1.0 - _mean_or(jerks, jerk_scale) / jerk_scale),
        confidence=_sample_confidence(len(pairs), max(1, target - 1)),
        samples=len(pairs),
    )


def _speed_stability_metric(samples: list[TelemetrySample], *, target: int) -> Metric:
    pairs = _valid_pairs(samples)
    if not pairs:
        return Metric(value=0.5, confidence=0.0, samples=0)
    speed_change_rates = [
        abs(current.speed_mps - previous.speed_mps) / dt for previous, current, dt in pairs
    ]
    return Metric(
        value=_clamp01(1.0 - _mean_or(speed_change_rates, 5.0) / 5.0),
        confidence=_sample_confidence(len(pairs), max(1, target - 1)),
        samples=len(pairs),
    )


def _features(samples: list[TelemetrySample], *, target: int) -> dict[str, Metric]:
    positive = [
        sample.longitudinal_accel_mps2
        for sample in samples
        if sample.longitudinal_accel_mps2 > 0.15
    ]
    negative = [
        abs(sample.longitudinal_accel_mps2)
        for sample in samples
        if sample.longitudinal_accel_mps2 < -0.15
    ]
    acceleration_events = sum(sample.longitudinal_accel_mps2 > 0.15 for sample in samples)
    braking_events = sum(
        sample.longitudinal_accel_mps2 < -0.15 or sample.brake_active is True
        for sample in samples
    )
    lateral = [abs(sample.lateral_accel_mps2) for sample in samples]

    return {
        "acceleration_assertiveness": _event_metric(
            positive, normalizer=3.0, context_samples=len(samples), target=target
        ),
        "braking_assertiveness": _event_metric(
            negative, normalizer=4.0, context_samples=len(samples), target=target
        ),
        "longitudinal_smoothness": _derivative_smoothness_metric(
            samples,
            attribute="longitudinal_accel_mps2",
            jerk_scale=6.0,
            target=target,
        ),
        "lateral_smoothness": _derivative_smoothness_metric(
            samples,
            attribute="lateral_accel_mps2",
            jerk_scale=5.0,
            target=target,
        ),
        "speed_stability": _speed_stability_metric(samples, target=target),
        "acceleration_engagement": _frequency_metric(
            acceleration_events, total=len(samples), target=target
        ),
        "braking_engagement": _frequency_metric(
            braking_events, total=len(samples), target=target
        ),
        "lateral_intensity": Metric(
            value=_clamp01(_mean_or(lateral, 0.0) / 3.0),
            confidence=_sample_confidence(len(samples), target),
            samples=len(samples),
        ),
    }


def _context_key(sample: TelemetrySample) -> str:
    return f"{sample.road_context}:{sample.weather_context}"


def _coverage(total_samples: int, eligible: list[TelemetrySample]) -> BehaviorCoverage:
    eligible_count = len(eligible)
    context_counts = Counter(_context_key(sample) for sample in eligible)
    known_road = sum(sample.road_context != "unknown" for sample in eligible)
    known_weather = sum(sample.weather_context != "unknown" for sample in eligible)
    known_joint = sum(
        sample.road_context != "unknown" and sample.weather_context != "unknown"
        for sample in eligible
    )
    denominator = eligible_count or 1
    return BehaviorCoverage(
        total_samples=total_samples,
        eligible_human_samples=eligible_count,
        excluded_nonhuman_or_unknown_samples=max(0, total_samples - eligible_count),
        human_attribution_ratio=_clamp01(eligible_count / total_samples) if total_samples else 0.0,
        known_road_context_ratio=_clamp01(known_road / denominator),
        known_weather_context_ratio=_clamp01(known_weather / denominator),
        known_joint_context_ratio=_clamp01(known_joint / denominator),
        context_sample_share={
            key: _clamp01(count / denominator) for key, count in sorted(context_counts.items())
        },
    )


def _data_gaps(eligible: list[TelemetrySample], coverage: BehaviorCoverage) -> list[str]:
    gaps: list[str] = []
    if not eligible:
        return [
            "No telemetry is explicitly attributed to human driving; unknown, driver-assist, and ADS samples are excluded from the driver behavioral embedding."
        ]
    if len(eligible) < 100:
        gaps.append("Fewer than 100 human-attributed samples; personalization confidence is provisional.")
    if len(eligible) < 500:
        gaps.append("Fewer than 500 human-attributed samples; the behavioral embedding is not yet high-confidence.")
    observed_roads = {
        sample.road_context for sample in eligible if sample.road_context != "unknown"
    }
    if "urban" not in observed_roads:
        gaps.append("No known urban human-driving coverage.")
    if "highway" not in observed_roads:
        gaps.append("No known highway human-driving coverage.")
    observed_weather = {
        sample.weather_context for sample in eligible if sample.weather_context != "unknown"
    }
    if not (observed_weather & {"rain", "snow", "ice", "fog"}):
        gaps.append("No adverse-weather human-driving coverage.")
    if coverage.known_joint_context_ratio < 0.75:
        gaps.append("More than 25% of human-attributed samples lack complete road/weather context.")
    if not _valid_pairs(eligible):
        gaps.append("No reliable sequential timing pairs; jerk-based smoothness dimensions have zero confidence.")
    return gaps


class DriverBehaviorAgent:
    """Explainable first-generation DriverMemory behavior-learning agent."""

    analysis_version = "0.1"
    embedding_version = EMBEDDING_VERSION
    context_target_samples = 120
    overall_target_samples = 500

    def analyze(self, driver_id: str, samples: list[TelemetrySample]) -> DriverBehaviorAnalysis:
        eligible = [sample for sample in samples if sample.driving_mode == "human"]
        coverage = _coverage(len(samples), eligible)
        gaps = _data_gaps(eligible, coverage)

        grouped: dict[str, list[TelemetrySample]] = {}
        for sample in eligible:
            grouped.setdefault(_context_key(sample), []).append(sample)

        contexts: dict[str, ContextBehaviorProfile] = {}
        denominator = len(eligible) or 1
        for key, context_samples in sorted(grouped.items()):
            feature_map = _features(context_samples, target=self.context_target_samples)
            first = context_samples[0]
            contexts[key] = ContextBehaviorProfile(
                context_key=key,
                road_context=first.road_context,
                weather_context=first.weather_context,
                samples=len(context_samples),
                coverage=_clamp01(len(context_samples) / denominator),
                confidence=_sample_confidence(len(context_samples), self.context_target_samples),
                **feature_map,
            )

        if eligible:
            overall_features = _features(eligible, target=self.overall_target_samples)
        else:
            overall_features = {
                name: Metric(
                    value=0.5 if "smoothness" in name or name == "speed_stability" else 0.0,
                    confidence=0.0,
                    samples=0,
                )
                for name in EMBEDDING_DIMENSIONS
            }

        vector = [overall_features[name].value for name in EMBEDDING_DIMENSIONS]
        feature_confidence = mean(
            overall_features[name].confidence for name in EMBEDDING_DIMENSIONS
        )
        sample_confidence = _sample_confidence(len(eligible), self.overall_target_samples)
        context_quality = 0.75 + 0.25 * coverage.known_joint_context_ratio
        overall_confidence = _clamp01(
            min(sample_confidence, feature_confidence) * context_quality
        )

        embedding = BehaviorEmbedding(
            embedding_version=self.embedding_version,
            dimension_names=list(EMBEDDING_DIMENSIONS),
            vector=vector,
            confidence=overall_confidence,
            samples=len(eligible),
            context_count=len(contexts),
            source="interpretable_telemetry_features",
        )

        return DriverBehaviorAnalysis(
            driver_id=driver_id,
            analysis_version=self.analysis_version,
            analyzed_driving_modes=["human"],
            overall_confidence=overall_confidence,
            coverage=coverage,
            contexts=contexts,
            embedding=embedding,
            data_gaps=gaps,
        )

    def run(self, context: AgentContext, payload: dict) -> AgentResult:
        raw_samples = payload.get("samples", [])
        samples = [
            item if isinstance(item, TelemetrySample) else TelemetrySample.model_validate(item)
            for item in raw_samples
        ]
        analysis = self.analyze(context.subject_id, samples)
        sources = Counter(sample.source for sample in samples)
        return AgentResult(
            output=analysis.model_dump(mode="json"),
            confidence=analysis.overall_confidence,
            data_gaps=analysis.data_gaps,
            evidence=[
                AgentEvidence(
                    source="approved_telemetry",
                    reference=context.subject_id,
                    metadata={
                        "stored_samples": len(samples),
                        "eligible_human_samples": analysis.coverage.eligible_human_samples,
                        "source_counts": dict(sorted(sources.items())),
                        "embedding_version": self.embedding_version,
                    },
                )
            ],
            advisory_only=True,
        )
