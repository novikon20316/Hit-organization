// src/api/signupRequests.ts
// Students who signed up without being on the approved-students list, and all
// staff who signed up, wait for their administrative coordinator (server/src/services/signupRequests.ts).
// Mirrors web's lib/signupRequests.ts.

import { apiClient } from './apiClient';
import type { StaffRank, StaffTitle } from '@/constants/staffRank';

export interface SignupRequestFlags {
  alreadyRegistered: boolean;
  invalidIdNumber: boolean;
  onListMatching: boolean;
  listName: string | null;
  listMajor: string | null;
  onListElsewhere: boolean;
  otherRequestsSameId: number;
}

export interface StaffRequestFlags {
  alreadyRegistered: boolean;
  sameNameEmails: string[];
  noThesis: boolean;
  listedTheses: number;
}

interface RequestItemBase {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  attempts: number;
  requestedAt: number;
  displayName: string;
  email: string;
  phoneNumber: string | null;
  facultyId: string;
  decidedAt: number | null;
  decidedByName: string | null;
  rejectionReason: string | null;
}

export interface StudentRequestItem extends RequestItemBase {
  kind: 'student';
  studentId: string;
  degreeType: 'bachelors' | 'masters';
  major: string;
  yearOfStudy: number | null;
  programLabelHe: string;
  flags: SignupRequestFlags | null;
}

export interface StaffRequestItem extends RequestItemBase {
  kind: 'staff';
  academicTitle: StaffTitle;
  academicRank: StaffRank;
  flags: StaffRequestFlags | null;
}

export type SignupRequestItem = StudentRequestItem | StaffRequestItem;

/** A verified @hit.ac.il login with no account yet asks to join as staff.
 *  Throws an Error carrying the server's own explanation. */
export async function submitStaffSignup(
  idToken: string,
  lang: 'he' | 'en',
  details: { displayName: string; facultyId: string; academicTitle: string; academicRank: string },
): Promise<void> {
  try {
    await apiClient.post('/api/signup-requests/staff', details, { headers: { Authorization: `Bearer ${idToken}` } });
  } catch (err: any) {
    throw new Error(err?.response?.data?.message || err?.response?.data?.error || (lang === 'he' ? 'ההרשמה נכשלה. נסה שוב.' : 'Registration failed. Please try again.'));
  }
}

/** What to tell a signed-in login that has no account: the state of its
 *  signup request, or null when it has none (or the check failed), meaning
 *  the caller carries on as before. */
export async function signupRequestNotice(lang: 'he' | 'en'): Promise<{ message: string; canResubmit: boolean } | null> {
  const mine: { status: string; reason: string | null; canResubmit: boolean } | null =
    await apiClient.get('/api/signup-requests/mine').then((r) => r.data).catch(() => null);
  if (!mine || mine.status === 'none' || mine.status === 'approved') return null;
  const he = lang === 'he';
  if (mine.status === 'pending') {
    return {
      message: he
        ? 'ההרשמה שלך ממתינה לאישור הרכז/ת המנהלי/ת. נשלח לך דוא"ל כשתתקבל החלטה.'
        : 'Your signup is waiting for the administrative coordinator’s approval. We’ll email you once it’s decided.',
      canResubmit: false,
    };
  }
  const base = mine.status === 'expired'
    ? (he ? 'תוקף בקשת ההרשמה שלך פג ללא החלטה.' : 'Your signup request expired without a decision.')
    : (he ? `בקשת ההרשמה שלך לא אושרה. הסיבה: ${mine.reason ?? ''}` : `Your signup request was not approved. Reason: ${mine.reason ?? ''}`);
  const next = mine.canResubmit
    ? (he ? ' אפשר להירשם שוב עם הפרטים הנכונים.' : ' You can sign up again with the correct details.')
    : (he ? ' יש לפנות לרכז/ת המנהלי/ת.' : ' Please contact your administrative coordinator.');
  return { message: base + next, canResubmit: mine.canResubmit };
}

export const REQUEST_SENT_TEXT = {
  title: { he: 'הבקשה נשלחה לאישור', en: 'Your request was sent for approval' },
  body: {
    he: 'הרכז/ת המנהלי/ת יבדקו את הפרטים שלך. נשלח לך דוא"ל כשתתקבל החלטה, ועד אז לא ניתן להיכנס למערכת.',
    en: 'The administrative coordinator will check your details. We’ll email you once it’s decided; until then you can’t sign in.',
  },
} as const;
