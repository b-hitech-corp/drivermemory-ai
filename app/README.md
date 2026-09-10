# DriverMemory tenant console

Static account/workspace console intended for `app.drivermemory.com`.
Deploy this directory as a separate Vercel project with Root Directory `app`.
`app/vercel.json` copies only the production HTML, JavaScript, CSS, and branding.

The console uses the SaaS API's HttpOnly session cookie with
`credentials: include`. Its CSRF token remains in memory. Login, registration,
and invitation acceptance use the authenticated session in the successful POST
response; they do not require a redundant `/v1/auth/me` request. Page-load
session restoration still uses `/v1/auth/me`. A signed-out 401 is normal; a 404,
network failure, or server error is displayed instead of silently returning to
login. An optional dashboard failure does not invalidate a working session.

## The API root is not an account-service readiness check

There are two distinct entrypoints:

| Entrypoint | Intended use | Account/session routes |
| --- | --- | --- |
| `drivermemory.api:app` | Local telemetry/demo service | Not installed |
| `drivermemory.saas_api:app` | Accounts and tenant-authenticated API | Installed |

The production container now defaults to the SaaS entrypoint. If the hosting
service overrides the Docker start command, update that override too:

```bash
uvicorn drivermemory.saas_api:app --host 0.0.0.0 --port "${PORT:-8000}"
```

Before restarting, configure persistent storage and the existing required
secrets through the host's secret manager. `DRIVERMEMORY_API_KEY_PEPPER` is
required; configure `DRIVERMEMORY_SESSION_PEPPER` too. Do not rotate existing
peppers merely to apply this fix. Existing credentials/sessions depend on them.
For PostgreSQL, apply migrations `001` through `003` before serving accounts;
fresh `compose.saas.yaml` databases initialize them automatically. Existing
volumes do not rerun initialization migrations. Do not delete a volume to migrate.

The production Docker defaults enforce ingest consent, disable demo endpoints,
set secure cookies, and allow the known DriverMemory web origins. An explicit
hosting environment value overrides these defaults. In production verify:

```text
DRIVERMEMORY_COOKIE_SECURE=true
DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true
DRIVERMEMORY_ENABLE_DEMO=false
DRIVERMEMORY_CORS_ORIGINS=https://app.drivermemory.com,https://drivermemory.com,https://www.drivermemory.com
```

`compose.saas.yaml` retains its local HTTP development cookie setting; set secure
cookies explicitly if using that configuration behind a production HTTPS proxy.
The proxy must preserve `/v1/auth/*` paths and `Set-Cookie`, including on the
registration response. Do not rewrite a missing account route to `/` or treat a
404 as successful authentication.

For an anonymous client, this request should return **401**, not 404:

```bash
curl -i https://api.drivermemory.com/v1/auth/me
```

The deployed `/openapi.json` should list `POST /v1/auth/register`,
`POST /v1/auth/login`, and `GET /v1/auth/me`. A successful root `/` alone does not
confirm these routes exist. After signup, `/v1/tenant/summary` must accept the
browser's session cookie; the UI explicitly distinguishes a created account
from a rejected cookie so the user does not accidentally repeat registration.

## Local account development

Run the SaaS API with local test peppers, development storage, and
`DRIVERMEMORY_COOKIE_SECURE=false`, then serve this directory on port 3000:

```bash
# In the backend terminal, with local environment values configured:
uvicorn drivermemory.saas_api:app --reload
# In another terminal, from the repository root:
python -m http.server 3000 --directory app --bind 127.0.0.1
```

`compose.yaml` explicitly keeps the core/demo service. It cannot support the
account console. Use the SaaS entrypoint or `compose.saas.yaml` for accounts.

## Regression checks

```bash
node --check app/app.js
node --test app/tests/*.test.cjs
# Optional browser checks after installing Playwright and Chromium:
python scripts/verify_console_auth.py
# Or use an already-installed browser:
python scripts/verify_console_auth.py --chromium /usr/bin/chromium
```

The Node suite executes the actual console script with a DOM/HTTP fixture.
Chromium checks inline the actual HTML/CSS/JavaScript and mock `fetch`; they test
form submission, validation, error states, and session transitions at desktop
and phone widths. No real account is created. These checks do not establish live
DNS, proxy routing, cookies, CORS, database readiness, or a successful deployment.
