from __future__ import annotations

import hashlib
import os
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field

from .base import TelemetryConnector
from drivermemory.models import DrivingMode, TelemetrySample


MPH_TO_MPS = 0.44704


class TeslaFleetTelemetryRecord(BaseModel):
    """DriverMemory receiver contract for decoded Tesla Fleet Telemetry data.

    Tesla's reference Fleet Telemetry server can dispatch decoded vehicle data
    to downstream backends. This model is the narrow boundary between that
    authorized receiver and DriverMemory; it is not Tesla's proprietary wire
    protocol.
    """

    vehicle_id: str = Field(min_length=1, description="VIN or upstream opaque vehicle identifier")
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    signals: dict[str, Any] = Field(min_length=1)
    trip_id: str | None = None
    driving_mode: DrivingMode = "unknown"
    source_version: str | None = None


class TeslaFleetTelemetryBatch(BaseModel):
    records: list[TeslaFleetTelemetryRecord] = Field(min_length=1, max_length=10_000)


class TeslaFleetTelemetryNormalizer:
    """Normalize documented Tesla Fleet Telemetry fields into DriverMemory events.

    Fleet Telemetry is change-based, so records may contain only a subset of
    signals. The normalizer carries the latest known state per vehicle and emits
    an event once speed + both acceleration axes are known.
    """

    CORE_FIELDS = {"VehicleSpeed", "LongitudinalAcceleration", "LateralAcceleration"}

    def __init__(self, vehicle_hash_salt: str | None = None) -> None:
        self.vehicle_hash_salt = vehicle_hash_salt or os.getenv(
            "DRIVERMEMORY_VEHICLE_HASH_SALT", "dev-only-change-me"
        )
        self._state: dict[str, dict[str, Any]] = {}

    def hash_vehicle_id(self, vehicle_id: str) -> str:
        material = f"{self.vehicle_hash_salt}:{vehicle_id}".encode("utf-8")
        return hashlib.sha256(material).hexdigest()

    def normalize_record(self, record: TeslaFleetTelemetryRecord) -> TelemetrySample | None:
        state = self._state.setdefault(record.vehicle_id, {})
        state.update(record.signals)

        if not self.CORE_FIELDS.issubset(state):
            return None

        try:
            speed_mps = max(0.0, float(state["VehicleSpeed"]) * MPH_TO_MPS)
            longitudinal = float(state["LongitudinalAcceleration"])
            lateral = float(state["LateralAcceleration"])
        except (TypeError, ValueError):
            return None

        accelerator_raw = _as_float(state.get("PedalPosition"))
        brake_pressure_raw = _as_float(state.get("BrakePedalPos"))
        brake_active = _as_bool(state.get("BrakePedal"))
        latitude, longitude = _extract_location(state.get("Location"))
        heading = _normalize_heading(_as_float(state.get("GpsHeading")))

        # Tesla documents PedalPosition and BrakePedalPos as real values but does
        # not define them as 0..1 normalized fractions. Preserve the raw values
        # and leave normalized fields unset rather than inventing semantics.
        return TelemetrySample(
            timestamp=record.timestamp,
            trip_id=record.trip_id,
            vehicle_id_hash=self.hash_vehicle_id(record.vehicle_id),
            speed_mps=speed_mps,
            longitudinal_accel_mps2=longitudinal,
            lateral_accel_mps2=lateral,
            accelerator_position=None,
            accelerator_position_raw=accelerator_raw,
            brake_active=brake_active,
            brake_pressure_normalized=None,
            brake_pressure_raw=brake_pressure_raw,
            latitude=latitude,
            longitude=longitude,
            heading_deg=heading,
            driving_mode=record.driving_mode,
            source="tesla_fleet_telemetry",
            source_version=record.source_version,
            provenance={
                "adapter": "tesla_fleet_telemetry",
                "signals_present": sorted(record.signals.keys()),
                "vehicle_id_retained": False,
                "speed_source_unit": "mph",
            },
        )

    def normalize_batch(self, records: list[TeslaFleetTelemetryRecord]) -> list[TelemetrySample]:
        samples: list[TelemetrySample] = []
        for record in records:
            sample = self.normalize_record(record)
            if sample is not None:
                samples.append(sample)
        return samples


class TeslaFleetTelemetryConnector(TelemetryConnector):
    """Read-only adapter boundary for authorized Tesla Fleet Telemetry."""

    async def fetch_normalized_samples(self) -> list[TelemetrySample]:
        raise NotImplementedError(
            "Run Tesla's authorized Fleet Telemetry receiver and forward decoded records "
            "to DriverMemory's Tesla ingestion endpoint."
        )


def _as_float(value: Any) -> float | None:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if value in (0, 1, "0", "1"):
        return bool(int(value))
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "yes", "on"}:
            return True
        if normalized in {"false", "no", "off"}:
            return False
    return None


def _extract_location(value: Any) -> tuple[float | None, float | None]:
    if not isinstance(value, dict):
        return None, None
    lat = _as_float(value.get("latitude", value.get("lat")))
    lon = _as_float(value.get("longitude", value.get("lon")))
    if lat is not None and not -90 <= lat <= 90:
        lat = None
    if lon is not None and not -180 <= lon <= 180:
        lon = None
    return lat, lon


def _normalize_heading(value: float | None) -> float | None:
    if value is None:
        return None
    return value % 360.0
