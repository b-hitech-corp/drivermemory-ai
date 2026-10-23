# DriverMemory Ai

DriverMemory AI is a portable, driver-owned behavioral profile layer for mobility purposes. It learns how a person drives from authorized telemetry and calibration sessions, converts that history into a privacy-preserving behavioral profile, and exposes safe personalization parameters to compatible autonomous vehicles and risk features to authorized insurance workflows.

## What this project does:

- Ingests normalized driving telemetry through a vendor-neutral schema.
- Runs an explainable Driver Behavior Agent over approved human-attributed telemetry.
- Produces a deterministic 8-dimensional behavioral embedding with explicit confidence, coverage, and data gaps.
- Separates human driving from ADS and driver-assist exposure.
- Provides consent, trust validation, pseudonymous identity, and immutable audit primitives.
- Exposes a tenant-aware SaaS API with scoped machine credentials.
- Issues revocable, short-lived credentials bound to a single driver for mobile/API sync without shipping tenant-admin secrets in the app.
- Accepts sanitized phone-trip exports and normalizes GNSS motion evidence on the server with deterministic retry-safe event IDs.
- Supports PostgreSQL tenant storage with explicit tenant IDs and row-level security for telemetry and audit data.
- Includes a Tesla Fleet API adapter boundary for authorized public telemetry integration.
- Keeps autonomous-vehicle actuation outside DriverMemory; OEM safety systems remain authoritative.

## The Local development

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
uvicorn drivermemory.api:app --reload
pytest -q
```

## Tenant SaaS with PostgreSQL

The SaaS entrypoint is `drivermemory.saas_api:app`.

```bash
export DRIVERMEMORY_POSTGRES_PASSWORD="replace-with-a-random-password"
export DRIVERMEMORY_API_KEY_PEPPER="$(openssl rand -hex 32)"
export DRIVERMEMORY_VEHICLE_HASH_SALT="$(openssl rand -hex 32)"
docker compose -f compose.saas.yaml up --build -d
```

On first database initialization, PostgreSQL applies the SQL files under `migrations/`.

Create the first organization:

```bash
export DRIVERMEMORY_DATABASE_URL="postgresql://drivermemory:${DRIVERMEMORY_POSTGRES_PASSWORD}@127.0.0.1:5432/drivermemory"
python scripts/bootstrap_tenant.py --slug b-hitech --name "B-HiTech" --plan pilot
```

The bootstrap command prints a one-time admin API key. Store it securely.

## The SaaS API

Tenant administration and dashboard endpoints:

- `GET /v1/tenant`
- `GET /v1/tenant/summary`
- `GET /v1/tenant/drivers`
- `GET /v1/tenant/api-keys`
- `POST /v1/tenant/api-keys`
- `DELETE /v1/tenant/api-keys/{key_id}`
- `GET /v1/tenant/driver-credentials`
- `POST /v1/tenant/driver-credentials`
- `DELETE /v1/tenant/driver-credentials/{credential_id}`

Driver endpoints remain available behind tenant or driver-scoped authentication:

- `POST /v1/drivers/{driver_id}/consents`
- `GET /v1/drivers/{driver_id}/consents`
- `DELETE /v1/drivers/{driver_id}/consents/{grant_id}`
- `POST /v1/drivers/{driver_id}/telemetry`
- `POST /v1/drivers/{driver_id}/phone-trip/telemetry`
- `POST /v1/integrations/tesla/fleet-telemetry/{driver_id}`
- `GET /v1/drivers/{driver_id}/behavior`
- `GET /v1/drivers/{driver_id}/profile`
- `GET /v1/drivers/{driver_id}/audit`

Tenant machine clients authenticate with:

```text
Authorization: Bearer dm_live_<prefix>.<secret>
```

A tenant administrator can issue a limited mobile credential for one external driver ID. Driver credentials expire after 5 minutes to 24 hours, default to 15 minutes, and are rejected for any other driver or non-driver route:

```text
POST /v1/tenant/driver-credentials
{
  "driver_id": "driver-123",
  "name": "iPhone pilot",
  "ttl_minutes": 15
}
```

The one-time response contains a token with this format:

```text
Authorization: Bearer dm_driver_<prefix>.<secret>
```

The default driver credential scopes are `telemetry:write`, `profile:read`, and `consent:read`. Driver credentials cannot receive `consent:write`, tenant-admin, or audit scopes. An active `telemetry_ingest` consent for that driver must already exist before mobile telemetry is accepted.

### Direct phone-trip sync

The mobile sync endpoint accepts the app's sanitized `drivermemory.phone-trip/1` export directly:

```text
POST /v1/drivers/{driver_id}/phone-trip/telemetry
Authorization: Bearer dm_driver_<prefix>.<secret>
Content-Type: application/json
```

The server validates the phone-trip contract, rejects synthetic/demo uploads, and derives canonical longitudinal/lateral motion only from usable GNSS speed, accuracy, course, and timing pairs. Phone IMU axes are archived as supporting evidence but are not treated as calibrated vehicle-frame evidence. Clip metadata, video, annotations and route coordinates are excluded. PostgreSQL stores durable trip summaries and exposes authenticated trip-history endpoints; S3 keeps the sanitized detailed upload when configured.

Canonical event IDs are deterministic UUID5 values derived from the trip ID and sample timestamp. The telemetry stores ignore primary-key conflicts, so retrying the same trip does not duplicate stored events. `accepted_samples` reports how many canonical samples passed trust validation in that request; `total_samples` is the stored count and is the field to use when checking retry idempotency.

DriverMemory stores only keyed HMAC digests of tenant and driver credential secrets. The mobile app must not contain a long-lived tenant-admin key.

## Tenant console

The static pilot console is under `app/`. Deploy it as a separate Vercel project with Root Directory `app`, ideally at `app.drivermemory.com`.

It shows tenant usage, drivers, human-versus-ADS attribution, behavior confidence, the 8D embedding, context coverage, and API-key administration. During the pilot it uses a tenant API key stored only in browser `sessionStorage`.

## Persistence

SQLite remains available for local development. Set `DRIVERMEMORY_DATABASE_URL` to a PostgreSQL URL for the SaaS service. PostgreSQL stores tenant IDs explicitly and uses RLS for telemetry and audit data.

`DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true` should be enabled for SaaS deployments. Demo endpoints should stay disabled on internet-facing production APIs.

## The Safety boundary

This repository does not implement steering, throttle, or brake actuation. Any OEM integration must use manufacturer-approved interfaces and independently enforce legal and safety constraints.

## Documentation

See `docs/aws-deploy.md` (AWS pilot runbook), `docs/architecture.md`, `docs/aws-mvp-roadmap.md`, `docs/platform-core.md`, `docs/driver-behavior-agent.md`, `docs/p0-data-foundation.md`, `docs/saas-tenancy.md`, `docs/mobile-mvp.md`, and `docs/tesla-gap-analysis.md`.
