# DriverMemory AI agent rules

Read CLAUDE.md and the relevant architecture and agent documentation before editing. Start with a tracked issue, inspect existing code, plan, and use a dedicated branch. Never push directly to master. Keep commits small and use [DRM-NNN] type: imperative summary (72 characters maximum).

## Boundaries
- Edit application code, tests, and documentation within the approved ticket.
- Ask before changing IAM, production configuration, data contracts, retention, dependencies with security impact, or deploying infrastructure.
- Never read or modify secret-bearing .env files, private keys, AWS credentials or infrastructure state; never commit secrets.
- Never bypass failed checks, weaken tenant isolation, or deploy without human approval.
- Use synthetic fixtures for tests. Never send raw telemetry, credentials, or identifying driver data to external AI services.
- Preserve consent, driver attribution, confidence, coverage and deletion guarantees. Do not infer unsupported behavior or claim predictive validity without evidence.
- No vehicle actuation; OEM safety controls remain authoritative.

## Completion
Run relevant tests and checks, document results and blockers, update affected docs, and open a PR for review. Report unrun checks explicitly. Production health checks require authorized access and must not mutate data.
