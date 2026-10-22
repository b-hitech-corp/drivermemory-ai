// Firebase Authentication over its public REST API (email/password).
// No native Firebase SDK is required, which keeps the Expo build unchanged.
// The Web API key is a public project identifier, not a secret.
// Docs: https://firebase.google.com/docs/reference/rest/auth

const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN = 'https://securetoken.googleapis.com/v1/token';
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

const MESSAGES = {
  EMAIL_EXISTS: 'An account with this email already exists. Sign in instead.',
  EMAIL_NOT_FOUND: 'Email or password is incorrect.',
  INVALID_PASSWORD: 'Email or password is incorrect.',
  INVALID_LOGIN_CREDENTIALS: 'Email or password is incorrect.',
  USER_DISABLED: 'This account has been disabled.',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Try again in a few minutes.',
  WEAK_PASSWORD: 'Use a password with at least 8 characters.',
  INVALID_EMAIL: 'Enter a valid email address.',
  OPERATION_NOT_ALLOWED: 'Email sign-in is not enabled for this app yet.',
  CREDENTIAL_TOO_OLD_LOGIN_AGAIN: 'For your security, sign in again before deleting your account.',
  TOKEN_EXPIRED: 'Your session expired. Sign in again.',
  INVALID_REFRESH_TOKEN: 'Your session expired. Sign in again.',
  USER_NOT_FOUND: 'Your session expired. Sign in again.',
  INVALID_ID_TOKEN: 'Your session expired. Sign in again.',
  CONFIGURATION_NOT_FOUND: 'Account sign-up is not set up yet (Firebase Authentication is not enabled). Please try again later.',
  API_KEY_INVALID: 'Account sign-up is misconfigured (invalid API key). Please contact support.',
  API_KEY_HTTP_REFERRER_BLOCKED: 'Account sign-up is not allowed from this website yet. Please contact support.',
  PERMISSION_DENIED: 'Account sign-up is not allowed from this website yet. Please contact support.',
  PASSWORD_DOES_NOT_MEET_REQUIREMENTS: 'Your password does not meet the requirements. Try a longer password with letters and numbers.',
};

export function authErrorMessage(code) {
  const key = String(code || '').split(' : ')[0].split(':')[0].trim();
  return MESSAGES[key] || (key ? `Sign-in failed (${key}). Try again or contact support.` : 'Sign-in failed. Check your connection and try again.');
}

function requireKey(apiKey) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 20) throw new AuthError('Sign-in is not configured in this build.');
  return encodeURIComponent(apiKey.trim());
}

async function call(url, body, { fetchImpl = globalThis.fetch, form = false } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    });
  } catch {
    throw new AuthError('Could not reach the sign-in service. Check your connection.');
  }
  let payload = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const code = payload?.error?.message || null;
    throw new AuthError(authErrorMessage(code), code);
  }
  return payload || {};
}

function sessionFrom(payload, now, email) {
  const idToken = payload.idToken || payload.id_token;
  const refreshToken = payload.refreshToken || payload.refresh_token;
  const expiresIn = Number(payload.expiresIn || payload.expires_in || 3600);
  if (!idToken || !refreshToken) throw new AuthError('Sign-in service returned an incomplete session.');
  return {
    uid: payload.localId || payload.user_id || null,
    email: payload.email || email || null,
    displayName: payload.displayName || payload.display_name || null,
    photoUrl: payload.photoUrl || payload.photo_url || null,
    idToken,
    refreshToken,
    expiresAtMs: now + expiresIn * 1000,
  };
}

export function validateCredentials(email, password) {
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  if (!EMAIL.test(cleanEmail)) throw new AuthError('Enter a valid email address.');
  if (typeof password !== 'string' || password.length < 8) throw new AuthError('Use a password with at least 8 characters.');
  return { email: cleanEmail, password };
}

export async function signUp({ apiKey, email, password, displayName, fetchImpl, now = Date.now() }) {
  const creds = validateCredentials(email, password);
  const cleanName = typeof displayName === 'string' ? displayName.trim().replace(/\s+/g, ' ') : '';
  const payload = await call(`${IDENTITY}/accounts:signUp?key=${requireKey(apiKey)}`, { ...creds, ...(cleanName ? { displayName: cleanName } : {}), returnSecureToken: true }, { fetchImpl });
  return sessionFrom(payload, now, creds.email);
}

export async function signIn({ apiKey, email, password, fetchImpl, now = Date.now() }) {
  const creds = validateCredentials(email, password);
  const payload = await call(`${IDENTITY}/accounts:signInWithPassword?key=${requireKey(apiKey)}`, { ...creds, returnSecureToken: true }, { fetchImpl });
  return sessionFrom(payload, now, creds.email);
}

export async function sendPasswordReset({ apiKey, email, fetchImpl }) {
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  if (!EMAIL.test(cleanEmail)) throw new AuthError('Enter your email address first.');
  await call(`${IDENTITY}/accounts:sendOobCode?key=${requireKey(apiKey)}`, { requestType: 'PASSWORD_RESET', email: cleanEmail }, { fetchImpl });
}

export async function updateFirebaseProfile({ apiKey, session, displayName, fetchImpl, now = Date.now() }) {
  if (!session?.idToken) throw new AuthError('Sign in to update your profile.');
  const cleanName = typeof displayName === 'string' ? displayName.trim().replace(/\s+/g, ' ') : '';
  if (cleanName.length < 2 || cleanName.length > 100) throw new AuthError('Enter your first and last name.');
  const payload = await call(`${IDENTITY}/accounts:update?key=${requireKey(apiKey)}`, {
    idToken: session.idToken,
    displayName: cleanName,
    returnSecureToken: true,
  }, { fetchImpl });
  return {
    ...session,
    uid: payload.localId || session.uid,
    email: payload.email || session.email,
    displayName: payload.displayName || cleanName,
    photoUrl: payload.photoUrl || session.photoUrl || null,
    idToken: payload.idToken || session.idToken,
    refreshToken: payload.refreshToken || session.refreshToken,
    expiresAtMs: payload.expiresIn ? now + Number(payload.expiresIn) * 1000 : session.expiresAtMs,
  };
}

export async function refreshSession({ apiKey, session, fetchImpl, now = Date.now() }) {
  if (!session?.refreshToken) throw new AuthError('Sign in to continue.');
  const payload = await call(
    `${SECURE_TOKEN}?key=${requireKey(apiKey)}`,
    { grant_type: 'refresh_token', refresh_token: session.refreshToken },
    { fetchImpl, form: true },
  );
  const refreshed = sessionFrom(payload, now, session.email);
  return {
    ...session,
    ...refreshed,
    email: session.email,
    uid: payload.user_id || session.uid,
    displayName: refreshed.displayName || session.displayName || null,
    photoUrl: refreshed.photoUrl || session.photoUrl || null,
  };
}

/** Returns [idToken, session]; the session is refreshed when it is close to expiry. */
export async function validIdToken({ apiKey, session, fetchImpl, now = Date.now() }) {
  if (!session) throw new AuthError('Sign in to continue.');
  if (session.idToken && session.expiresAtMs - REFRESH_MARGIN_MS > now) return [session.idToken, session];
  const fresh = await refreshSession({ apiKey, session, fetchImpl, now });
  return [fresh.idToken, fresh];
}

export async function deleteFirebaseUser({ apiKey, idToken, fetchImpl }) {
  await call(`${IDENTITY}/accounts:delete?key=${requireKey(apiKey)}`, { idToken }, { fetchImpl });
}
