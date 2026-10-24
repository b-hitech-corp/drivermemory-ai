import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReleaseInputs } from '../../scripts/mobile-release-preflight.mjs';
import { buildRecord } from '../../scripts/mobile-build-record.mjs';

const inputs = () => ({
  pkg: { dependencies: { expo: '~55.0.0' }, devDependencies: { 'eas-cli': '23.2.0' } },
  lock: { lockfileVersion: 3, packages: { '': { dependencies: { expo: '~55.0.0' }, devDependencies: { 'eas-cli': '23.2.0' } }, 'node_modules/expo': { version: '55.0.0', integrity: 'test-fixture-only' }, 'node_modules/eas-cli': { version: '23.2.0', integrity: 'test-fixture-only' } } },
  app: { owner: 'test-team', extra: { eas: { projectId: 'b8bb580b-18a3-4328-a3dc-772012e07140' } }, ios: { bundleIdentifier: 'com.example.test' }, android: { package: 'com.example.test', allowBackup: false, blockedPermissions: ['android.permission.RECORD_AUDIO'] }, plugins: [['expo-location', { isIosBackgroundLocationEnabled: true, isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true }]] },
  eas: { build: { preview: { distribution: 'internal', android: { buildType: 'apk' } } } }, requireEas: true,
});
test('complete structural inputs pass (not an npm integrity verification)', () => assert.deepEqual(checkReleaseInputs(inputs()), []));
test('missing lock blocks release', () => { const v = inputs(); v.lock = null; assert.match(checkReleaseInputs(v).join(), /lock/); });
test('mismatched manifest blocks release', () => { const v = inputs(); v.pkg.dependencies.expo = '~56.0.0'; assert.match(checkReleaseInputs(v).join(), /differ/); });
test('unresolved dependency blocks release', () => { const v = inputs(); delete v.lock.packages['node_modules/expo']; assert.match(checkReleaseInputs(v).join(), /integrity/); });
test('unpinned CLI blocks release', () => { const v = inputs(); v.pkg.devDependencies['eas-cli'] = 'latest'; assert.match(checkReleaseInputs(v).join(), /exact/); });
test('wrong locked CLI blocks release', () => { const v = inputs(); v.lock.packages['node_modules/eas-cli'].version = '0.0.1'; assert.match(checkReleaseInputs(v).join(), /CLI version/); });
test('missing EAS project blocks signing only', () => { const v = inputs(); delete v.app.extra; assert.match(checkReleaseInputs(v).join(), /EAS init/); v.requireEas = false; assert.deepEqual(checkReleaseInputs(v), []); });
test('missing owner blocks signing', () => { const v = inputs(); delete v.app.owner; assert.match(checkReleaseInputs(v).join(), /owner/); });
test('store profile cannot masquerade as internal preview', () => { const v = inputs(); v.eas.build.preview.distribution = 'store'; assert.match(checkReleaseInputs(v).join(), /internal/); });
test('simulator profile blocks physical-device release', () => { const v = inputs(); v.eas.build.preview.ios = { simulator: true }; assert.match(checkReleaseInputs(v).join(), /physical/); });
test('microphone permission regression blocks release', () => { const v = inputs(); v.app.android.blockedPermissions = []; assert.match(checkReleaseInputs(v).join(), /RECORD_AUDIO/); });
test('background location configuration regression blocks release', () => { const v = inputs(); v.app.plugins = []; assert.match(checkReleaseInputs(v).join(), /background location/); });
const sha = 'a'.repeat(40);
const finished = (platform = 'ANDROID') => ({ id: 'b8bb580b-18a3-4328-a3dc-772012e07140', platform, status: 'FINISHED', distribution: 'INTERNAL', gitCommitHash: sha, artifacts: { buildUrl: 'https://example.test/signed-private-download' } });
test('completed two-platform result keeps device validation explicitly unrun', () => { const r = buildRecord([finished(), finished('IOS')], sha, 'all'); assert.equal(r.physical_device_validation, 'NOT_RUN'); assert.equal(r.production_release, false); assert.equal(JSON.stringify(r).includes('https://'), false); });
for (const status of ['IN_QUEUE', 'IN_PROGRESS', 'ERRORED', 'CANCELED']) test(`${status} cannot pass release`, () => assert.throws(() => buildRecord([{ ...finished(), status }], sha, 'android')));
test('different commit cannot pass release', () => assert.throws(() => buildRecord(finished(), 'b'.repeat(40), 'android')));
test('missing iOS result cannot pass all-platform release', () => assert.throws(() => buildRecord([finished()], sha, 'all')));
test('duplicate platforms cannot pass release', () => assert.throws(() => buildRecord([finished(), finished()], sha, 'all')));
test('missing artifact cannot pass release', () => assert.throws(() => buildRecord({ ...finished(), artifacts: {} }, sha, 'android')));
test('store result cannot pass internal gate', () => assert.throws(() => buildRecord({ ...finished(), distribution: 'STORE' }, sha, 'android')));
test('malformed expected revision is rejected', () => assert.throws(() => buildRecord(finished(), 'master', 'android')));
