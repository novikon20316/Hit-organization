// src/services/examinerAccess.ts
//
// External examiners never get a Firebase Auth account (no email/password).
// Instead they get a one-time link containing a short random code — the same
// `examinerTokens/{code}` Firestore document the mobile examiner-access.tsx
// screen already reads/writes directly (accept/decline/download/submit are
// left as client-side Firestore writes there). This service owns *creating*
// that document (moved server-side so we can actually send the email) and the
// shared "assign N examiners, some internal some external" logic used by
// both the coordinator's manual assign-examiners flow and the
// recommendation-approval flow.

import crypto from 'crypto';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { sendNotificationEmail } from './emailService.js';
import { academicYearToHebrew } from './hebrewYear.js';
import { hashExaminerEmail } from './examinerFinancial.js';

dayjs.extend(utc);
dayjs.extend(timezone);
const TZ = 'Asia/Jerusalem';

// Excludes visually-ambiguous characters (0/O, 1/l/I) and URL-unsafe specials
// (&, =, /, ?, #, space) — the code is embedded in a query string.
const CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@$%*_-';
const CODE_LENGTH = 6;

function generateOneTimeCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_CHARSET[bytes[i]! % CODE_CHARSET.length];
  }
  return code;
}

/** Generates a code guaranteed not to collide with an existing doc in `collection`. */
async function generateUniqueCode(collection: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateOneTimeCode();
    const existing = await db.collection(collection).doc(code).get();
    if (!existing.exists) return code;
  }
  throw new Error('Failed to generate a unique access code — please retry.');
}

export interface CreateExternalExaminerAccessParams {
  examinerName: string;
  examinerEmail: string;
  examinerInstitution: string;
  examinerLanguage: 'he' | 'en';
  milestoneId: string;
  projectId: string;
  studentName: string;
  thesisTitle: string;
  thesisUrl: string;
  reviewDays?: number;
}

/**
 * Creates the examinerTokens/{code} document (via firebase-admin, not the
 * client SDK) and emails the one-time access link. The code itself is the
 * Firestore doc ID, same as the pre-existing (client-only, UUID-based)
 * mobile/src/firebase/createExaminerToken.ts — just shorter and server-owned
 * so the email can actually be sent.
 */
export async function createExternalExaminerAccess(
  params: CreateExternalExaminerAccessParams
): Promise<{ token: string; link: string; emailSent: boolean }> {
  const code = await generateUniqueCode('examinerTokens');

  const reviewDays = params.reviewDays ?? 30;
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + reviewDays);

  // External examiners have no Firebase Auth account, so they can never read
  // the `milestones` collection directly (locked down to authenticated staff
  // — see firestore.rules) — the milestone's configured grading rubric (see
  // workflowTemplates.ts's GradingComponentSpec) has to be denormalized onto
  // this doc at creation time instead, same as thesisTitle/studentName/
  // thesisUrl below. Omitted (undefined/empty) means the opinion form falls
  // back to its hardcoded default rubric.
  let gradingComponents: unknown[] | undefined;
  // Data-Science-only paper-form fields (Project_examiner.docx, digitized —
  // see web/app/examiner-access's data_science-specific evaluation form).
  // finalGradeComponents carries the SAME two-rubric (project/defense) shape
  // internal examiners get via getExaminerDashboard — denormalized here for
  // the same reason gradingComponents is above. Harmless to compute/store for
  // every faculty; the client decides whether to render the document UI.
  let finalGradeComponents: unknown | undefined;
  let facultyId: string | null = null;
  let academicYear: string | null = null;
  let academicYearHebrew: string | null = null;
  let projectStartDate: string | null = null;
  let major: string | null = null;
  let defenseDate: string | null = null;
  if (params.milestoneId) {
    const milestoneSnap = await db.collection('milestones').doc(params.milestoneId).get();
    const milestoneData = milestoneSnap.data();
    const components = milestoneData?.gradingComponents;
    if (Array.isArray(components) && components.length > 0) gradingComponents = components;
    if (milestoneData?.finalGradeComponents) finalGradeComponents = milestoneData.finalGradeComponents;
    facultyId = milestoneData?.facultyId ?? null;
    defenseDate = milestoneData?.dueDate?.toDate?.().toISOString?.() ?? null;
  }
  if (params.projectId) {
    const projectSnap = await db.collection('projects').doc(params.projectId).get();
    const projectData = projectSnap.data();
    academicYear = projectData?.academicYear ?? null;
    academicYearHebrew = academicYearToHebrew(academicYear);
    projectStartDate = projectData?.projectStartDate?.toDate?.().toISOString?.() ?? null;
    major = projectData?.major ?? null;
  }

  // Accumulates onto the examiner's own identity doc (reused across every
  // future defense — see examinerFinancial.ts's file header) so
  // administrative_secretary can only read THIS examiner's bank/tax/identity
  // records when they're actually tied to a faculty she administers,
  // instead of every examiner in the system. An examiner invited by a
  // second faculty later just gains that faculty too — never narrows. See
  // M3 in AUDIT_WEB_SERVER_SECURITY_BUGS_2026_10_07.md.
  if (facultyId) {
    await db.collection('examinerIdentities').doc(hashExaminerEmail(params.examinerEmail)).set(
      { facultyIds: admin.firestore.FieldValue.arrayUnion(facultyId) },
      { merge: true },
    );
  }

  await db.collection('examinerTokens').doc(code).set({
    token: code,
    milestoneId: params.milestoneId,
    projectId: params.projectId,
    studentName: params.studentName,
    thesisTitle: params.thesisTitle,
    thesisUrl: params.thesisUrl,
    examinerName: params.examinerName,
    examinerEmail: params.examinerEmail,
    examinerInstitution: params.examinerInstitution,
    examinerLanguage: params.examinerLanguage,
    status: 'pending',
    // CRITICAL FIX: these were plain ISO strings (new Date().toISOString()),
    // but web/lib/examinerTokens.ts's ExaminerTokenDoc type — and every
    // client read of this doc (isTokenExpired/daysUntilExpiry, both called
    // from effectiveStatus() on every single loadToken() in
    // app/examiner-access/page.tsx) — treats createdAt/expiresAt as
    // Firestore Timestamp objects and calls .toDate() on them. A string has
    // no .toDate() method, so this threw a TypeError on the very first
    // client read after otpVerified flips to true, on EVERY external
    // examiner's token, always landing on the generic "link expired or
    // invalid" screen (the catch-all for any non-permission-denied error —
    // see page.tsx's loadToken) instead of ever reaching the real
    // pending/accepted view. Use real Timestamps, matching every other
    // write to this collection (acceptExaminerToken/declineExaminerToken/
    // submitExaminerOpinion in lib/examinerTokens.ts already use
    // serverTimestamp() correctly).
    createdAt: admin.firestore.Timestamp.now(),
    expiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
    opinionVisible: true,
    opinionAnonymous: false,
    accessLog: [],
    // Second factor — not verified until the examiner completes the
    // request-otp/verify-otp round trip. See firestore.rules' `allow get`.
    otpVerified: false,
    ...(gradingComponents ? { gradingComponents } : {}),
    ...(finalGradeComponents ? { finalGradeComponents, facultyId, academicYear, academicYearHebrew, projectStartDate, major, defenseDate } : {}),
  });

  const baseUrl = process.env.EXAMINER_ACCESS_BASE_URL || ''; // TODO: set once the app has a public web/deep-link URL
  const link = `${baseUrl}/examiner-access?token=${encodeURIComponent(code)}`;

  // This link is the ONLY channel an external examiner has (no app account,
  // no in-app bell) — a dropped send here previously still reported success
  // up to assignExaminersAndNotify, since only the doc write was checked.
  // Surface it so the caller can bucket into externalFailed instead.
  let emailSent = true;
  try {
    await sendNotificationEmail({
      toEmail: params.examinerEmail,
      type: 'examiner_access_link',
      lang: params.examinerLanguage,
      data: {
        name: params.examinerName,
        thesisTitle: params.thesisTitle,
        studentName: params.studentName,
        link,
      },
    });
  } catch (emailError) {
    console.error(`Examiner access email failed for ${params.examinerEmail}:`, emailError);
    emailSent = false;
  }

  return { token: code, link, emailSent };
}

// ─────────────────────────────────────────────────────────────────────────────
// Second factor — a one-time numeric code emailed to the examiner, required
// before the examinerTokens/{token} document becomes readable at all (see
// firestore.rules' `allow get` condition: `resource.data.otpVerified == true`).
// Link-possession alone was previously the sole credential; this adds
// "prove you control examinerEmail" on top, without requiring a Firebase
// Auth account (external examiners still have none).
// ─────────────────────────────────────────────────────────────────────────────

const OTP_LENGTH = 6;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes — how long an unused CODE stays valid
const OTP_MAX_ATTEMPTS = 5;
// Wrong codes across ALL codes since the last successful verification. The
// per-code cap above resets with every resend, so on its own it allowed
// unlimited guessing (resend, guess 5, resend…). Once this is reached the
// link is dead and staff have to issue the examiner a new one.
export const OTP_MAX_TOTAL_FAILURES = 10;
const OTP_LOCKED_REASON = 'Too many incorrect codes. This link is locked — please ask the coordinator to send you a new one.';

function isOtpLocked(tokenDoc: FirebaseFirestore.DocumentData): boolean {
  return (tokenDoc.otpFailedTotal ?? 0) >= OTP_MAX_TOTAL_FAILURES;
}
// How long a SUCCESSFUL verification grants read/write access for, from the
// moment the code was accepted — a completely separate concept from
// OTP_TTL_MS above (that one bounds the unused code itself). Previously
// otpVerified was a permanent one-way flag with no expiry at all: link
// possession plus one successful code entry, ever, granted access forever —
// closing the tab and coming back a day later skipped the second factor
// entirely. Exported so examinerAccessController.ts's Express handlers
// (which re-check this themselves, since Admin SDK calls bypass
// firestore.rules) and firestore.rules' own time-math enforce the same
// window.
export const OTP_SESSION_TTL_MS = 10 * 60 * 1000; // 10 minutes

function generateNumericOtp(): string {
  const bytes = crypto.randomBytes(OTP_LENGTH);
  let code = '';
  for (let i = 0; i < OTP_LENGTH; i++) {
    code += (bytes[i]! % 10).toString();
  }
  return code;
}

function hashOtp(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

/**
 * Generates a fresh OTP, stores its hash + expiry on the token doc (admin
 * SDK — bypasses the same rules this is meant to gate), and emails it.
 * Safe to call repeatedly ("resend") — each call replaces the prior code.
 */
export async function requestExaminerOtp(token: string): Promise<{ sent: boolean; locked?: boolean }> {
  const tokenRef = db.collection('examinerTokens').doc(token);
  const tokenSnap = await tokenRef.get();
  if (!tokenSnap.exists) {
    throw new Error('Invalid or unknown token.');
  }
  const tokenDoc = tokenSnap.data()!;
  // No point mailing a code that verifyExaminerOtp will refuse anyway.
  if (isOtpLocked(tokenDoc)) return { sent: false, locked: true };

  const code = generateNumericOtp();
  await tokenRef.update({
    otpHash: hashOtp(code),
    otpExpiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
    otpAttempts: 0,
  });

  try {
    await sendNotificationEmail({
      toEmail: tokenDoc.examinerEmail,
      type: 'examiner_otp_code',
      lang: tokenDoc.examinerLanguage ?? 'he',
      data: { name: tokenDoc.examinerName ?? '', code },
    });
    return { sent: true };
  } catch (emailError) {
    console.error(`Examiner OTP email failed for ${tokenDoc.examinerEmail}:`, emailError);
    return { sent: false };
  }
}

export interface VerifyExaminerOtpResult {
  verified: boolean;
  reason?: string;
}

/** True iff `otpVerified` is set AND the verification happened within
 *  OTP_SESSION_TTL_MS of now — the single source of truth for "is this
 *  examiner's second factor still current," shared by every Express handler
 *  in examinerAccessController.ts that re-checks otpVerified itself (Admin
 *  SDK bypasses firestore.rules, so each one must). A token verified before
 *  this field existed (otpVerifiedAt missing) is treated as stale rather
 *  than perpetually valid, so old links don't get grandfathered in. */
export function isOtpSessionFresh(tokenDoc: FirebaseFirestore.DocumentData): boolean {
  if (tokenDoc.otpVerified !== true || !tokenDoc.otpVerifiedAt) return false;
  const verifiedAtMs = tokenDoc.otpVerifiedAt.toDate?.().getTime?.() ?? 0;
  return Date.now() - verifiedAtMs < OTP_SESSION_TTL_MS;
}

/**
 * Verifies a submitted code against the stored hash. On success, flips
 * `otpVerified: true` and stamps `otpVerifiedAt` (admin SDK) — the fields
 * firestore.rules' `allow get`/`allow update` check together — and clears
 * the OTP fields so a stale hash can't be reused. Attempts are capped
 * per-token (not per-IP) so this can't be brute-forced by rotating source
 * IPs the way a pure rate-limiter could be.
 */
export async function verifyExaminerOtp(token: string, code: string): Promise<VerifyExaminerOtpResult> {
  const tokenRef = db.collection('examinerTokens').doc(token);
  // A transaction, so parallel guesses can't all read the same attempt
  // counts and each slip under the caps.
  return db.runTransaction<VerifyExaminerOtpResult>(async (tx) => {
    const tokenSnap = await tx.get(tokenRef);
    if (!tokenSnap.exists) {
      return { verified: false, reason: 'Invalid or unknown token.' };
    }
    const tokenDoc = tokenSnap.data()!;

    // Only short-circuits for a session that's genuinely still fresh — a
    // stale otpVerified (past OTP_SESSION_TTL_MS) falls through to the real
    // code check below instead of trivially succeeding on any input, so
    // re-verification after a timeout actually re-proves inbox control
    // rather than being a rubber-stamp formality.
    if (isOtpSessionFresh(tokenDoc)) {
      return { verified: true };
    }
    if (isOtpLocked(tokenDoc)) {
      return { verified: false, reason: OTP_LOCKED_REASON };
    }
    if (!tokenDoc.otpHash || !tokenDoc.otpExpiresAt) {
      return { verified: false, reason: 'No code has been requested yet.' };
    }
    if ((tokenDoc.otpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      return { verified: false, reason: 'Too many attempts. Request a new code.' };
    }
    if (new Date(tokenDoc.otpExpiresAt).getTime() < Date.now()) {
      return { verified: false, reason: 'Code expired. Request a new one.' };
    }

    if (hashOtp(code) !== tokenDoc.otpHash) {
      const failedTotal = (tokenDoc.otpFailedTotal ?? 0) + 1;
      tx.update(tokenRef, {
        otpAttempts: admin.firestore.FieldValue.increment(1),
        otpFailedTotal: failedTotal,
      });
      return { verified: false, reason: failedTotal >= OTP_MAX_TOTAL_FAILURES ? OTP_LOCKED_REASON : 'Incorrect code.' };
    }

    // Only someone holding the emailed code gets here, so the cumulative
    // counter restarts — the real examiner's occasional typo over weeks of
    // re-verifying shouldn't add up to a lockout.
    tx.update(tokenRef, {
      otpVerified: true,
      otpVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
      otpHash: admin.firestore.FieldValue.delete(),
      otpExpiresAt: admin.firestore.FieldValue.delete(),
      otpAttempts: admin.firestore.FieldValue.delete(),
      otpFailedTotal: admin.firestore.FieldValue.delete(),
    });
    return { verified: true };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared "assign these examiners" logic — used by both the coordinator's
// manual assign-examiners endpoint and the recommendation-approval endpoint.
// ─────────────────────────────────────────────────────────────────────────────

export type ExaminerAssignmentInput =
  | { type: 'internal'; uid: string }
  | { type: 'external'; name: string; email: string; institution?: string };

export interface ExaminerAssignmentContext {
  projectId: string;
  thesisTitle: string;
  studentName: string;
  milestoneId?: string | undefined;
  thesisUrl?: string | undefined;
  lang?: 'he' | 'en' | undefined;
}

export interface ExaminerAssignmentResult {
  internalUids: string[];
  externalNotified: Array<{ name: string; email: string; token: string }>;
  externalFailed: Array<{ name: string; email: string; reason: string }>;
  /** Display names for every examiner actually assigned (internal +
   *  external, in input order) — callers should persist this alongside
   *  examinerIds so screens that show "who's examining" (student dashboard,
   *  coordinator dashboard, Students Report) have something to render;
   *  examinerIds alone only ever carries internal uids. */
  examinerNames: string[];
}

/**
 * Splits the given examiners into internal (already have a uid — they'll see
 * the assignment in their own dashboard automatically, no email needed) vs
 * external (no app account — gets a one-time access link by email instead).
 */
export async function assignExaminersAndNotify(
  examiners: ExaminerAssignmentInput[],
  context: ExaminerAssignmentContext
): Promise<ExaminerAssignmentResult> {
  const internalUids: string[] = [];
  const externalNotified: ExaminerAssignmentResult['externalNotified'] = [];
  const externalFailed: ExaminerAssignmentResult['externalFailed'] = [];
  const examinerNames: string[] = [];

  for (const examiner of examiners) {
    if (examiner.type === 'internal') {
      internalUids.push(examiner.uid);
      const userSnap = await db.collection('users').doc(examiner.uid).get();
      examinerNames.push(userSnap.data()?.displayName ?? 'Unknown');
      continue;
    }

    try {
      const { token, emailSent } = await createExternalExaminerAccess({
        examinerName: examiner.name,
        examinerEmail: examiner.email,
        examinerInstitution: examiner.institution ?? '',
        examinerLanguage: context.lang ?? 'he',
        milestoneId: context.milestoneId ?? '',
        projectId: context.projectId,
        studentName: context.studentName,
        thesisTitle: context.thesisTitle,
        thesisUrl: context.thesisUrl ?? '',
      });
      if (emailSent) {
        externalNotified.push({ name: examiner.name, email: examiner.email, token });
        examinerNames.push(examiner.name);
      } else {
        // Token/grant doc exists (so the link would still work if manually
        // resent), but the examiner was never actually emailed it.
        externalFailed.push({ name: examiner.name, email: examiner.email, reason: 'Failed to send access-link email.' });
        examinerNames.push(examiner.name);
      }
    } catch (error: any) {
      externalFailed.push({ name: examiner.name, email: examiner.email, reason: error.message || 'Unknown error' });
    }
  }

  return { internalUids, externalNotified, externalFailed, examinerNames };
}

// ─────────────────────────────────────────────────────────────────────────────
// Defense-day access grant — a SEPARATE, later-issued credential from the
// review-token above. It gates access to just the defense day itself
// (00:00-23:59:59 Asia/Jerusalem on the confirmed defense date), not the
// ~30-day thesis-review window. Kept in its own collection rather than as
// fields on the same examinerTokens doc so the two independent lifecycles
// (and their own `status`/`expiresAt`) can never collide or be confused by
// a reader of one flow accidentally touching the other's fields.
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateDefenseAccessGrantParams {
  originExaminerTokenCode: string;
  projectId: string;
  milestoneId: string;
  examinerName: string;
  examinerEmail: string;
  examinerLanguage: 'he' | 'en';
  defenseDateISO: string; // 'YYYY-MM-DD'
}

export async function createDefenseAccessGrant(
  params: CreateDefenseAccessGrantParams,
): Promise<{ code: string; link: string }> {
  const code = await generateUniqueCode('defenseAccessGrants');

  const activatesAt = dayjs.tz(params.defenseDateISO, TZ).startOf('day');
  const expiresAt = dayjs.tz(params.defenseDateISO, TZ).endOf('day');

  await db.collection('defenseAccessGrants').doc(code).set({
    code,
    originExaminerTokenCode: params.originExaminerTokenCode,
    projectId: params.projectId,
    milestoneId: params.milestoneId,
    examinerName: params.examinerName,
    examinerEmail: params.examinerEmail,
    examinerLanguage: params.examinerLanguage,
    defenseDateISO: params.defenseDateISO,
    activatesAt: activatesAt.toDate().toISOString(),
    expiresAt: expiresAt.toDate().toISOString(),
    status: activatesAt.isAfter(dayjs()) ? 'not_yet_active' : 'active',
    createdAt: new Date().toISOString(),
    adminExtension: null,
    accessLog: [],
  });

  const baseUrl = process.env.EXAMINER_ACCESS_BASE_URL || ''; // TODO: set once the app has a public web/deep-link URL
  const link = `${baseUrl}/defense-access?grant=${encodeURIComponent(code)}`;

  try {
    await sendNotificationEmail({
      toEmail: params.examinerEmail,
      type: 'defense_day_access_link',
      lang: params.examinerLanguage,
      data: {
        name: params.examinerName,
        date: dayjs.tz(params.defenseDateISO, TZ).format('DD/MM/YYYY'),
        link,
      },
    });
  } catch (emailError) {
    console.error(`Defense-day access email failed for ${params.examinerEmail}:`, emailError);
  }

  return { code, link };
}
