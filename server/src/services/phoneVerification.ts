// src/services/phoneVerification.ts
//
// A user's own phone number is saved only after they prove they hold it:
//   1. requestPhoneCode — the user confirms the number; a 5-digit code is
//      sent to it by SMS. If the SMS can't be sent, nothing is saved.
//   2. verifyPhoneCode — the user types the code; if it matches, the number
//      is saved (users/{uid}/private/contact, services/privateContact.ts)
//      with phoneVerified: true. A wrong code saves nothing.
// Same shape as the extra-email codes (services/userEmails.ts): sha256 hash
// bound to uid+phone, 10-minute expiry, one send a minute, 5 tries.
//
// system_admin can still set someone's phone directly (Users screen); that
// number is saved with phoneVerified: false, and the user confirms it with
// this same flow from My details.

import crypto from 'crypto';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { sendSms, toE164IL } from './smsService.js';
import { validatePhone } from './profileFields.js';
import { getPrivateContact, writePrivateContact } from './privateContact.js';

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
// Twilio errors that mean the number itself can't get an SMS: invalid (21211),
// not a mobile (21614), blocked our messages (21610). Anything else is our
// SMS service failing (e.g. 21608, a trial account), not the user's number.
const BAD_NUMBER_CODES = new Set([21211, 21614, 21610]);

export class PhoneVerifyError extends Error {
  constructor(public he: string, public en: string, public status = 400) { super(en); }
}

function verificationRef(uid: string) {
  return db.collection('users').doc(uid).collection('private').doc('phoneVerification');
}

function hashCode(uid: string, phone: string, code: string): string {
  return crypto.createHash('sha256').update(`${uid}:${phone}:${code}`).digest('hex');
}

function normalizePhone(raw: unknown): string {
  const v = validatePhone(raw);
  if (!v.ok) throw new PhoneVerifyError(v.he, v.en);
  return v.value;
}

/** Step 1: send a 5-digit code to the number. Throws if it can't be sent. */
export async function requestPhoneCode(uid: string, rawPhone: unknown): Promise<{ phone: string }> {
  const phone = normalizePhone(rawPhone);
  const e164 = toE164IL(phone);
  if (!e164) throw new PhoneVerifyError('מספר הטלפון אינו תקין.', 'The phone number is not valid.');

  const user = (await db.collection('users').doc(uid).get()).data();
  if (!user) throw new PhoneVerifyError('המשתמש לא נמצא.', 'User not found.', 404);
  const contact = await getPrivateContact(uid, user);
  if (contact.phoneNumber === phone && contact.phoneVerified !== false) {
    throw new PhoneVerifyError('מספר הטלפון הזה כבר שמור ומאומת.', 'This phone number is already saved and confirmed.');
  }

  const ref = verificationRef(uid);
  const prev = (await ref.get()).data();
  const lastSent = prev?.sentAt?.toMillis?.() ?? 0;
  if (Date.now() - lastSent < RESEND_COOLDOWN_MS) {
    throw new PhoneVerifyError('נשלח קוד לפני רגע — יש להמתין דקה לפני בקשה חדשה.', 'A code was just sent — wait a minute before asking again.', 429);
  }

  const code = String(crypto.randomInt(10000, 100000));
  await ref.set({
    phone,
    codeHash: hashCode(uid, phone, code),
    expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + CODE_TTL_MS),
    sentAt: admin.firestore.Timestamp.now(),
    attempts: 0,
  });
  const text = user.language === 'en'
    ? `Your phone confirmation code: ${code}. Valid for 10 minutes. If you didn't ask for it, ignore this message.`
    : `קוד האימות לטלפון שלך: ${code}. הקוד תקף ל-10 דקות. אם לא ביקשת אותו, אפשר להתעלם מההודעה.`;
  try {
    await sendSms(e164, text);
  } catch (err: any) {
    // The Error itself, not just its text: System Health records the cause
    // only from a logged Error (serverIncidents.ts).
    console.error(`requestPhoneCode: SMS to ${uid} failed:`, err);
    await ref.delete().catch(() => {});
    if (BAD_NUMBER_CODES.has(Number(err?.code))) {
      throw new PhoneVerifyError(
        'אי אפשר לשלוח SMS למספר הזה, ולכן הוא לא נשמר. יש לבדוק את המספר ולנסות שוב.',
        "This number can't receive our SMS, so it was not saved. Check the number and try again.",
      );
    }
    throw new PhoneVerifyError(
      'שירות ה-SMS של המערכת אינו זמין כרגע, ולכן המספר לא נשמר. הבעיה אינה במספר שלך — יש לנסות שוב מאוחר יותר.',
      "The system's SMS service is unavailable right now, so the number was not saved. The problem is not your number — try again later.",
      502,
    );
  }
  return { phone };
}

/** Step 2: check the code; save the number only if it matches. */
export async function verifyPhoneCode(uid: string, rawPhone: unknown, rawCode: unknown): Promise<{ phone: string }> {
  const phone = normalizePhone(rawPhone);
  const code = String(rawCode ?? '').trim();
  const ref = verificationRef(uid);
  const v = (await ref.get()).data();
  const wrongOrExpired = new PhoneVerifyError('הקוד שגוי או שפג תוקפו. יש לבקש קוד חדש.', 'The code is wrong or expired. Ask for a new one.');
  if (!v || v.phone !== phone || !v.codeHash) throw wrongOrExpired;
  if ((v.expiresAt?.toMillis?.() ?? 0) < Date.now() || (v.attempts ?? 0) >= MAX_CODE_ATTEMPTS) {
    await ref.delete();
    throw wrongOrExpired;
  }
  const expected = Buffer.from(v.codeHash, 'hex');
  const actual = Buffer.from(hashCode(uid, phone, code), 'hex');
  if (!/^\d{5}$/.test(code) || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    await ref.update({ attempts: admin.firestore.FieldValue.increment(1) });
    const left = MAX_CODE_ATTEMPTS - (v.attempts ?? 0) - 1;
    throw new PhoneVerifyError(
      left > 0 ? `הקוד שגוי — מספר הטלפון לא נשמר. נותרו ${left} ניסיונות.` : 'הקוד שגוי — מספר הטלפון לא נשמר. יש לבקש קוד חדש.',
      left > 0 ? `Wrong code — the phone number was not saved. ${left} tries left.` : 'Wrong code — the phone number was not saved. Ask for a new code.',
    );
  }
  await writePrivateContact(uid, { phoneNumber: phone, phoneVerified: true });
  await ref.delete();
  return { phone };
}
