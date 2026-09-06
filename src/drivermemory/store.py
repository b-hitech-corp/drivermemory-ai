from __future__ import annotations

from collections import defaultdict

from .models import TelemetrySample


class InMemoryTelemetryStore:
    def __init__(self) -> None:
        self._samples: dict[str, list[TelemetrySample]] = defaultdict(list)

    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int:
        self._samples[driver_id].extend(samples)
        return len(self._samples[driver_id])

    def get(self, driver_id: str) -> list[TelemetrySample]:
        return list(self._samples.get(driver_id, []))
