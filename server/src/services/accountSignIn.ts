// services/accountSignIn.ts
//
// Keeps Firebase Auth in step with a user doc's `isActive` flag.
//
// Deactivating used to set only isActive:false. The Express API refuses
// such accounts (middleware/auth.ts), but Firebase Auth still accepted the
// password and kept refreshing the session, so a deactivated account went
// on reading Firestore directly from the client SDK — whatever its role's
// rules allowed. Deactivation now disables the Auth account and revokes its
// refresh tokens, so sign-in stops and no new ID token is ever issued (an
// existing one runs out within the hour).

import { auth, db } from '../config/firebase.js';
import { forgetTokensValidAfter } from '../middleware/auth.js';

export async function blockSignIn(uid: string): Promise<void> {
  await auth.updateUser(uid, { disabled: true });
  await auth.revokeRefreshTokens(uid);
  forgetTokensValidAfter(uid);
}

/** Re-enables sign-in after a deactivation, unless the account is also
 *  locked by an unanswered login-security incident (services/loginSecurity.ts)
 *  — lifting that is system_admin's call, not a delegate's. Returns whether
 *  sign-in was re-enabled. */
export async function allowSignInUnlessLocked(uid: string): Promise<boolean> {
  const security = (await db.collection('users').doc(uid).collection('private').doc('security').get()).data();
  if (security?.pendingIncidentCode) return false;
  await auth.updateUser(uid, { disabled: false });
  return true;
}
