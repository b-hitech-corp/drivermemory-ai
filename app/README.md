# DriverMemory tenant console

Static pilot console intended for `app.drivermemory.com`.

It connects to the DriverMemory SaaS API with a tenant API key and keeps that key only in browser `sessionStorage`. The console shows tenant usage, driver profiles, human-versus-ADS attribution, behavior confidence, the 8D embedding, context coverage, and API-key administration when the current key has `tenant:admin`.

Deploy this directory as a separate Vercel project with Root Directory `app`.

For commercial self-service use, replace the API-key connection screen with end-user authentication, organization membership, and roles. Machine API keys should remain available for OEM, insurer, fleet, and other server-to-server integrations.
