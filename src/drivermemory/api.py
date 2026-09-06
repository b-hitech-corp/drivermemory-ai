from __future__ import annotations

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .models import DriverBehaviorProfile, TelemetrySample
from .scoring import build_profile
from .store import InMemoryTelemetryStore

app = FastAPI(title="DriverMemory AI", version="0.1.0")
store = InMemoryTelemetryStore()


class TelemetryBatch(BaseModel):
    samples: list[TelemetrySample] = Field(min_length=1, max_length=10_000)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/drivers/{driver_id}/telemetry")
def ingest_telemetry(driver_id: str, batch: TelemetryBatch) -> dict[str, int | str]:
    total = store.add(driver_id, batch.samples)
    return {"driver_id": driver_id, "accepted": len(batch.samples), "total_samples": total}


@app.get("/v1/drivers/{driver_id}/profile", response_model=DriverBehaviorProfile)
def get_profile(driver_id: str) -> DriverBehaviorProfile:
    samples = store.get(driver_id)
    if not samples:
        raise HTTPException(status_code=404, detail="No telemetry for this driver")
    return build_profile(driver_id, samples)
