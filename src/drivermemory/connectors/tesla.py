from __future__ import annotations

from .base import TelemetryConnector
from drivermemory.models import TelemetrySample


class TeslaFleetTelemetryConnector(TelemetryConnector):
    """Adapter boundary for Tesla Fleet Telemetry.

    Production implementation should consume only Tesla's documented, authorized
    Fleet Telemetry/Fleet API interfaces. This starter intentionally contains no
    vehicle-control or undocumented CAN-bus behavior.
    """

    async def fetch_normalized_samples(self) -> list[TelemetrySample]:
        raise NotImplementedError(
            "Wire an authorized Tesla Fleet Telemetry receiver to the normalized schema."
        )
