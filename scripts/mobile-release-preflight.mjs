import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const exact = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const sorted = obj => JSON.stringify(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)));

/** Structural checks only; npm ci verifies the actual installed dependency graph. */
export function checkReleaseInputs({ pkg, lock, app, eas, requireEas = false }) {
  const errors = [];
  const cli = pkg?.devDependencies?.['eas-cli'];
  if (!exact(cli)) errors.push('Pin eas-cli to an exact version in mobile/package.json.');
  if (!lock || ![2, 3].includes(lock.lockfileVersion) || !lock.packages?.['']) {
    errors.push('Missing/invalid mobile/package-lock.json. Run Mobile dependency lock, review its artifact, and commit the lockfile.');
  } else {
    for (const group of ['dependencies', 'devDependencies']) {
      if (sorted(pkg?.[group]) !== sorted(lock.packages[''][group])) errors.push(`Lockfile ${group} differ from package.json; resolve and review again.`);
      for (const name of Object.keys(pkg?.[group] || {})) {
        const entry = lock.packages[`node_modules/${name}`];
        if (!entry?.version || !entry.integrity) errors.push(`Lockfile lacks a resolved integrity-checked ${name}.`);
      }
    }
    if (lock.packages['node_modules/eas-cli']?.version !== cli) errors.push('Locked EAS CLI version does not match its exact pin.');
  }
  const preview = eas?.build?.preview;
  if (preview?.distribution !== 'internal' || preview?.android?.buildType !== 'apk' || preview?.ios?.simulator === true || preview?.developmentClient === true) {
    errors.push('Preview must be an internal, standalone physical-device build with an Android APK.');
  }
  if (app?.android?.allowBackup !== false) errors.push('Keep Android app backup disabled for this pilot.');
  const blocked = app?.android?.blockedPermissions || [];
  if (!blocked.includes('android.permission.RECORD_AUDIO')) errors.push('Pilot must block android.permission.RECORD_AUDIO.');
  if (blocked.includes('android.permission.ACCESS_BACKGROUND_LOCATION')) errors.push('Background trip capture cannot block android.permission.ACCESS_BACKGROUND_LOCATION.');
  const locationPlugin = (app?.plugins || []).find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-location')?.[1];
  if (!locationPlugin?.isIosBackgroundLocationEnabled || !locationPlugin?.isAndroidBackgroundLocationEnabled || !locationPlugin?.isAndroidForegroundServiceEnabled) {
    errors.push('Enable reviewed background location and the Android foreground service in the expo-location plugin.');
  }
  if (requireEas) {
    if (!uuid(app?.extra?.eas?.projectId)) errors.push('Run EAS init under the intended account and commit expo.extra.eas.projectId to mobile/app.json.');
    if (typeof app?.owner !== 'string' || !app.owner.trim()) errors.push('Set expo.owner to the intended Expo account/organization in mobile/app.json.');
    if (!app?.ios?.bundleIdentifier || !app?.android?.package) errors.push('Both native application identifiers are required.');
  }
  return errors;
}

export function checkDirectory(root, requireEas = false) {
  const read = file => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
  let lock = null;
  try { lock = read('mobile/package-lock.json'); } catch { /* Report the missing or corrupt lock below. */ }
  return checkReleaseInputs({ pkg: read('mobile/package.json'), lock, app: read('mobile/app.json').expo, eas: read('mobile/eas.json'), requireEas });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const errors = checkDirectory(process.cwd(), process.argv.includes('--require-eas'));
    if (errors.length) { console.error(errors.map(e => `BLOCKED: ${e}`).join('\n')); process.exitCode = 1; }
    else console.log('Release input checks passed. This is not a signing or device-test result.');
  } catch (error) { console.error(`BLOCKED: ${error.message}`); process.exitCode = 1; }
}
