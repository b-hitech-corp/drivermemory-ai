# DriverMemory SaaS tenancy

DriverMemory 0.7 provides an organization-aware SaaS boundary and a PostgreSQL-backed tenant data plane. Each authenticated organization has isolated access to its own driver telemetry, consent records, behavioral profiles, and audit history.

Every protected `/v1/...` request is resolved to an organization before driver data is accessed. The SaaS API can run against SQLite for local tests or PostgreSQL through `DRIVERMEMORY_DATABASE_URL`.

## Tenant isolation

The same external driver identifier can exist in more than one organization without sharing data. Public API responses continue to show the external driver identifier.

In SQLite development mode, the internal storage key is tenant scoped. In PostgreSQL mode, tenant ID and external driver ID are stored in separate columns. Telemetry and audit tables have PostgreSQL row-level security policies requiring the transaction `app.tenant_id` to match the row tenant.

Tesla Fleet Telemetry state and vehicle pseudonymization remain tenant scoped so one organization's upstream vehicle identity is not intentionally correlatable with another organization's.

## SaaS control plane

The control plane includes organization records, plan/status, scoped machine credentials, HMAC-digested API-key secrets, key rotation/revocation, tenant-aware driver access, consent and audit isolation, tenant usage summary, and driver listing endpoints.

## PostgreSQL schema

`migrations/001_tenant_saas.sql` creates `tenants`, `tenant_api_keys`, `telemetry_events`, `consent_grants`, and `audit_events`. All data-plane tables carry `tenant_id`.

`migrations/002_tenant_rls.sql` enables and forces PostgreSQL RLS for telemetry and audit data. The application sets the tenant context inside each database transaction before accessing those tables.

Consent grants also carry explicit tenant IDs and subject-based reads are tenant filtered. The current grant-ID revoke path additionally verifies the authenticated tenant-scoped driver before applying a revocation.

## Tenant dashboard

The static pilot console is in `app/` and can be deployed as its own Vercel project at `app.drivermemory.com`.

It provides tenant plan/status, driver counts, telemetry volume, human-versus-ADS totals, personalization-ready profile counts, driver-level confidence, the 8D behavioral embedding, context coverage, and API-key administration when the current credential has `tenant:admin`.

The pilot console keeps the supplied tenant API key in browser `sessionStorage`, not persistent local storage. End-user login and organization membership should replace this connect screen before self-service commercial launch.

## Local PostgreSQL SaaS

```bash
export DRIVERMEMORY_POSTGRES_PASSWORD="replace-with-a-random-password"
export DRIVERMEMORY_API_KEY_PEPPER="$(openssl rand -hex 32)"
export DRIVERMEMORY_VEHICLE_HASH_SALT="$(openssl rand -hex 32)"
docker compose -f compose.saas.yaml up --build -d
```

Then bootstrap a tenant:

```bash
export DRIVERMEMORY_DATABASE_URL="postgresql://drivermemory:${DRIVERMEMORY_POSTGRES_PASSWORD}@127.0.0.1:5432/drivermemory"
python scripts/bootstrap_tenant.py --slug b-hitech --name "B-HiTech" --plan pilot
```

## Remaining production SaaS work

The tenant boundary and PostgreSQL data plane are now present. A commercial self-service SaaS still needs end-user login and organization membership, billing and plan entitlements, rate limits and usage metering, managed migrations/backups/restore drills, secret-manager integration, centralized observability, data retention/export/deletion workflows, and stored/materialized profile snapshots for efficient large-tenant dashboards.

The 0.7 architecture is appropriate for a controlled multi-tenant pilot and POC while those commercial layers are added.
