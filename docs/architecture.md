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

## P0 implementation status

- Durable SQLite telemetry persistence behind a `TelemetryStore` interface.
- Canonical telemetry event schema v0.2 with provenance and explicit driving-mode attribution.
- Authorized Tesla Fleet Telemetry normalization endpoint.
- Salted vehicle-identifier hashing before storage.
- No actuation path.

See `p0-data-foundation.md` for the implementation contract.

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

## Driver learning model

The production model should learn `context -> driver decision -> outcome`, not simple averages. Example contexts include highway/dry, highway/rain, urban/night and merge events. A short onboarding period can produce a provisional profile, while confidence continues to increase with observed diversity and time.

## Safety architecture

- No direct third-party steering/throttle/brake actuation in the platform core.
- Preferences are descriptive and bounded.
- Unsafe learned habits are never copied as required behavior.
- OEM/legal constraints override user preference.
- Human-driven exposure and autonomous-system exposure are separately attributed for insurance analytics.

## Data ownership

Raw telemetry should be segregated from portable derived features. The user should be able to revoke an integration, export the portable profile, delete eligible raw history, and grant time-bounded scopes to insurers/OEMs.
