from __future__ import annotations

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .connectors.tesla import TeslaFleetTelemetryBatch, TeslaFleetTelemetryNormalizer
from .models import DriverBehaviorProfile, TelemetrySample
from .scoring import build_profile
from .store import SQLiteTelemetryStore, TelemetryStore


class TelemetryBatch(BaseModel):
    samples: list[TelemetrySample] = Field(min_length=1, max_length=10_000)


def create_app(
    telemetry_store: TelemetryStore | None = None,
    tesla_normalizer: TeslaFleetTelemetryNormalizer | None = None,
) -> FastAPI:
    app = FastAPI(title="DriverMemory AI", version="0.2.0")
    store = telemetry_store or SQLiteTelemetryStore()
    normalizer = tesla_normalizer or TeslaFleetTelemetryNormalizer()

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "storage": "sqlite"}

    @app.post("/v1/drivers/{driver_id}/telemetry")
    def ingest_telemetry(driver_id: str, batch: TelemetryBatch) -> dict[str, int | str]:
        total = store.add(driver_id, batch.samples)
        return {"driver_id": driver_id, "accepted": len(batch.samples), "total_samples": total}

    @app.post("/v1/integrations/tesla/fleet-telemetry/{driver_id}")
    def ingest_tesla_fleet_telemetry(
        driver_id: str, batch: TeslaFleetTelemetryBatch
    ) -> dict[str, int | str]:
        samples = normalizer.normalize_batch(batch.records)
        total = store.add(driver_id, samples) if samples else store.count(driver_id)
        return {
            "driver_id": driver_id,
            "accepted_records": len(batch.records),
            "emitted_samples": len(samples),
            "total_samples": total,
        }

    @app.get("/v1/drivers/{driver_id}/profile", response_model=DriverBehaviorProfile)
    def get_profile(driver_id: str) -> DriverBehaviorProfile:
        samples = store.get(driver_id)
        if not samples:
            raise HTTPException(status_code=404, detail="No telemetry for this driver")
        return build_profile(driver_id, samples)

    return app


app = create_app()
