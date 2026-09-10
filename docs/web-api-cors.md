# Web console: signed-out state versus an API connection error

A generic browser fetch error is not proof of a CORS problem: DNS, TLS, an
unavailable service, or an upstream proxy can produce the same message.
Inspect the actual status and response headers before naming the live cause.

## Confirmed code defect

The core factory added CORSMiddleware, then the SaaS factory added
TenantIsolationMiddleware outside it. A request rejected early by authentication
or authorization never reached CORS. Thus an API could have a healthy `/` and
successful OPTIONS preflight while `/v1/auth/me` returned 401 without
Access-Control-Allow-Origin. The browser hides that response from JavaScript,
which reports a network failure instead of the normal signed-out state.

The default origin list also omitted `https://app.drivermemory.com`.

`CorsFastAPI` now wraps the completed middleware stack, outside authentication
and ServerErrorMiddleware. Routes and the FastAPI factory interface are
unchanged. A 401 stays 401, a CSRF/scope denial stays 403, and an unhandled
exception stays 500; trusted browsers can now read those statuses. No exception
traceback, auth bypass, wildcard-origin credential access, or frontend
`no-cors` workaround is introduced.

## Deploy the API, not just the static console

Merge the CORS fix and rebuild/redeploy the API service serving
`api.drivermemory.com`. Restarting only the Vercel frontend cannot change backend
response headers. Keep the SaaS entrypoint and existing secrets/storage:

```bash
uvicorn drivermemory.saas_api:app --host 0.0.0.0 --port "${PORT:-8000}"
```

Verify the host's non-secret origin setting includes the exact frontend origin:

```text
DRIVERMEMORY_CORS_ORIGINS=https://app.drivermemory.com,https://drivermemory.com,https://www.drivermemory.com
DRIVERMEMORY_COOKIE_SECURE=true
```

An explicitly configured list overrides defaults. It is not silently expanded.
An explicitly empty list disables cross-origin access. Whitespace, duplicate
entries, and trailing slashes are normalized. `*` is rejected because the
console uses credentials. Keep any other explicitly authorized deployment
origins when updating the setting; do not broadly allow all preview domains.

No database migration or secret rotation is required by this CORS change.
If the API was not successfully deployed with its existing required secrets
and migrations, resolve that separate startup issue first.

## Anonymous deployment smoke checks (no password or token needed)

```bash
curl -i --max-time 20 'https://api.drivermemory.com/v1/auth/me' \
  -H 'Origin: https://app.drivermemory.com'
```

Expected: status **401**, JSON `Authentication required`, plus:

```text
Access-Control-Allow-Origin: https://app.drivermemory.com
Access-Control-Allow-Credentials: true
Vary: Origin
```

```bash
curl -i --max-time 20 -X OPTIONS 'https://api.drivermemory.com/v1/auth/register' \
  -H 'Origin: https://app.drivermemory.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type,x-csrf-token'
```

Expected: status **200**, the same origin/credentials headers, and allowed
request headers containing Content-Type and X-CSRF-Token. A preflight passing
alone is insufficient: the actual 401/403 responses also need these headers.

An untrusted origin must not receive Access-Control-Allow-Origin. Never return
200 or remove authentication just to hide the signed-out 401.

Interpret other outcomes separately:

- DNS/TLS or connection failure: investigate hostname, certificate, and hosting.
- 502/503: investigate the API process/startup and reverse proxy logs.
- 404: verify the SaaS entrypoint and unchanged `/v1/auth/*` proxy routes.
- 401 without CORS: verify this backend revision and the explicit origin setting.
- 401 with correct CORS: normal signed-out state; test login next.

After these checks, reload the console and test sign-in, session restoration,
and sign-out in Safari on the actual device. Existing accounts should sign in;
do not repeatedly create accounts to test a network error.

## Regression tests

```bash
pytest -q tests/test_cors_middleware.py tests/test_saas_cors.py
```

The transport tests exercise actual ASGI response headers, including early
middleware errors and unhandled server errors. SaaS integration tests use
isolated SQLite data and check anonymous/invalid credentials, registration,
secure cookies, session restoration, CSRF, scope denial, logout, and untrusted
origins. Neither suite uses production accounts.

## Primary references

- Starlette, global CORS enforcement: https://www.starlette.io/middleware/#corsmiddleware-global-enforcement
- FastAPI, credentialed CORS: https://fastapi.tiangolo.com/tutorial/cors/
