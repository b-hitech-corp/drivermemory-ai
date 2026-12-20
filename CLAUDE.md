# DriverMemory AI

Read AGENTS.md before changes. DriverMemory is a portable driver-owned behavioral profile and mobility risk data layer. Existing code takes authorized telemetry and produces explainable behavioral features and an eight-dimensional embedding.

## Architecture and current status (2026-12-19)
- Python 3.11+ FastAPI; SaaS entrypoint drivermemory.saas_api:app.
- PostgreSQL tenant storage with row-level security; SQLite for local development.
- Static tenant console in app/; Node 22 for console tests.
- AWS CDK in infra/; optional S3 sanitized trip archive, Glue and Athena.
- Production API documented at https://api.drivermemory.com, hosted on Railway per deployment context.
- AWS migration PR #29 targets 959015414948, us-east-2, developer@drivermemory.com. Deployment not verified. Do not assume master has migrated.
- CI does not run: GitHub reports "account is locked due to a billing issue" on PR #29 and #31 jobs. Code passes locally; an org billing owner must clear the lock.

## Repository map
src/drivermemory/ application; src/bhitech_core/ shared primitives; tests/ Python tests; app/ console; infra/ CDK; migrations/ database; docs/ architecture and operations.

## Commands
- Setup: python -m pip install -e '.[dev,aws]'
- Local API: uvicorn drivermemory.api:app --reload
- Python tests: python -m pytest -q
- Console syntax: node --check app/app.js
- Console tests: node --test app/tests/*.test.cjs
- CDK build: cd infra && npm ci && npm run build
- Local command layer: make test, make check, make setup (see Makefile).
- Infrastructure preview: use the existing CDK runbook, verify account and region first. Never deploy without approval.

## Rules
Follow AGENTS.md. Read docs/architecture.md, docs/driver-behavior-agent.md, docs/saas-tenancy.md and docs/aws-data-lake.md as relevant. Preserve existing APIs and telemetry contracts. Update this file when commands or live status change. Distinguish documented capabilities from tested capabilities. Never declare success without evidence.
