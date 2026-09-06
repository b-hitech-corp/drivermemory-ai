# P0 Data Foundation

## Scope

This milestone moves DriverMemory from an in-memory prototype to a durable, auditable telemetry service and adds the first authorized OEM adapter boundary for Tesla Fleet Telemetry.

## Persistence

The MVP uses SQLite at `DRIVERMEMORY_DB_PATH` (default `data/drivermemory.sqlite3`). The table is append-oriented and keyed by `event_id`, so retried batches are idempotent. Indexes support driver/time, vehicle/time, and driver/driving-mode queries.

SQLite is a deliberate MVP choice. It removes the risk of losing every learned profile on process restart without introducing external infrastructure. A production deployment can replace the store behind the `TelemetryStore` protocol with PostgreSQL/Timescale or a streaming warehouse.

## Canonical telemetry event v0.2

The canonical event separates:

- SI-normalized motion values (`speed_mps`, acceleration axes).
- Source-native pedal/brake readings when OEM semantics are not defined as normalized fractions.
- Pseudonymous vehicle identity (`vehicle_id_hash`).
- Optional location, trip, and heading context.
- `driving_mode`: `human`, `driver_assist`, `ads`, or `unknown`.
- Source/provenance metadata for auditability.

The `driving_mode` field is intentionally explicit. DriverMemory must not use a passenger's human-driving risk score for autonomous-system exposure merely because both came from the same vehicle.

## Tesla Fleet Telemetry adapter

Endpoint:

`POST /v1/integrations/tesla/fleet-telemetry/{driver_id}`

The endpoint accepts decoded records from an authorized Tesla Fleet Telemetry receiver/dispatcher and normalizes documented signals such as:

- `VehicleSpeed` (Tesla documents mph; DriverMemory converts to m/s)
- `LongitudinalAcceleration` (m/s^2)
- `LateralAcceleration` (m/s^2)
- `PedalPosition` (retained as raw unless a normalized contract is available)
- `BrakePedal`
- `BrakePedalPos` (retained as raw master-cylinder pressure)
- `Location`
- `GpsHeading` when available

Fleet Telemetry is change-based. The normalizer therefore keeps a latest-value cache per vehicle and emits a canonical sample once speed and both acceleration axes are known.

## Privacy behavior

The raw VIN/vehicle identifier is used only to derive a salted SHA-256 pseudonym and is not written to the telemetry table. Raw location remains optional and can later be subject to stricter retention than derived behavioral features.

## Safety boundary

This adapter is read-only. It does not call steering, brake, accelerator, or autonomous-driving actuation commands. DriverMemory remains a behavioral data and preference layer; safety-critical control stays with the vehicle/OEM-certified stack.
