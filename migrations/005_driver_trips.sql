BEGIN;

CREATE TABLE IF NOT EXISTS driver_trips (
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    trip_id UUID NOT NULL,
    driver_id TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ready', 'insufficient_data', 'processing', 'failed')),
    summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_archive_key TEXT,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, driver_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_driver_trips_history
    ON driver_trips(tenant_id, driver_id, started_at DESC, trip_id DESC);

ALTER TABLE driver_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_trips FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS driver_trips_tenant_isolation ON driver_trips;
CREATE POLICY driver_trips_tenant_isolation ON driver_trips
    USING (tenant_id::text = current_setting('app.tenant_id', true))
    WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true));

COMMIT;
