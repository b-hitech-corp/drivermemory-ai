# Security and Privacy Principles

- Use explicit OAuth/consent for every OEM integration.
- Store secrets in a managed secret store; never in source control.
- Encrypt telemetry and derived profiles in transit and at rest.
- Separate raw trip data from derived portable features.
- Minimize location retention and allow coarse/context-only alternatives where possible.
- Maintain immutable audit records for data grants, exports and revocations.
- Scope insurer access to approved risk features rather than unrestricted trip history by default.
- Treat any future vehicle-control integration as a separately certified safety-critical system, not part of the ordinary data API.
