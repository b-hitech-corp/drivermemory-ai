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

## Current implementation

- Durable SQLite telemetry persistence behind a `TelemetryStore` interface.
- Canonical telemetry event schema v0.2 with provenance and explicit driving-mode attribution.
- Authorized Tesla Fleet Telemetry normalization endpoint.
- Namespaced salted vehicle-identifier hashing through `bhitech_core.identity`.
- Purpose-scoped consent grants and revocation.
- Raw/quarantine/approved trust-gate contract before learning.
- Append-only audit events protected from update/delete at the database layer.
- No actuation path.

## MVP services

- Identity and consent service
- Telemetry ingestion gateway
- Normalization/event pipeline
- Feature store
- Driver profile/embedding service
- Confidence and coverage service
- Insurance feature API
- OEM personalization API
- Audit and revocation service

## Safety architecture

- No direct third-party steering/throttle/brake actuation in the platform core.
- Preferences are descriptive and bounded.
- Unsafe learned habits are never copied as required behavior.
- OEM/legal constraints override user preference.
- Human-driven exposure and autonomous-system exposure are separately attributed for insurance analytics.
