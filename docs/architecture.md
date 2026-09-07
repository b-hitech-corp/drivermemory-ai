# DriverMemory AI Architecture

## Product boundary

DriverMemory is a data and personalization layer, not a replacement autonomous-driving controller. It learns a behavioral representation from authorized driving observations and exposes constrained preferences to OEM systems.

## Core flow

1. **Capture** — authorized vehicle telemetry, phone IMU/GPS, optional calibration hardware and simulator sessions.
2. **Normalize** — convert vendor-specific inputs into a common event model.
3. **Contextualize** — tag road class, weather, traffic state and driver/automation mode when available.
4. **Learn** — build context-specific features and an embedding with confidence per scenario.
5. **Separate outputs** — human risk features, passenger personalization preferences and model-confidence metadata remain distinct.
6. **Consent gateway** — release only the minimum derived data required by an insurer or OEM.
7. **OEM adapter** — translate portable preferences into manufacturer-supported controls, always inside the OEM safety envelope.

## Reusable B-HiTech platform kernel

DriverMemory consumes domain-neutral primitives from `src/bhitech_core/`: consent grants, trust gating, pseudonymous identity, immutable audit, and advisory-agent contracts. This follows the reusable platform pattern established in MineLogX while leaving mining-specific schemas/KPIs behind.

## Implementation status

- Durable SQLite telemetry persistence behind a `TelemetryStore` interface.
- Canonical telemetry event schema v0.2 with provenance and explicit driving-mode attribution.
- Authorized Tesla Fleet Telemetry normalization endpoint.
- Namespaced salted vehicle-identifier hashing before storage via `bhitech_core.identity`.
- Purpose-scoped consent grants and revocation.
- Raw/quarantine/approved trust-gate contract before learning.
- Append-only audit events protected from update/delete at the database layer.
- Explainable Driver Behavior Agent with context segmentation, confidence/coverage, and embedding `dm-behavior-8-v0.1`.
- Strict human-driving attribution: ADS, driver-assist, and unknown samples do not train the human embedding.
- No actuation path.

## Driver learning model

The first implemented learning layer is `DriverBehaviorAgent` v0.1. It segments approved human telemetry by road/weather context and produces eight deterministic normalized behavior dimensions plus confidence, coverage, and data gaps. See `driver-behavior-agent.md`.

This is the foundation for the production objective: learn `context -> driver decision -> outcome`, not simple averages. Future context enrichment should add traffic state, maneuver class, time-of-day, road geometry, following distance, and other signals as they become available.

## Safety architecture

- No direct third-party steering/throttle/brake actuation in the platform core.
- Preferences are descriptive and bounded.
- Unsafe learned habits are never copied as required behavior.
- OEM/legal constraints override user preference.
- Human-driven exposure and autonomous-system exposure are separately attributed for insurance analytics.

## Data ownership

Raw telemetry should be segregated from portable derived features. The user should be able to revoke an integration, export the portable profile, delete eligible raw history, and grant time-bounded scopes to insurers/OEMs.
