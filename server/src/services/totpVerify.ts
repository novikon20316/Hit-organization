// src/services/totpVerify.ts
//
// The one place an authenticator (TOTP) code is checked. window: 1 accepts
// the previous, current and next 30s step, so a code stays valid for ~90s;
// without more, an observed code (shoulder-surfed, phished in real time,
// logged by a proxy) could be replayed inside that window. Each accepted
// code's time step is recorded on users/{uid}/private/totp.lastTotpStep, and
// a code whose step is not newer is refused — every code works once.

import speakeasy from 'speakeasy';
import { db } from '../config/firebase.js';

const STEP_SECONDS = 30;

/** Verify `token` against the stored `secret` (or `secretTemp` during
 *  enrollment) and burn its time step. False for a wrong, missing or reused code. */
export async function verifyTotpOnce(
  uid: string,
  token: unknown,
  field: 'secret' | 'secretTemp' = 'secret',
): Promise<boolean> {
  const code = String(token ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  const ref = db.collection('users').doc(uid).collection('private').doc('totp');
  // Transaction so two parallel requests with the same code can't both pass.
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    const secret = data?.[field];
    if (typeof secret !== 'string' || !secret) return false;
    const match = speakeasy.totp.verifyDelta({ secret, encoding: 'base32', token: code, window: 1 });
    if (!match) return false;
    const step = Math.floor(Date.now() / 1000 / STEP_SECONDS) + match.delta;
    const last = typeof data?.lastTotpStep === 'number' ? data.lastTotpStep : -1;
    if (step <= last) return false;
    tx.set(ref, { lastTotpStep: step }, { merge: true });
    return true;
  });
}
