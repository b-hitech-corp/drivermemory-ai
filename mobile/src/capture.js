import * as Location from 'expo-location';
import { DeviceMotion, Gyroscope } from 'expo-sensors';

const vector = v => v && ['x', 'y', 'z'].every(k => Number.isFinite(v[k])) ? { x: v.x, y: v.y, z: v.z } : null;
const magnitude = v => v ? Math.hypot(v.x, v.y, v.z) : 0;

/** Foreground-only acquisition. Call stop() on backgrounding, revocation, and unmount. */
export async function startCapture({ onFix, onMotion, onWarning }) {
  const subscriptions = [];
  let stopped = false, acceleration = null, gyro = null, accelAt = 0, gyroAt = 0;
  const stop = () => { stopped = true; subscriptions.splice(0).forEach(s => s.remove()); };
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) throw new Error('Location permission is needed for speed-based trip detection. No data was saved.');
    if (!await Location.hasServicesEnabledAsync()) throw new Error('Enable location services before starting a trip.');
    if (await DeviceMotion.isAvailableAsync()) {
      const motionPermission = await DeviceMotion.requestPermissionsAsync();
      if (motionPermission.granted) {
        DeviceMotion.setUpdateInterval(100);
        subscriptions.push(DeviceMotion.addListener(event => {
          if (stopped) return;
          acceleration = vector(event.acceleration); accelAt = Date.now();
          onMotion(accelAt, magnitude(acceleration), magnitude(gyro));
        }));
        if (await Gyroscope.isAvailableAsync()) {
          Gyroscope.setUpdateInterval(100);
          subscriptions.push(Gyroscope.addListener(event => {
            if (stopped) return;
            gyro = vector(event); gyroAt = Date.now();
            onMotion(gyroAt, magnitude(acceleration), magnitude(gyro));
          }));
        } else onWarning('Gyroscope unavailable. Speed-based detection is still available.');
      } else onWarning('Motion permission denied. Speed-based detection is still available.');
    } else onWarning('Motion sensors unavailable. Speed-based detection is still available.');
    subscriptions.push(await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0 }, location => {
      if (stopped) return;
      const c = location.coords, now = Date.now();
      onFix({ t_ms: location.timestamp,
        speed_mps: Number.isFinite(c.speed) && c.speed >= 0 && c.speed <= 85 ? c.speed : null,
        accuracy_m: Number.isFinite(c.accuracy) && c.accuracy >= 0 && c.accuracy <= 10000 ? c.accuracy : null,
        heading_deg: Number.isFinite(c.heading) && c.heading >= 0 && c.heading < 360 ? c.heading : null,
        accel_phone_mps2: now - accelAt <= 1000 ? acceleration : null,
        gyro_phone_rad_s: now - gyroAt <= 1000 ? gyro : null });
      // Deliberately never retain latitude, longitude, altitude, or a route trace.
    }, error => onWarning(`Location update failed: ${String(error)}`)));
    return stop;
  } catch (error) { stop(); throw error; }
}
