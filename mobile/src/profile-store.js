// The user's name is also stored in Firebase Authentication. The optional
// avatar stays on this device until the backend exposes a profile-media upload.
import * as SecureStore from 'expo-secure-store';
import * as FS from 'expo-file-system/legacy';

const KEY = 'drivermemory.local.profile.v1';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const root = `${FS.documentDirectory}drivermemory-profile/`;

const validUid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const managedPhoto = value => typeof value === 'string' && value.startsWith(root);

export async function loadLocalProfile() {
  try {
    const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
    const value = raw ? JSON.parse(raw) : null;
    if (!validUid(value?.uid)) return null;
    const photoUri = managedPhoto(value.photoUri) && (await FS.getInfoAsync(value.photoUri)).exists ? value.photoUri : null;
    return {
      uid: value.uid,
      firstName: typeof value.firstName === 'string' ? value.firstName : '',
      lastName: typeof value.lastName === 'string' ? value.lastName : '',
      photoUri,
    };
  } catch {
    return null;
  }
}

export async function saveLocalProfile({ uid, firstName, lastName, photoSourceUri, previousPhotoUri }) {
  if (!validUid(uid)) throw new Error('The account profile is invalid.');
  await FS.makeDirectoryAsync(root, { intermediates: true });
  let photoUri = managedPhoto(photoSourceUri) ? photoSourceUri : null;
  if (photoSourceUri && !managedPhoto(photoSourceUri)) {
    const info = await FS.getInfoAsync(photoSourceUri);
    if (!info.exists) throw new Error('The selected profile photo is no longer available. Choose it again.');
    photoUri = `${root}avatar-${Date.now()}.jpg`;
    await FS.copyAsync({ from: photoSourceUri, to: photoUri });
  }
  if (managedPhoto(previousPhotoUri) && previousPhotoUri !== photoUri) await FS.deleteAsync(previousPhotoUri, { idempotent: true });
  const value = { uid, firstName: firstName.trim(), lastName: lastName.trim(), photoUri };
  await SecureStore.setItemAsync(KEY, JSON.stringify(value), OPTIONS);
  return value;
}

export async function clearLocalProfile(uid) {
  const current = await loadLocalProfile();
  if (current && (!uid || current.uid === uid) && managedPhoto(current.photoUri)) await FS.deleteAsync(current.photoUri, { idempotent: true });
  if (!uid || !current || current.uid === uid) await SecureStore.deleteItemAsync(KEY, OPTIONS);
}
