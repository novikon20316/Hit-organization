// lib/signupRequests.ts
// Students who signed up without being on the approved-students list, and all
// staff who signed up, wait for their administrative coordinator (server/src/services/signupRequests.ts).

import { apiClient } from '@/lib/apiClient';
import type { StaffRank, StaffTitle } from '@/lib/staffRank';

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

/** What to tell a signed-in login that has no account: the state of its
 *  signup request, or null when it has none (or the check failed), meaning
 *  the caller carries on as before. `waiting` = nothing more they can do. */
export async function signupRequestNotice(lang: 'he' | 'en'): Promise<{ message: string; canResubmit: boolean } | null> {
  const mine = await apiClient.getMySignupRequest().catch(() => null);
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
