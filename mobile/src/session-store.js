// Persists only the Firebase refresh session in the OS keychain/keystore.
// The short-lived DriverMemory device credential is never persisted.
import * as SecureStore from 'expo-secure-store';

const KEY = 'drivermemory.firebase.session.v1';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function loadSession() {
  try {
    const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
    const session = raw ? JSON.parse(raw) : null;
    return session?.refreshToken ? session : null;
  } catch {
    return null;
  }
}

export async function saveSession(session) {
  const { uid, email, displayName, photoUrl, refreshToken, idToken, expiresAtMs } = session;
  await SecureStore.setItemAsync(KEY, JSON.stringify({ uid, email, displayName, photoUrl, refreshToken, idToken, expiresAtMs }), OPTIONS);
}

export async function clearSession() {
  await SecureStore.deleteItemAsync(KEY, OPTIONS);
}
