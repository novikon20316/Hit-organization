// src/auth/biometricStorage.ts
//
// Device-local half of device-registered biometric login (server half:
// server/src/services/biometricDevices.ts).
//
// When a user turns biometric login on, the server registers this phone and
// hands back a device secret (replaced by the server on every biometric
// sign-in) and a report key. This file keeps, in expo-secure-store:
//   - the registration: which account this phone signs in as, and the
//     phone's device id — read on the login screen to know whether to offer
//     biometric sign-in, and for whom, before anyone is signed in;
//   - the device secret — sent only after the OS Face ID / fingerprint check
//     passes;
//   - the report key — lets the phone unregister itself and report 3 failed
//     biometric checks while signed out;
//   - the local failed-attempt count.
//
// One registration per phone: turning biometric on for another account here
// replaces the previous one. Everything is THIS_DEVICE_ONLY, so it never
// moves to another phone through a backup or restore.

import * as SecureStore from 'expo-secure-store';

const FAIL_THRESHOLD = 3;

const REGISTRATION_KEY = 'biometric_device_registration_v2';
const SECRET_KEY       = 'biometric_device_secret_v2';
const REPORT_KEY       = 'biometric_device_report_key_v2';
const FAIL_COUNT_KEY   = 'biometric_device_fail_count_v2';

const storeOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export interface BiometricRegistration {
  uid: string;
  deviceId: string;
  email: string;
  displayName: string;
}

export async function getDeviceRegistration(): Promise<BiometricRegistration | null> {
  const raw = await SecureStore.getItemAsync(REGISTRATION_KEY, storeOptions).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.uid === 'string' && typeof parsed?.deviceId === 'string') {
      return {
        uid: parsed.uid,
        deviceId: parsed.deviceId,
        email: typeof parsed.email === 'string' ? parsed.email : '',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
      };
    }
  } catch { /* corrupt — treat as none */ }
  return null;
}

/** Is biometric login on for this account, on this phone? */
export async function isBiometricEnabled(uid: string): Promise<boolean> {
  const reg = await getDeviceRegistration();
  return reg?.uid === uid;
}

export async function saveDeviceRegistration(
  reg: BiometricRegistration,
  secret: string,
  reportKey: string,
): Promise<void> {
  await SecureStore.setItemAsync(SECRET_KEY, secret, storeOptions);
  await SecureStore.setItemAsync(REPORT_KEY, reportKey, storeOptions);
  await SecureStore.setItemAsync(REGISTRATION_KEY, JSON.stringify(reg), storeOptions);
  await SecureStore.deleteItemAsync(FAIL_COUNT_KEY).catch(() => {});
}

export async function getDeviceSecret(): Promise<string | null> {
  return SecureStore.getItemAsync(SECRET_KEY, storeOptions).catch(() => null);
}

/** The server replaces the secret on every biometric sign-in. */
export async function setDeviceSecret(secret: string): Promise<void> {
  await SecureStore.setItemAsync(SECRET_KEY, secret, storeOptions);
}

export async function getReportKey(): Promise<string | null> {
  return SecureStore.getItemAsync(REPORT_KEY, storeOptions).catch(() => null);
}

export async function clearDeviceRegistration(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(REGISTRATION_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(SECRET_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(REPORT_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(FAIL_COUNT_KEY).catch(() => {}),
  ]);
}

/** Returns the new fail count, and whether it just reached FAIL_THRESHOLD
 *  (the caller then unregisters the phone and reports it to the server). */
export async function recordBiometricFailure(): Promise<{ count: number; exhausted: boolean }> {
  const current = await SecureStore.getItemAsync(FAIL_COUNT_KEY).catch(() => null);
  const count = (current ? parseInt(current, 10) || 0 : 0) + 1;
  await SecureStore.setItemAsync(FAIL_COUNT_KEY, String(count));
  return { count, exhausted: count >= FAIL_THRESHOLD };
}

export async function resetBiometricFailures(): Promise<void> {
  await SecureStore.deleteItemAsync(FAIL_COUNT_KEY).catch(() => {});
}
