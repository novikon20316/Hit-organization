// src/controllers/profileFieldsController.ts
//
// "Missing details" — lets a user, and system_admin, see and fill in the
// profile details a user is missing (rules: services/profileFields.ts).
//
//   GET  /api/users/me/profile-fields          the caller's own details
//   PUT  /api/users/me/profile-fields          the caller fills in their own
//   GET  /api/admin/users/missing-fields       system_admin: { uid: missing[] } for everyone
//   GET  /api/admin/users/:id/profile-fields   system_admin: one user's details (phone included)
//   PUT  /api/admin/users/:id/profile-fields   system_admin: set them (audit-logged)
//   PUT  /api/project-coordinator/students/:studentId/personal-details
//                                              staff: edit a student in their scope (audit-logged)
//   POST /api/users/me/phone/request-code      send a 5-digit SMS code to a new phone
//   POST /api/users/me/phone/verify            check it; the phone is saved only then
//
// A user's own phone is never saved by the PUT: it goes through the SMS
// confirmation (services/phoneVerification.ts). system_admin's PUT saves it
// directly, marked unconfirmed (phoneVerified: false).
// The self endpoints act only on the uid from the verified ID token — no
// uid is ever taken from the request. Phone is read and written only via
// services/privateContact.ts (server-only users/{uid}/private/contact).

import { Response } from 'express';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { db } from '../config/firebase.js';
import { L } from '../utils/localize.js';
import { canAccessStudentRecord } from '../services/scopeAuthorization.js';
import { specializationsForStudent } from '../config/specialization.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import { getPrivateContact, getPrivateContacts, writePrivateContact, type PrivateContact } from '../services/privateContact.js';
import { requestPhoneCode, verifyPhoneCode, PhoneVerifyError } from '../services/phoneVerification.js';
import {
  missingProfileFields, isStudentUser, isPlaceholderName, effectiveName,
  validateName, validatePhone, validateGender, validateStudentId,
  SELF_EDITABLE_FIELDS, ADMIN_ONLY_FIELDS,
  type FieldResult, type ProfileField, type SelfEditableField,
} from '../services/profileFields.js';

function isSystemAdmin(req: AuthenticatedRequest): boolean {
  return req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');
}

function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  return phone.length <= 4 ? '****' : `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;
}

/** Which self-editable fields this user may change right now. Names are
 *  fill-only for the user themself; gender is a student field. */
function selfEditableNow(data: FirebaseFirestore.DocumentData): SelfEditableField[] {
  return SELF_EDITABLE_FIELDS.filter((f) => {
    // Fill-only: a name the user already has — saved, or the sign-up name in
    // that language — is changed only by system_admin.
    if (f === 'displayNameHe') return !effectiveName(data, 'he');
    if (f === 'displayNameEn') return !effectiveName(data, 'en');
    if (f === 'gender') return isStudentUser(data);
    return true;
  });
}

function profileValues(data: FirebaseFirestore.DocumentData, contact: PrivateContact) {
  const phoneNumber = contact.phoneNumber;
  return {
    // Only an admin-set number still waiting for the user's SMS confirmation is false.
    phoneVerified: !phoneNumber || contact.phoneVerified !== false,
    displayNameHe: effectiveName(data, 'he'),
    displayNameEn: effectiveName(data, 'en'),
    phoneNumber: phoneNumber ?? '',
    gender: data.gender === 'male' || data.gender === 'female' ? data.gender : null,
  };
}

const START_SEMESTERS = ['fall', 'spring', 'summer'];

type Updates = {
  profile: Record<string, unknown>;
  phone?: string | null;
  changed: string[];
};

/** Validates the body's fields against `allowed` and builds the writes.
 *  Returns an error message pair on the first invalid/forbidden field. */
async function buildUpdates(
  body: Record<string, unknown>,
  before: FirebaseFirestore.DocumentData,
  allowed: Set<ProfileField>,
  uid: string,
  opts: { allowClearPhone: boolean; phoneNeedsSmsCode?: boolean },
): Promise<{ ok: true; updates: Updates } | { ok: false; status: number; en: string; he: string }> {
  const updates: Updates = { profile: {}, changed: [] };
  const known = new Set<string>([...SELF_EDITABLE_FIELDS, ...ADMIN_ONLY_FIELDS]);
  const fail = (status: number, r: { en: string; he: string }) => ({ ok: false as const, status, en: r.en, he: r.he });

  for (const key of Object.keys(body)) {
    if (!known.has(key)) return fail(400, { en: `Unknown field: ${key}`, he: `שדה לא מוכר: ${key}` });
    if (!allowed.has(key as ProfileField)) {
      return fail(403, { en: `You may not change "${key}" here.`, he: `אין אפשרות לשנות את "${key}" כאן.` });
    }
  }

  const take = <T>(r: FieldResult<T>): T | { err: { en: string; he: string } } => (r.ok ? r.value : { err: { en: r.en, he: r.he } });
  const isErr = (x: unknown): x is { err: { en: string; he: string } } => typeof x === 'object' && x !== null && 'err' in x;

  for (const [key, lang] of [['displayNameHe', 'he'], ['displayNameEn', 'en']] as const) {
    if (body[key] === undefined) continue;
    const v = take(validateName(body[key], lang));
    if (isErr(v)) return fail(400, v.err);
    if (v !== before[key]) {
      updates.profile[key] = v;
      updates.changed.push(key);
    }
  }
  // displayName is the generic name most screens show — keep it on the
  // Hebrew name when it was a placeholder or simply mirrored the old one.
  // The old name may exist only as displayName (the sign-up name): correcting
  // it in the same language must correct displayName too (effectiveName).
  const shown = typeof before.displayName === 'string' ? before.displayName.replace(/\s+/g, ' ').trim() : '';
  if (typeof updates.profile.displayNameHe === 'string' &&
      (isPlaceholderName(shown) || shown === effectiveName(before, 'he'))) {
    updates.profile.displayName = updates.profile.displayNameHe;
  } else if (typeof updates.profile.displayNameEn === 'string' &&
      ((isPlaceholderName(shown) && isPlaceholderName(before.displayNameHe)) || (shown && shown === effectiveName(before, 'en')))) {
    updates.profile.displayName = updates.profile.displayNameEn;
  }

  if (body.gender !== undefined) {
    if (!isStudentUser(before)) return fail(400, { en: 'Gender is recorded for students only.', he: 'מגדר נשמר לסטודנטים בלבד.' });
    const v = take(validateGender(body.gender));
    if (isErr(v)) return fail(400, v.err);
    if (v !== before.gender) {
      updates.profile.gender = v;
      updates.changed.push('gender');
    }
  }

  if (body.studentId !== undefined) {
    if (!isStudentUser(before)) return fail(400, { en: 'Student ID applies to students only.', he: 'תעודת זהות סטודנט רלוונטית לסטודנטים בלבד.' });
    const v = take(validateStudentId(body.studentId));
    if (isErr(v)) return fail(400, v.err);
    if (v !== before.studentId) {
      const clash = await db.collection('users').where('studentId', '==', v).limit(2).get();
      if (clash.docs.some((d) => d.id !== uid)) {
        return fail(409, { en: 'Another account already has this student ID.', he: 'מספר תעודת זהות זה כבר רשום בחשבון אחר.' });
      }
      updates.profile.studentId = v;
      updates.changed.push('studentId');
    }
  }

  if (body.phoneNumber !== undefined && opts.phoneNeedsSmsCode) {
    return fail(400, {
      en: 'A phone number is saved only after confirming the SMS code.',
      he: 'מספר טלפון נשמר רק לאחר אישור הקוד שנשלח ב-SMS.',
    });
  }
  if (body.phoneNumber !== undefined) {
    if ((body.phoneNumber === null || body.phoneNumber === '') && opts.allowClearPhone) {
      updates.phone = null;
      updates.changed.push('phoneNumber');
    } else {
      const v = take(validatePhone(body.phoneNumber));
      if (isErr(v)) return fail(400, v.err);
      updates.phone = v;
      updates.changed.push('phoneNumber');
    }
  }

  return { ok: true, updates };
}

async function applyUpdates(uid: string, updates: Updates): Promise<void> {
  const writes: Promise<unknown>[] = [];
  if (Object.keys(updates.profile).length > 0) {
    writes.push(db.collection('users').doc(uid).update({ ...updates.profile, updatedAt: new Date().toISOString() }));
  }
  if (updates.phone !== undefined) {
    // Only system_admin gets here with a phone: saved, not confirmed by the user.
    writes.push(Promise.resolve(writePrivateContact(uid, { phoneNumber: updates.phone, phoneVerified: updates.phone ? false : null })));
  }
  await Promise.all(writes);
}

// ─── Self ───────────────────────────────────────────────────────────────────

export const getMyProfileFields = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  try {
    const snap = await db.collection('users').doc(uid).get();
    const data = snap.data();
    if (!data) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const contact = await getPrivateContact(uid, data);
    const missing = missingProfileFields(data, !!contact.phoneNumber);
    return res.status(200).json({
      values: profileValues(data, contact),
      missing,
      editable: selfEditableNow(data),
      isStudent: isStudentUser(data),
    });
  } catch (error) {
    console.error('getMyProfileFields error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load your details.', 'טעינת הפרטים נכשלה.') });
  }
};

export const updateMyProfileFields = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : null;
  if (!body) return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  try {
    const snap = await db.collection('users').doc(uid).get();
    const before = snap.data();
    if (!before) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const result = await buildUpdates(body, before, new Set(selfEditableNow(before)), uid, { allowClearPhone: false, phoneNeedsSmsCode: true });
    if (!result.ok) return res.status(result.status).json({ message: L(req, result.en, result.he) });
    await applyUpdates(uid, result.updates);
    if (result.updates.changed.length > 0) {
      await logAuditEvent({
        userId: uid,
        userRole: req.user!.role,
        action: 'profile_details_updated',
        entityType: 'user',
        entityId: uid,
        newValue: { fields: result.updates.changed, by: 'self' },
        userDisplayName: req.user?.displayName,
      });
    }
    const afterSnap = await db.collection('users').doc(uid).get();
    const contact = await getPrivateContact(uid, afterSnap.data());
    return res.status(200).json({
      success: true,
      values: profileValues(afterSnap.data() ?? {}, contact),
      missing: missingProfileFields(afterSnap.data(), !!contact.phoneNumber),
      editable: selfEditableNow(afterSnap.data() ?? {}),
    });
  } catch (error) {
    console.error('updateMyProfileFields error:', error);
    return res.status(500).json({ message: L(req, 'Failed to save your details.', 'שמירת הפרטים נכשלה.') });
  }
};

// ─── Phone confirmation by SMS (self) ───────────────────────────────────────

function phoneFail(req: AuthenticatedRequest, res: Response, e: unknown, where: string) {
  if (e instanceof PhoneVerifyError) return res.status(e.status).json({ message: L(req, e.en, e.he) });
  console.error(`${where} error:`, e);
  return res.status(500).json({ message: L(req, 'Something went wrong. Try again.', 'משהו השתבש. יש לנסות שוב.') });
}

export const requestMyPhoneCode = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  try {
    const { phone } = await requestPhoneCode(uid, req.body?.phoneNumber);
    return res.status(200).json({ success: true, phoneNumber: phone });
  } catch (e) { return phoneFail(req, res, e, 'requestMyPhoneCode'); }
};

export const verifyMyPhoneCode = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  try {
    await verifyPhoneCode(uid, req.body?.phoneNumber, req.body?.code);
    await logAuditEvent({
      userId: uid,
      userRole: req.user!.role,
      action: 'profile_details_updated',
      entityType: 'user',
      entityId: uid,
      newValue: { fields: ['phoneNumber'], by: 'self', confirmedBySms: true },
      userDisplayName: req.user?.displayName,
    });
    const afterSnap = await db.collection('users').doc(uid).get();
    const contact = await getPrivateContact(uid, afterSnap.data());
    return res.status(200).json({
      success: true,
      values: profileValues(afterSnap.data() ?? {}, contact),
      missing: missingProfileFields(afterSnap.data(), !!contact.phoneNumber),
      editable: selfEditableNow(afterSnap.data() ?? {}),
    });
  } catch (e) { return phoneFail(req, res, e, 'verifyMyPhoneCode'); }
};

// ─── Another user's details: audit ─────────────────────────────────────────

async function logStaffEdit(
  req: AuthenticatedRequest, id: string, before: FirebaseFirestore.DocumentData, updates: Updates,
  beforeContact: PrivateContact | null, by: string,
): Promise<void> {
  if (updates.changed.length === 0) return;
  const oldValue: Record<string, unknown> = {};
  const newValue: Record<string, unknown> = {};
  for (const f of updates.changed) {
    if (f === 'phoneNumber') {
      oldValue.phoneNumber = maskPhone(beforeContact?.phoneNumber ?? null);
      newValue.phoneNumber = maskPhone(updates.phone ?? null);
    } else {
      oldValue[f] = before[f] ?? null;
      newValue[f] = updates.profile[f] ?? null;
    }
  }
  await logAuditEvent({
    userId: req.user!.uid,
    userRole: req.user!.role,
    action: 'profile_details_updated',
    entityType: 'user',
    entityId: id,
    oldValue,
    newValue,
    explanation: `${by} updated profile details: ${updates.changed.join(', ')}`,
    userDisplayName: req.user?.displayName,
  });
}

// ─── Staff: a student's personal page ───────────────────────────────────────

// Same roles as projectCoordinatorController.ts's STUDENT_DETAIL_ROLES:
// whoever can open the student's page can correct the details on it. Email
// (the sign-in identity) and faculty/degree/major/year (which decide scope
// and workflow) stay with system_admin.
const STUDENT_EDIT_ROLES = ['administrative_secretary', 'coordinator', 'program_head', 'grad_school_head', 'faculty_admin', 'system_admin'];

/** PUT { displayNameHe?, displayNameEn?, studentId?, phoneNumber?, gender?, specialization? }
 *  — only the fields that changed; all are saved together or none. */
export const updateStudentDetailsByStaff = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!hasAnyRole(req.user, STUDENT_EDIT_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to edit this student.', 'אין לך הרשאה לערוך את פרטי הסטודנט/ית.') });
  }
  const { studentId } = req.params;
  if (!isValidDocId(studentId)) return res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  }
  const { specialization, startSemester, ...body } = req.body as Record<string, unknown>;
  try {
    const before = (await db.collection('users').doc(studentId).get()).data();
    if (!before || before.role !== 'student') return res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    if (!(await canAccessStudentRecord(req.user, before))) {
      return res.status(403).json({ message: L(req, 'This student is outside your assigned scope.', 'סטודנט זה אינו בתחום האחריות שהוקצה לך.') });
    }

    const allowed = new Set<ProfileField>(['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender', 'studentId']);
    const result = await buildUpdates(body, before, allowed, studentId, { allowClearPhone: true });
    if (!result.ok) return res.status(result.status).json({ message: L(req, result.en, result.he) });
    const { updates } = result;

    if (specialization !== undefined && specialization !== (before.specialization ?? null)) {
      if (specialization !== null && (typeof specialization !== 'string' || !specializationsForStudent(before).includes(specialization))) {
        return res.status(400).json({ message: L(req, "This specialization is not available for the student's program/track.", 'תחום ההתמחות אינו זמין לתוכנית/למסלול של הסטודנט.') });
      }
      updates.profile.specialization = specialization;
      updates.changed.push('specialization');
    }
    // The semester the student started in (סתיו / אביב / קיץ). Also filled
    // from the roster file's StartSemester column.
    if (startSemester !== undefined && startSemester !== (before.startSemester ?? null)) {
      if (startSemester !== null && !(typeof startSemester === 'string' && START_SEMESTERS.includes(startSemester))) {
        return res.status(400).json({ message: L(req, 'Invalid semester.', 'הסמסטר אינו תקין.') });
      }
      updates.profile.startSemester = startSemester;
      updates.changed.push('startSemester');
    }

    const beforeContact = updates.phone !== undefined ? await getPrivateContact(studentId, before) : null;
    await applyUpdates(studentId, updates);
    await logStaffEdit(req, studentId, before, updates, beforeContact, req.user.role);
    return res.status(200).json({ success: true, changed: updates.changed });
  } catch (error) {
    console.error('updateStudentDetailsByStaff error:', error);
    return res.status(500).json({ message: L(req, 'Failed to save the student details.', 'שמירת פרטי הסטודנט/ית נכשלה.') });
  }
};

// ─── system_admin ───────────────────────────────────────────────────────────

export const getAllMissingProfileFieldsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!isSystemAdmin(req)) return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  try {
    const usersSnap = await db.collection('users').get();
    const profiles = new Map<string, FirebaseFirestore.DocumentData | undefined>();
    usersSnap.docs.forEach((d) => profiles.set(d.id, d.data()));
    const contacts = await getPrivateContacts(usersSnap.docs.map((d) => d.id), profiles);
    const missing: Record<string, ProfileField[]> = {};
    for (const d of usersSnap.docs) {
      const list = missingProfileFields(d.data(), !!contacts.get(d.id)?.phoneNumber);
      if (list.length > 0) missing[d.id] = list;
    }
    return res.status(200).json({ missing });
  } catch (error) {
    console.error('getAllMissingProfileFieldsAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load missing details.', 'טעינת הפרטים החסרים נכשלה.') });
  }
};

export const getUserProfileFieldsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!isSystemAdmin(req)) return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  const { id } = req.params;
  if (!isValidDocId(id)) return res.status(400).json({ message: L(req, 'Invalid user id.', 'מזהה משתמש לא תקין.') });
  try {
    const snap = await db.collection('users').doc(id).get();
    const data = snap.data();
    if (!data) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const contact = await getPrivateContact(id, data);
    return res.status(200).json({
      values: { ...profileValues(data, contact), studentId: typeof data.studentId === 'string' ? data.studentId : '' },
      missing: missingProfileFields(data, !!contact.phoneNumber),
      isStudent: isStudentUser(data),
    });
  } catch (error) {
    console.error('getUserProfileFieldsAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load user details.', 'טעינת פרטי המשתמש נכשלה.') });
  }
};

export const updateUserProfileFieldsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!isSystemAdmin(req)) return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  const { id } = req.params;
  if (!isValidDocId(id)) return res.status(400).json({ message: L(req, 'Invalid user id.', 'מזהה משתמש לא תקין.') });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : null;
  if (!body) return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  try {
    const snap = await db.collection('users').doc(id).get();
    const before = snap.data();
    if (!before) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    // faculty/major/degree/year are set through the Edit User role-update
    // (updateUserRoleAdmin), which owns their cross-field validation.
    const allowed = new Set<ProfileField>(['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender', 'studentId']);
    const result = await buildUpdates(body, before, allowed, id, { allowClearPhone: true });
    if (!result.ok) return res.status(result.status).json({ message: L(req, result.en, result.he) });

    const beforeContact = result.updates.phone !== undefined ? await getPrivateContact(id, before) : null;
    await applyUpdates(id, result.updates);

    await logStaffEdit(req, id, before, result.updates, beforeContact, 'system_admin');

    const afterSnap = await db.collection('users').doc(id).get();
    const contact = await getPrivateContact(id, afterSnap.data());
    return res.status(200).json({
      success: true,
      missing: missingProfileFields(afterSnap.data(), !!contact.phoneNumber),
    });
  } catch (error) {
    console.error('updateUserProfileFieldsAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to save user details.', 'שמירת פרטי המשתמש נכשלה.') });
  }
};
