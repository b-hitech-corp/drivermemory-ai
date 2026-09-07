# DriverMemory SaaS tenancy

DriverMemory 0.6 introduces an organization-aware SaaS boundary. Each authenticated organization has isolated access to its own driver telemetry, consent records, behavioral profiles, and audit history.

The application supports a local-development mode and a tenant-authenticated mode. In tenant mode, every protected `/v1/...` request is resolved to an organization before driver data is accessed.

## Tenant isolation

The same external driver identifier can exist in more than one organization without sharing data. Public API responses continue to show the external driver identifier, while internal storage keys are tenant-scoped.

Tesla Fleet Telemetry state and vehicle pseudonymization are also tenant-scoped so one organization's upstream vehicle identity is not intentionally correlatable with another organization's.

## SaaS control plane

The first SaaS control plane includes:

- organization records
- organization plans and status
- scoped machine-to-machine credentials
- key rotation and revocation
- tenant administration audit events
- tenant-aware driver access
- consent and audit isolation

## Production boundary

SQLite remains a development and pilot persistence layer. Before commercial internet-scale launch, migrate telemetry, tenant, consent, and audit persistence to PostgreSQL with explicit tenant columns and database-enforced isolation controls.

The next production pieces are:

1. PostgreSQL plus schema migrations and backups.
2. End-user login and organization membership through an identity provider.
3. Stripe billing and plan entitlements.
4. Gateway or Redis-backed rate limits and usage quotas.
5. Secret manager integration and rotation policy.
6. Central observability, alerts, and tenant-aware usage metering.
7. Data retention and deletion workflows.

This tenant model is appropriate for OEM, insurer, fleet, and pilot partner integrations while those production services are added.
