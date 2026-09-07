from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator
from uuid import UUID, uuid4

from bhitech_core.audit import AuditEvent
from bhitech_core.consent import ConsentGrant, ConsentPurpose

from .models import TelemetrySample
from .tenant_ids import scoped_driver_id, split_scoped_driver_id
from .tenancy import IssuedTenantApiKey, Tenant, TenantApiKey, TenantAuthenticationError, TenantPlan, TenantPrincipal, TenantStatus


def _psycopg():
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise RuntimeError("PostgreSQL support requires psycopg. Install the project dependencies first.") from exc
    return psycopg, dict_row


def _json_value(value):
    if value is None:
        return {}
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        return json.loads(value or "{}")
    return value


class _PostgresBase:
    def __init__(self, database_url: str) -> None:
        if not database_url.startswith(("postgresql://", "postgres://")):
            raise ValueError("A PostgreSQL database URL is required")
        self.database_url = database_url

    @contextmanager
    def _connect(self, *, tenant_id: UUID | str | None = None) -> Iterator:
        psycopg, dict_row = _psycopg()
        with psycopg.connect(self.database_url, row_factory=dict_row) as conn:
            if tenant_id is not None:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
            yield conn


class PostgresTenantStore(_PostgresBase):
    def __init__(self, database_url: str, *, key_pepper: str) -> None:
        super().__init__(database_url)
        if not key_pepper:
            raise ValueError("key_pepper is required")
        self.key_pepper = key_pepper.encode("utf-8")

    def create_tenant(self, *, slug: str, name: str, plan: TenantPlan = "pilot") -> Tenant:
        tenant = Tenant(slug=slug, name=name, plan=plan)
        payload = tenant.model_dump(mode="python")
        psycopg, _ = _psycopg()
        try:
            with self._connect() as conn, conn.cursor() as cur:
                cur.execute("INSERT INTO tenants (tenant_id, slug, name, plan, status, created_at) VALUES (%s, %s, %s, %s, %s, %s)", (payload["tenant_id"], payload["slug"], payload["name"], payload["plan"], payload["status"], payload["created_at"]))
        except psycopg.errors.UniqueViolation as exc:
            raise ValueError(f"Tenant slug already exists: {slug}") from exc
        return tenant

    def get_tenant(self, tenant_id: UUID | str) -> Tenant | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenants WHERE tenant_id = %s", (str(tenant_id),))
            row = cur.fetchone()
        return _tenant_from_pg(row) if row else None

    def get_tenant_by_slug(self, slug: str) -> Tenant | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenants WHERE slug = %s", (slug,))
            row = cur.fetchone()
        return _tenant_from_pg(row) if row else None

    def set_status(self, tenant_id: UUID | str, status: TenantStatus) -> Tenant | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("UPDATE tenants SET status = %s WHERE tenant_id = %s", (status, str(tenant_id)))
        return self.get_tenant(tenant_id)

    def issue_api_key(self, tenant_id: UUID | str, *, name: str, scopes: list[str] | None = None) -> IssuedTenantApiKey:
        tenant = self.get_tenant(tenant_id)
        if tenant is None:
            raise ValueError("Tenant not found")
        if tenant.status != "active":
            raise ValueError("Tenant is not active")
        key_id = uuid4(); prefix = secrets.token_hex(5); secret = secrets.token_urlsafe(32)
        token = f"dm_live_{prefix}.{secret}"; granted_scopes = sorted(set(scopes or ["*"])); now = datetime.now(timezone.utc)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO tenant_api_keys (key_id, tenant_id, name, prefix, token_digest, scopes_json, created_at, last_used_at, revoked_at) VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, NULL, NULL)", (key_id, tenant.tenant_id, name, prefix, self._digest(token), json.dumps(granted_scopes, separators=(",", ":")), now))
        return IssuedTenantApiKey(key_id=key_id, tenant_id=tenant.tenant_id, name=name, prefix=prefix, scopes=granted_scopes, created_at=now, token=token)

    def authenticate(self, token: str) -> TenantPrincipal:
        prefix = _token_prefix(token)
        if prefix is None:
            raise TenantAuthenticationError("Invalid API key format")
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT k.*, t.slug AS tenant_slug, t.status AS tenant_status FROM tenant_api_keys k JOIN tenants t ON t.tenant_id = k.tenant_id WHERE k.prefix = %s", (prefix,))
            row = cur.fetchone()
            if row is None or row["revoked_at"] is not None:
                raise TenantAuthenticationError("Invalid or revoked API key")
            if row["tenant_status"] != "active":
                raise TenantAuthenticationError("Tenant is suspended")
            if not hmac.compare_digest(row["token_digest"], self._digest(token)):
                raise TenantAuthenticationError("Invalid API key")
            cur.execute("UPDATE tenant_api_keys SET last_used_at = %s WHERE key_id = %s", (datetime.now(timezone.utc), row["key_id"]))
        return TenantPrincipal(tenant_id=row["tenant_id"], tenant_slug=row["tenant_slug"], api_key_id=row["key_id"], scopes=list(_json_value(row["scopes_json"])))

    def list_api_keys(self, tenant_id: UUID | str) -> list[TenantApiKey]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_api_keys WHERE tenant_id = %s ORDER BY created_at DESC, key_id DESC", (str(tenant_id),)); rows = cur.fetchall()
        return [_api_key_from_pg(row) for row in rows]

    def revoke_api_key(self, tenant_id: UUID | str, key_id: UUID | str) -> TenantApiKey | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_api_keys WHERE tenant_id = %s AND key_id = %s", (str(tenant_id), str(key_id))); row = cur.fetchone()
            if row is None: return None
            if row["revoked_at"] is None:
                cur.execute("UPDATE tenant_api_keys SET revoked_at = %s WHERE tenant_id = %s AND key_id = %s AND revoked_at IS NULL", (datetime.now(timezone.utc), str(tenant_id), str(key_id)))
            cur.execute("SELECT * FROM tenant_api_keys WHERE tenant_id = %s AND key_id = %s", (str(tenant_id), str(key_id))); updated = cur.fetchone()
        return _api_key_from_pg(updated)

    def _digest(self, token: str) -> str:
        return hmac.new(self.key_pepper, token.encode("utf-8"), hashlib.sha256).hexdigest()


class PostgresTelemetryStore(_PostgresBase):
    def add(self, driver_id: str, samples: list[TelemetrySample]) -> int:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id); rows = []
        for sample in samples:
            p = sample.model_dump(mode="python")
            rows.append((tenant_id,p["event_id"],external_driver_id,p["timestamp"],p["trip_id"],p["vehicle_id_hash"],p["speed_mps"],p["longitudinal_accel_mps2"],p["lateral_accel_mps2"],p["accelerator_position"],p["accelerator_position_raw"],p["brake_active"],p["brake_pressure_normalized"],p["brake_pressure_raw"],p["latitude"],p["longitude"],p["heading_deg"],p["driving_mode"],p["road_context"],p["weather_context"],p["source"],p["source_version"],json.dumps(p["provenance"],separators=(",",":"),sort_keys=True)))
        if rows:
            with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
                cur.executemany("INSERT INTO telemetry_events (tenant_id,event_id,driver_id,timestamp,trip_id,vehicle_id_hash,speed_mps,longitudinal_accel_mps2,lateral_accel_mps2,accelerator_position,accelerator_position_raw,brake_active,brake_pressure_normalized,brake_pressure_raw,latitude,longitude,heading_deg,driving_mode,road_context,weather_context,source,source_version,provenance_json) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb) ON CONFLICT (tenant_id,event_id) DO NOTHING", rows)
        return self.count(driver_id)

    def get(self, driver_id: str) -> list[TelemetrySample]:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM telemetry_events WHERE tenant_id = %s AND driver_id = %s ORDER BY timestamp ASC, event_id ASC", (str(tenant_id), external_driver_id)); rows = cur.fetchall()
        return [_telemetry_from_pg(row) for row in rows]

    def count(self, driver_id: str) -> int:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) AS n FROM telemetry_events WHERE tenant_id = %s AND driver_id = %s", (str(tenant_id), external_driver_id)); row = cur.fetchone()
        return int(row["n"])

    def delete(self, driver_id: str) -> int:
        tenant_id, external_driver_id = split_scoped_driver_id(driver_id)
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("DELETE FROM telemetry_events WHERE tenant_id = %s AND driver_id = %s RETURNING event_id", (str(tenant_id), external_driver_id)); return len(cur.fetchall())

    def list_driver_ids(self, tenant_id: UUID | str, *, limit: int = 100) -> list[str]:
        bounded=max(1,min(int(limit),1000))
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT driver_id, MAX(timestamp) AS last_seen FROM telemetry_events WHERE tenant_id = %s GROUP BY driver_id ORDER BY last_seen DESC, driver_id ASC LIMIT %s", (str(tenant_id),bounded)); rows=cur.fetchall()
        return [str(row["driver_id"]) for row in rows]

    def tenant_event_count(self, tenant_id: UUID | str) -> int:
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) AS n FROM telemetry_events WHERE tenant_id = %s", (str(tenant_id),)); row=cur.fetchone()
        return int(row["n"])


class PostgresConsentStore(_PostgresBase):
    def grant(self, grant: ConsentGrant) -> ConsentGrant:
        tenant_id, external_subject_id = split_scoped_driver_id(grant.subject_id); p=grant.model_dump(mode="python")
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO consent_grants (tenant_id,grant_id,subject_id,purpose,grantee,granted_at,expires_at,revoked_at,metadata_json) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb)",(tenant_id,p["grant_id"],external_subject_id,str(p["purpose"]),p["grantee"],p["granted_at"],p["expires_at"],p["revoked_at"],json.dumps(p["metadata"],separators=(",",":"),sort_keys=True)))
        return grant
    def get(self, grant_id: UUID | str) -> ConsentGrant | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM consent_grants WHERE grant_id = %s",(str(grant_id),)); row=cur.fetchone()
        return _consent_from_pg(row,row["tenant_id"]) if row else None
    def revoke(self, grant_id: UUID | str) -> ConsentGrant | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("UPDATE consent_grants SET revoked_at = COALESCE(revoked_at,%s) WHERE grant_id = %s RETURNING *",(datetime.now(timezone.utc),str(grant_id))); row=cur.fetchone()
        return _consent_from_pg(row,row["tenant_id"]) if row else None
    def has_active(self, subject_id: str, purpose: ConsentPurpose, grantee: str = "drivermemory") -> bool:
        return any(g.is_active() for g in self.list_for_subject(subject_id,active_only=True) if g.purpose==purpose and g.grantee==grantee)
    def list_for_subject(self, subject_id: str, *, active_only: bool = False) -> list[ConsentGrant]:
        tenant_id, external_subject_id=split_scoped_driver_id(subject_id)
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM consent_grants WHERE tenant_id=%s AND subject_id=%s ORDER BY granted_at DESC, grant_id DESC",(str(tenant_id),external_subject_id)); rows=cur.fetchall()
        grants=[_consent_from_pg(r,tenant_id) for r in rows]; return [g for g in grants if g.is_active()] if active_only else grants


class PostgresAuditStore(_PostgresBase):
    def append(self, event: AuditEvent) -> AuditEvent:
        tenant_id, external_subject_id=split_scoped_driver_id(event.subject_id); p=event.model_dump(mode="python")
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO audit_events (tenant_id,event_id,timestamp,actor,action,subject_id,resource,outcome,metadata_json) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb)",(tenant_id,p["event_id"],p["timestamp"],p["actor"],p["action"],external_subject_id,p["resource"],p["outcome"],json.dumps(p["metadata"],separators=(",",":"),sort_keys=True)))
        return event
    def list_for_subject(self, subject_id: str, *, limit: int = 100) -> list[AuditEvent]:
        tenant_id, external_subject_id=split_scoped_driver_id(subject_id); bounded=max(1,min(int(limit),1000))
        with self._connect(tenant_id=tenant_id) as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM audit_events WHERE tenant_id=%s AND subject_id=%s ORDER BY timestamp DESC,event_id DESC LIMIT %s",(str(tenant_id),external_subject_id,bounded)); rows=cur.fetchall()
        return [_audit_from_pg(r,tenant_id) for r in rows]


def _token_prefix(token: str) -> str | None:
    if not token.startswith("dm_live_") or "." not in token: return None
    prefix,_=token[len("dm_live_"):].split(".",1); return prefix if len(prefix)>=6 else None

def _tenant_from_pg(row) -> Tenant:
    return Tenant(tenant_id=row["tenant_id"],slug=row["slug"],name=row["name"],plan=row["plan"],status=row["status"],created_at=row["created_at"])

def _api_key_from_pg(row) -> TenantApiKey:
    return TenantApiKey(key_id=row["key_id"],tenant_id=row["tenant_id"],name=row["name"],prefix=row["prefix"],scopes=list(_json_value(row["scopes_json"])),created_at=row["created_at"],last_used_at=row["last_used_at"],revoked_at=row["revoked_at"])

def _telemetry_from_pg(row) -> TelemetrySample:
    return TelemetrySample(event_id=row["event_id"],timestamp=row["timestamp"],trip_id=row["trip_id"],vehicle_id_hash=row["vehicle_id_hash"],speed_mps=row["speed_mps"],longitudinal_accel_mps2=row["longitudinal_accel_mps2"],lateral_accel_mps2=row["lateral_accel_mps2"],accelerator_position=row["accelerator_position"],accelerator_position_raw=row["accelerator_position_raw"],brake_active=row["brake_active"],brake_pressure_normalized=row["brake_pressure_normalized"],brake_pressure_raw=row["brake_pressure_raw"],latitude=row["latitude"],longitude=row["longitude"],heading_deg=row["heading_deg"],driving_mode=row["driving_mode"],road_context=row["road_context"],weather_context=row["weather_context"],source=row["source"],source_version=row["source_version"],provenance=_json_value(row["provenance_json"]))

def _consent_from_pg(row,tenant_id: UUID | str) -> ConsentGrant:
    return ConsentGrant(grant_id=row["grant_id"],subject_id=scoped_driver_id(tenant_id,row["subject_id"]),purpose=row["purpose"],grantee=row["grantee"],granted_at=row["granted_at"],expires_at=row["expires_at"],revoked_at=row["revoked_at"],metadata=_json_value(row["metadata_json"]))

def _audit_from_pg(row,tenant_id: UUID | str) -> AuditEvent:
    return AuditEvent(event_id=row["event_id"],timestamp=row["timestamp"],actor=row["actor"],action=row["action"],subject_id=scoped_driver_id(tenant_id,row["subject_id"]),resource=row["resource"],outcome=row["outcome"],metadata=_json_value(row["metadata_json"]))
