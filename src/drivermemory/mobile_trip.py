from __future__ import annotations

from datetime import datetime, timezone
import math
import re
from typing import Any
from uuid import UUID, uuid5

from .models import TelemetrySample

PHONE_TRIP_SCHEMA = "drivermemory.phone-trip/1"
PHONE_CONSENT_VERSION = "2026-09-09"
MAX_PHONE_TRIP_SAMPLES = 10_000
MAX_PHONE_TRIP_DURATION_MS = 14_400_000


def _number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def validate_phone_trip(trip: dict[str, Any]) -> None:
    """Validate the exported phone-trip contract before any derivation.

    The phone export may include review annotations and clip metadata, but those
    fields are deliberately not used to create canonical telemetry.
    """
    if not isinstance(trip, dict) or trip.get("schema") != PHONE_TRIP_SCHEMA:
        raise ValueError("Unsupported phone-trip schema")
    if not re.fullmatch(
        r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}",
        str(trip.get("trip_id", "")),
    ):
        raise ValueError("Invalid trip UUID")
    if trip.get("role") not in {"driver", "passenger", "unconfirmed"}:
        raise ValueError("Invalid driver attribution")
    if trip.get("driving_mode") not in {"human", "driver_assist", "ads", "unknown"}:
        raise ValueError("Invalid driving mode")
    if type(trip.get("demo")) is not bool:
        raise ValueError("Explicit demo flag required")

    consent = trip.get("consent")
    if (
        not isinstance(consent, dict)
        or consent.get("telemetry") is not True
        or consent.get("version") != PHONE_CONSENT_VERSION
    ):
        raise ValueError("Explicit, supported telemetry consent receipt required")

    start = trip.get("started_at_ms")
    end = trip.get("ended_at_ms")
    if (
        not _number(start)
        or not _number(end)
        or not 0 <= start <= end <= 4_102_444_800_000
        or end - start > MAX_PHONE_TRIP_DURATION_MS
    ):
        raise ValueError("Invalid trip time range")

    samples = trip.get("samples")
    if not isinstance(samples, list) or len(samples) > MAX_PHONE_TRIP_SAMPLES:
        raise ValueError("Maximum 10000 samples per trip")

    last = -1.0
    for sample in samples:
        if (
            not isinstance(sample, dict)
            or not _number(sample.get("t_ms"))
            or not start <= sample["t_ms"] <= end
            or sample["t_ms"] <= last
        ):
            raise ValueError("Samples must have unique ordered timestamps within the trip")
        last = float(sample["t_ms"])

        for key, maximum in (
            ("speed_mps", 85),
            ("accuracy_m", 10_000),
            ("heading_deg", 359.999999),
        ):
            value = sample.get(key)
            if value is not None and (
                not _number(value) or not 0 <= value <= maximum
            ):
                raise ValueError(f"Invalid {key}")

        for key, maximum in (
            ("accel_phone_mps2", 200),
            ("gyro_phone_rad_s", 100),
        ):
            value = sample.get(key)
            if value is not None and (
                not isinstance(value, dict)
                or any(
                    not _number(value.get(axis)) or abs(value[axis]) > maximum
                    for axis in ("x", "y", "z")
                )
            ):
                raise ValueError(f"Invalid {key}")


def normalize_phone_trip(
    trip: dict[str, Any], *, allow_demo: bool = False
) -> list[TelemetrySample]:
    """Convert a phone export into retry-safe canonical telemetry samples.

    Only usable GNSS speed/course pairs are converted. Raw phone IMU axes are
    retained neither as vehicle-frame evidence nor as canonical telemetry.
    Deterministic UUID5 event IDs make repeated uploads storage-idempotent.
    """
    validate_phone_trip(trip)
    if trip["demo"] and not allow_demo:
        raise ValueError("Synthetic phone trips cannot be uploaded")
    if trip["role"] != "driver":
        return []

    namespace = UUID(trip["trip_id"])
    normalized: list[TelemetrySample] = []
    for first, second in zip(trip["samples"], trip["samples"][1:]):
        dt = (second["t_ms"] - first["t_ms"]) / 1000
        if not 0.5 <= dt <= 5:
            continue
        if any(
            sample.get("speed_mps") is None
            or sample["speed_mps"] < 4.5
            or sample.get("accuracy_m") is None
            or sample["accuracy_m"] > 20
            or sample.get("heading_deg") is None
            for sample in (first, second)
        ):
            continue

        longitudinal = (second["speed_mps"] - first["speed_mps"]) / dt
        turn_degrees = (second["heading_deg"] - first["heading_deg"] + 540) % 360 - 180
        lateral = (
            (first["speed_mps"] + second["speed_mps"])
            / 2
            * math.radians(turn_degrees)
            / dt
        )
        if (
            abs(longitudinal) > 12
            or abs(lateral) > 12
            or abs(turn_degrees / dt) > 35
        ):
            continue

        normalized.append(
            TelemetrySample(
                event_id=uuid5(
                    namespace, f"phone/1/{float(second['t_ms']):.6f}"
                ),
                timestamp=datetime.fromtimestamp(
                    second["t_ms"] / 1000, timezone.utc
                ),
                trip_id=trip["trip_id"],
                vehicle_id_hash=None,
                speed_mps=second["speed_mps"],
                longitudinal_accel_mps2=longitudinal,
                lateral_accel_mps2=lateral,
                accelerator_position=None,
                brake_active=None,
                brake_pressure_normalized=None,
                driving_mode="unknown" if trip["demo"] else trip["driving_mode"],
                road_context="unknown",
                weather_context="unknown",
                source="phone_demo" if trip["demo"] else "phone_gnss_pilot",
                source_version="1",
                provenance={
                    "phone_schema": PHONE_TRIP_SCHEMA,
                    "driver_attribution": "self_reported",
                    "estimated": True,
                    "derivation": "speed_difference_and_course_change",
                    "phone_axes_used_as_vehicle_axes": False,
                    "demo": trip["demo"],
                    "verified_identity": False,
                    "consent_receipt_version": PHONE_CONSENT_VERSION,
                    "insurance_eligible": False,
                },
            )
        )
    return normalized


def canonical_phone_batch(
    trip: dict[str, Any], *, allow_demo: bool = False
) -> dict[str, list[dict[str, Any]]]:
    """Compatibility helper for the review-first CLI bridge."""
    samples = normalize_phone_trip(trip, allow_demo=allow_demo)
    return {"samples": [sample.model_dump(mode="json") for sample in samples]}
