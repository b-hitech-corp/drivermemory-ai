import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DriverMemoryApiError,
  fetchDriverProfile,
  fetchAllTrips,
  fetchTrips,
  normalizeApiOrigin,
  phoneTripSyncPayload,
  syncPhoneTrip,
  validateDriverCredential,
  validateDriverId,
} from '../src/api.mjs';

const TOKEN = 'dm_driver_aabbccddee.abcdefghijklmnopqrstuvwxyzABCDE123456789_-';
const DRIVER_ID = 'driver-a';

function trip() {
  const t0 = 1_789_000_000_000;
  return {
    schema: 'drivermemory.phone-trip/1',
    trip_id: '4e08b9c6-9c38-4d95-bafb-8fd6e24af922',
    demo: false,
    role: 'driver',
    driving_mode: 'human',
    started_at_ms: t0,
    ended_at_ms: t0 + 1000,
    consent: { telemetry: true, version: '2026-09-09' },
    mounting: { fixed: true, confirmation: 'driver_self_reported_before_trip' },
    samples: [
      {
        t_ms: t0,
        speed_mps: 10,
        accuracy_m: 5,
        heading_deg: 90,
        latitude: 40.7,
        longitude: -74.0,
        accel_phone_mps2: { x: 0.1, y: 0.2, z: 0.3 },
        gyro_phone_rad_s: { x: 0.01, y: 0.02, z: 0.03 },
        imu_window: { started_at_ms: t0, ended_at_ms: t0 + 500, accel_samples: 5, gyro_samples: 5, accel_peak_mps2: 1.2, gyro_peak_rad_s: 0.2 },
        unexpected: 'do-not-send',
      },
      {
        t_ms: t0 + 1000,
        speed_mps: 10.5,
        accuracy_m: 5,
        heading_deg: 91,
        latitude: 40.7,
        longitude: -74.0,
        accel_phone_mps2: { x: 0.1, y: 0.2, z: 0.3 },
        gyro_phone_rad_s: { x: 0.01, y: 0.02, z: 0.03 },
      },
    ],
    annotations: [{ type: 'signal', value: 'yellow' }],
    interruption: 'test interruption detail',
    clip: {
      uri: 'file:///private/secret-road-clip.mp4',
      started_at_ms: t0,
      ended_at_ms: t0 + 1000,
      sync: 'approximate_device_clock',
    },
    private_note: 'do-not-send',
  };
}

function response(status, body, contentType = 'application/json') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => name.toLowerCase() === 'content-type' ? contentType : null },
    async json() { return body; },
  };
}

test('API origin is HTTPS-only and cannot contain credentials or paths', () => {
  assert.equal(normalizeApiOrigin(' https://api.example.test/ '), 'https://api.example.test');
  for (const value of [
    'http://api.example.test',
    'https://user:pass@api.example.test',
    'https://api.example.test/v1',
    'https://api.example.test?token=nope',
    'https://api.example.test/#fragment',
    'not a url',
  ]) {
    assert.throws(() => normalizeApiOrigin(value), DriverMemoryApiError);
  }
});

test('driver identity and device credential formats are constrained', () => {
  assert.equal(validateDriverId(' driver-a '), 'driver-a');
  assert.equal(validateDriverCredential(` ${TOKEN} `), TOKEN);
  for (const value of ['', '../driver', 'driver/a', ' driver a ']) {
    assert.throws(() => validateDriverId(value), DriverMemoryApiError);
  }
  for (const value of ['', 'dm_live_admin.secret', 'dm_driver_short.x', 'Bearer secret']) {
    assert.throws(() => validateDriverCredential(value), DriverMemoryApiError);
  }
});

test('direct sync payload includes motion evidence but excludes coordinates and media', () => {
  const sent = phoneTripSyncPayload(trip());
  assert.deepEqual(Object.keys(sent).sort(), [
    'consent', 'demo', 'driving_mode', 'ended_at_ms', 'mounting', 'role', 'samples', 'schema', 'started_at_ms', 'trip_id',
  ]);
  assert.deepEqual(Object.keys(sent.samples[0]).sort(), ['accel_phone_mps2', 'accuracy_m', 'gyro_phone_rad_s', 'heading_deg', 'imu_window', 'speed_mps', 't_ms']);
  assert.equal('latitude' in sent.samples[0], false);
  assert.equal('longitude' in sent.samples[0], false);
  assert.deepEqual(sent.samples[0].accel_phone_mps2, { x: 0.1, y: 0.2, z: 0.3 });
  assert.deepEqual(sent.samples[0].gyro_phone_rad_s, { x: 0.01, y: 0.02, z: 0.03 });
  assert.equal(sent.samples[0].imu_window.accel_samples, 5);
  assert.equal(sent.mounting.fixed, true);
  assert.equal('unexpected' in sent.samples[0], false);
  assert.equal('clip' in sent, false);
  assert.equal('annotations' in sent, false);
  assert.equal('interruption' in sent, false);
  assert.equal('private_note' in sent, false);
});

test('sync posts the minimal payload and never the local clip URI or coordinates', async () => {
  let request = null;
  const result = await syncPhoneTrip({
    apiOrigin: 'https://api.example.test',
    driverId: DRIVER_ID,
    token: TOKEN,
    trip: trip(),
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(200, {
        driver_id: DRIVER_ID,
        trip_id: '4e08b9c6-9c38-4d95-bafb-8fd6e24af922',
        normalized_samples: 1,
        accepted_samples: 1,
        total_samples: 1,
        retry_safe: true,
        raw_phone_axes_persisted: false,
      });
    },
  });

  assert.equal(request.url, 'https://api.example.test/v1/drivers/driver-a/phone-trip/telemetry');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.headers.Authorization, `Bearer ${TOKEN}`);
  const sent = JSON.parse(request.options.body);
  assert.equal(sent.schema, 'drivermemory.phone-trip/1');
  assert.equal(sent.samples.length, 2);
  assert.equal('clip' in sent, false);
  assert.equal('latitude' in sent.samples[0], false);
  assert.equal('longitude' in sent.samples[0], false);
  assert.equal('accel_phone_mps2' in sent.samples[0], true);
  assert.equal('gyro_phone_rad_s' in sent.samples[0], true);
  assert.equal(request.options.body.includes('secret-road-clip'), false);
  assert.equal(result.retry_safe, true);
});

test('401 errors tell the caller to pair again without echoing the credential', async () => {
  await assert.rejects(
    syncPhoneTrip({
      apiOrigin: 'https://api.example.test',
      driverId: DRIVER_ID,
      token: TOKEN,
      trip: trip(),
      fetchImpl: async () => response(401, { detail: 'Driver credential has expired' }),
    }),
    error => {
      assert.equal(error.status, 401);
      assert.match(error.message, /Pair this phone again/);
      assert.equal(error.message.includes(TOKEN), false);
      return true;
    },
  );
});

test('network errors are sanitized and do not echo the credential', async () => {
  await assert.rejects(
    syncPhoneTrip({
      apiOrigin: 'https://api.example.test',
      driverId: DRIVER_ID,
      token: TOKEN,
      trip: trip(),
      fetchImpl: async () => { throw new Error(`socket failed for ${TOKEN}`); },
    }),
    error => {
      assert.equal(error.status, null);
      assert.equal(error.message, 'Could not reach the DriverMemory API over HTTPS.');
      assert.equal(error.message.includes(TOKEN), false);
      return true;
    },
  );
});

test('profile fetch uses the same scoped credential and GET endpoint', async () => {
  let request = null;
  const profile = await fetchDriverProfile({
    apiOrigin: 'https://api.example.test',
    driverId: DRIVER_ID,
    token: TOKEN,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(200, { driver_id: DRIVER_ID, verified_samples: 42 });
    },
  });
  assert.equal(request.url, 'https://api.example.test/v1/drivers/driver-a/profile');
  assert.equal(request.options.method, 'GET');
  assert.equal('body' in request.options, false);
  assert.equal(profile.verified_samples, 42);
});

test('trip history fetch uses the driver-scoped endpoint', async () => {
  let request = null;
  const history = await fetchTrips({
    apiOrigin: 'https://api.example.test',
    driverId: DRIVER_ID,
    token: TOKEN,
    limit: 20,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(200, { driver_id: DRIVER_ID, items: [], count: 0 });
    },
  });
  assert.equal(request.url, 'https://api.example.test/v1/drivers/driver-a/trips?limit=20&offset=0');
  assert.equal(request.options.method, 'GET');
  assert.deepEqual(history.items, []);
});

test('complete history follows paginated trip responses', async () => {
  const urls = [];
  const history = await fetchAllTrips({
    apiOrigin: 'https://api.example.test', driverId: DRIVER_ID, token: TOKEN,
    fetchImpl: async url => {
      urls.push(url);
      return urls.length === 1
        ? response(200, { items: [{ trip_id: 'one' }], next_offset: 1 })
        : response(200, { items: [{ trip_id: 'two' }], next_offset: null });
    },
  });
  assert.deepEqual(history.map(item => item.trip_id), ['one', 'two']);
  assert.match(urls[1], /offset=1$/);
});

test('non-JSON success responses are rejected instead of trusted', async () => {
  await assert.rejects(
    fetchDriverProfile({
      apiOrigin: 'https://api.example.test',
      driverId: DRIVER_ID,
      token: TOKEN,
      fetchImpl: async () => response(200, null, 'text/html'),
    }),
    /unexpected response/,
  );
});
