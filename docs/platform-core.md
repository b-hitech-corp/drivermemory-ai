# DriverMemory Platform Core

## Purpose

DriverMemory separates mobility-specific intelligence from common platform services. The `src/bhitech_core/` package provides the infrastructure primitives required to operate DriverMemory safely and consistently without embedding product-specific behavior into shared services.

## Responsibilities

`src/bhitech_core/` currently provides:

- pseudonymous identity helpers
- trust validation contracts
- durable, revocable consent grants
- append-only audit events
- provider-neutral advisory-agent context, evidence, confidence, and data-gap contracts

## DriverMemory responsibilities

`src/drivermemory/` owns all mobility-specific behavior, including:

- canonical driver telemetry semantics
- OEM adapter behavior and source normalization
- driver-vs-automation attribution
- behavior feature extraction
- context-specific profiles
- the portable behavioral embedding
- insurance and personalization outputs

## Data flow

```text
OEM / phone / simulator
        |
        v
DriverMemory adapter + normalization
        |
        v
Consent gate
        |
        v
Trust validation
     /      \
approved   quarantined
   |          |
   v          v
telemetry   audited; not used for learning
 store
   |
   v
Driver Behavior Agent
   |
   v
DriverMemory Profile / derived outputs
```

Every ingestion decision can be written to the immutable audit ledger. Vehicle identifiers are pseudonymized before persistence. Behavior analysis reports evidence, confidence, and data gaps through the shared advisory-agent contract.

## Production configuration

Production deployments should set:

```bash
DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true
DRIVERMEMORY_CONTROL_DB_PATH=/secure/path/drivermemory-control.sqlite3
DRIVERMEMORY_VEHICLE_HASH_SALT=<secret-random-value>
```

## Design rule

The platform core should stay domain-neutral. Any concept that describes driving style, driver risk, OEM behavior, road context, autonomous-driving attribution, or mobility personalization belongs in `src/drivermemory/`, not in `src/bhitech_core/`.
