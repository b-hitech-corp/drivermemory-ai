BEGIN;

CREATE TABLE IF NOT EXISTS tenants (
    tenant_id UUID PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    plan TEXT NOT NULL CHECK (plan IN ('pilot','starter','growth','enterprise')),
    status TEXT NOT NULL CHECK (status IN ('active','suspended')),
    created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_api_keys (
    key_id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    token_digest TEXT NOT NULL,
    scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_tenant ON tenant_api_keys(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS telemetry_events (
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    event_id UUID NOT NULL,
    driver_id TEXT NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    trip_id TEXT,
    vehicle_id_hash TEXT,
    speed_mps DOUBLE PRECISION NOT NULL CHECK (speed_mps >= 0),
    longitudinal_accel_mps2 DOUBLE PRECISION NOT NULL,
    lateral_accel_mps2 DOUBLE PRECISION NOT NULL,
    accelerator_position DOUBLE PRECISION,
    accelerator_position_raw DOUBLE PRECISION,
    brake_active BOOLEAN,
    brake_pressure_normalized DOUBLE PRECISION,
    brake_pressure_raw DOUBLE PRECISION,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    heading_deg DOUBLE PRECISION,
    driving_mode TEXT NOT NULL,
    road_context TEXT NOT NULL,
    weather_context TEXT NOT NULL,
    source TEXT NOT NULL,
    source_version TEXT,
    provenance_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_telemetry_tenant_driver_timestamp ON telemetry_events(tenant_id,driver_id,timestamp);
CREATE INDEX IF NOT EXISTS idx_telemetry_tenant_vehicle_timestamp ON telemetry_events(tenant_id,vehicle_id_hash,timestamp);
CREATE INDEX IF NOT EXISTS idx_telemetry_tenant_mode ON telemetry_events(tenant_id,driver_id,driving_mode);

CREATE TABLE IF NOT EXISTS consent_grants (
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    grant_id UUID PRIMARY KEY,
    subject_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    grantee TEXT NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_consent_tenant_subject_purpose ON consent_grants(tenant_id,subject_id,purpose,grantee);

CREATE TABLE IF NOT EXISTS audit_events (
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    event_id UUID NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    outcome TEXT NOT NULL,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (tenant_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_subject_timestamp ON audit_events(tenant_id,subject_id,timestamp DESC);

CREATE OR REPLACE FUNCTION prevent_audit_update_or_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_events are immutable';
END;
$$;
DROP TRIGGER IF EXISTS audit_events_no_update ON audit_events;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION prevent_audit_update_or_delete();
DROP TRIGGER IF EXISTS audit_events_no_delete ON audit_events;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION prevent_audit_update_or_delete();

COMMIT;
