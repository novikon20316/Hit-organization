// src/services/loginSecurity.ts
//
// Login itself is 100% client-side Firebase Auth — this server has no
// built-in visibility into failed password attempts. This service adds that
// visibility deliberately server-side rather than trusting the client's
// self-report: every "failed attempt" reported by the app is independently
// re-verified against Google's own Identity Toolkit REST API before it's
// counted, so a direct API call (bypassing the app entirely) can't fake
// failed-attempt reports against someone else's email.
//
// After 3 confirmed-wrong-password attempts on a real account, the account is
// disabled at the Firebase Auth level (stops any further guessing cold) and
// the owner gets a one-time link (same pattern as examinerTokens/
// defenseAccessGrants in services/examinerAccess.ts) asking "was this you?".
// Unlike those, this collection is server-mediated only — the mobile screen
// never reads/writes loginSecurityIncidents directly, since resolving one
// always requires an Admin-SDK action (re-enable the account, issue a
// password, or notify admins).

import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db, auth } from '../config/firebase.js';
import { sendNotificationEmail } from './emailService.js';
import { generateTempPassword, setTempPasswordHash } from './userImportExport.js';
import { serverHmac } from './serverSecret.js';
import { logAuditEvent } from './auditLog.js';
import { removeAllDevices } from './biometricDevices.js';

const INCIDENT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const FAILURE_THRESHOLD = 3;

// CRITICAL FIX: this endpoint is unauthenticated by necessity (a failed
// login has no token to key on) — but that also meant anyone who just knows
// a victim's email could submit 3 different garbage passwords and get that
// real account Firebase-disabled, with no credential of their own. Two
// changes close this:
//   1. Resubmitting the exact same wrong password (a person re-trying their
//      own typo, or a flaky client retrying the same failed request) now
//      counts once, not once per submission — tracked via a hash of the
//      last reported password.
//   2. Distinct wrong passwords arriving faster than a real person could
//      plausibly re-type one are collapsed into a single count too. This
//      doesn't make the endpoint immune to a patient, deliberately-throttled
//      attacker — no unauthenticated check fully can — but it closes the
//      trivial "fire 3 requests in under a second" version of the attack,
//      and is backed up by the failedLoginReportLimiter IP rate limit already
//      on this route plus the new system_admin "locked accounts" view below,
//      which gives fast visibility + a one-click lift if it ever fires on a
//      real account.
const MIN_MS_BETWEEN_COUNTED_ATTEMPTS = 5000;

// SECURITY (audit H3): anonymous failed-login reports could lock the same
// account again right after the owner answered "it was me" — anyone who
// knows an email could keep a coordinator or admin locked out indefinitely.
// Reports from this unauthenticated path now lock an account at most once
// per window; later bursts inside it are logged but don't disable it again
// (the sign-in itself still fails on the wrong password).
const ANON_LOCKOUT_WINDOW_MS = 24 * 60 * 60 * 1000;

// Deliberately NOT reusing examinerAccess.ts's generateUniqueCode — its
// charset includes `%`, `@`, `$` etc., which are safe in a query string
// (?token=...) but break when used as a raw URL PATH segment (confirmed live:
// a generated code containing `%` 500'd the /:code/confirm route). This
// code is used exclusively as a path segment, so keep it strictly
// alphanumeric — inherently URL-safe with no encoding to remember anywhere.
const CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CODE_LENGTH = 10;

function generateOneTimeCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_CHARSET[bytes[i]! % CODE_CHARSET.length];
  }
  return code;
}

async function generateUniqueCode(collection: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateOneTimeCode();
    const existing = await db.collection(collection).doc(code).get();
    if (!existing.exists) return code;
  }
  throw new Error('Failed to generate a unique incident code — please retry.');
}

// Public, well-known Firebase web API key for this project (same one already
// embedded in mobile/src/firebase/firebase.ts — Firebase web config is not a
// secret by design). Overridable via env in case the project ever changes.
const FIREBASE_WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyD7v2PB_ics4bDV346BxeIZjFvkbSHvjiM';

export interface IpLocation {
  city?:    string;
  region?:  string;
  country?: string;
}

type PasswordCheckResult = 'valid' | 'wrong_password' | 'no_such_user' | 'already_disabled' | 'unknown';

/**
 * Independently confirms whether `password` is actually wrong for `email`,
 * by asking Google directly — never trusts the client's claim alone.
 */
async function verifyPasswordViaIdentityToolkit(email: string, password: string): Promise<PasswordCheckResult> {
  let res: Response;
  try {
    res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_WEB_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: false }),
        signal: AbortSignal.timeout(8000),
      },
    );
  } catch (err) {
    console.error('Identity Toolkit verification call failed:', err);
    return 'unknown';
  }

  if (res.ok) return 'valid';

  const body: any = await res.json().catch(() => ({}));
  const message = body?.error?.message ?? '';

  if (message === 'EMAIL_NOT_FOUND') return 'no_such_user';
  if (message === 'INVALID_PASSWORD') return 'wrong_password';
  if (message === 'USER_DISABLED') return 'already_disabled';
  if (message === 'INVALID_LOGIN_CREDENTIALS') {
    // Project has email-enumeration protection on — Google no longer
    // distinguishes "no such user" from "wrong password" in this message.
    // Admin SDK can check existence without needing the password at all.
    try {
      await auth.getUserByEmail(email);
      return 'wrong_password';
    } catch {
      return 'no_such_user';
    }
  }
  if (message.startsWith('TOO_MANY_ATTEMPTS_TRY_LATER')) {
    // Google's own per-account throttling kicked in after repeated real
    // failed attempts — confirmed live in testing (Google starts returning
    // this before our own 3rd strike if attempts come in quick succession).
    // This is itself strong evidence of exactly the brute-force pattern this
    // feature exists to catch, so treat it the same as a confirmed wrong
    // password rather than silently dropping the report.
    return 'wrong_password';
  }
  console.error('Unexpected Identity Toolkit response, treating as unknown:', message);
  return 'unknown';
}

/** Best-effort IP → city/region/country. Fails open — never blocks the flow. */
export async function resolveIpLocation(ip: string): Promise<IpLocation | null> {
  if (!ip || ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.')) {
    return null; // local/private — nothing a public geo-IP lookup can resolve
  }
  try {
    const res = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const location: IpLocation = { city: data.city, region: data.region, country: data.country };
    return (location.city || location.region || location.country) ? location : null;
  } catch (err) {
    console.error('IP geolocation lookup failed:', err);
    return null;
  }
}

function formatLocation(loc: IpLocation | null): string {
  if (!loc) return '';
  return [loc.city, loc.region, loc.country].filter(Boolean).join(', ');
}

function formatDateTime(iso: string, lang: 'he' | 'en'): string {
  return new Date(iso).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', {
    timeZone: 'Asia/Jerusalem',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function securityDocRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('security');
}

/**
 * Called after the mobile client catches a client-side Firebase wrong-password
 * error. Independently re-verifies the attempt, and only counts/acts on it if
 * Google itself confirms the password was actually wrong for a real account.
 */
// Shared tail of both reportFailedLogin and reportBiometricExhausted below —
// creates the incident doc, disables the account at the Auth level, and
// emails the owner the "was this you?" link. Factored out so the two
// strike-sources (a confirmed wrong password vs. a device's biometric unlock
// exhausted) can never drift into two different lockout behaviors.
async function createLockoutIncidentAndNotify(uid: string, email: string, ip: string): Promise<void> {
  const code = await generateUniqueCode('loginSecurityIncidents');
  const location = await resolveIpLocation(ip);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INCIDENT_TTL_MS);

  await db.collection('loginSecurityIncidents').doc(code).set({
    code,
    uid,
    email,
    ip,
    location,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    status: 'pending',
    resolvedAt: null,
  });

  await securityDocRef(uid).set({ pendingIncidentCode: code }, { merge: true });

  // Stops any further guessing immediately — including by the real owner,
  // but they were already failing to log in, so this costs them nothing
  // beyond needing to check email first.
  await auth.updateUser(uid, { disabled: true });

  const userDoc = await db.collection('users').doc(uid).get();
  const userData = userDoc.data();
  const lang: 'he' | 'en' = userData?.language === 'en' ? 'en' : 'he';
  const baseUrl = process.env.EXAMINER_ACCESS_BASE_URL || ''; // same public deep-link base as examinerAccess.ts
  if (!baseUrl) {
    console.error(
      `login_security_alert for ${email}: EXAMINER_ACCESS_BASE_URL is unset — the "click here to respond" ` +
      `link in this email will be missing its domain and won't work.`
    );
  }
  const link = `${baseUrl}/login-security?code=${encodeURIComponent(code)}`;

  // Previously: a bare `.catch(console.error)` — a delivery failure vanished
  // into a server log nobody was watching, with no way to tell afterward
  // that the account got disabled but the owner was never actually notified.
  // Persisting the outcome on the incident doc makes that diagnosable.
  try {
    await sendNotificationEmail({
      toEmail: email,
      type: 'login_security_alert',
      lang,
      data: {
        name: userData?.displayName || '',
        email,
        dateTime: formatDateTime(now.toISOString(), lang),
        ip,
        location: formatLocation(location),
        link,
      },
    });
    await db.collection('loginSecurityIncidents').doc(code).update({ emailDelivery: 'sent' });
  } catch (err: any) {
    console.error(`Failed to send login_security_alert email for incident ${code.slice(0, 2)}*****:`, err);
    await db.collection('loginSecurityIncidents').doc(code).update({
      emailDelivery: 'failed',
      emailDeliveryError: String(err?.message ?? err),
    }).catch(() => {}); // best-effort — never let a logging write mask the original failure
  }
}

export async function reportFailedLogin(
  email: string,
  password: string,
  ip: string,
): Promise<{ locked: boolean }> {
  const result = await verifyPasswordViaIdentityToolkit(email, password);
  if (result !== 'wrong_password') return { locked: false };

  const userRecord = await auth.getUserByEmail(email).catch(() => null);
  if (!userRecord) return { locked: false }; // defensive — verify already implied existence

  const uid = userRecord.uid;

  // An account with no password sign-in (Google/Apple only) has no password
  // to guess: Google answers "invalid credentials" for any password, which
  // used to count as a strike and let anyone lock such an account.
  if (!userRecord.providerData.some((p) => p.providerId === 'password')) return { locked: false };

  // Feeds the "Live Transportation" admin table with a visible comment for
  // every confirmed-wrong-password attempt, not just the 3rd-strike lockout
  // below — uses the Admin-Auth record's own displayName so this doesn't add
  // an extra Firestore read to this public, unauthenticated endpoint.
  await logAuditEvent({
    userId: uid,
    userRole: 'unknown',
    action: 'login_failed',
    entityType: 'session',
    entityId: uid,
    explanation: `Failed login attempt from ${ip}`,
    userDisplayName: userRecord.displayName,
  });

  const securityRef = securityDocRef(uid);
  // Keyed HMAC, not a bare SHA-256: this value only feeds the equality check
  // below, and an unsalted hash of a real near-miss password is crackable
  // offline from a leaked doc. Key: LOGIN_SECURITY_HMAC_SECRET or
  // systemSecrets/loginSecurityHmac. Old SHA-256 values just don't match once.
  const passwordHash = await serverHmac('loginSecurityHmac', 'LOGIN_SECURITY_HMAC_SECRET', password);

  const shouldCreateIncident = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(securityRef);
    const data = snap.data() ?? {};

    // An incident is already awaiting the owner's response — don't pile on
    // more counting or send another alert email while one's outstanding.
    if (data.pendingIncidentCode) return false;

    const lastAt = (data.lastFailedLoginAt?.toMillis?.() as number | undefined) ?? 0;
    const isRepeatOfLastPassword = data.lastFailedPasswordHash === passwordHash;
    const isTooFastToBeARealRetry = !isRepeatOfLastPassword && lastAt > 0 && (Date.now() - lastAt) < MIN_MS_BETWEEN_COUNTED_ATTEMPTS;

    if (isRepeatOfLastPassword || isTooFastToBeARealRetry) {
      transaction.set(securityRef, {
        lastFailedPasswordHash: passwordHash,
        lastFailedLoginAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return false;
    }

    const newCount = (data.failedLoginCount ?? 0) + 1;
    if (newCount >= FAILURE_THRESHOLD) {
      const lastAnonLockoutAt = (data.lastAnonLockoutAt?.toMillis?.() as number | undefined) ?? 0;
      const lockedRecently = lastAnonLockoutAt > 0 && Date.now() - lastAnonLockoutAt < ANON_LOCKOUT_WINDOW_MS;
      transaction.set(securityRef, {
        failedLoginCount: 0,
        lastFailedPasswordHash: passwordHash,
        lastFailedLoginAt: FieldValue.serverTimestamp(),
        ...(lockedRecently ? {} : { lastAnonLockoutAt: FieldValue.serverTimestamp() }),
      }, { merge: true });
      return !lockedRecently;
    }

    transaction.set(securityRef, {
      failedLoginCount: newCount,
      lastFailedPasswordHash: passwordHash,
      lastFailedLoginAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return false;
  });

  if (!shouldCreateIncident) return { locked: false };

  await createLockoutIncidentAndNotify(uid, email, ip);
  return { locked: true };
}

/**
 * Called when a device's local biometric unlock has failed 3 times in a row.
 * Biometric match/no-match never leaves the device, so unlike
 * reportFailedLogin there's no password for this server to independently
 * re-verify — trustworthy anyway because this is only reachable via an
 * authenticated request (verifyToken already proved this is really this
 * account's own session), unlike the unauthenticated password-failure
 * endpoint above, which has to guard against someone reporting fake
 * failures against a victim's email with no credential of their own.
 *
 * Counts as exactly ONE strike in the same shared 3-strike pool
 * reportFailedLogin uses — not one strike per failed biometric attempt — so
 * a device exhausting its 3 local biometric attempts costs the account
 * the same as a single confirmed wrong password guess, same
 * FAILURE_THRESHOLD, same lockout/incident/email flow. The caller
 * (biometricUnlock.tsx) is expected to have already disabled biometric on
 * that device locally before calling this.
 */
export async function reportBiometricExhausted(uid: string, ip: string): Promise<{ locked: boolean; remaining: number }> {
  const userRecord = await auth.getUser(uid).catch(() => null);
  if (!userRecord?.email) return { locked: false, remaining: FAILURE_THRESHOLD };

  await logAuditEvent({
    userId: uid,
    userRole: 'unknown',
    action: 'login_failed',
    entityType: 'session',
    entityId: uid,
    explanation: `Biometric unlock exhausted (3 local failures) from ${ip}`,
    userDisplayName: userRecord.displayName,
  });

  const securityRef = securityDocRef(uid);

  const { shouldCreateIncident, newCount } = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(securityRef);
    const data = snap.data() ?? {};

    // Same outstanding-incident guard as reportFailedLogin — don't pile on
    // more counting while one's already awaiting the owner's response.
    if (data.pendingIncidentCode) {
      return { shouldCreateIncident: false, newCount: data.failedLoginCount ?? 0 };
    }

    const count = (data.failedLoginCount ?? 0) + 1;
    if (count >= FAILURE_THRESHOLD) {
      transaction.set(securityRef, {
        failedLoginCount: 0,
        lastFailedLoginAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { shouldCreateIncident: true, newCount: count };
    }

    transaction.set(securityRef, {
      failedLoginCount: count,
      lastFailedLoginAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { shouldCreateIncident: false, newCount: count };
  });

  if (!shouldCreateIncident) {
    return { locked: false, remaining: Math.max(0, FAILURE_THRESHOLD - newCount) };
  }

  await createLockoutIncidentAndNotify(uid, userRecord.email, ip);
  return { locked: true, remaining: 0 };
}

export interface IncidentSummary {
  email:     string;
  ip:        string;
  location:  string;
  dateTime:  string;
  status:    'pending' | 'confirmed_owner' | 'confirmed_attacker' | 'expired';
}

export async function getIncidentSummary(code: string): Promise<IncidentSummary | null> {
  const ref = db.collection('loginSecurityIncidents').doc(code);
  const snap = await ref.get();
  if (!snap.exists) return null;

  const data = snap.data()!;
  let status = data.status as IncidentSummary['status'];

  if (status === 'pending' && new Date(data.expiresAt).getTime() < Date.now()) {
    await ref.update({ status: 'expired' });
    status = 'expired';
  }

  return {
    email: data.email,
    ip: data.ip,
    location: formatLocation(data.location ?? null),
    dateTime: formatDateTime(data.createdAt, 'en'),
    status,
  };
}

export type IncidentDecision = 'owner' | 'attacker';

export async function resolveIncident(
  code: string,
  decision: IncidentDecision,
): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'already_resolved' | 'expired' }> {
  const ref = db.collection('loginSecurityIncidents').doc(code);

  // Atomically claim this incident before doing anything else below — a
  // double-click on the emailed confirmation link, a network retry, or the
  // account owner's click racing with an admin's liftLockout call (both
  // land here, see liftLockout below) could otherwise both pass a plain
  // `status !== 'pending'` check before either writes, and for the 'owner'
  // branch both go on to generate a temp password / call auth.updateUser /
  // send an email — two different temp passwords, only the second actually
  // valid, with the user possibly acting on the stale first email. The
  // claim (`resolvingClaim`) is released on any failure below so a
  // genuinely failed attempt can still be retried.
  let incident: FirebaseFirestore.DocumentData;
  try {
    await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists) throw new Error('NOT_FOUND');
      incident = snap.data()!;
      if (incident.status !== 'pending' || incident.resolvingClaim) throw new Error('ALREADY_RESOLVED');
      transaction.update(ref, { resolvingClaim: true });
    });
  } catch (err: any) {
    if (err?.message === 'NOT_FOUND') return { ok: false, reason: 'not_found' };
    if (err?.message === 'ALREADY_RESOLVED') return { ok: false, reason: 'already_resolved' };
    throw err;
  }

  try {
    const uid = incident!.uid as string;
    const securityRef = securityDocRef(uid);
    const resolvedAt = new Date().toISOString();

    if (new Date(incident!.expiresAt).getTime() < Date.now()) {
      await ref.update({ status: 'expired', resolvingClaim: FieldValue.delete() });
      // CRITICAL FIX: this branch used to leave `pendingIncidentCode` set on
      // the security doc after flipping the incident to 'expired' — confirmed
      // live (two ~6-week-old incidents, including the system_admin's own
      // account, sitting as 'pending' the whole time because nothing ever
      // visited their email link to trigger the lazy-expiry in
      // getIncidentSummary). With the field left in place, reportFailedLogin's
      // `if (data.pendingIncidentCode) return false` guard silently drops every
      // future failed-login report for that user forever — the exact same
      // stuck-tracking bug the 'owner'/'attacker' branches below already guard
      // against. Clear it here too so an expired incident actually stops
      // blocking future tracking instead of just changing its own label.
      await securityRef.set({ pendingIncidentCode: FieldValue.delete() }, { merge: true });
      return { ok: false, reason: 'expired' };
    }

    if (decision === 'owner') {
      const tempPassword = generateTempPassword();
      await auth.updateUser(uid, { password: tempPassword, disabled: false });
      await db.collection('users').doc(uid).update({
        mustChangePassword: true,
        updatedAt: new Date().toISOString(),
      });
      await setTempPasswordHash(uid, tempPassword);
      // Registered phones sign in without the password, so the new temp
      // password alone wouldn't shut out whoever triggered the lockout.
      await removeAllDevices(uid);
      await securityRef.set({ pendingIncidentCode: FieldValue.delete(), failedLoginCount: 0 }, { merge: true });
      await ref.update({ status: 'confirmed_owner', resolvedAt, resolvingClaim: FieldValue.delete() });

      const userDoc = await db.collection('users').doc(uid).get();
      const userData = userDoc.data();
      await sendNotificationEmail({
        toEmail: incident!.email,
        type: 'temp_password_issued',
        lang: userData?.language === 'en' ? 'en' : 'he',
        data: { name: userData?.displayName || '', tempPassword },
      }).catch((err) => console.error('Failed to send temp_password_issued email:', err));

      return { ok: true };
    }

    // decision === 'attacker' — leave the account disabled, alert admins.
    // Unregister the phones too: a biometric sign-in only checks the Auth
    // `disabled` flag, which an admin may clear later without a password reset.
    await removeAllDevices(uid);
    await securityRef.set({ pendingIncidentCode: FieldValue.delete() }, { merge: true });
    await ref.update({ status: 'confirmed_attacker', resolvedAt, resolvingClaim: FieldValue.delete() });
    await notifySystemAdmins({
      email: incident!.email,
      ip: incident!.ip,
      location: incident!.location ?? null,
      createdAt: incident!.createdAt,
    });

    return { ok: true };
  } catch (err) {
    await ref.update({ resolvingClaim: FieldValue.delete() }).catch(() => {});
    throw err;
  }
}

export interface PendingLockout {
  code:      string;
  uid:       string;
  email:     string;
  displayName: string;
  ip:        string;
  location:  string;
  createdAt: string;
}

/** system_admin "locked accounts" view — every account currently disabled by
 *  the 3-strikes flow, still awaiting either the owner's email link or an
 *  admin lifting it directly (see liftLockout below). */
export async function listPendingLockouts(): Promise<PendingLockout[]> {
  const snap = await db.collection('loginSecurityIncidents').where('status', '==', 'pending').orderBy('createdAt', 'desc').get();
  if (snap.empty) return [];

  const allIncidents = snap.docs.map((d) => ({ code: d.id, ...d.data() } as any));

  // Self-healing, same as getIncidentSummary's lazy expiry: a 'pending'
  // incident whose 7-day TTL already passed isn't a real lockout anymore —
  // it's just never been visited (owner's email link, or this admin view)
  // to trigger the flip. Confirmed live: two incidents from ~6 weeks ago,
  // including the system_admin's own account (obviously not actually
  // locked — it was in active use), sat as 'pending' the whole time and
  // showed up here as if currently locked the moment the index that powers
  // this query started working. Expire them here too, so this view only
  // ever reports genuinely outstanding lockouts.
  const now = Date.now();
  const stale = allIncidents.filter((inc) => new Date(inc.expiresAt).getTime() < now);
  await Promise.all(stale.map(async (inc) => {
    await db.collection('loginSecurityIncidents').doc(inc.code).update({ status: 'expired' });
    await securityDocRef(inc.uid).set({ pendingIncidentCode: FieldValue.delete() }, { merge: true });
  }));

  const incidents = allIncidents.filter((inc) => !stale.includes(inc));
  if (incidents.length === 0) return [];

  const userSnaps = await Promise.all(incidents.map((inc) => db.collection('users').doc(inc.uid).get()));

  return incidents.map((inc, i) => ({
    code:        inc.code,
    uid:         inc.uid,
    email:       inc.email,
    displayName: userSnaps[i]?.data()?.displayName ?? '',
    ip:          inc.ip ?? '',
    location:    formatLocation(inc.location ?? null),
    createdAt:   inc.createdAt,
  }));
}

/** system_admin lifting a lockout directly from the admin panel — reuses the
 *  exact same "was this you? → yes" recovery path the account owner's own
 *  email link triggers (re-enable, issue+email a fresh temp password, clear
 *  the pending incident) rather than a separate, divergent code path. */
export async function liftLockout(code: string): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'already_resolved' | 'expired' }> {
  return resolveIncident(code, 'owner');
}

/**
 * CRITICAL FIX: resetUserPasswordAdmin (adminController.ts) and any other
 * "just re-enable this account" path already clear the Auth-level `disabled`
 * flag directly instead of going through liftLockout — confirmed live on a
 * real account: an admin used "reset password" on a 3-strikes-locked user,
 * which cleared `disabled` but left `pendingIncidentCode` set on their
 * security doc and the incident stuck at status 'pending' forever. Every
 * later failed-login report for that user then silently no-ops (see the
 * `if (data.pendingIncidentCode) return false` guard in reportFailedLogin
 * above) — no new incident, no alert email, no lockout — and the stale
 * 'pending' incident permanently pollutes the system_admin "locked accounts"
 * list. Call this from any path that re-enables a user's Auth account
 * outside the normal lift/resolve flow, so the incident bookkeeping never
 * outlives the actual lock.
 */
export async function clearStalePendingIncident(uid: string): Promise<void> {
  const securityRef = securityDocRef(uid);
  const snap = await securityRef.get();
  const pendingCode = snap.data()?.pendingIncidentCode as string | undefined;
  if (!pendingCode) return;

  await db.collection('loginSecurityIncidents').doc(pendingCode).update({
    status: 'confirmed_owner',
    resolvedAt: new Date().toISOString(),
  }).catch((err) => console.error(`Failed to resolve stale incident ${pendingCode} for ${uid}:`, err));

  await securityRef.set({ pendingIncidentCode: FieldValue.delete(), failedLoginCount: 0 }, { merge: true });
}

async function notifySystemAdmins(incident: {
  email: string;
  ip: string;
  location: IpLocation | null;
  createdAt: string;
}): Promise<void> {
  const [byRole, byRolesArray] = await Promise.all([
    db.collection('users').where('role', '==', 'system_admin').get(),
    db.collection('users').where('roles', 'array-contains', 'system_admin').get(),
  ]);

  const admins = new Map<string, FirebaseFirestore.DocumentData>();
  byRole.docs.forEach((d) => admins.set(d.id, d.data()));
  byRolesArray.docs.forEach((d) => admins.set(d.id, d.data()));

  const location = formatLocation(incident.location);

  await Promise.all(Array.from(admins.entries()).map(async ([adminUid, adminData]) => {
    const lang: 'he' | 'en' = adminData?.language === 'en' ? 'en' : 'he';
    const dateTime = formatDateTime(incident.createdAt, lang);

    await db.collection('notifications').add({
      recipientId: adminUid,
      type: 'suspicious_login',
      titleHe: '🚨 ניסיון התחברות חשוד',
      titleEn: '🚨 Suspicious login attempt',
      bodyHe: `ניסיון התחברות לחשבון ${incident.email} מכתובת ${incident.ip}${location ? ` (${location})` : ''} ב-${dateTime}, סומן כלא-מזוהה על ידי בעל החשבון.`,
      bodyEn: `A login attempt on ${incident.email} from ${incident.ip}${location ? ` (${location})` : ''} at ${dateTime} was flagged as not recognized by the account owner.`,
      isRead: false,
      relatedProjectId: null,
      relatedMilestoneId: null,
      createdAt: FieldValue.serverTimestamp(),
      targetScreen: 'login_security',
    }).catch((err) => console.error('Failed to create admin notification:', err));

    if (adminData?.email) {
      await sendNotificationEmail({
        toEmail: adminData.email,
        type: 'suspicious_login_admin_alert',
        lang,
        data: {
          name: adminData?.displayName || '',
          attemptedEmail: incident.email,
          ip: incident.ip,
          location,
          dateTime,
        },
      }).catch((err) => console.error('Failed to send suspicious_login_admin_alert email:', err));
    }
  }));
}
