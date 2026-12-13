import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { db } from '../config/firebase.js'; // your firebase config
import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { sendNotificationEmail } from '../services/emailService.js';
import { reportBiometricExhausted } from '../services/loginSecurity.js';
import { L } from '../utils/localize.js';
import { markSessionVerified } from '../services/twoFactorSessions.js';
import {
  registerDevice, removeDevice, biometricLogin, removeDeviceByReportKey, isValidDeviceId,
} from '../services/biometricDevices.js';
import { logAuditEvent } from '../services/auditLog.js';

const RECOVERY_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function hashRecoveryCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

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

    const verified = speakeasy.totp.verify({
      secret: secretTemp,
      encoding: 'base32',
      token,
      window: 1,
    });

    if (!verified) return res.status(400).json({ error: L(req, 'Invalid code. Try again.', 'קוד שגוי. נסה/נסי שוב.') });

    await Promise.all([
      db.collection('users').doc(user.uid).update({ totp_enabled: true }),
      totpRef(user.uid).set({ secret: secretTemp, secretTemp: FieldValue.delete() }, { merge: true }),
    ]);
    // The session that just proved the new authenticator counts as verified
    // (services/twoFactorSessions.ts) — otherwise turning 2FA on (or
    // re-enrolling after recovery) would immediately lock this session out.
    await markSessionVerified(user.uid, user.authTime);

    res.json({ success: true });
  } catch (error: any) {
    console.error('verify2FA error:', error);
    res.status(500).json({ error: L(req, 'Failed to verify 2FA code.', 'אימות קוד האימות הדו-שלבי נכשל.') });
  }
};

// Step 3: During login — validate the 6-digit code
export const login2FA = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') }); // ← fix 1: guard

  const { token } = req.body; // ← fix 2: remove uid from here, use middleware

  try {
    const userDoc = await db.collection('users').doc(user.uid).get(); // ← fix 3: uid from middleware
    const { totp_enabled } = userDoc.data()!;

    if (!totp_enabled) return res.status(400).json({ error: L(req, '2FA not set up.', 'האימות הדו-שלבי לא הוגדר.') });

    const totpDoc = await totpRef(user.uid).get();
    const { secret: totp_secret } = totpDoc.data() ?? {};

    const verified = speakeasy.totp.verify({
      secret: totp_secret,
      encoding: 'base32',
      token,
      window: 1,
    });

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

    const code = String(Math.floor(100000 + Math.random() * 900000));

    await totpRef(user.uid).set({
      recoveryCodeHash: hashRecoveryCode(code),
      recoveryExpires:  Timestamp.fromMillis(Date.now() + RECOVERY_CODE_TTL_MS),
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
    const totpDoc  = await totpRef(user.uid).get();
    const totpData = totpDoc.data();
    const storedHash   = totpData?.recoveryCodeHash;
    const storedExpiry = totpData?.recoveryExpires as Timestamp | undefined;

    if (!storedHash || !storedExpiry) {
      return res.status(400).json({ error: L(req, 'No recovery code was requested. Please request a new one.', 'לא התבקש קוד שחזור. יש לבקש קוד חדש.') });
    }
    if (Date.now() > storedExpiry.toMillis()) {
      return res.status(400).json({ error: L(req, 'This recovery code has expired. Please request a new one.', 'קוד השחזור הזה פג תוקף. יש לבקש קוד חדש.') });
    }
    if (hashRecoveryCode(code) !== storedHash) {
      return res.status(400).json({ error: L(req, 'Invalid recovery code.', 'קוד שחזור שגוי.') });
    }

    // Code confirmed — clear it (single use) and issue a fresh TOTP secret,
    // pending confirmation via the normal /api/auth/2fa/verify endpoint.
    const secret = speakeasy.generateSecret({
      name: `HIT Final Projects (${user.email})`,
      length: 20,
    });

    await totpRef(user.uid).set({
      secretTemp:       secret.base32,
      recoveryCodeHash: FieldValue.delete(),
      recoveryExpires:  FieldValue.delete(),
    }, { merge: true });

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

export const requestBiometricSetupCode = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!user.email) return res.status(400).json({ error: L(req, 'No email on file for this account.', 'לא קיימת כתובת אימייל רשומה לחשבון זה.') });

  try {
    const userDoc  = await db.collection('users').doc(user.uid).get();
    const userData = userDoc.data();

    const code = String(Math.floor(100000 + Math.random() * 900000));

    await biometricSetupRef(user.uid).set({
      codeHash: hashRecoveryCode(code),
      expiresAt: Timestamp.fromMillis(Date.now() + BIOMETRIC_CODE_TTL_MS),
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
    const setupDoc  = await biometricSetupRef(user.uid).get();
    const setupData = setupDoc.data();
    const storedHash   = setupData?.codeHash;
    const storedExpiry = setupData?.expiresAt as Timestamp | undefined;

    if (!storedHash || !storedExpiry) {
      return res.status(400).json({ error: L(req, 'No verification code was requested. Please request a new one.', 'לא התבקש קוד אימות. יש לבקש קוד חדש.') });
    }
    if (Date.now() > storedExpiry.toMillis()) {
      return res.status(400).json({ error: L(req, 'This code has expired. Please request a new one.', 'הקוד הזה פג תוקף. יש לבקש קוד חדש.') });
    }
    if (hashRecoveryCode(code) !== storedHash) {
      return res.status(400).json({ error: L(req, 'Invalid code.', 'קוד שגוי.') });
    }

    // Single use — clear it regardless of what the client does next with
    // the native enrollment prompt.
    await biometricSetupRef(user.uid).set({
      codeHash: FieldValue.delete(),
      expiresAt: FieldValue.delete(),
    }, { merge: true });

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
    const setupData = (await biometricSetupRef(user.uid).get()).data();
    const storedHash   = setupData?.codeHash;
    const storedExpiry = setupData?.expiresAt as Timestamp | undefined;
    if (!storedHash || !storedExpiry) {
      return res.status(400).json({ error: L(req, 'No verification code was requested. Please request a new one.', 'לא התבקש קוד אימות. יש לבקש קוד חדש.') });
    }
    if (Date.now() > storedExpiry.toMillis()) {
      return res.status(400).json({ error: L(req, 'This code has expired. Please request a new one.', 'הקוד הזה פג תוקף. יש לבקש קוד חדש.') });
    }
    if (hashRecoveryCode(code) !== storedHash) {
      return res.status(400).json({ error: L(req, 'Invalid code.', 'קוד שגוי.') });
    }
    await biometricSetupRef(user.uid).set({ codeHash: FieldValue.delete(), expiresAt: FieldValue.delete() }, { merge: true });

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
