from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Literal

from .models import TelemetrySample

DemoScenario = Literal["calm", "balanced", "assertive"]

_SCENARIO_SCALES: dict[str, tuple[float, float, float]] = {
    "calm": (0.85, 0.95, 0.45),
    "balanced": (1.45, 1.65, 0.80),
    "assertive": (2.35, 2.75, 1.30),
}


def generate_demo_samples(
    *,
    driver_id: str,
    scenario: DemoScenario = "balanced",
    human_samples: int = 600,
    ads_samples: int = 60,
    start_at: datetime | None = None,
) -> list[TelemetrySample]:
    """Build deterministic synthetic telemetry for local demos and API testing."""

    if scenario not in _SCENARIO_SCALES:
        raise ValueError(f"Unsupported demo scenario: {scenario}")
    if human_samples < 1 or ads_samples < 0:
        raise ValueError("human_samples must be positive and ads_samples cannot be negative")

    accel_scale, brake_scale, lateral_scale = _SCENARIO_SCALES[scenario]
    total_samples = human_samples + ads_samples
    origin = start_at or datetime.now(timezone.utc) - timedelta(seconds=total_samples)
    trip_id = f"demo-{driver_id}-{scenario}"
    vehicle_id_hash = f"demo:{driver_id[:24]}"
    samples: list[TelemetrySample] = []

    for index in range(total_samples):
        is_human = index < human_samples
        human_ratio = index / max(1, human_samples)
        if human_ratio < 1 / 3:
            road_context = "urban"
            weather_context = "dry"
            base_speed = 12.0
        elif human_ratio < 2 / 3:
            road_context = "highway"
            weather_context = "dry"
            base_speed = 28.0
        else:
            road_context = "urban"
            weather_context = "rain"
            base_speed = 9.5

        if not is_human:
            road_context = "highway" if index % 2 else "urban"
            weather_context = "dry"
            base_speed = 25.0 if road_context == "highway" else 11.0

        phase = index / 9.0
        accel_wave = math.sin(phase) * accel_scale
        braking_wave = max(0.0, math.sin(phase + math.pi)) * brake_scale
        longitudinal = accel_wave - braking_wave
        lateral = math.sin(index / 17.0) * lateral_scale
        speed = max(0.0, base_speed + math.sin(index / 21.0) * (1.6 + accel_scale * 0.4))
        braking = longitudinal < -0.35
        accelerator = max(0.0, min(1.0, 0.18 + max(0.0, longitudinal) / 3.2))
        brake_pressure = max(0.0, min(1.0, abs(min(0.0, longitudinal)) / 4.0))

        samples.append(
            TelemetrySample(
                timestamp=origin + timedelta(seconds=index),
                trip_id=trip_id,
                vehicle_id_hash=vehicle_id_hash,
                speed_mps=round(speed, 4),
                longitudinal_accel_mps2=round(longitudinal, 4),
                lateral_accel_mps2=round(lateral, 4),
                accelerator_position=round(accelerator, 4),
                brake_active=braking,
                brake_pressure_normalized=round(brake_pressure, 4),
                driving_mode="human" if is_human else "ads",
                road_context=road_context,
                weather_context=weather_context,
                source="demo_synthetic",
                source_version="1",
                provenance={
                    "synthetic": True,
                    "scenario": scenario,
                    "generator": "drivermemory.demo.v1",
                },
            )
        )

    return samples
