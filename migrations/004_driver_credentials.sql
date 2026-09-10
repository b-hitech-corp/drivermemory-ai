BEGIN;

CREATE TABLE IF NOT EXISTS driver_credentials (
    credential_id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    driver_id TEXT NOT NULL,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    token_digest TEXT NOT NULL,
    scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_driver_credentials_tenant
    ON driver_credentials(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_driver_credentials_driver
    ON driver_credentials(tenant_id, driver_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_driver_credentials_expiry
    ON driver_credentials(expires_at) WHERE revoked_at IS NULL;

COMMIT;
