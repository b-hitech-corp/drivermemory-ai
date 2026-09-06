from __future__ import annotations

from abc import ABC, abstractmethod

from drivermemory.models import TelemetrySample


class TelemetryConnector(ABC):
    """Read-only ingestion boundary for authorized vehicle/sensor data."""

    @abstractmethod
    async def fetch_normalized_samples(self) -> list[TelemetrySample]:
        raise NotImplementedError
