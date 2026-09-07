# DriverMemory AI

DriverMemory AI is a portable, driver-owned behavioral profile layer for mobility. It learns how a person drives from authorized telemetry and calibration sessions, converts that history into a privacy-preserving behavioral profile, and exposes safe personalization parameters to compatible autonomous vehicles and risk features to authorized insurance workflows.

## Platform foundation

DriverMemory includes a domain-neutral internal platform layer under `src/bhitech_core/` for consent, trust gating, pseudonymous identity, immutable audit, and provider-neutral advisory-agent contracts. These primitives support the DriverMemory product without mixing mobility logic into infrastructure code.

See `docs/platform-core.md`.

## What this project does

- Ingests normalized driving telemetry through a vendor-neutral schema.
- Runs an explainable Driver Behavior Agent over approved human-attributed telemetry.
- Produces context-specific acceleration, braking, smoothness, stability, engagement, and lateral-intensity features.
- Produces a deterministic 8-dimensional behavioral embedding with explicit confidence, coverage, and data gaps.
- Exposes a FastAPI service for telemetry ingestion, behavior analysis, and profile retrieval.
- Includes a Tesla Fleet API adapter boundary for authorized, public telemetry integration.
- Keeps autonomous-vehicle actuation outside this service. DriverMemory produces preferences and risk features; the vehicle OEM remains responsible for safety-critical control.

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

## The API

- `POST /v1/drivers/{driver_id}/consents` — grant purpose-scoped consent.
- `GET /v1/drivers/{driver_id}/consents` — inspect consent grants.
- `DELETE /v1/drivers/{driver_id}/consents/{grant_id}` — revoke a consent grant.
- `POST /v1/drivers/{driver_id}/telemetry` — ingest canonical normalized samples through consent/trust/audit orchestration.
- `POST /v1/integrations/tesla/fleet-telemetry/{driver_id}` — ingest decoded Tesla Fleet Telemetry records and normalize them into DriverMemory events.
- `GET /v1/drivers/{driver_id}/behavior` — return context profiles, confidence/coverage, data gaps, and the versioned behavioral embedding.
- `GET /v1/drivers/{driver_id}/profile` — return the compatibility profile enriched with the behavioral embedding and context profiles.
- `GET /health` — health and component version check.

Telemetry persists in SQLite. Set `DRIVERMEMORY_DB_PATH` to choose the telemetry database location; the default is `data/drivermemory.sqlite3`. Consent and audit use `DRIVERMEMORY_CONTROL_DB_PATH` (default `data/drivermemory-control.sqlite3`). Set `DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true` for strict ingestion consent enforcement. Tesla vehicle identifiers are namespaced, salted, and hashed before persistence.

## The Documentation

See `docs/architecture.md`, `docs/platform-core.md`, `docs/driver-behavior-agent.md`, `docs/p0-data-foundation.md`, and `docs/tesla-gap-analysis.md`.
