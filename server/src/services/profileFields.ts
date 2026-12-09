// src/services/profileFields.ts
//
// Which profile details a user is missing, and who may fill them in.
//
// Two kinds of field:
//   • self-editable — the user may fill these in themself (and system_admin
//     may too): Hebrew/English name, phone, and (students) gender.
//     Names are fill-only for the user: once set, only system_admin changes
//     them, because a student's name is matched against the approved roster
//     at signup and appears on official forms. Phone and gender the user may
//     change at any time (same rule as the existing /me/gender endpoint).
//   • admin-only — identity/scope fields the user must never set themself:
//     studentId, faculty, and a student's major/degree/year of study. They
//     still show as "missing" on the admin Users screen so system_admin can
//     fill them; the user only sees them as "your administrator will add".
//
// Phone lives server-only in users/{uid}/private/contact
// (services/privateContact.ts): callers pass `hasPhone` in, it is never read
// from the readable profile here.

import { toE164IL } from './smsService.js';

export type SelfEditableField = 'displayNameHe' | 'displayNameEn' | 'phoneNumber' | 'gender';
export type AdminOnlyField = 'studentId' | 'facultyId' | 'major' | 'degreeType' | 'yearOfStudy';
export type ProfileField = SelfEditableField | AdminOnlyField;

export const SELF_EDITABLE_FIELDS: SelfEditableField[] = ['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender'];
export const ADMIN_ONLY_FIELDS: AdminOnlyField[] = ['studentId', 'facultyId', 'major', 'degreeType', 'yearOfStudy'];

// Defaults written when no real name was given (userController.syncData,
// older imports). They count as missing.
const PLACEHOLDER_NAMES = new Set(['', 'משתמש חדש', 'new user', 'unknown', 'לא ידוע']);

export function isPlaceholderName(v: unknown): boolean {
  return typeof v !== 'string' || PLACEHOLDER_NAMES.has(v.trim().toLowerCase());
}

const HEBREW_CHAR = /[\u0590-\u05FF]/;
const LATIN_CHAR = /[A-Za-z]/;

/** The user's name in one language: the saved Hebrew/English name, else the
 *  name they signed up with (displayName) when it is written in that language
 *  only — a student who signed up as "אהובה אורן" has a Hebrew name, one who
 *  signed up as "Ahuva Oren" has an English name. '' when there is none. */
export function effectiveName(data: FirebaseFirestore.DocumentData | undefined, lang: 'he' | 'en'): string {
  const saved = lang === 'he' ? data?.displayNameHe : data?.displayNameEn;
  if (!isPlaceholderName(saved)) return String(saved).trim();
  const signup = data?.displayName;
  if (isPlaceholderName(signup)) return '';
  const name = String(signup).replace(/\s+/g, ' ').trim();
  if (name.length < 2) return '';
  const he = HEBREW_CHAR.test(name);
  const en = LATIN_CHAR.test(name);
  if (lang === 'he') return he && !en ? name : '';
  return en && !he ? name : '';
}

// Roles that work across every faculty and so have facultyId 'all' (or none).
const CROSS_FACULTY_ROLES = new Set(['system_admin', 'administrative_secretary']);

export function userRoles(data: FirebaseFirestore.DocumentData | undefined): string[] {
  const roles = new Set<string>();
  if (typeof data?.role === 'string') roles.add(data.role);
  if (Array.isArray(data?.roles)) data!.roles.forEach((r: unknown) => typeof r === 'string' && roles.add(r));
  return [...roles];
}

export function isStudentUser(data: FirebaseFirestore.DocumentData | undefined): boolean {
  return userRoles(data).includes('student');
}

/** Fields this user is missing, in display order. */
export function missingProfileFields(data: FirebaseFirestore.DocumentData | undefined, hasPhone: boolean): ProfileField[] {
  if (!data) return [];
  const roles = userRoles(data);
  const student = roles.includes('student');
  const crossFaculty = roles.some((r) => CROSS_FACULTY_ROLES.has(r));
  const missing: ProfileField[] = [];
  // The sign-up name counts for its own language (effectiveName).
  if (!effectiveName(data, 'he')) missing.push('displayNameHe');
  if (!effectiveName(data, 'en')) missing.push('displayNameEn');
  if (!hasPhone) missing.push('phoneNumber');
  if (student && data.gender !== 'male' && data.gender !== 'female') missing.push('gender');
  if (student && !(typeof data.studentId === 'string' && data.studentId.trim())) missing.push('studentId');
  if (!crossFaculty && !(typeof data.facultyId === 'string' && data.facultyId.trim())) missing.push('facultyId');
  if (student) {
    if (!data.major) missing.push('major');
    if (data.degreeType !== 'bachelors' && data.degreeType !== 'masters') missing.push('degreeType');
    if (data.yearOfStudy == null) missing.push('yearOfStudy');
  }
  return missing;
}

// ── Validation ──────────────────────────────────────────────────────────────

export type FieldResult<T> = { ok: true; value: T } | { ok: false; en: string; he: string };

const HEBREW_LETTER = /[֐-׿]/;
const LATIN_LETTER = /[A-Za-z]/;
// Letters of any script, spaces and the usual name punctuation.
const NAME_CHARS = /^[\p{L}\p{M}\s'"\-.׳״()]+$/u;

export function validateName(v: unknown, lang: 'he' | 'en'): FieldResult<string> {
  if (typeof v !== 'string') return { ok: false, en: 'Name must be text.', he: 'השם חייב להיות טקסט.' };
  const value = v.replace(/\s+/g, ' ').trim();
  if (value.length < 2 || value.length > 80) {
    return { ok: false, en: 'Name must be 2–80 characters.', he: 'השם חייב להכיל 2–80 תווים.' };
  }
  if (!NAME_CHARS.test(value) || isPlaceholderName(value)) {
    return { ok: false, en: 'Name contains invalid characters.', he: 'השם מכיל תווים לא תקינים.' };
  }
  if (lang === 'he' && !HEBREW_LETTER.test(value)) {
    return { ok: false, en: 'The Hebrew name must be written in Hebrew letters.', he: 'השם בעברית חייב להיכתב באותיות עבריות.' };
  }
  if (lang === 'en' && !LATIN_LETTER.test(value)) {
    return { ok: false, en: 'The English name must be written in English letters.', he: 'השם באנגלית חייב להיכתב באותיות לועזיות.' };
  }
  return { ok: true, value };
}

/** Stored without spaces/dashes; must be a number SMS can reach (Israeli
 *  local or +international, see smsService.toE164IL). */
export function validatePhone(v: unknown): FieldResult<string> {
  if (typeof v !== 'string') return { ok: false, en: 'Phone must be text.', he: 'מספר הטלפון חייב להיות טקסט.' };
  const value = v.replace(/[\s\-()]/g, '');
  if (!toE164IL(value)) {
    return { ok: false, en: 'Enter a valid phone number, e.g. 050-1234567 or +972501234567.', he: 'יש להזין מספר טלפון תקין, למשל 050-1234567 או ‎+972501234567.' };
  }
  return { ok: true, value };
}

export function validateGender(v: unknown): FieldResult<'male' | 'female'> {
  if (v === 'male' || v === 'female') return { ok: true, value: v };
  return { ok: false, en: 'Invalid gender.', he: 'מגדר לא תקין.' };
}

export function validateStudentId(v: unknown): FieldResult<string> {
  if (typeof v !== 'string' && typeof v !== 'number') return { ok: false, en: 'Invalid student ID.', he: 'מספר תעודת זהות לא תקין.' };
  const value = String(v).replace(/\s/g, '');
  if (!/^\d{5,10}$/.test(value)) {
    return { ok: false, en: 'Student ID must be 5–10 digits.', he: 'מספר תעודת הזהות חייב להכיל 5–10 ספרות.' };
  }
  return { ok: true, value };
}
