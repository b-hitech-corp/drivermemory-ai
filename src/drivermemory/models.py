from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field


RoadContext = Literal["urban", "suburban", "highway", "unknown"]
WeatherContext = Literal["dry", "rain", "snow", "unknown"]


class TelemetrySample(BaseModel):
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    speed_mps: float = Field(ge=0)
    longitudinal_accel_mps2: float
    lateral_accel_mps2: float
    accelerator_position: float | None = Field(default=None, ge=0, le=1)
    brake_active: bool | None = None
    brake_pressure_normalized: float | None = Field(default=None, ge=0, le=1)
    road_context: RoadContext = "unknown"
    weather_context: WeatherContext = "unknown"
    source: str = "normalized"


class Metric(BaseModel):
    value: float = Field(ge=0, le=1)
    confidence: float = Field(ge=0, le=1)
    samples: int = Field(ge=0)


class DriverBehaviorProfile(BaseModel):
    driver_id: str
    profile_version: str = "0.1"
    acceleration_assertiveness: Metric
    braking_assertiveness: Metric
    longitudinal_smoothness: Metric
    lateral_smoothness: Metric
    observed_contexts: dict[str, int]
    verified_samples: int
    ready_for_personalization: bool
    ready_for_insurance_use: bool = False
    safety_note: str = (
        "Preferences are descriptive only and must be filtered through OEM, legal, and safety constraints."
    )
