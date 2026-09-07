# DriverMemory MVP demo

The current MVP backend is designed to prove the product loop without claiming certified autonomous control or actuarial readiness.

## Demo loop

1. Start the API with demo mode enabled.
2. Seed a synthetic driver with human and ADS telemetry.
3. Show that telemetry is stored and trust checked.
4. Open the behavior endpoint and show context specific behavior, confidence, coverage, and the 8D embedding.
5. Show that ADS samples are visible in coverage but excluded from the human embedding.
6. Open the profile endpoint and show readiness for personalization.
7. Open consent and audit endpoints to demonstrate permissioning and provenance.

## Run locally

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
export DRIVERMEMORY_ENABLE_DEMO=true
export DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true
uvicorn drivermemory.api:app --reload
```

Open `http://127.0.0.1:8000/docs` for the interactive API. In another terminal run:

```bash
python scripts/smoke_test.py
```

## Docker

```bash
docker compose up --build
```

## Demo scenarios

`POST /v1/demo/drivers/{driver_id}/seed` accepts `calm`, `balanced`, or `assertive`. The generator creates urban dry, highway dry, and urban rain human driving coverage plus an optional ADS segment. Demo endpoints are disabled unless `DRIVERMEMORY_ENABLE_DEMO=true`.

## What this proves

- portable driver profile structure
- human versus ADS attribution separation
- context aware behavior learning
- confidence and data gap reporting
- consent gating
- trust validation
- immutable audit trail
- deterministic behavioral embedding

## What it does not yet prove

- actuarial validity for insurance pricing
- production authentication and authorization
- real OEM personalization integration
- production grade streaming and storage scale
- certified autonomous vehicle control
