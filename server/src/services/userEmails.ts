// src/services/userEmails.ts
//
// A user may have more than one email: the login email (`email`, the
// Firebase Auth address — never changed here) plus up to MAX_EXTRA_EMAILS
// extra addresses (`alternateEmails`, lowercase). Every address counts as
// "this person" wherever the system matches people by email — e.g. a
// supervisor named on the student roster by an older address
// (studentRoster.ts findSupervisorByEmail, pendingSupervisorLink.ts).
//
// Exactly one address gets the notification emails: `notificationEmail`,
// which must be one of the user's own addresses (falls back to the login
// email). Account-security emails (temp password, 2FA recovery, login
// alerts) keep going to the login email — that's the address the account
// itself belongs to.
//
// A user adds an extra address only by proving they own it: a 6-digit code
// is emailed TO that address (requestExtraEmailCode / verifyExtraEmailCode).
// Otherwise anyone could add a supervisor's address to their own account and
// be linked to that supervisor's students. system_admin may add one directly.

import crypto from 'crypto';
import admin from 'firebase-admin';
import { db, auth } from '../config/firebase.js';
import { sendNotificationEmail } from './emailService.js';

export const MAX_EXTRA_EMAILS = 5;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isValidEmail(email: string): boolean {
  return email.length <= 200 && EMAIL_RE.test(email);
}

/** The login email first, then the extra ones — lowercase, no repeats. */
export function allEmailsOf(user: FirebaseFirestore.DocumentData | undefined): string[] {
  if (!user) return [];
  const list = [normEmail(user.email), ...(Array.isArray(user.alternateEmails) ? user.alternateEmails.map(normEmail) : [])];
  return [...new Set(list.filter(Boolean))];
}

/** Where this user's notification emails go. */
export function notificationEmailOf(user: FirebaseFirestore.DocumentData | undefined): string | null {
  if (!user) return null;
  const chosen = normEmail(user.notificationEmail);
  if (chosen && allEmailsOf(user).includes(chosen)) return chosen;
  return typeof user.email === 'string' && user.email ? user.email : null;
}

/** The user that owns this address — as login email or as an extra one. */
export async function findUserByAnyEmail(email: string): Promise<FirebaseFirestore.QueryDocumentSnapshot | null> {
  const trimmed = email.trim();
  const lower = trimmed.toLowerCase();
  let snap = await db.collection('users').where('email', '==', lower).limit(1).get();
  if (snap.empty && lower !== trimmed) snap = await db.collection('users').where('email', '==', trimmed).limit(1).get();
  if (snap.empty) snap = await db.collection('users').where('alternateEmails', 'array-contains', lower).limit(1).get();
  return snap.empty ? null : snap.docs[0]!;
}

export class UserEmailError extends Error {
  constructor(public he: string, public en: string) { super(en); }
}

/** Throws if `email` already belongs to someone other than `uid` — as a
 *  login email (Firestore or Firebase Auth) or as an extra address. */
async function assertEmailFree(email: string, uid: string): Promise<void> {
  const owner = await findUserByAnyEmail(email);
  if (owner && owner.id !== uid) {
    throw new UserEmailError('כתובת זו כבר שייכת למשתמש אחר במערכת.', 'This email already belongs to another user in the system.');
  }
  const authUser = await auth.getUserByEmail(email).catch(() => null);
  if (authUser && authUser.uid !== uid) {
    throw new UserEmailError('כתובת זו כבר משמשת לכניסה של חשבון אחר.', 'This email is already the login of another account.');
  }
}

async function checkCanAdd(uid: string, email: string): Promise<FirebaseFirestore.DocumentData> {
  if (!isValidEmail(email)) throw new UserEmailError('כתובת אימייל לא תקינה.', 'Invalid email address.');
  const user = (await db.collection('users').doc(uid).get()).data();
  if (!user) throw new UserEmailError('המשתמש לא נמצא.', 'User not found.');
  const mine = allEmailsOf(user);
  if (mine.includes(email)) throw new UserEmailError('כתובת זו כבר רשומה בחשבון.', 'This email is already on the account.');
  if (mine.length - 1 >= MAX_EXTRA_EMAILS) {
    throw new UserEmailError(`ניתן להוסיף עד ${MAX_EXTRA_EMAILS} כתובות נוספות.`, `You can add up to ${MAX_EXTRA_EMAILS} extra emails.`);
  }
  await assertEmailFree(email, uid);
  return user;
}

function verificationRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('emailVerification');
}

function hashCode(uid: string, email: string, code: string): string {
  return crypto.createHash('sha256').update(`${uid}|${email}|${code}`).digest('hex');
}

/** Step 1 (self): email a code to the new address. */
export async function requestExtraEmailCode(uid: string, rawEmail: string): Promise<void> {
  const email = normEmail(rawEmail);
  const user = await checkCanAdd(uid, email);
  const ref = verificationRef(uid);
  const prev = (await ref.get()).data();
  const lastSent = prev?.sentAt?.toMillis?.() ?? 0;
  if (Date.now() - lastSent < RESEND_COOLDOWN_MS) {
    throw new UserEmailError('נשלח קוד לפני רגע — יש להמתין דקה לפני בקשה חדשה.', 'A code was just sent — wait a minute before asking again.');
  }
  const code = String(crypto.randomInt(100000, 1000000));
  await ref.set({
    email,
    codeHash: hashCode(uid, email, code),
    expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + CODE_TTL_MS),
    sentAt: admin.firestore.Timestamp.now(),
    attempts: 0,
  });
  await sendNotificationEmail({
    toEmail: email,
    type: 'extra_email_verify_code',
    lang: user.language === 'en' ? 'en' : 'he',
    data: { name: user.displayNameHe || user.displayName || '', code, loginEmail: user.email || '' },
  });
}

/** Step 2 (self): check the code, then add the address. */
export async function verifyExtraEmailCode(uid: string, rawEmail: string, rawCode: string): Promise<void> {
  const email = normEmail(rawEmail);
  const code = String(rawCode ?? '').trim();
  const ref = verificationRef(uid);
  const v = (await ref.get()).data();
  const wrong = new UserEmailError('הקוד שגוי או שפג תוקפו. יש לבקש קוד חדש.', 'The code is wrong or expired. Ask for a new one.');
  if (!v || v.email !== email || !v.codeHash) throw wrong;
  if ((v.expiresAt?.toMillis?.() ?? 0) < Date.now() || (v.attempts ?? 0) >= MAX_CODE_ATTEMPTS) {
    await ref.delete();
    throw wrong;
  }
  const expected = Buffer.from(v.codeHash, 'hex');
  const actual = Buffer.from(hashCode(uid, email, code), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    await ref.update({ attempts: admin.firestore.FieldValue.increment(1) });
    throw new UserEmailError('הקוד שגוי.', 'Wrong code.');
  }
  await addExtraEmail(uid, email);
  await ref.delete();
}

/** Adds the address (after the ownership check — or by system_admin). */
export async function addExtraEmail(uid: string, rawEmail: string): Promise<void> {
  const email = normEmail(rawEmail);
  await checkCanAdd(uid, email);
  await db.collection('users').doc(uid).update({
    alternateEmails: admin.firestore.FieldValue.arrayUnion(email),
    updatedAt: new Date().toISOString(),
  });
}

export async function removeExtraEmail(uid: string, rawEmail: string): Promise<void> {
  const email = normEmail(rawEmail);
  const ref = db.collection('users').doc(uid);
  const user = (await ref.get()).data();
  if (!user) throw new UserEmailError('המשתמש לא נמצא.', 'User not found.');
  if (email === normEmail(user.email)) {
    throw new UserEmailError('לא ניתן להסיר את כתובת הכניסה.', "The login email can't be removed.");
  }
  const patch: Record<string, unknown> = {
    alternateEmails: admin.firestore.FieldValue.arrayRemove(email),
    updatedAt: new Date().toISOString(),
  };
  if (normEmail(user.notificationEmail) === email) patch.notificationEmail = admin.firestore.FieldValue.delete();
  await ref.update(patch);
}

export async function setNotificationEmail(uid: string, rawEmail: string): Promise<void> {
  const email = normEmail(rawEmail);
  const ref = db.collection('users').doc(uid);
  const user = (await ref.get()).data();
  if (!user) throw new UserEmailError('המשתמש לא נמצא.', 'User not found.');
  if (!allEmailsOf(user).includes(email)) {
    throw new UserEmailError('ניתן לבחור רק כתובת שרשומה בחשבון.', 'Pick one of the emails on the account.');
  }
  await ref.update({
    notificationEmail: email === normEmail(user.email) ? admin.firestore.FieldValue.delete() : email,
    updatedAt: new Date().toISOString(),
  });
}

export async function getUserEmails(uid: string): Promise<{ loginEmail: string; extraEmails: string[]; notificationEmail: string | null } | null> {
  const user = (await db.collection('users').doc(uid).get()).data();
  if (!user) return null;
  const all = allEmailsOf(user);
  return { loginEmail: all[0] ?? '', extraEmails: all.slice(1), notificationEmail: notificationEmailOf(user) };
}
