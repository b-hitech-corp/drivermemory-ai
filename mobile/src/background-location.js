import * as FS from 'expo-file-system/legacy';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { sanitizedLocationSample } from './location-sample.mjs';

export const BACKGROUND_LOCATION_TASK = 'drivermemory-active-trip-location-v1';
const root = `${FS.documentDirectory || FS.cacheDirectory}drivermemory-background/`;
const activePath = `${root}active-trip.json`;
const batchPrefix = 'locations-';
const validTripId = value => /^[a-f0-9-]{36}$/i.test(String(value || ''));
const ensure = () => FS.makeDirectoryAsync(root, { intermediates: true });

async function stopBackgroundUpdates() {
  if (!await TaskManager.isAvailableAsync()) return;
  if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
  }
}

async function atomicWrite(path, value) {
  const pending = `${path}.${Date.now()}.pending`;
  await FS.writeAsStringAsync(pending, JSON.stringify(value));
  await FS.deleteAsync(path, { idempotent: true });
  await FS.moveAsync({ from: pending, to: path });
}

async function readActive() {
  try {
    const value = JSON.parse(await FS.readAsStringAsync(activePath));
    return validTripId(value?.trip_id) ? value : null;
  } catch {
    return null;
  }
}

async function writeLocationBatch(locations) {
  const active = await readActive();
  if (!active) return;
  const upperBound = active.started_at_ms + 4 * 60 * 60 * 1000;
  const samples = (Array.isArray(locations) ? locations : [])
    .map(location => sanitizedLocationSample(location))
    .filter(sample => sample.t_ms >= active.started_at_ms && sample.t_ms <= upperBound);
  if (!samples.length) return;
  await ensure();
  const nonce = Math.random().toString(36).slice(2, 10);
  await FS.writeAsStringAsync(`${root}${batchPrefix}${Date.now()}-${nonce}.json`, JSON.stringify({ trip_id: active.trip_id, samples }));
}

if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data) return;
    try { await writeLocationBatch(data.locations); } catch { /* A later update can still be stored. */ }
  });
}

export async function requestBackgroundLocationAccess() {
  if (!await TaskManager.isAvailableAsync()) return { granted: false, unavailable: true };
  const current = await Location.getBackgroundPermissionsAsync();
  if (current.granted) return { granted: true, unavailable: false };
  const requested = await Location.requestBackgroundPermissionsAsync();
  return { granted: requested.granted, unavailable: false };
}

export async function getBackgroundLocationAccess() {
  if (!await TaskManager.isAvailableAsync()) return { granted: false, unavailable: true };
  const current = await Location.getBackgroundPermissionsAsync();
  return { granted: current.granted, unavailable: false };
}

export async function beginBackgroundTrip(trip) {
  if (!validTripId(trip?.trip_id)) throw new Error('Invalid active trip ID.');
  await ensure();
  await atomicWrite(activePath, trip);
  if (!await TaskManager.isAvailableAsync()) return false;
  await stopBackgroundUpdates();
  await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
    accuracy: Location.Accuracy.BestForNavigation,
    timeInterval: 1000,
    distanceInterval: 0,
    activityType: Location.ActivityType.AutomotiveNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: 'DriverMemory trip in progress',
      notificationBody: 'GPS speed and heading evidence are being recorded. Tap to return to the app.',
      notificationColor: '#0878FF',
      killServiceOnDestroy: false,
    },
  });
  return true;
}

export async function collectBackgroundSamples(tripId) {
  if (!validTripId(tripId)) return [];
  await ensure();
  const names = await FS.readDirectoryAsync(root);
  const samples = [];
  for (const name of names) {
    if (!name.startsWith(batchPrefix) || !name.endsWith('.json')) continue;
    const path = root + name;
    try {
      const batch = JSON.parse(await FS.readAsStringAsync(path));
      if (batch.trip_id === tripId && Array.isArray(batch.samples)) samples.push(...batch.samples);
    } catch { /* Remove malformed task output below. */ }
    await FS.deleteAsync(path, { idempotent: true }).catch(() => {});
  }
  return samples;
}

export async function endBackgroundTrip(tripId) {
  let stopFailed = false;
  try { await stopBackgroundUpdates(); } catch { stopFailed = true; }
  let samples = [];
  try { samples = await collectBackgroundSamples(tripId); }
  finally {
    // Removing the marker is the privacy boundary: even if the native stop
    // call fails, later task deliveries are discarded instead of persisted.
    await FS.deleteAsync(activePath, { idempotent: true });
  }
  if (stopFailed) await stopBackgroundUpdates().catch(() => {});
  return samples;
}

export async function recoverBackgroundTrip() {
  const trip = await readActive();
  if (!trip) {
    // A process may die after the active marker is removed but before the OS
    // service is stopped. Never leave that orphaned service running.
    await stopBackgroundUpdates().catch(() => {});
    await FS.deleteAsync(root, { idempotent: true }).catch(() => {});
    return null;
  }
  const samples = await endBackgroundTrip(trip.trip_id);
  return { trip, samples };
}

export async function discardBackgroundTrip() {
  await stopBackgroundUpdates();
  await FS.deleteAsync(root, { idempotent: true });
}
