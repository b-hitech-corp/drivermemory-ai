# B-HiTech Core inside DriverMemory

## Why this exists

DriverMemory contains a small domain-neutral platform kernel named `bhitech_core`. It extracts reusable patterns already proven in MineLogX AI without importing mining-specific KPIs, schemas, prompts, or compliance logic.

## What is reusable today

`src/bhitech_core/` contains identity pseudonymization, trust validation contracts, durable consent grants, append-only audit, and provider-neutral advisory-agent context/evidence/confidence contracts.

## DriverMemory integration

DriverMemory keeps mobility-specific behavior in `src/drivermemory/`: Tesla signal semantics, canonical driver telemetry, driver-specific trust rules, the Driver Behavior Agent and portable embedding, and human-vs-ADS attribution semantics.

The ingestion path is:

```text
OEM / phone / simulator
        |
        v
DriverMemory adapter + normalization
        |
        v
B-HiTech consent gate
        |
        v
B-HiTech trust pipeline
     /      \
approved   quarantined
   |          |
   v          v
telemetry   counted/audited; not used for learning
 store
   |
   v
DriverMemory Behavior Agent + profile engine
```

Every ingestion decision can be written to the immutable audit ledger. Tesla vehicle identifiers are pseudonymized before persistence. Behavior analysis conforms to the `bhitech_core.agents.AdvisoryAgent` shape and reports evidence, confidence, and data gaps.

## Production switch

Production deployments should set:

```bash
DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true
DRIVERMEMORY_CONTROL_DB_PATH=/secure/path/drivermemory-control.sqlite3
DRIVERMEMORY_VEHICLE_HASH_SALT=<secret-random-value>
```

## Extraction path

This package intentionally lives inside the DriverMemory repository first so the interface can stabilize against a real second vertical. Once MineLogX adopts the same interfaces, `bhitech_core` can be extracted into a dedicated internal package/repository without changing DriverMemory's domain API.
