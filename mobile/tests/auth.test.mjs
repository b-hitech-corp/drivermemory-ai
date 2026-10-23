import test from 'node:test';
import assert from 'node:assert/strict';

import { AuthError, signIn, signUp, updateFirebaseProfile, validIdToken, sendPasswordReset, deleteFirebaseUser } from '../src/auth.mjs';
import { createMobileSession, deleteMobileAccount, revokeMobileConsent, DriverMemoryApiError } from '../src/api.mjs';

const API_KEY = 'AIzaTestKey_abcdefghijklmnopqrstuv';
const ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2lnbmF0dXJl';
const DM_TOKEN = 'dm_driver_aabbccddee.abcdefghijklmnopqrstuvwxyzABCDE123456789_-';

function fakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const [status, body] = responses.shift();
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body };
  };
  return { calls, fetchImpl };
}

test('sign in returns a session and sends only email/password to Firebase', async () => {
  const { calls, fetchImpl } = fakeFetch([[200, { idToken: ID_TOKEN, refreshToken: 'r1', expiresIn: '3600', localId: 'uid1', email: 'a@b.co' }]]);
  const session = await signIn({ apiKey: API_KEY, email: ' a@b.co ', password: 'password1', fetchImpl, now: 1000 });
  assert.equal(session.uid, 'uid1');
  assert.equal(session.expiresAtMs, 1000 + 3600 * 1000);
  assert.match(calls[0].url, /accounts:signInWithPassword\?key=/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: 'a@b.co', password: 'password1', returnSecureToken: true });
});

test('Firebase errors become friendly messages', async () => {
  const { fetchImpl } = fakeFetch([[400, { error: { message: 'EMAIL_EXISTS' } }]]);
  await assert.rejects(signUp({ apiKey: API_KEY, email: 'a@b.co', password: 'password1', fetchImpl }), err => {
    assert.ok(err instanceof AuthError);
    assert.equal(err.code, 'EMAIL_EXISTS');
    assert.match(err.message, /already exists/);
    return true;
  });
});

test('sign up sends the driver name and profile updates preserve the session', async () => {
  const { calls, fetchImpl } = fakeFetch([
    [200, { idToken: ID_TOKEN, refreshToken: 'r1', expiresIn: '3600', localId: 'uid1', email: 'a@b.co', displayName: 'Ada Driver' }],
    [200, { localId: 'uid1', email: 'a@b.co', displayName: 'Ada Lovelace Driver' }],
  ]);
  const created = await signUp({ apiKey: API_KEY, email: 'a@b.co', password: 'password1', displayName: '  Ada   Driver ', fetchImpl, now: 1000 });
  assert.equal(created.displayName, 'Ada Driver');
  assert.equal(JSON.parse(calls[0].init.body).displayName, 'Ada Driver');
  const updated = await updateFirebaseProfile({ apiKey: API_KEY, session: created, displayName: 'Ada Lovelace Driver', fetchImpl, now: 2000 });
  assert.equal(updated.displayName, 'Ada Lovelace Driver');
  assert.equal(updated.refreshToken, 'r1');
  assert.equal(updated.idToken, ID_TOKEN);
  assert.match(calls[1].url, /accounts:update\?key=/);
});

test('input is validated before any network call', async () => {
  const { calls, fetchImpl } = fakeFetch([]);
  await assert.rejects(signIn({ apiKey: API_KEY, email: 'nope', password: 'password1', fetchImpl }), AuthError);
  await assert.rejects(signIn({ apiKey: API_KEY, email: 'a@b.co', password: 'short', fetchImpl }), AuthError);
  await assert.rejects(signIn({ apiKey: '', email: 'a@b.co', password: 'password1', fetchImpl }), /not configured/);
  await assert.rejects(sendPasswordReset({ apiKey: API_KEY, email: '', fetchImpl }), AuthError);
  assert.equal(calls.length, 0);
});

test('id token is reused until near expiry, then refreshed', async () => {
  const session = { uid: 'u', email: 'a@b.co', idToken: ID_TOKEN, refreshToken: 'r1', expiresAtMs: 10 * 60 * 1000 };
  const { calls, fetchImpl } = fakeFetch([[200, { id_token: 'new.id.token', refresh_token: 'r2', expires_in: '3600', user_id: 'u' }]]);
  const [early] = await validIdToken({ apiKey: API_KEY, session, fetchImpl, now: 0 });
  assert.equal(early, ID_TOKEN);
  assert.equal(calls.length, 0);
  const [late, fresh] = await validIdToken({ apiKey: API_KEY, session, fetchImpl, now: 6 * 60 * 1000 });
  assert.equal(late, 'new.id.token');
  assert.equal(fresh.refreshToken, 'r2');
  assert.match(calls[0].init.body, /grant_type=refresh_token&refresh_token=r1/);
});

test('delete user requires recent login error is surfaced', async () => {
  const { fetchImpl } = fakeFetch([[400, { error: { message: 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' } }]]);
  await assert.rejects(deleteFirebaseUser({ apiKey: API_KEY, idToken: ID_TOKEN, fetchImpl }), /sign in again/i);
});

test('mobile session exchanges the Firebase token for a driver credential', async () => {
  const { calls, fetchImpl } = fakeFetch([[200, { driver_id: 'mabc123', token: DM_TOKEN, expires_at: '2026-10-21T12:00:00+00:00', consent_active: true }]]);
  const session = await createMobileSession({ apiOrigin: 'https://api.example.com', idToken: ID_TOKEN, grantConsent: true, platform: 'ios', fetchImpl });
  assert.equal(session.driverId, 'mabc123');
  assert.equal(session.token, DM_TOKEN);
  assert.equal(session.consentActive, true);
  assert.equal(calls[0].url, 'https://api.example.com/v1/mobile/session');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${ID_TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { grant_telemetry_consent: true, platform: 'ios' });
});

test('mobile session refuses insecure origins and bad server responses', async () => {
  await assert.rejects(createMobileSession({ apiOrigin: 'http://api.example.com', idToken: ID_TOKEN, fetchImpl: async () => { throw new Error('no'); } }), /HTTPS/);
  const { fetchImpl } = fakeFetch([[200, { driver_id: 'm1', token: 'dm_live_bad.key', expires_at: 'x' }]]);
  await assert.rejects(createMobileSession({ apiOrigin: 'https://api.example.com', idToken: ID_TOKEN, fetchImpl }), DriverMemoryApiError);
});

test('consent revocation and account deletion use DELETE with the Firebase token', async () => {
  const { calls, fetchImpl } = fakeFetch([[200, { consent_active: false }], [200, { deleted: true }]]);
  await revokeMobileConsent({ apiOrigin: 'https://api.example.com', idToken: ID_TOKEN, fetchImpl });
  await deleteMobileAccount({ apiOrigin: 'https://api.example.com', idToken: ID_TOKEN, fetchImpl });
  assert.deepEqual(calls.map(c => [c.init.method, c.url]), [
    ['DELETE', 'https://api.example.com/v1/mobile/consent'],
    ['DELETE', 'https://api.example.com/v1/mobile/account'],
  ]);
});
