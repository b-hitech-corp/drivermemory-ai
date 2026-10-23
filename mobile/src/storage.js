import * as FS from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { validateTrip } from './core.mjs';

const root = `${FS.documentDirectory || FS.cacheDirectory}drivermemory/`;
const legacyRoot = `${FS.cacheDirectory}drivermemory/`;
const legacyLatest = `${legacyRoot}latest.json`;
const ensure = () => FS.makeDirectoryAsync(root, { intermediates: true });
const tripFile = id => `${root}trip-${id}.json`;
const validId = id => /^[a-f0-9-]{36}$/i.test(String(id || ''));
const SYNCED_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

export const managedClip = uri => typeof uri === 'string' && (uri.startsWith(root) || uri.startsWith(legacyRoot));

async function atomicWrite(path, value) {
  const pending = `${path}.pending`;
  await FS.writeAsStringAsync(pending, JSON.stringify(value));
  await FS.deleteAsync(path, { idempotent: true });
  await FS.moveAsync({ from: pending, to: path });
}

async function readRecord(path) {
  try {
    const record = JSON.parse(await FS.readAsStringAsync(path));
    validateTrip(record.trip);
    return record;
  } catch {
    await FS.deleteAsync(path, { idempotent: true }).catch(() => {});
    return null;
  }
}

async function migrateLegacyLatest() {
  if (root === legacyRoot || !(await FS.getInfoAsync(legacyLatest)).exists) return;
  try {
    const trip = validateTrip(JSON.parse(await FS.readAsStringAsync(legacyLatest)));
    if (!trip.demo) await saveLatest(trip);
  } finally {
    await FS.deleteAsync(legacyLatest, { idempotent: true }).catch(() => {});
  }
}

export async function clearLocal() {
  await FS.deleteAsync(root, { idempotent: true });
  if (root !== legacyRoot) await FS.deleteAsync(legacyRoot, { idempotent: true });
}

export async function listLocalTrips() {
  await ensure();
  await migrateLegacyLatest();
  const names = await FS.readDirectoryAsync(root);
  const records = [];
  for (const name of names) {
    if (!/^trip-[a-f0-9-]{36}\.json$/i.test(name)) continue;
    const record = await readRecord(root + name);
    if (!record) continue;
    if (record.syncStatus === 'uploaded' && record.serverTrip && Date.now() - record.trip.ended_at_ms > SYNCED_CACHE_MS) {
      if (managedClip(record.trip.clip?.uri)) await FS.deleteAsync(record.trip.clip.uri, { idempotent: true }).catch(() => {});
      await FS.deleteAsync(root + name, { idempotent: true });
      continue;
    }
    records.push(record);
  }
  return records.sort((a, b) => b.trip.started_at_ms - a.trip.started_at_ms);
}

export async function loadLatest() {
  const records = await listLocalTrips();
  return records[0]?.trip || null;
}

export async function saveLatest(trip) {
  validateTrip(trip);
  if (trip.demo) throw new Error('Synthetic demo trips cannot be stored in real trip history.');
  if (!validId(trip.trip_id)) throw new Error('Invalid trip ID.');
  await ensure();
  const path = tripFile(trip.trip_id);
  const existing = (await FS.getInfoAsync(path)).exists ? await readRecord(path) : null;
  const record = {
    trip,
    syncStatus: 'pending',
    syncAttempts: existing?.syncAttempts || 0,
    lastSyncError: null,
    serverTrip: existing?.serverTrip || null,
    updatedAt: Date.now(),
  };
  await atomicWrite(path, record);
  return record;
}

export async function markTripSyncState(tripId, syncStatus, details = {}) {
  if (!validId(tripId) || !['pending', 'uploading', 'uploaded', 'failed'].includes(syncStatus)) throw new Error('Invalid trip sync state.');
  await ensure();
  const path = tripFile(tripId);
  if (!(await FS.getInfoAsync(path)).exists) return null;
  const record = await readRecord(path);
  if (!record) return null;
  const next = {
    ...record,
    syncStatus,
    syncAttempts: record.syncAttempts + (syncStatus === 'uploading' ? 1 : 0),
    lastSyncError: details.error || null,
    serverTrip: details.serverTrip || record.serverTrip || null,
    updatedAt: Date.now(),
  };
  await atomicWrite(path, next);
  return next;
}

export async function pendingTrips() {
  return (await listLocalTrips()).filter(record => ['pending', 'failed', 'uploading'].includes(record.syncStatus));
}

export async function retainClip(uri, id) {
  if (!validId(id)) throw new Error('Invalid clip ID.');
  await ensure();
  const to = `${root}${id}.mp4`;
  await FS.moveAsync({ from: uri, to });
  return to;
}

export async function discardClip(uri) {
  if (typeof uri === 'string' && (uri.startsWith(FS.cacheDirectory) || uri.startsWith(root))) await FS.deleteAsync(uri, { idempotent: true });
}

export async function shareJSON(value, filename) {
  if (!/^[a-z0-9-]+\.json$/i.test(filename)) throw new Error('Invalid export name.');
  if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is unavailable on this device.');
  await ensure();
  const uri = root + filename;
  await FS.writeAsStringAsync(uri, JSON.stringify(value, null, 2));
  try { await Sharing.shareAsync(uri, { mimeType: 'application/json', UTI: 'public.json' }); }
  finally { await FS.deleteAsync(uri, { idempotent: true }); }
}
