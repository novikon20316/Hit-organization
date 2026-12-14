// lib/examinerTokens.ts
// Ported from mobile/src/firebase/examinerTokens.ts — the external examiner
// token flow: a direct Firestore read, server-API writes. External
// examiners have NO Firebase Auth account. They arrive via a deep-link:
//   /examiner-access?token=<uuid>
// The token UUID is stored as the Firestore document ID in examinerTokens/{token}.
//
// See mobile/firestore.rules' `examinerTokens` match block: a `getDoc` before
// the second-factor email code (OTP) has been verified throws a Firestore
// `permission-denied` error — that's how the "OTP required" phase is
// detected (see app/examiner-access/page.tsx's loadToken), not a separate
// status check.

import { doc, getDoc, Timestamp } from 'firebase/firestore';
import { db } from './firebase';
import { apiClient } from './apiClient';

// ─── Types — no ExaminerTokenDoc equivalent exists in lib/roles.ts, so it's
// defined locally here (mirrors mobile/firebase/roles.ts's ExaminerTokenDoc). ─
export type ExaminerTokenStatus =
  | 'pending' // sent, not yet opened
  | 'accepted' // examiner accepted the assignment
  | 'declined' // examiner declined
  | 'submitted' // opinion submitted
  | 'expired' // past deadline or manually revoked
  | 'superseded'; // replaced by a promoted next examiner after decline/timeout — see server/src/services/examinerEscalation.ts

export interface ExaminerTokenDoc {
  token: string; // UUID, used as Firestore doc ID
  milestoneId: string; // which milestone/judgment this covers
  projectId: string;
  studentId: string;
  studentName: string;
  thesisTitle: string;
  thesisUrl: string; // Firebase Storage download URL for the thesis file
  // Examiner identity (no Firebase UID)
  examinerName: string;
  examinerEmail: string;
  examinerInstitution: string;
  examinerLanguage: 'he' | 'en';
  // Token lifecycle
  status: ExaminerTokenStatus;
  createdAt: Timestamp | null;
  expiresAt: Timestamp | null; // default: createdAt + 30 days
  acceptedAt?: Timestamp | null;
  declinedAt?: Timestamp | null;
  submittedAt?: Timestamp | null;
  declineReason?: string;
  // Second factor — see firestore.rules' `allow get` condition
  otpVerified?: boolean;
  // Access log
  accessLog: Array<{
    action: 'opened' | 'downloaded_thesis' | 'accepted' | 'declined' | 'submitted_opinion';
    timestamp: Timestamp | null;
  }>;
  // Per-milestone configured grading rubric, denormalized at creation time
  // (see server/src/services/examinerAccess.ts's createExternalExaminerAccess)
  // since an external examiner can't read the milestones collection
  // directly. Absent/empty means OpinionForm falls back to its hardcoded
  // OPINION_CRITERIA.
  gradingComponents?: Array<{
    key: string;
    labelHe: string;
    labelEn: string;
    maxScore: number;
    weight: number;
    hasComment: boolean;
    visibleToStudent: boolean;
  }>;
  // Data-Science-only paper-form fields (Project_examiner.docx, digitized —
  // see app/examiner-access's DataScienceExaminerEvaluationForm) — the SAME
  // two-rubric shape internal examiners get via AssignedMilestone, denormalized
  // at token-creation time (see server/src/services/examinerAccess.ts).
  // Absent for every other faculty's token, which keeps using
  // gradingComponents/OpinionForm exactly as today.
  finalGradeComponents?: {
    supervisorEvaluation: { components: NonNullable<ExaminerTokenDoc['gradingComponents']>; weight: number };
    examinerProjectEvaluation: { components: NonNullable<ExaminerTokenDoc['gradingComponents']>; weight: number };
    examinerDefenseEvaluation: { components: NonNullable<ExaminerTokenDoc['gradingComponents']>; weight: number };
  };
  facultyId?: string | null;
  academicYear?: string | null;
  academicYearHebrew?: string | null;
  projectStartDate?: string | null;
  major?: string | null;
  defenseDate?: string | null;
  // Opinion data (filled when status === 'submitted') — for the data_science
  // flow this is namespaced by kind: { project?: {...}, defense?: {...} }.
  opinion?: Record<string, unknown>;
  opinionVisible: boolean; // whether student can see the opinion
  opinionAnonymous: boolean; // whether student can see the name
}

// ─── Read ─────────────────────────────────────────────────────────────────────

/**
 * Fetch an examiner token document by its UUID.
 * Returns null if the document does not exist.
 * Throws (with `.code === 'permission-denied'`) if the second-factor email
 * code hasn't been verified yet — callers should treat that as "OTP required",
 * not as an error.
 */
export async function getExaminerToken(token: string): Promise<ExaminerTokenDoc | null> {
  const snap = await getDoc(doc(db, 'examinerTokens', token));
  if (!snap.exists()) return null;
  return snap.data() as ExaminerTokenDoc;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Returns true if a token is past its expiresAt timestamp. */
export function isTokenExpired(tokenDoc: ExaminerTokenDoc): boolean {
  if (!tokenDoc.expiresAt) return false;
  const expires = tokenDoc.expiresAt.toDate();
  return new Date() > expires;
}

/** Returns how many days remain until expiry (negative = expired). */
export function daysUntilExpiry(tokenDoc: ExaminerTokenDoc): number {
  if (!tokenDoc.expiresAt) return 999;
  const expires = tokenDoc.expiresAt.toDate();
  return Math.ceil((expires.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
}

/**
 * Derive the effective token status:
 *   - If expired and still 'pending' or 'accepted' → return 'expired'
 *   - Otherwise return the stored status
 */
export function effectiveStatus(tokenDoc: ExaminerTokenDoc): ExaminerTokenStatus {
  if (isTokenExpired(tokenDoc) && (tokenDoc.status === 'pending' || tokenDoc.status === 'accepted')) {
    return 'expired';
  }
  return tokenDoc.status;
}

// ─── Write ────────────────────────────────────────────────────────────────────
// L13: every write goes through the server (apiClient → /api/examiner-access/
// :token/...), which checks the OTP session, allows only the legal status
// step (pending → accepted/declined, accepted → submitted) inside a
// transaction, and stamps accessLog/timestamps itself. firestore.rules no
// longer lets a client write this collection.

/**
 * Record that the examiner opened the link.
 * Call this once when the examiner-access screen first loads a valid token.
 */
export async function recordTokenOpened(token: string): Promise<void> {
  await apiClient.recordExaminerTokenAccess(token, 'opened');
}

/**
 * Record that the examiner downloaded / viewed the thesis file.
 */
export async function recordThesisDownload(token: string): Promise<void> {
  await apiClient.recordExaminerTokenAccess(token, 'downloaded_thesis');
}

/** Examiner accepts the review assignment (pending → accepted). */
export async function acceptExaminerToken(token: string): Promise<void> {
  await apiClient.acceptExaminerToken(token);
}

/** Examiner declines the review assignment (pending → declined), with a reason. */
export async function declineExaminerToken(token: string, reason: string): Promise<void> {
  await apiClient.declineExaminerToken(token, reason);
}

/**
 * Examiner submits their opinion / review form (accepted → submitted). The
 * server validates the scores against the token's rubric, recomputes the
 * total, and fills in submittedBy/submittedAt itself.
 */
export async function submitExaminerOpinion(token: string, opinion: ExaminerOpinionSubmission): Promise<void> {
  await apiClient.submitExaminerTokenOpinion(token, opinion);
}

export interface ExaminerOpinionSubmission {
  criteria: Record<string, number>;
  overallComments: string;
  recommendation: string;
}
