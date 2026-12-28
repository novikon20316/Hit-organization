// src/api/signupRequests.ts
// Students who signed up without being on the approved-students list wait for
// their administrative coordinator (server/src/services/signupRequests.ts).
// Mirrors web's lib/signupRequests.ts.

import { apiClient } from './apiClient';

export interface SignupRequestFlags {
  alreadyRegistered: boolean;
  invalidIdNumber: boolean;
  onListMatching: boolean;
  listName: string | null;
  listMajor: string | null;
  onListElsewhere: boolean;
  otherRequestsSameId: number;
}

export interface SignupRequestItem {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  attempts: number;
  requestedAt: number;
  displayName: string;
  email: string;
  phoneNumber: string | null;
  studentId: string;
  facultyId: string;
  degreeType: 'bachelors' | 'masters';
  major: string;
  yearOfStudy: number | null;
  programLabelHe: string;
  decidedAt: number | null;
  decidedByName: string | null;
  rejectionReason: string | null;
  flags: SignupRequestFlags | null;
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
    : (he ? ' יש לפנות לרכז/ת המנהלי/ת של התוכנית.' : ' Please contact your program’s administrative coordinator.');
  return { message: base + next, canResubmit: mine.canResubmit };
}

export const REQUEST_SENT_TEXT = {
  title: { he: 'הבקשה נשלחה לאישור', en: 'Your request was sent for approval' },
  body: {
    he: 'הרכז/ת המנהלי/ת של התוכנית יבדקו את הפרטים שלך. נשלח לך דוא"ל כשתתקבל החלטה, ועד אז לא ניתן להיכנס למערכת.',
    en: 'Your program’s administrative coordinator will check your details. We’ll email you once it’s decided; until then you can’t sign in.',
  },
} as const;
