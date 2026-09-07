from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator, model_validator


RoadContext = Literal["urban", "suburban", "highway", "parking", "unknown"]
WeatherContext = Literal["dry", "rain", "snow", "ice", "fog", "unknown"]
DrivingMode = Literal["human", "driver_assist", "ads", "unknown"]


class TelemetrySample(BaseModel):
    """Canonical DriverMemory telemetry event."""

    event_id: UUID = Field(default_factory=uuid4)
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    trip_id: str | None = None
    vehicle_id_hash: str | None = None
    speed_mps: float = Field(ge=0)
    longitudinal_accel_mps2: float
    lateral_accel_mps2: float
    accelerator_position: float | None = Field(default=None, ge=0, le=1)
    accelerator_position_raw: float | None = None
    brake_active: bool | None = None
    brake_pressure_normalized: float | None = Field(default=None, ge=0, le=1)
    brake_pressure_raw: float | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    heading_deg: float | None = Field(default=None, ge=0, lt=360)
    driving_mode: DrivingMode = "unknown"
    road_context: RoadContext = "unknown"
    weather_context: WeatherContext = "unknown"
    source: str = "normalized"
    source_version: str | None = None
    provenance: dict[str, Any] = Field(default_factory=dict)

    @field_validator("timestamp")
    @classmethod
    def ensure_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class Metric(BaseModel):
    value: float = Field(ge=0, le=1)
    confidence: float = Field(ge=0, le=1)
    samples: int = Field(ge=0)


class BehaviorCoverage(BaseModel):
    total_samples: int = Field(ge=0)
    eligible_human_samples: int = Field(ge=0)
    excluded_nonhuman_or_unknown_samples: int = Field(ge=0)
    human_attribution_ratio: float = Field(ge=0, le=1)
    known_road_context_ratio: float = Field(ge=0, le=1)
    known_weather_context_ratio: float = Field(ge=0, le=1)
    known_joint_context_ratio: float = Field(ge=0, le=1)
    context_sample_share: dict[str, float] = Field(default_factory=dict)


class ContextBehaviorProfile(BaseModel):
    context_key: str
    road_context: RoadContext
    weather_context: WeatherContext
    samples: int = Field(ge=0)
    coverage: float = Field(ge=0, le=1)
    confidence: float = Field(ge=0, le=1)
    acceleration_assertiveness: Metric
    braking_assertiveness: Metric
    longitudinal_smoothness: Metric
    lateral_smoothness: Metric
    speed_stability: Metric
    acceleration_engagement: Metric
    braking_engagement: Metric
    lateral_intensity: Metric


class BehaviorEmbedding(BaseModel):
    embedding_version: str
    dimension_names: list[str] = Field(min_length=1)
    vector: list[float] = Field(min_length=1)
    confidence: float = Field(ge=0, le=1)
    samples: int = Field(ge=0)
    context_count: int = Field(ge=0)
    source: str

    @model_validator(mode="after")
    def validate_dimensions(self) -> "BehaviorEmbedding":
        if len(self.dimension_names) != len(self.vector):
            raise ValueError("dimension_names and vector must have the same length")
        if any(value < 0 or value > 1 for value in self.vector):
            raise ValueError("embedding values must be normalized to [0, 1]")
        return self


class DriverBehaviorAnalysis(BaseModel):
    driver_id: str
    analysis_version: str = "0.1"
    analyzed_driving_modes: list[DrivingMode] = Field(default_factory=lambda: ["human"])
    overall_confidence: float = Field(ge=0, le=1)
    coverage: BehaviorCoverage
    contexts: dict[str, ContextBehaviorProfile] = Field(default_factory=dict)
    embedding: BehaviorEmbedding
    data_gaps: list[str] = Field(default_factory=list)
    safety_note: str = (
        "Behavior features are descriptive and advisory. ADS, driver-assist, and unknown-attribution samples do not train the human driver embedding."
    )


class DriverBehaviorProfile(BaseModel):
    driver_id: str
    profile_version: str = "0.3"
    acceleration_assertiveness: Metric
    braking_assertiveness: Metric
    longitudinal_smoothness: Metric
    lateral_smoothness: Metric
    observed_contexts: dict[str, int]
    observed_driving_modes: dict[str, int] = Field(default_factory=dict)
    verified_samples: int
    ready_for_personalization: bool
    ready_for_insurance_use: bool = False
    behavioral_embedding: BehaviorEmbedding | None = None
    context_profiles: dict[str, ContextBehaviorProfile] = Field(default_factory=dict)
    coverage: BehaviorCoverage | None = None
    data_gaps: list[str] = Field(default_factory=list)
    safety_note: str = (
        "Preferences are descriptive only and must be filtered through OEM, legal, and safety constraints."
    )
