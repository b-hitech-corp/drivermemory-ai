import { exportableTrip } from './core.mjs';

const DRIVER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const DRIVER_CREDENTIAL = /^dm_driver_[0-9a-f]{6,}\.[A-Za-z0-9_-]{20,}$/i;

export class DriverMemoryApiError extends Error {
  constructor(message, status = null, detail = null) {
    super(message);
    this.name = 'DriverMemoryApiError';
    this.status = status;
    this.detail = detail;
  }
}

export function normalizeApiOrigin(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new DriverMemoryApiError('Enter the DriverMemory API address.');
  let url;
  try { url = new URL(raw); }
  catch { throw new DriverMemoryApiError('Enter a valid DriverMemory API address.'); }
  if (url.protocol !== 'https:') throw new DriverMemoryApiError('DriverMemory sync requires HTTPS.');
  if (!url.hostname || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    throw new DriverMemoryApiError('Use the HTTPS API origin only, without credentials, a path, query, or fragment.');
  }
  return url.origin;
}

export function validateDriverId(value) {
  const driverId = typeof value === 'string' ? value.trim() : '';
  if (!DRIVER_ID.test(driverId)) throw new DriverMemoryApiError('Enter a valid DriverMemory driver ID.');
  return driverId;
}

export function validateDriverCredential(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!DRIVER_CREDENTIAL.test(token)) throw new DriverMemoryApiError('Enter a valid short-lived DriverMemory device credential.');
  return token;
}

export function phoneTripSyncPayload(trip) {
  const exported = exportableTrip(trip);
  return {
    schema: exported.schema,
    trip_id: exported.trip_id,
    demo: exported.demo,
    role: exported.role,
    driving_mode: exported.driving_mode,
    started_at_ms: exported.started_at_ms,
    ended_at_ms: exported.ended_at_ms,
    consent: exported.consent,
    mounting: exported.mounting,
    samples: exported.samples.map(sample => ({
      t_ms: sample.t_ms,
      speed_mps: sample.speed_mps,
      accuracy_m: sample.accuracy_m,
      heading_deg: sample.heading_deg,
      accel_phone_mps2: sample.accel_phone_mps2,
      gyro_phone_rad_s: sample.gyro_phone_rad_s,
      imu_window: sample.imu_window,
    })),
  };
}

function endpoint(apiOrigin, driverId, suffix) {
  const origin = normalizeApiOrigin(apiOrigin);
  const externalId = validateDriverId(driverId);
  return `${origin}/v1/drivers/${encodeURIComponent(externalId)}${suffix}`;
}

async function readResponse(response) {
  const contentType = response.headers?.get?.('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    if (response.ok) throw new DriverMemoryApiError('DriverMemory API returned an unexpected response.', response.status);
    return null;
  }
  try { return await response.json(); }
  catch { return null; }
}

function failureMessage(status, body) {
  if (status === 401) return 'Device credential expired or is no longer valid. Pair this phone again.';
  if (status === 403) return body?.detail || 'DriverMemory refused this sync. Check consent and device scope.';
  if (status === 404) return 'DriverMemory could not find the requested driver resource.';
  if (status === 422) return body?.detail || 'This trip does not contain eligible telemetry for sync.';
  if (status >= 500) return 'DriverMemory API is temporarily unavailable.';
  return body?.detail || `DriverMemory sync failed (HTTP ${status}).`;
}

async function requestJson(url, { token, method = 'GET', body, fetchImpl = globalThis.fetch, signal } = {}) {
  const credential = validateDriverCredential(token);
  if (typeof fetchImpl !== 'function') throw new DriverMemoryApiError('Network access is unavailable on this device.');
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${credential}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new DriverMemoryApiError('Could not reach the DriverMemory API over HTTPS.');
  }
  const payload = await readResponse(response);
  if (!response.ok) throw new DriverMemoryApiError(failureMessage(response.status, payload), response.status, payload?.detail ?? null);
  if (payload === null) throw new DriverMemoryApiError('DriverMemory API returned an unreadable response.', response.status);
  return payload;
}

export async function syncPhoneTrip({ apiOrigin, driverId, token, trip, fetchImpl, signal }) {
  const url = endpoint(apiOrigin, driverId, '/phone-trip/telemetry');
  return requestJson(url, { token, method: 'POST', body: phoneTripSyncPayload(trip), fetchImpl, signal });
}

export async function fetchDriverProfile({ apiOrigin, driverId, token, fetchImpl, signal }) {
  const url = endpoint(apiOrigin, driverId, '/profile');
  return requestJson(url, { token, fetchImpl, signal });
}

export async function fetchTrips({ apiOrigin, driverId, token, limit = 50, offset = 0, fetchImpl, signal }) {
  const bounded = Math.max(1, Math.min(Number(limit) || 50, 100));
  const start = Math.max(0, Number(offset) || 0);
  const url = endpoint(apiOrigin, driverId, `/trips?limit=${bounded}&offset=${start}`);
  return requestJson(url, { token, fetchImpl, signal });
}

export async function fetchAllTrips({ apiOrigin, driverId, token, fetchImpl, signal }) {
  const items = [];
  let offset = 0;
  do {
    const page = await fetchTrips({ apiOrigin, driverId, token, limit: 100, offset, fetchImpl, signal });
    items.push(...(page.items || []));
    offset = Number.isInteger(page.next_offset) ? page.next_offset : null;
  } while (offset !== null && items.length < 10_000);
  return items;
}

export async function fetchTrip({ apiOrigin, driverId, token, tripId, fetchImpl, signal }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(tripId || ''))) throw new DriverMemoryApiError('Enter a valid trip ID.');
  const url = endpoint(apiOrigin, driverId, `/trips/${encodeURIComponent(tripId)}`);
  return requestJson(url, { token, fetchImpl, signal });
}

// ---- Self-service mobile account (Firebase ID token -> driver-scoped credential) ----

const FIREBASE_ID_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

async function firebaseRequest(url, { idToken, method = 'POST', body, fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof idToken !== 'string' || !FIREBASE_ID_TOKEN.test(idToken)) throw new DriverMemoryApiError('Sign in to sync trips.');
  if (typeof fetchImpl !== 'function') throw new DriverMemoryApiError('Network access is unavailable on this device.');
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new DriverMemoryApiError('Could not reach the DriverMemory API over HTTPS.');
  }
  const payload = await readResponse(response);
  if (!response.ok) {
    const message = response.status === 401 ? 'Your sign-in expired. Sign in again.' : failureMessage(response.status, payload);
    throw new DriverMemoryApiError(message, response.status, payload?.detail ?? null);
  }
  if (payload === null) throw new DriverMemoryApiError('DriverMemory API returned an unreadable response.', response.status);
  return payload;
}

export async function createMobileSession({ apiOrigin, idToken, grantConsent, platform, appVersion, fetchImpl, signal }) {
  const url = `${normalizeApiOrigin(apiOrigin)}/v1/mobile/session`;
  const session = await firebaseRequest(url, {
    idToken,
    body: {
      grant_telemetry_consent: grantConsent === true,
      ...(platform ? { platform } : {}),
      ...(appVersion ? { app_version: String(appVersion).slice(0, 32) } : {}),
    },
    fetchImpl,
    signal,
  });
  validateDriverId(session.driver_id);
  validateDriverCredential(session.token);
  const expiresAtMs = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresAtMs)) throw new DriverMemoryApiError('DriverMemory API returned an invalid session.');
  return { driverId: session.driver_id, token: session.token, expiresAtMs, consentActive: session.consent_active === true };
}

export async function revokeMobileConsent({ apiOrigin, idToken, fetchImpl, signal }) {
  return firebaseRequest(`${normalizeApiOrigin(apiOrigin)}/v1/mobile/consent`, { idToken, method: 'DELETE', fetchImpl, signal });
}

export async function deleteMobileAccount({ apiOrigin, idToken, fetchImpl, signal }) {
  return firebaseRequest(`${normalizeApiOrigin(apiOrigin)}/v1/mobile/account`, { idToken, method: 'DELETE', fetchImpl, signal });
}
