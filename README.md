# DriverMemory AI

DriverMemory AI is a portable, driver-owned behavioral profile layer for mobility. It learns how a person drives from authorized telemetry and calibration sessions, converts that history into a privacy-preserving behavioral profile, and exposes safe personalization parameters to compatible autonomous vehicles and risk features to authorized insurance workflows.

## What this starter does

- Ingests normalized driving telemetry through a vendor-neutral schema.
- Computes an initial behavioral profile for acceleration, braking, smoothness, and cornering.
- Tracks confidence instead of pretending a short sample is complete.
- Exposes a FastAPI service for telemetry ingestion and profile retrieval.
- Includes a Tesla Fleet API adapter boundary for authorized, public telemetry integration.
- Keeps autonomous-vehicle actuation outside this service. DriverMemory produces preferences and risk features; the vehicle OEM remains responsible for safety-critical control.

## Why this is different from Tesla today

Tesla currently offers Fleet API/Fleet Telemetry, secure third-party authorization and commands, and Tesla Profiles that sync selected preferences across supported Tesla vehicles. DriverMemory is designed around gaps that are not exposed as a public cross-OEM product today:

1. Driver-owned behavioral identity that is portable across manufacturers.
2. Learning from real driving behavior rather than only storing vehicle settings.
3. Context-conditioned driving-style embeddings with confidence by scenario.
4. A neutral insurance-risk interface tied to the human's demonstrated driving exposure.
5. A standardized OEM personalization contract that never requires third-party direct steering/throttle/brake control.
6. User-controlled consent, export, revocation, and separation of raw telemetry from derived profile data.

## Safety boundary

This repository intentionally does **not** implement steering, throttle, or brake actuation. Any future OEM integration must use manufacturer-approved, certified interfaces and enforce legal and safety constraints independently of DriverMemory preferences.

## Quick start

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
uvicorn drivermemory.api:app --reload
```

Run tests:

```bash
pytest
```

## Initial API

- `POST /v1/drivers/{driver_id}/telemetry` — ingest canonical normalized samples.
- `POST /v1/integrations/tesla/fleet-telemetry/{driver_id}` — ingest decoded, authorized Tesla Fleet Telemetry records and normalize them into DriverMemory events.
- `GET /v1/drivers/{driver_id}/profile` — calculate and return an MVP behavioral profile.
- `GET /health` — health/storage health check.

Telemetry now persists in SQLite. Set `DRIVERMEMORY_DB_PATH` to choose the database location; the default is `data/drivermemory.sqlite3`. Tesla vehicle identifiers are salted and hashed before persistence.

## Roadmap

See `docs/architecture.md`, `docs/p0-data-foundation.md`, and `docs/tesla-gap-analysis.md`.
