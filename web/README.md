# DriverMemory AI landing page

This directory contains the public DriverMemory AI marketing site. It is intentionally static for the first release: no framework, runtime, package installation, or API dependency is required.

## Preview locally

```bash
cd web
python -m http.server 3000
```

Open `http://localhost:3000`.

## Brand asset

The page expects the canonical logo at:

```text
web/brand/drivermemory-logo.svg
```

If that file is not present, the UI automatically falls back to a text `DRM Ai` wordmark so the page remains usable. Keep the canonical source asset in `assets/brand/` at repository root and copy the web-ready SVG into `web/brand/`.

## Deploy on Vercel

1. Import `b-hitech-corp/drivermemory-ai`.
2. Set **Root Directory** to `web`.
3. Framework preset: **Other** / static.
4. No build command is required.
5. Point the production domain to the deployment.

Recommended split:

- `drivermemory.ai` — landing/product site
- `api.drivermemory.ai` — DriverMemory FastAPI service

## Before production

- Replace `pilot@drivermemory.ai` if a different contact address should receive pilot requests.
- Add the canonical logo file.
- Add analytics only after deciding the consent/privacy policy.
- Add a real lead-capture backend or CRM integration if email-based pilot intake is not sufficient.
- Add Open Graph/social preview artwork after the final brand system is approved.

## Positioning guardrails

The site intentionally does not claim actuarial validation or direct vehicle control. DriverMemory is described as a behavioral identity, personalization, and permissioned data layer. OEM safety systems remain authoritative.
