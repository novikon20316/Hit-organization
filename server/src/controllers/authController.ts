import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { db, auth } from '../config/firebase.js'; // your firebase config
import { Response } from 'express';
import { AuthenticatedRequest, forgetTokensValidAfter } from '../middleware/auth.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { sendNotificationEmail } from '../services/emailService.js';
import { reportBiometricExhausted } from '../services/loginSecurity.js';
import { L } from '../utils/localize.js';
import { markSessionVerified, isSessionVerified } from '../services/twoFactorSessions.js';
import {
  registerDevice, removeDevice, removeAllDevices, biometricLogin, removeDeviceByReportKey, isValidDeviceId,
} from '../services/biometricDevices.js';
import { logAuditEvent } from '../services/auditLog.js';
import { verifyTotpOnce } from '../services/totpVerify.js';

const RECOVERY_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function hashRecoveryCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

// Emailed 6-digit codes are a 1-in-900,000 guess, but the per-IP totpLimiter
// alone doesn't stop someone rotating IPs — so each code also dies after this
// many wrong tries and a new one has to be emailed.
const MAX_EMAILED_CODE_ATTEMPTS = 5;

function newEmailedCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

type EmailedCodeResult = 'ok' | 'missing' | 'expired' | 'wrong' | 'exhausted';

/** Check an emailed code stored as {hash, expiry, attempts} fields on `ref`.
 *  Runs in a transaction so parallel guesses can't each read the same
 *  attempt count. A match or the final wrong try deletes the code. */
async function checkEmailedCode(
  ref: FirebaseFirestore.DocumentReference,
  fields: { hash: string; expiry: string; attempts: string },
  code: string,
): Promise<EmailedCodeResult> {
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    const storedHash = data?.[fields.hash] as string | undefined;
    const storedExpiry = data?.[fields.expiry] as Timestamp | undefined;
    if (!storedHash || !storedExpiry) return 'missing';
    if (Date.now() > storedExpiry.toMillis()) return 'expired';

    const clear = {
      [fields.hash]: FieldValue.delete(),
      [fields.expiry]: FieldValue.delete(),
      [fields.attempts]: FieldValue.delete(),
    };
    if (hashRecoveryCode(code) === storedHash) {
      tx.set(ref, clear, { merge: true });
      return 'ok';
    }
    const attempts = (typeof data?.[fields.attempts] === 'number' ? data[fields.attempts] : 0) + 1;
    if (attempts >= MAX_EMAILED_CODE_ATTEMPTS) {
      tx.set(ref, clear, { merge: true });
      return 'exhausted';
    }
    tx.set(ref, { [fields.attempts]: attempts }, { merge: true });
    return 'wrong';
  });
}

const EXHAUSTED_CODE_MESSAGE: [string, string] = [
  'Too many wrong attempts — this code no longer works. Please request a new one.',
  'יותר מדי ניסיונות שגויים — הקוד הזה כבר לא תקף. יש לבקש קוד חדש.',
];

// TOTP secrets/recovery-hash live here, not on users/{uid} directly — that doc
// is readable by any signed-in user (students need to read supervisors' names
// off it), so a client-readable Firestore path can never hold these. Firestore
// rules deny all client access to this subcollection outright; only the Admin
// SDK (this server) can reach it, since Admin SDK bypasses security rules.
function totpRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('totp');
}

// Step 1: Generate secret + QR code for the student
export const setup2FA = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user; // from your verifyToken middleware
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  try {
    // 2FA is already active — resetting it must go through the email-verified
    // recovery flow (requestTotpRecoveryCode / verifyTotpRecoveryCode) instead
    // of this endpoint, or anyone who knows the password could silently swap
    // in their own authenticator without proving anything else.
    const existingDoc = await db.collection('users').doc(user.uid).get();
    if (existingDoc.data()?.totp_enabled) {
      return res.status(403).json({ error: L(req, '2FA is already enabled. Use account recovery to reset it.', 'האימות הדו-שלבי כבר מופעל. יש להשתמש בשחזור חשבון כדי לאפס אותו.') });
    }

    const secret = speakeasy.generateSecret({
      name: `HIT Final Projects (${user.email})`,
      length: 20,
    });

    // Save temp secret until user confirms — set() with merge since this
    // subcollection doc may not exist yet for a first-time setup.
    await totpRef(user.uid).set({ secretTemp: secret.base32 }, { merge: true });

    const otpauthUrl = secret.otpauth_url;
    if (!otpauthUrl) return res.status(500).json({ error: L(req, 'Failed to generate secret.', 'יצירת הקוד הסודי נכשלה.') });

    const qrCode = await QRCode.toDataURL(otpauthUrl);
    res.json({ qrCode, secret: secret.base32, otpauthUrl: otpauthUrl });
  } catch (error: any) {
    console.error('setup2FA error:', error);
    res.status(500).json({ error: L(req, 'Failed to set up 2FA.', 'הגדרת האימות הדו-שלבי נכשלה.') });
  }
};

// Step 2: Student scans QR, enters code — activate 2FA
export const verify2FA = async (req: AuthenticatedRequest, res: Response) => {
  const { token } = req.body;
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  try {
    const totpDoc = await totpRef(user.uid).get();
    const { secretTemp } = totpDoc.data() ?? {};

    // Single-use check (services/totpVerify.ts) — also burns this step so the
    // enrollment code can't be replayed at the login step right after.
    const verified = await verifyTotpOnce(user.uid, token, 'secretTemp');

    if (!verified) return res.status(400).json({ error: L(req, 'Invalid code. Try again.', 'קוד שגוי. נסה/נסי שוב.') });

    const completingRecovery = totpDoc.data()?.recoveryPending === true;
    await Promise.all([
      db.collection('users').doc(user.uid).update({ totp_enabled: true }),
      totpRef(user.uid).set({ secret: secretTemp, secretTemp: FieldValue.delete(), recoveryPending: FieldValue.delete() }, { merge: true }),
    ]);

    if (completingRecovery) {
      // A 2FA reset by email: sign out every session, this one included
      // (middleware/auth.ts's tokensValidAfterMs) — a session someone else
      // already had must not outlive the owner replacing the authenticator.
      // Not done at the recovery-code step, since this session still needs
      // to reach this endpoint to confirm the new authenticator.
      await auth.revokeRefreshTokens(user.uid);
      forgetTokensValidAfter(user.uid);
      await logAuditEvent({
        userId: user.uid,
        userRole: user.role ?? 'unknown',
        action: 'two_factor_reset',
        entityType: 'session',
        entityId: user.uid,
        explanation: 'Authenticator replaced via emailed recovery code; all sessions signed out',
      });
      return res.json({ success: true, signInAgain: true });
    }

    // The session that just proved the new authenticator counts as verified
    // (services/twoFactorSessions.ts) — otherwise turning 2FA on would
    // immediately lock this session out.
    await markSessionVerified(user.uid, user.authTime);

    res.json({ success: true });
  } catch (error: any) {
    console.error('verify2FA error:', error);
    res.status(500).json({ error: L(req, 'Failed to verify 2FA code.', 'אימות קוד האימות הדו-שלבי נכשל.') });
  }
};

// Step 3: During login — validate the 6-digit code
/** GET /api/auth/2fa/session-status — has THIS sign-in session (its
 *  auth_time) entered its 2FA code? Lets the web app keep a password-only
 *  session on the code screen instead of rendering dashboards from direct
 *  Firestore reads (the API itself already refuses such a session). */
export const twoFactorSessionStatus = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const snap = await db.collection('users').doc(user.uid).get();
    const totpEnabled = snap.data()?.totp_enabled === true;
    const verified = !totpEnabled || (await isSessionVerified(user.uid, user.authTime));
    return res.status(200).json({ totpEnabled, verified });
  } catch (error) {
    console.error('twoFactorSessionStatus error:', error);
    return res.status(500).json({ error: L(req, 'Could not check the 2FA status.', 'בדיקת מצב האימות הדו-שלבי נכשלה.') });
  }
};

export const login2FA = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') }); // ← fix 1: guard

  const { token } = req.body; // ← fix 2: remove uid from here, use middleware

  try {
    const userDoc = await db.collection('users').doc(user.uid).get(); // ← fix 3: uid from middleware
    const { totp_enabled } = userDoc.data()!;

    if (!totp_enabled) return res.status(400).json({ error: L(req, '2FA not set up.', 'האימות הדו-שלבי לא הוגדר.') });

    // Single-use: a code already accepted (by any endpoint) is refused for
    // the rest of its ~90s window — services/totpVerify.ts.
    const verified = await verifyTotpOnce(user.uid, token);

    if (!verified) return res.status(401).json({ error: L(req, 'Invalid 2FA code.', 'קוד אימות דו-שלבי שגוי.') });

    // ✅ fix 4: save today's verification so _layout.tsx can skip 2FA for rest of day
    await db.collection('users').doc(user.uid).update({
      totp_last_verified: FieldValue.serverTimestamp(),
    });
    // What the server actually checks: THIS sign-in session passed the code
    // (services/twoFactorSessions.ts, enforced in middleware/auth.ts).
    await markSessionVerified(user.uid, user.authTime);

    res.json({ success: true });
  } catch (error: any) {
    console.error('login2FA error:', error);
    res.status(500).json({ error: L(req, 'Failed to verify 2FA code.', 'אימות קוד האימות הדו-שלבי נכשל.') });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Lost-authenticator recovery — for a user stuck at the verify2fa screen
// (e.g. they deleted Google Authenticator). Two steps:
//   1. requestTotpRecoveryCode — emails a one-time code to the account's
//      own address (the user is already password-authenticated at this
//      point, just not yet 2FA-verified, so req.user.email is trustworthy).
//   2. verifyTotpRecoveryCode  — checks that code, then generates a brand
//      new TOTP secret/QR (same shape as setup2FA) so the user can enroll a
//      fresh authenticator. The existing /api/auth/2fa/verify endpoint is
//      reused to confirm the new secret and re-enable 2FA.
// ─────────────────────────────────────────────────────────────────────────────

/** Tell the account owner their authenticator is being reset — if it
 *  wasn't them, this is how they find out. Best-effort: a mail hiccup must
 *  not block a genuine recovery. */
async function notifyTwoFactorReset(uid: string, email: string | undefined): Promise<void> {
  if (!email) return;
  const userData = (await db.collection('users').doc(uid).get()).data();
  const lang = userData?.language === 'en' ? 'en' : 'he';
  await sendNotificationEmail({
    toEmail: email,
    type:    'general',
    lang,
    data: {
      name: userData?.displayName || '',
      message: lang === 'en'
        ? 'Two-factor authentication on your account was just reset using a code sent to this email. All devices will be signed out and biometric login was turned off. If this wasn\'t you, change your password and contact the system administrator right away.'
        : 'האימות הדו-שלבי בחשבונך אופס כעת באמצעות קוד שנשלח לכתובת זו. כל המכשירים ינותקו והכניסה הביומטרית בוטלה. אם לא את/ה ביצעת זאת, יש לשנות סיסמה ולפנות מיד למנהל המערכת.',
    },
  }).catch((err) => console.error(`Failed to send 2FA-reset notice for ${uid}:`, err));
}

// Step R1: email a 6-digit recovery code to the account's own address
export const requestTotpRecoveryCode = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!user.email) return res.status(400).json({ error: L(req, 'No email on file for this account.', 'לא קיימת כתובת אימייל רשומה לחשבון זה.') });

  try {
    const userDoc  = await db.collection('users').doc(user.uid).get();
    const userData = userDoc.data();
    if (!userData?.totp_enabled) {
      return res.status(400).json({ error: L(req, '2FA is not set up on this account.', 'האימות הדו-שלבי לא הוגדר בחשבון זה.') });
    }

    const code = newEmailedCode();

    await totpRef(user.uid).set({
      recoveryCodeHash: hashRecoveryCode(code),
      recoveryExpires:  Timestamp.fromMillis(Date.now() + RECOVERY_CODE_TTL_MS),
      recoveryAttempts: 0,
    }, { merge: true });

    await sendNotificationEmail({
      toEmail: user.email,
      type:    'totp_recovery_code',
      lang:    userData.language === 'en' ? 'en' : 'he',
      data:    { name: userData.displayName || '', code },
    });

    res.json({ success: true, message: 'Recovery code sent to your email.' });
  } catch (error: any) {
    console.error('requestTotpRecoveryCode error:', error);
    res.status(500).json({ error: L(req, 'Failed to send recovery code.', 'שליחת קוד השחזור נכשלה.') });
  }
};

// Step R2: verify that emailed code, then hand back a brand-new QR to enroll
export const verifyTotpRecoveryCode = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { code } = req.body;
  if (!code || typeof code !== 'string') {
    return res.status(400).json({ error: L(req, 'Recovery code is required.', 'יש להזין קוד שחזור.') });
  }

  try {
    const result = await checkEmailedCode(
      totpRef(user.uid),
      { hash: 'recoveryCodeHash', expiry: 'recoveryExpires', attempts: 'recoveryAttempts' },
      code,
    );
    if (result === 'missing') {
      return res.status(400).json({ error: L(req, 'No recovery code was requested. Please request a new one.', 'לא התבקש קוד שחזור. יש לבקש קוד חדש.') });
    }
    if (result === 'expired') {
      return res.status(400).json({ error: L(req, 'This recovery code has expired. Please request a new one.', 'קוד השחזור הזה פג תוקף. יש לבקש קוד חדש.') });
    }
    if (result === 'exhausted') {
      return res.status(400).json({ error: L(req, ...EXHAUSTED_CODE_MESSAGE) });
    }
    if (result === 'wrong') {
      return res.status(400).json({ error: L(req, 'Invalid recovery code.', 'קוד שחזור שגוי.') });
    }

    // Code confirmed (and already cleared — single use). Issue a fresh TOTP
    // secret, pending confirmation via the normal /api/auth/2fa/verify
    // endpoint; `recoveryPending` tells that endpoint this is a reset, so it
    // signs out every other session once the new authenticator is confirmed.
    const secret = speakeasy.generateSecret({
      name: `HIT Final Projects (${user.email})`,
      length: 20,
    });

    await totpRef(user.uid).set({
      secretTemp:      secret.base32,
      recoveryPending: true,
    }, { merge: true });

    // A registered phone signs in without the password and would only need
    // the (new) code — unregister them all now, as the reset is under way.
    await removeAllDevices(user.uid);
    await notifyTwoFactorReset(user.uid, user.email);

    const otpauthUrl = secret.otpauth_url;
    if (!otpauthUrl) return res.status(500).json({ error: L(req, 'Failed to generate secret.', 'יצירת הקוד הסודי נכשלה.') });

    const qrCode = await QRCode.toDataURL(otpauthUrl);
    res.json({ qrCode, secret: secret.base32, otpauthUrl });
  } catch (error: any) {
    console.error('verifyTotpRecoveryCode error:', error);
    res.status(500).json({ error: L(req, 'Failed to verify recovery code.', 'אימות קוד השחזור נכשל.') });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Biometric login setup — confirms the account owner actually controls this
// email before a device is allowed to register for Face ID/fingerprint
// unlock, same reasoning as the TOTP recovery flow above (already
// password-authenticated via req.user, just proving this specific request —
// "enable biometric on this device" — is really them and not e.g. someone
// who grabbed an unlocked phone). Two steps, same shape as requestTotp-
// RecoveryCode/verifyTotpRecoveryCode: email a 6-digit code, verify it. On
// success the mobile client itself triggers the native Face ID/fingerprint
// enrollment prompt and marks the device locally — there's nothing further
// for the server to issue (unlike TOTP, which hands back a new QR/secret).
// ─────────────────────────────────────────────────────────────────────────────

const BIOMETRIC_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Biometric setup code lives in its own private subdoc, same reasoning as
// totpRef above — users/{uid} is readable by any signed-in user.
function biometricSetupRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('biometricSetup');
}

function checkBiometricSetupCode(uid: string, code: string): Promise<EmailedCodeResult> {
  return checkEmailedCode(biometricSetupRef(uid), { hash: 'codeHash', expiry: 'expiresAt', attempts: 'attempts' }, code);
}

function biometricCodeError(req: AuthenticatedRequest, result: Exclude<EmailedCodeResult, 'ok'>): string {
  switch (result) {
    case 'missing': return L(req, 'No verification code was requested. Please request a new one.', 'לא התבקש קוד אימות. יש לבקש קוד חדש.');
    case 'expired': return L(req, 'This code has expired. Please request a new one.', 'הקוד הזה פג תוקף. יש לבקש קוד חדש.');
    case 'exhausted': return L(req, ...EXHAUSTED_CODE_MESSAGE);
    case 'wrong': return L(req, 'Invalid code.', 'קוד שגוי.');
  }
}

export const requestBiometricSetupCode = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!user.email) return res.status(400).json({ error: L(req, 'No email on file for this account.', 'לא קיימת כתובת אימייל רשומה לחשבון זה.') });

  try {
    const userDoc  = await db.collection('users').doc(user.uid).get();
    const userData = userDoc.data();

    const code = newEmailedCode();

    await biometricSetupRef(user.uid).set({
      codeHash: hashRecoveryCode(code),
      expiresAt: Timestamp.fromMillis(Date.now() + BIOMETRIC_CODE_TTL_MS),
      attempts: 0,
    }, { merge: true });

    await sendNotificationEmail({
      toEmail: user.email,
      type:    'biometric_setup_code',
      lang:    userData?.language === 'en' ? 'en' : 'he',
      data:    { name: userData?.displayName || '', code },
    });

    res.json({ success: true, message: 'Verification code sent to your email.' });
  } catch (error: any) {
    console.error('requestBiometricSetupCode error:', error);
    res.status(500).json({ error: L(req, 'Failed to send verification code.', 'שליחת קוד האימות נכשלה.') });
  }
};

export const verifyBiometricSetupCode = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { code } = req.body;
  if (!code || typeof code !== 'string') {
    return res.status(400).json({ error: L(req, 'Verification code is required.', 'יש להזין קוד אימות.') });
  }

  try {
    // Single use — a match clears it regardless of what the client does next
    // with the native enrollment prompt.
    const result = await checkBiometricSetupCode(user.uid, code);
    if (result !== 'ok') return res.status(400).json({ error: biometricCodeError(req, result) });

    res.json({ success: true });
  } catch (error: any) {
    console.error('verifyBiometricSetupCode error:', error);
    res.status(500).json({ error: L(req, 'Failed to verify code.', 'אימות הקוד נכשל.') });
  }
};

/**
 * POST /api/auth/biometric/report-exhausted
 * Called once a device's local biometric unlock has failed 3 times in a
 * row — the mobile client has already disabled biometric on that device by
 * the time this fires. Counts as one strike in the same shared 3-strike
 * pool as a wrong password (see services/loginSecurity.ts's
 * reportBiometricExhausted) — this doesn't log the user out or touch their
 * current session, it only affects the account-wide failed-attempt count.
 */
export const reportBiometricExhaustedAttempt = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  try {
    const result = await reportBiometricExhausted(user.uid, req.ip ?? '');
    res.json(result);
  } catch (error: any) {
    console.error('reportBiometricExhaustedAttempt error:', error);
    res.status(500).json({ error: L(req, 'Failed to report biometric failure.', 'דיווח כשל האימות הביומטרי נכשל.') });
  }
};


// ─── Device-registered biometric login ──────────────────────────────────────
// See services/biometricDevices.ts for the whole design.

/**
 * POST /api/auth/biometric/register  { code, deviceId, platform, deviceName }
 * Signed-in user, with the 6-digit code emailed by /biometric/request-code.
 * Registers this phone and returns its secret + report key.
 */
export const registerBiometricDevice = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { code, deviceId, platform, deviceName } = req.body ?? {};
  if (!code || typeof code !== 'string') {
    return res.status(400).json({ error: L(req, 'Verification code is required.', 'יש להזין קוד אימות.') });
  }
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ error: L(req, 'Invalid device.', 'מכשיר לא תקין.') });
  }

  try {
    const result = await checkBiometricSetupCode(user.uid, code);
    if (result !== 'ok') return res.status(400).json({ error: biometricCodeError(req, result) });

    const { secret, reportKey } = await registerDevice(user.uid, { deviceId, platform, deviceName });
    await logAuditEvent({
      userId: user.uid,
      userRole: user.role ?? 'unknown',
      action: 'login',
      entityType: 'session',
      entityId: user.uid,
      explanation: `Biometric login enabled on device ${deviceId} (${typeof platform === 'string' ? platform.slice(0, 20) : 'unknown'})`,
    });
    res.json({ success: true, secret, reportKey });
  } catch (error: any) {
    console.error('registerBiometricDevice error:', error);
    res.status(500).json({ error: L(req, 'Failed to enable biometric login.', 'הפעלת הכניסה הביומטרית נכשלה.') });
  }
};

/** POST /api/auth/biometric/unregister  { deviceId } — signed-in user turns it off on this phone. */
export const unregisterBiometricDevice = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const { deviceId } = req.body ?? {};
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ error: L(req, 'Invalid device.', 'מכשיר לא תקין.') });
  }
  try {
    await removeDevice(user.uid, deviceId);
    res.json({ success: true });
  } catch (error: any) {
    console.error('unregisterBiometricDevice error:', error);
    res.status(500).json({ error: L(req, 'Failed to turn off biometric login.', 'ביטול הכניסה הביומטרית נכשל.') });
  }
};

/**
 * POST /api/auth/biometric/login  { uid, deviceId, secret }   (no token — this IS the sign-in)
 * The phone already passed the OS biometric check. Returns a Firebase custom
 * token plus the device's next secret. 2FA still follows, enforced server-side.
 */
export const biometricLoginHandler = async (req: AuthenticatedRequest, res: Response) => {
  const { uid, deviceId, secret } = req.body ?? {};
  if (typeof uid !== 'string' || !uid || uid.length > 128 || !isValidDeviceId(deviceId)
      || typeof secret !== 'string' || !secret || secret.length > 200) {
    return res.status(400).json({ error: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  }
  try {
    const result = await biometricLogin(uid, deviceId, secret, req.ip ?? '');
    if (!result.ok) {
      const messages = {
        unknown_device:   L(req, 'This device is no longer registered for biometric login. Please sign in with your email and password.', 'המכשיר אינו רשום עוד לכניסה ביומטרית. יש להתחבר עם דוא"ל וסיסמה.'),
        account_locked:   L(req, 'Your account is temporarily locked. Check your email for next steps.', 'החשבון נעול זמנית. בדוק את הדוא"ל להמשך.'),
        account_disabled: L(req, 'Account has been disabled.', 'החשבון הושבת.'),
      } as const;
      return res.status(result.reason === 'unknown_device' ? 401 : 403).json({ error: messages[result.reason], reason: result.reason });
    }
    res.json({ customToken: result.customToken, secret: result.newSecret });
  } catch (error: any) {
    console.error('biometricLoginHandler error:', error);
    res.status(500).json({ error: L(req, 'Biometric sign-in failed.', 'הכניסה הביומטרית נכשלה.') });
  }
};

/**
 * POST /api/auth/biometric/report-device-exhausted  { uid, deviceId, reportKey }   (no token)
 * The phone failed the biometric check 3 times while signed out. Unregisters
 * it and counts one strike in the shared 3-strike pool — only when the
 * report key matches, so nobody can strike an account by uid alone.
 */
export const reportBiometricDeviceExhausted = async (req: AuthenticatedRequest, res: Response) => {
  const { uid, deviceId, reportKey } = req.body ?? {};
  if (typeof uid !== 'string' || !uid || uid.length > 128 || !isValidDeviceId(deviceId)
      || typeof reportKey !== 'string' || !reportKey || reportKey.length > 200) {
    return res.status(400).json({ error: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  }
  try {
    const matched = await removeDeviceByReportKey(uid, deviceId, reportKey);
    if (!matched) return res.json({ locked: false, remaining: null });
    const result = await reportBiometricExhausted(uid, req.ip ?? '');
    res.json(result);
  } catch (error: any) {
    console.error('reportBiometricDeviceExhausted error:', error);
    res.status(500).json({ error: L(req, 'Failed to report biometric failure.', 'דיווח כשל האימות הביומטרי נכשל.') });
  }
};
