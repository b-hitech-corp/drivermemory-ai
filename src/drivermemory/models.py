from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, field_validator


RoadContext = Literal["urban", "suburban", "highway", "parking", "unknown"]
WeatherContext = Literal["dry", "rain", "snow", "ice", "fog", "unknown"]
DrivingMode = Literal["human", "driver_assist", "ads", "unknown"]


class TelemetrySample(BaseModel):
    """Canonical DriverMemory telemetry event.

    The model intentionally separates normalized values from source-native raw
    values. Adapters must not invent units or normalize an OEM signal unless the
    source contract defines how to do so.
    """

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


class DriverBehaviorProfile(BaseModel):
    driver_id: str
    profile_version: str = "0.2"
    acceleration_assertiveness: Metric
    braking_assertiveness: Metric
    longitudinal_smoothness: Metric
    lateral_smoothness: Metric
    observed_contexts: dict[str, int]
    observed_driving_modes: dict[str, int] = Field(default_factory=dict)
    verified_samples: int
    ready_for_personalization: bool
    ready_for_insurance_use: bool = False
    safety_note: str = (
        "Preferences are descriptive only and must be filtered through OEM, legal, and safety constraints."
    )
