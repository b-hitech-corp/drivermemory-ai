import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureSession, interruptsCapture } from '../src/capture-session.mjs';

function fixture() {
  const calls = [], removed = [], fixes = [], warnings = [], motions = [], listeners = {};
  const sub = name => ({ remove() { removed.push(name); } });
  const sensor = name => ({
    isAvailableAsync: async () => true,
    requestPermissionsAsync: async () => ({ granted: true }),
    setUpdateInterval: () => {},
    addListener: cb => { calls.push(name); listeners[name] = cb; return sub(name); },
  });
  const Location = {
    Accuracy: { High: 4, BestForNavigation: 6 },
    requestForegroundPermissionsAsync: async () => { calls.push('permission'); return { granted: true }; },
    hasServicesEnabledAsync: async () => true,
    watchPositionAsync: async (_, cb, onError) => { calls.push('location'); listeners.location = cb; listeners.error = onError; return sub('location'); },
  };
  const adapters = { Location, DeviceMotion: sensor('motion'), Gyroscope: sensor('gyro'), now: () => 2000 };
  const options = { onFix: s => fixes.push(s), onMotion: (...m) => motions.push(m), onWarning: w => warnings.push(w) };
  return { adapters, options, calls, removed, fixes, warnings, motions, listeners, sub };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const location = { timestamp: 2000, coords: { speed: 10, accuracy: 5, heading: 90, latitude: 40, longitude: -73, altitude: 12 } };

test('removes every subscription exactly once on repeated stop', async () => {
  const f = fixture(), stop = await captureSession(f.adapters, f.options); stop(); stop();
  assert.deepEqual(f.removed.sort(), ['gyro', 'location', 'motion']);
});
test('already-aborted setup never requests permissions', async () => {
  const f = fixture(), c = new AbortController(); c.abort();
  await assert.rejects(captureSession(f.adapters, { ...f.options, signal: c.signal }), { name: 'AbortError' });
  assert.deepEqual(f.calls, []);
});
test('cancel while permission is pending cannot create listeners', async () => {
  const f = fixture(), d = deferred(), c = new AbortController();
  f.adapters.Location.requestForegroundPermissionsAsync = () => d.promise;
  const pending = captureSession(f.adapters, { ...f.options, signal: c.signal });
  c.abort(); d.resolve({ granted: true });
  await assert.rejects(pending, { name: 'AbortError' }); assert.deepEqual(f.calls, []);
});
test('cancel during late GPS subscription removes returned handle', async () => {
  const f = fixture(), entered = deferred(), d = deferred(), c = new AbortController();
  f.adapters.Location.watchPositionAsync = () => { entered.resolve(); return d.promise; };
  const pending = captureSession(f.adapters, { ...f.options, signal: c.signal });
  await entered.promise; c.abort(); d.resolve(f.sub('location'));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(f.removed, ['location']);
});
test('active abort suppresses late fixes, sensor callbacks and warnings', async () => {
  const f = fixture(), c = new AbortController(); await captureSession(f.adapters, { ...f.options, signal: c.signal }); c.abort();
  f.listeners.location(location); f.listeners.motion({ acceleration: { x: 1, y: 0, z: 0 } }); f.listeners.error('late');
  assert.deepEqual([f.fixes, f.motions, f.warnings], [[], [], []]);
});
test('location denial creates no sensor listeners', async () => {
  const f = fixture(); f.adapters.Location.requestForegroundPermissionsAsync = async () => ({ granted: false });
  await assert.rejects(captureSession(f.adapters, f.options), /Location permission/); assert.deepEqual(f.calls, []);
});
test('disabled location services creates no sensor listeners', async () => {
  const f = fixture(); f.adapters.Location.hasServicesEnabledAsync = async () => false;
  await assert.rejects(captureSession(f.adapters, f.options), /location services/); assert.deepEqual(f.calls, ['permission']);
});
test('motion denial preserves speed-only collection', async () => {
  const f = fixture(); f.adapters.DeviceMotion.requestPermissionsAsync = async () => ({ granted: false });
  const stop = await captureSession(f.adapters, f.options); f.listeners.location(location); stop();
  assert.equal(f.fixes.length, 1); assert.deepEqual(f.removed, ['location']); assert.match(f.warnings[0], /denied/);
});
test('GPS setup error cleans up existing sensors', async () => {
  const f = fixture(); f.adapters.Location.watchPositionAsync = async () => { throw Error('GPS failure'); };
  await assert.rejects(captureSession(f.adapters, f.options), /GPS failure/); assert.deepEqual(f.removed, []);
});
test('recent accurate last-known position warms the GPS gate without retaining coordinates', async () => {
  const f = fixture(); f.adapters.Location.getLastKnownPositionAsync = async () => location;
  const stop = await captureSession(f.adapters, f.options); stop();
  assert.equal(f.fixes.length, 1); assert.equal(f.fixes[0].speed_mps, 10);
  assert.equal('latitude' in f.fixes[0], false);
});
test('keeps coordinates and altitude outside captured samples', async () => {
  const f = fixture(), stop = await captureSession(f.adapters, f.options); f.listeners.location(location); stop();
  assert.equal(f.fixes[0].speed_mps, 10);
  for (const key of ['latitude', 'longitude', 'altitude']) assert.equal(f.fixes[0][key], undefined);
});
test('invalid speed and heading are absent, not fabricated', async () => {
  const f = fixture(), stop = await captureSession(f.adapters, f.options);
  f.listeners.location({ ...location, coords: { speed: -1, heading: NaN, accuracy: Infinity } }); stop();
  assert.deepEqual([f.fixes[0].speed_mps, f.fixes[0].heading_deg, f.fixes[0].accuracy_m], [null, null, null]);
});
test('stale IMU readings are omitted', async () => {
  let time = 2000; const g = fixture(); g.adapters.now = () => time;
  const end = await captureSession(g.adapters, g.options); g.listeners.motion({ acceleration: { x: 1, y: 0, z: 0 } });
  time = 4000; g.listeners.location(location); end(); assert.equal(g.fixes[0].accel_phone_mps2, null);
});
test('summarizes all fixed-phone sensor readings between GPS fixes', async () => {
  let time = 1000; const f = fixture(); f.adapters.now = () => time;
  const stop = await captureSession(f.adapters, f.options);
  f.listeners.motion({ acceleration: { x: 1, y: 0, z: 0 } });
  time = 1050; f.listeners.motion({ acceleration: { x: 3, y: 4, z: 0 } });
  time = 1100; f.listeners.gyro({ x: 0, y: 0, z: 0.4 });
  time = 2000; f.listeners.location(location); stop();
  assert.deepEqual(f.fixes[0].imu_window, { started_at_ms: 1000, ended_at_ms: 2000,
    accel_samples: 2, gyro_samples: 1, accel_peak_mps2: 5, gyro_peak_rad_s: 0.4 });
});
test('labels motion callbacks so the app can show a live sensor diagnostic', async () => {
  const f = fixture(), stop = await captureSession(f.adapters, f.options);
  f.listeners.motion({ acceleration: { x: 1, y: 0, z: 0 } });
  f.listeners.gyro({ x: 0, y: 0, z: 0.2 });
  stop();
  assert.equal(f.motions[0][3], 'accelerometer');
  assert.equal(f.motions[1][3], 'gyroscope');
});
test('one failing removal does not strand the other subscriptions', async () => {
  const f = fixture(); f.adapters.DeviceMotion.addListener = () => ({ remove() { throw Error('native error'); } });
  const stop = await captureSession(f.adapters, f.options); assert.doesNotThrow(stop); assert.deepEqual(f.removed.sort(), ['gyro', 'location']);
});
test('background preserves a confirmed active trip', () => assert.equal(interruptsCapture('background', true), false));
test('background stops unconfirmed preflight listening', () => assert.equal(interruptsCapture('background', false), true));
for (const event of ['inactive', 'blur']) test(`${event} does not interrupt a trip or permission flow`, () => {
  assert.equal(interruptsCapture(event, true), false); assert.equal(interruptsCapture(event, false), false);
});
test('returning to active never auto-resumes capture', () => assert.equal(interruptsCapture('active', true), false));
