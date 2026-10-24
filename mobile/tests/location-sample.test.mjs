import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLocationSamples, sanitizedLocationSample } from '../src/location-sample.mjs';

test('native location is minimized before storage', () => {
  const sample = sanitizedLocationSample({ timestamp: 1000, coords: {
    latitude: 40, longitude: -73, altitude: 12, speed: 8, accuracy: 4, heading: 91,
  } });
  assert.deepEqual(sample, { t_ms: 1000, speed_mps: 8, accuracy_m: 4, heading_deg: 91,
    accel_phone_mps2: null, gyro_phone_rad_s: null, imu_window: null });
  for (const field of ['latitude', 'longitude', 'altitude']) assert.equal(field in sample, false);
});

test('foreground IMU evidence wins when background and foreground fixes share a timestamp', () => {
  const background = [{ t_ms: 1000, speed_mps: 8, accuracy_m: 4, heading_deg: 91,
    accel_phone_mps2: null, gyro_phone_rad_s: null, imu_window: null }];
  const foreground = [{ ...background[0], accel_phone_mps2: { x: 1, y: 2, z: 3 } }];
  assert.deepEqual(mergeLocationSamples(background, foreground), foreground);
});

test('merged location samples are ordered, deduplicated and bounded', () => {
  const value = t_ms => ({ t_ms, speed_mps: 0, accuracy_m: 5, heading_deg: null,
    accel_phone_mps2: null, gyro_phone_rad_s: null, imu_window: null });
  assert.deepEqual(mergeLocationSamples([value(3), value(1)], [value(2), value(3)], 2).map(s => s.t_ms), [2, 3]);
});
