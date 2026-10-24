const finite = value => typeof value === 'number' && Number.isFinite(value);

/**
 * Reduce a native location object to the telemetry fields DriverMemory retains.
 * Coordinates and altitude deliberately never cross this boundary.
 */
export function sanitizedLocationSample(location, now = Date.now()) {
  const coordinates = location?.coords || {};
  const timestamp = finite(location?.timestamp) ? location.timestamp : now;
  return {
    t_ms: timestamp,
    speed_mps: finite(coordinates.speed) && coordinates.speed >= 0 && coordinates.speed <= 85 ? coordinates.speed : null,
    accuracy_m: finite(coordinates.accuracy) && coordinates.accuracy >= 0 && coordinates.accuracy <= 10_000 ? coordinates.accuracy : null,
    heading_deg: finite(coordinates.heading) && coordinates.heading >= 0 && coordinates.heading < 360 ? coordinates.heading : null,
    accel_phone_mps2: null,
    gyro_phone_rad_s: null,
    imu_window: null,
  };
}

const evidence = sample => Number(sample?.accel_phone_mps2 != null)
  + Number(sample?.gyro_phone_rad_s != null)
  + Number(sample?.imu_window != null);

/** Merge foreground IMU-enriched fixes with background GPS fixes by timestamp. */
export function mergeLocationSamples(background = [], foreground = [], maximum = 10_000) {
  const merged = new Map();
  for (const sample of [...background, ...foreground]) {
    if (!sample || !finite(sample.t_ms)) continue;
    const current = merged.get(sample.t_ms);
    if (!current || evidence(sample) >= evidence(current)) merged.set(sample.t_ms, sample);
  }
  return [...merged.values()].sort((a, b) => a.t_ms - b.t_ms).slice(-maximum);
}
