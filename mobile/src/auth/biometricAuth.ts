// src/auth/biometricAuth.ts
//
// Device-registered biometric login (see biometricStorage.ts and
// server/src/services/biometricDevices.ts).
//
// Signing in: the OS Face ID / fingerprint check runs first; only if it
// passes does the phone send its device secret to the server, which answers
// with a Firebase custom token. That starts a new sign-in session, so the
// usual next steps (2FA code if the account has it on, forced password
// change, maintenance) follow from login.tsx's completeLoginFlow exactly as
// after an email/password sign-in — and the server itself refuses every API
// call from that session until the 2FA code is entered.

import * as LocalAuthentication from 'expo-local-authentication';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { signInWithCustomToken } from 'firebase/auth';
import { auth } from '@/src/firebase/firebase';
import { apiClient } from '@/src/api/apiClient';
import {
  getDeviceRegistration, getDeviceSecret, setDeviceSecret, getReportKey,
  saveDeviceRegistration, clearDeviceRegistration,
  recordBiometricFailure, resetBiometricFailures,
} from './biometricStorage';

export async function isBiometricHardwareReady(): Promise<boolean> {
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  if (!hasHardware) return false;
  return LocalAuthentication.isEnrolledAsync();
}

export interface BiometricPromptResult {
  success: boolean;
  /** True for an actual failed match / native lockout — the kind that
   *  should count toward the 3-attempt local counter. False for the user
   *  backing out on purpose (cancel) or the OS reporting no biometric is
   *  available right now — neither is "they tried and failed". */
  countsAsFailure: boolean;
}

export async function promptBiometricAuth(lang: 'he' | 'en'): Promise<BiometricPromptResult> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: lang === 'he' ? 'אמת את זהותך' : 'Verify your identity',
    cancelLabel: lang === 'he' ? 'ביטול' : 'Cancel',
    // Face/finger only — with the phone's PIN/passcode as a fallback, anyone
    // who knows (or shoulder-surfed) the unlock code could sign in to the
    // account, which defeats the point of a biometric login.
    disableDeviceFallback: true,
    fallbackLabel: '',
  });

  if (result.success) return { success: true, countsAsFailure: false };

  // user_fallback: the user chose the (hidden on iOS) fallback button —
  // backing out, not a failed match.
  const nonFailureErrors = new Set([
    'user_cancel', 'app_cancel', 'system_cancel', 'not_enrolled', 'not_available', 'user_fallback',
  ]);
  const errorCode = 'error' in result ? result.error : undefined;
  return { success: false, countsAsFailure: !nonFailureErrors.has(errorCode ?? '') };
}

// ─── Turning it on / off (signed in) ───────────────────────────────────────

/** Registers this phone for the signed-in account, using the 6-digit code
 *  emailed by /api/auth/biometric/request-code. Call only after a native
 *  biometric prompt has succeeded. Throws on a wrong/expired code. */
export async function registerThisDevice(code: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const deviceId = Crypto.randomUUID();
  const deviceName = [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') || Platform.OS;
  const res = await apiClient.post('/api/auth/biometric/register', {
    code, deviceId, platform: Platform.OS, deviceName,
  });
  const { secret, reportKey } = res.data as { secret: string; reportKey: string };

  // Replacing another account's registration on this phone: tell the server
  // to forget it is not possible (that account isn't signed in), but its
  // secret is gone from here, so the old record can never be used again.
  await saveDeviceRegistration(
    { uid: user.uid, deviceId, email: user.email ?? '', displayName: user.displayName ?? '' },
    secret,
    reportKey,
  );
}

/** Turns biometric login off on this phone for the signed-in account. */
export async function unregisterThisDevice(): Promise<void> {
  const reg = await getDeviceRegistration();
  if (!reg) return;
  if (reg.uid === auth.currentUser?.uid) {
    await apiClient.post('/api/auth/biometric/unregister', { deviceId: reg.deviceId }).catch(() => {});
  }
  await clearDeviceRegistration();
}

// ─── Signing in (signed out) ───────────────────────────────────────────────

export type BiometricSignInOutcome =
  | { kind: 'signed_in' }
  /** User backed out, or biometrics unavailable right now. */
  | { kind: 'cancelled' }
  /** Biometric didn't match; may retry. */
  | { kind: 'failed' }
  /** 3rd failed match — phone unregistered; strike reported to the server. */
  | { kind: 'exhausted'; locked: boolean | null; remaining: number | null }
  /** The server no longer recognises this phone — registration cleared. */
  | { kind: 'unregistered'; message: string }
  /** Network/server problem or account blocked; registration kept. */
  | { kind: 'error'; message: string };

export async function signInWithBiometric(lang: 'he' | 'en'): Promise<BiometricSignInOutcome> {
  const reg = await getDeviceRegistration();
  if (!reg) return { kind: 'unregistered', message: '' };

  const prompt = await promptBiometricAuth(lang);

  if (!prompt.success) {
    if (!prompt.countsAsFailure) return { kind: 'cancelled' };
    const { exhausted } = await recordBiometricFailure();
    if (!exhausted) return { kind: 'failed' };

    const reportKey = await getReportKey();
    await clearDeviceRegistration();
    try {
      const res = await apiClient.post('/api/auth/biometric/report-device-exhausted', {
        uid: reg.uid, deviceId: reg.deviceId, reportKey: reportKey ?? '',
      });
      const data = res.data as { locked?: boolean; remaining?: number | null };
      return { kind: 'exhausted', locked: data.locked ?? null, remaining: data.remaining ?? null };
    } catch {
      return { kind: 'exhausted', locked: null, remaining: null };
    }
  }

  await resetBiometricFailures();
  const secret = await getDeviceSecret();
  if (!secret) {
    await clearDeviceRegistration();
    return { kind: 'unregistered', message: '' };
  }

  let customToken: string;
  try {
    const res = await apiClient.post('/api/auth/biometric/login', {
      uid: reg.uid, deviceId: reg.deviceId, secret,
    });
    const data = res.data as { customToken: string; secret: string };
    // Store the next secret before anything else — the old one is already
    // dead on the server.
    await setDeviceSecret(data.secret);
    customToken = data.customToken;
  } catch (err: any) {
    const status = err?.response?.status;
    const serverMessage: string = err?.response?.data?.error ?? '';
    if (status === 401) {
      await clearDeviceRegistration();
      return { kind: 'unregistered', message: serverMessage };
    }
    return {
      kind: 'error',
      message: serverMessage || (lang === 'he' ? 'הכניסה הביומטרית נכשלה. נסה שוב.' : 'Biometric sign-in failed. Please try again.'),
    };
  }

  await signInWithCustomToken(auth, customToken);
  return { kind: 'signed_in' };
}
