// src/services/biometricDevices.ts
//
// Device-registered biometric login (mobile).
//
// When a user turns on biometric login, the phone is registered here: the
// server gives it a random device secret, keeps only the secret's SHA-256,
// and the phone keeps the secret in its secure store. To sign in later the
// phone passes the OS Face ID / fingerprint check, sends {uid, deviceId,
// secret}, and gets back a Firebase custom token — no email/password or
// Google sign-in. The new sign-in has a fresh auth_time, so an account with
// 2FA on still has to enter its code (middleware/auth.ts + twoFactorSessions.ts
// refuse every API call from that session until it does).
//
// The secret is replaced on every successful sign-in, so a copied secret
// works at most once and stops working for whichever side uses it second.
//
// A second, separate per-device `reportKey` (stored on the phone without the
// biometric step) lets a phone that failed the biometric check 3 times
// report that and unregister itself while nobody is signed in.
//
// Stored in users/{uid}/private/biometricDevices — the `private`
// subcollection is denied to every client by Firestore rules (see
// authController.ts's totpRef), so only this server reads it.

import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db, auth } from '../config/firebase.js';
import { logAuditEvent } from './auditLog.js';

const MAX_DEVICES_PER_USER = 10;

export interface BiometricDeviceRecord {
  secretHash: string;
  reportKeyHash: string;
  platform: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
}

function devicesRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('biometricDevices');
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function newSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function sameHash(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

const DEVICE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
export function isValidDeviceId(id: unknown): id is string {
  return typeof id === 'string' && DEVICE_ID_RE.test(id);
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

async function readDevices(uid: string): Promise<Record<string, BiometricDeviceRecord>> {
  const snap = await devicesRef(uid).get();
  return (snap.data()?.devices ?? {}) as Record<string, BiometricDeviceRecord>;
}

/** Register (or re-register) this phone for the signed-in user. Returns the
 *  device secret and report key — the only time either leaves the server. */
export async function registerDevice(
  uid: string,
  input: { deviceId: string; platform?: unknown; deviceName?: unknown },
): Promise<{ secret: string; reportKey: string }> {
  const secret = newSecret();
  const reportKey = newSecret();
  const record: BiometricDeviceRecord = {
    secretHash: sha256(secret),
    reportKeyHash: sha256(reportKey),
    platform: clip(input.platform, 20),
    deviceName: clip(input.deviceName, 80),
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(devicesRef(uid));
    const devices = { ...((snap.data()?.devices ?? {}) as Record<string, BiometricDeviceRecord>) };
    devices[input.deviceId] = record;
    // Keep the newest MAX_DEVICES_PER_USER — old phones fall off the end.
    const kept = Object.entries(devices)
      .sort(([, a], [, b]) => (b.lastUsedAt ?? b.createdAt).localeCompare(a.lastUsedAt ?? a.createdAt))
      .slice(0, MAX_DEVICES_PER_USER);
    tx.set(devicesRef(uid), { devices: Object.fromEntries(kept), updatedAt: new Date().toISOString() });
  });

  return { secret, reportKey };
}

export async function removeDevice(uid: string, deviceId: string): Promise<void> {
  await devicesRef(uid).set({ devices: { [deviceId]: FieldValue.delete() } }, { merge: true });
}

/** Unregister every phone of this user. Called whenever the account's
 *  credentials are reset (admin password reset, lockout resolution, 2FA
 *  reset) — a registered phone signs in without the password, so leaving it
 *  registered would let whoever held it walk straight past the reset. */
export async function removeAllDevices(uid: string): Promise<void> {
  await devicesRef(uid).delete();
}

export type BiometricLoginResult =
  | { ok: true; customToken: string; newSecret: string }
  | { ok: false; reason: 'unknown_device' | 'account_disabled' | 'account_locked' };

/** Check the phone's secret and, if it matches, mint a sign-in token and
 *  replace the secret. */
export async function biometricLogin(
  uid: string,
  deviceId: string,
  secret: string,
  ip: string,
): Promise<BiometricLoginResult> {
  const userRecord = await auth.getUser(uid).catch(() => null);
  if (!userRecord) return { ok: false, reason: 'unknown_device' };

  const rotated = newSecret();
  const matched = await db.runTransaction(async (tx) => {
    const snap = await tx.get(devicesRef(uid));
    const devices = (snap.data()?.devices ?? {}) as Record<string, BiometricDeviceRecord>;
    const device = devices[deviceId];
    if (!device || !sameHash(sha256(secret), device.secretHash)) return false;
    tx.set(devicesRef(uid), {
      devices: { [deviceId]: { ...device, secretHash: sha256(rotated), lastUsedAt: new Date().toISOString() } },
    }, { merge: true });
    return true;
  });

  if (!matched) {
    await logAuditEvent({
      userId: uid,
      userRole: 'unknown',
      action: 'login_failed',
      entityType: 'session',
      entityId: uid,
      explanation: `Biometric sign-in refused: unknown device or wrong device secret (${deviceId}) from ${ip}`,
      userDisplayName: userRecord.displayName,
    });
    return { ok: false, reason: 'unknown_device' };
  }

  // A locked account (3 strikes, waiting on the owner's "was this you?"
  // answer) is disabled at the Auth level; Firestore isActive is the admin
  // switch. Checked after the secret so a stranger learns nothing.
  if (userRecord.disabled) return { ok: false, reason: 'account_locked' };
  const userDoc = await db.collection('users').doc(uid).get();
  if (!userDoc.exists || userDoc.data()?.isActive === false) return { ok: false, reason: 'account_disabled' };

  const customToken = await auth.createCustomToken(uid);
  return { ok: true, customToken, newSecret: rotated };
}

/** A phone failed the biometric check 3 times: if its report key is right,
 *  unregister it. Returns whether the key matched (only then does the caller
 *  count a strike against the account). */
export async function removeDeviceByReportKey(uid: string, deviceId: string, reportKey: string): Promise<boolean> {
  const devices = await readDevices(uid);
  const device = devices[deviceId];
  if (!device || !sameHash(sha256(reportKey), device.reportKeyHash)) return false;
  await removeDevice(uid, deviceId);
  return true;
}
