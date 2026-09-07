# DriverMemory AI

DriverMemory AI is a portable, driver-owned behavioral profile layer for mobility. It learns how a person drives from authorized telemetry and calibration sessions, converts that history into a privacy-preserving behavioral profile, and exposes safe personalization parameters to compatible autonomous vehicles and risk features to authorized insurance workflows.

## Shared platform foundation

DriverMemory now embeds a reusable `bhitech_core` kernel extracted from platform patterns already proven in MineLogX AI: consent, trust gating, pseudonymous identity, immutable audit, and provider-neutral advisory-agent contracts. Mining-specific logic is not copied into DriverMemory; only domain-neutral infrastructure patterns are reused.

See `docs/bhitech-core.md`.

## What this starter does

- Ingests normalized driving telemetry through a vendor-neutral schema.
- Computes an initial behavioral profile for acceleration, braking, smoothness, and cornering.
- Tracks confidence instead of pretending a short sample is complete.
- Exposes a FastAPI service for telemetry ingestion and profile retrieval.
- Includes a Tesla Fleet API adapter boundary for authorized, public telemetry integration.
- Keeps autonomous-vehicle actuation outside this service.

## Safety boundary

This repository intentionally does **not** implement steering, throttle, or brake actuation. Any future OEM integration must use manufacturer-approved, certified interfaces and enforce legal and safety constraints independently of DriverMemory preferences.

## Quick start

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
uvicorn drivermemory.api:app --reload
```

Run tests with `pytest`.

## API

- `POST /v1/drivers/{driver_id}/consents` — grant purpose-scoped consent.
- `GET /v1/drivers/{driver_id}/consents` — inspect consent grants.
- `DELETE /v1/drivers/{driver_id}/consents/{grant_id}` — revoke consent.
- `POST /v1/drivers/{driver_id}/telemetry` — canonical ingestion through consent/trust/audit orchestration.
- `POST /v1/integrations/tesla/fleet-telemetry/{driver_id}` — authorized Tesla Fleet Telemetry normalization and ingestion.
- `GET /v1/drivers/{driver_id}/profile` — calculate the MVP behavioral profile.
- `GET /health` — health and platform-core status.

Telemetry uses `DRIVERMEMORY_DB_PATH` (default `data/drivermemory.sqlite3`). Consent/audit uses `DRIVERMEMORY_CONTROL_DB_PATH` (default `data/drivermemory-control.sqlite3`). Set `DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true` for strict ingestion consent enforcement. Tesla vehicle identifiers are namespaced, salted, and hashed before persistence.

## Roadmap

See `docs/architecture.md`, `docs/bhitech-core.md`, `docs/p0-data-foundation.md`, and `docs/tesla-gap-analysis.md`.
