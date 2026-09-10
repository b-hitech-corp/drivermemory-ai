import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Fail closed: a queued build, a different revision, or one missing platform is not a release. */
export function buildRecord(result, sha, platform) {
  if (!/^[a-f0-9]{40}$/.test(sha || '') || !['all', 'ios', 'android'].includes(platform)) throw Error('Invalid expected commit/platform.');
  const rows = Array.isArray(result) ? result : [result];
  const wanted = platform === 'all' ? ['ANDROID', 'IOS'] : [platform.toUpperCase()];
  if (rows.length !== wanted.length || new Set(rows.map(r => r?.platform)).size !== wanted.length) throw Error('Missing or duplicate platform result.');
  const builds = rows.map(row => {
    if (!row || !wanted.includes(row.platform) || row.status !== 'FINISHED' || row.distribution !== 'INTERNAL' || row.gitCommitHash !== sha || row.isForIosSimulator === true) throw Error('Build is not a finished internal physical-device build of the approved commit.');
    if (typeof row.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(row.id) || typeof row.artifacts?.buildUrl !== 'string' || !row.artifacts.buildUrl.startsWith('https://')) throw Error('Build ID or installable artifact is missing.');
    // Never persist signed download links or complete EAS responses as GitHub artifacts.
    return { id: row.id, platform: row.platform, status: row.status, commit: row.gitCommitHash };
  });
  return { schema: 'drivermemory.internal-build/1', commit: sha, builds, physical_device_validation: 'NOT_RUN', production_release: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [, , input, sha, platform, output] = process.argv;
    if (!input || !output) throw Error('Usage: mobile-build-record.mjs input.json commit platform output.json');
    const record = buildRecord(JSON.parse(readFileSync(input, 'utf8')), sha, platform);
    writeFileSync(output, JSON.stringify(record, null, 2) + '\n');
    console.log('Completed build identities recorded; physical-device validation remains NOT_RUN.');
  } catch (error) { console.error(`BLOCKED: ${error.message}`); process.exitCode = 1; }
}
