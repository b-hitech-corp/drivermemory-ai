// Keeps onboarding progress and the legacy sync preference on this device.
// Recording works offline; signing in enables automatic queued trip sync.
import * as SecureStore from 'expo-secure-store';

const KEY = 'drivermemory.onboarding.v1';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const STAGES = new Set(['welcome', 'account', 'setup', 'complete']);

export async function loadOnboarding() {
  try {
    const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
    const value = raw ? JSON.parse(raw) : null;
    return {
      stage: STAGES.has(value?.stage) ? value.stage : 'welcome',
      shareConsent: value?.shareConsent === true,
    };
  } catch {
    return { stage: 'welcome', shareConsent: false };
  }
}

export async function saveOnboarding({ stage, shareConsent }) {
  const value = {
    stage: STAGES.has(stage) ? stage : 'welcome',
    shareConsent: shareConsent === true,
  };
  await SecureStore.setItemAsync(KEY, JSON.stringify(value), OPTIONS);
}
