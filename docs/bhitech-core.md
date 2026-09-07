# B-HiTech Core inside DriverMemory

DriverMemory now contains a small domain-neutral platform kernel named `bhitech_core`. It extracts reusable patterns proven in MineLogX AI without importing mining-specific KPIs, schemas, prompts, or compliance logic.

## Reusable primitives

- `identity.py` — namespaced salted pseudonymization.
- `trust.py` — provider-neutral raw/quarantine/approved validation contracts.
- `consent.py` — durable, revocable, purpose-scoped consent grants.
- `audit.py` — append-only audit ledger protected from update/delete at the SQLite layer.
- `agents.py` — provider-neutral advisory-agent context, evidence, confidence, and data-gap contracts.

DriverMemory keeps Tesla signal semantics, canonical driving telemetry, behavioral scoring, and human-vs-ADS attribution in the mobility-specific `drivermemory` package.

## Ingestion flow

```text
OEM / phone / simulator
        |
DriverMemory adapter + normalization
        |
B-HiTech consent gate
        |
B-HiTech trust pipeline
   /              \
approved      quarantined
   |              |
telemetry      audited; not learned
   |
DriverMemory behavior/profile engine
```

Strict consent can be enabled with `DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true`. Consent/audit state uses `DRIVERMEMORY_CONTROL_DB_PATH`; telemetry remains separate. Tesla vehicle identifiers are pseudonymized before persistence.

The package intentionally lives inside DriverMemory first. Once the interfaces are proven across DriverMemory and MineLogX, it can be extracted into a standalone internal B-HiTech package without changing the domain API.
