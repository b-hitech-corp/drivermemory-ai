import { sanitizedLocationSample } from './location-sample.mjs';

/** Foreground acquisition with injectable native adapters for deterministic tests. */
const vector = value => value && ['x', 'y', 'z'].every(k => Number.isFinite(value[k]))
  ? { x: value.x, y: value.y, z: value.z } : null;
const magnitude = value => value ? Math.hypot(value.x, value.y, value.z) : 0;
const cancelled = () => Object.assign(new Error('Capture setup cancelled.'), { name: 'AbortError' });

export function interruptsCapture(event, recording) {
  return event === 'background' && !recording;
}

export async function captureSession(adapters, options) {
  const { Location, DeviceMotion, Gyroscope, now = Date.now } = adapters;
  const { onFix, onMotion, onWarning = () => {}, signal } = options;
  const subscriptions = new Set();
  let stopped = false, acceleration = null, gyro = null, accelAt = 0, gyroAt = 0;
  let windowStartedAt = 0, accelSamples = 0, gyroSamples = 0, accelPeak = 0, gyroPeak = 0;
  const observe = (kind, value, time) => {
    if (!value) return;
    windowStartedAt ||= time;
    const peak = magnitude(value);
    if (kind === 'accel') { accelSamples += 1; accelPeak = Math.max(accelPeak, peak); }
    else { gyroSamples += 1; gyroPeak = Math.max(gyroPeak, peak); }
  };
  const takeWindow = time => {
    if (!accelSamples && !gyroSamples) return null;
    const result = { started_at_ms: windowStartedAt, ended_at_ms: time,
      accel_samples: accelSamples, gyro_samples: gyroSamples,
      accel_peak_mps2: Number(accelPeak.toFixed(4)), gyro_peak_rad_s: Number(gyroPeak.toFixed(4)) };
    windowStartedAt = 0; accelSamples = 0; gyroSamples = 0; accelPeak = 0; gyroPeak = 0;
    return result;
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    // A broken native subscription must not prevent removal of the others.
    for (const subscription of subscriptions) {
      try { subscription.remove(); } catch { /* Native cleanup still needs device verification. */ }
    }
    subscriptions.clear();
  };
  const check = () => { if (stopped || signal?.aborted) throw cancelled(); };
  const keep = subscription => {
    // watchPositionAsync may finish AFTER cancellation; remove that late handle too.
    if (stopped || signal?.aborted) { subscription.remove(); throw cancelled(); }
    subscriptions.add(subscription);
  };
  const warn = message => { if (!stopped) onWarning(message); };
  const emitLocation = location => {
    if (stopped || signal?.aborted) return;
    const time = now();
    const sample = sanitizedLocationSample(location, time);
    onFix({ ...sample,
      accel_phone_mps2: time >= accelAt && time - accelAt <= 1000 ? acceleration : null,
      gyro_phone_rad_s: time >= gyroAt && time - gyroAt <= 1000 ? gyro : null,
      imu_window: takeWindow(time) });
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    check();
    const permission = await Location.requestForegroundPermissionsAsync();
    check();
    if (!permission.granted) throw new Error('Location permission is needed for speed-based trip detection. No data was saved.');
    const services = await Location.hasServicesEnabledAsync();
    check();
    if (!services) throw new Error('Enable location services before starting a trip.');
    // Subscribe before asking for motion access so GNSS can warm up while the
    // user answers the motion permission prompt.
    keep(await Location.watchPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation ?? Location.Accuracy.High,
      timeInterval: 1000,
      distanceInterval: 0,
      mayShowUserSettingsDialog: true,
    }, emitLocation, error => warn(`Location update failed: ${String(error)}`)));
    check();
    if (Location.getLastKnownPositionAsync) {
      const recent = await Location.getLastKnownPositionAsync({ maxAge: 5000, requiredAccuracy: 35 });
      check();
      if (recent) emitLocation(recent);
    }
    const motionAvailable = await DeviceMotion.isAvailableAsync();
    check();
    if (motionAvailable) {
      const motionPermission = await DeviceMotion.requestPermissionsAsync();
      check();
      if (motionPermission.granted) {
        DeviceMotion.setUpdateInterval(100);
        keep(DeviceMotion.addListener(event => {
          if (stopped) return;
          acceleration = vector(event.acceleration); accelAt = now();
          observe('accel', acceleration, accelAt);
          onMotion(accelAt, magnitude(acceleration), magnitude(gyro), 'accelerometer');
        }));
        const gyroAvailable = await Gyroscope.isAvailableAsync();
        check();
        if (gyroAvailable) {
          Gyroscope.setUpdateInterval(100);
          keep(Gyroscope.addListener(event => {
            if (stopped) return;
            gyro = vector(event); gyroAt = now();
            observe('gyro', gyro, gyroAt);
            onMotion(gyroAt, magnitude(acceleration), magnitude(gyro), 'gyroscope');
          }));
        } else warn('Gyroscope unavailable. Speed-based detection is still available.');
      } else warn('Motion permission denied. Speed-based detection is still available.');
    } else warn('Motion sensors unavailable. Speed-based detection is still available.');
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
