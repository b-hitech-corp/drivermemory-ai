import * as FS from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { validateTrip } from './core.mjs';

const root = `${FS.cacheDirectory}drivermemory/`;
const latest = `${root}latest.json`;
const ensure = () => FS.makeDirectoryAsync(root, { intermediates: true });
const DAY = 24 * 60 * 60 * 1000;
export const managedClip = uri => typeof uri === 'string' && uri.startsWith(root);

export async function clearLocal() {
  await FS.deleteAsync(root, { idempotent: true });
}
export async function loadLatest() {
  await ensure();
  // Remove stale files on launch. Cache is not durable storage or encrypted by this app.
  for (const name of await FS.readDirectoryAsync(root)) {
    const path = root + name, info = await FS.getInfoAsync(path);
    if (info.exists && info.modificationTime && Date.now() - info.modificationTime * 1000 > DAY) await FS.deleteAsync(path, { idempotent: true });
  }
  if (!(await FS.getInfoAsync(latest)).exists) return null;
  const t = validateTrip(JSON.parse(await FS.readAsStringAsync(latest)));
  if (Date.now() - t.ended_at_ms > DAY) { await clearLocal(); return null; }
  if (t.clip?.uri && (!managedClip(t.clip.uri) || !(await FS.getInfoAsync(t.clip.uri)).exists)) t.clip = null;
  return t;
}
export async function saveLatest(trip) {
  validateTrip(trip); await ensure();
  // Keep only the latest trip and its optional clip; remove older sensitive artifacts.
  for (const name of await FS.readDirectoryAsync(root)) {
    const uri = root + name;
    if (uri !== trip.clip?.uri && name !== 'latest.json') await FS.deleteAsync(uri, { idempotent: true });
  }
  await FS.writeAsStringAsync(`${root}pending.json`, JSON.stringify(trip));
  await FS.deleteAsync(latest, { idempotent: true });
  await FS.moveAsync({ from: `${root}pending.json`, to: latest });
}
export async function retainClip(uri, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid clip ID.');
  await ensure(); const to = `${root}${id}.mp4`;
  await FS.moveAsync({ from: uri, to });
  return to;
}
export async function discardClip(uri) {
  // Camera-generated URIs are only accepted from the capture callback, never user files.
  if (typeof uri === 'string' && uri.startsWith(FS.cacheDirectory)) await FS.deleteAsync(uri, { idempotent: true });
}
export async function shareJSON(value, filename) {
  if (!/^[a-z0-9-]+\.json$/i.test(filename)) throw new Error('Invalid export name.');
  if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is unavailable on this device.');
  await ensure(); const uri = root + filename;
  await FS.writeAsStringAsync(uri, JSON.stringify(value, null, 2));
  try { await Sharing.shareAsync(uri, { mimeType: 'application/json', UTI: 'public.json' }); }
  finally { await FS.deleteAsync(uri, { idempotent: true }); }
}
