// src/firebase/examinerTokens.ts
// The external examiner token flow: a direct Firestore read, server-API writes.
// External examiners have NO Firebase Auth account.
// They arrive via a deep-link:  /examiner-access?token=<uuid>
// The token UUID is stored as the Firestore document ID in examinerTokens/{token}.

import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';
import { apiClient } from '../api/apiClient';
import type { ExaminerTokenDoc, ExaminerTokenStatus } from '../../firebase/roles';

// ─── Re-export the type so screens import from one place ─────────────────────
export type { ExaminerTokenDoc };

// ─── Read ─────────────────────────────────────────────────────────────────────

/**
 * Fetch an examiner token document by its UUID.
 * Returns null if the document does not exist.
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
  if (
    isTokenExpired(tokenDoc) &&
    (tokenDoc.status === 'pending' || tokenDoc.status === 'accepted')
  ) {
    return 'expired';
  }
  return tokenDoc.status;
}

// ─── Write ────────────────────────────────────────────────────────────────────
// L13: every write goes through the server (/api/examiner-access/:token/...),
// which checks the OTP session, allows only the legal status step (pending →
// accepted/declined, accepted → submitted) inside a transaction, and stamps
// accessLog/timestamps itself. firestore.rules no longer lets a client write
// this collection. (The old staff-only revokeExaminerToken was unused and is
// gone — staff revoke through the server.)

/** Turns an axios error into an Error carrying the server's message, so the
 *  screen's `Alert.alert(..., String(e))` reads the same as before. */
async function postTokenAction(token: string, path: string, body: Record<string, unknown> = {}): Promise<void> {
  try {
    // encodeURIComponent: tokens issued before 2026-12 can contain '%'.
    await apiClient.post(`/api/examiner-access/${encodeURIComponent(token)}/${path}`, body);
  } catch (e: any) {
    throw new Error(e?.response?.data?.message || e?.message || 'Request failed');
  }
}

/**
 * Record that the examiner opened the link.
 * Call this once when the examiner-access screen first loads a valid token.
 */
export async function recordTokenOpened(token: string): Promise<void> {
  await postTokenAction(token, 'access-log', { action: 'opened' });
}

/**
 * Record that the examiner downloaded / viewed the thesis file.
 */
export async function recordThesisDownload(token: string): Promise<void> {
  await postTokenAction(token, 'access-log', { action: 'downloaded_thesis' });
}

/** Examiner accepts the review assignment (pending → accepted). */
export async function acceptExaminerToken(token: string): Promise<void> {
  await postTokenAction(token, 'accept');
}

/** Examiner declines the review assignment (pending → declined), with a reason. */
export async function declineExaminerToken(token: string, reason: string): Promise<void> {
  await postTokenAction(token, 'decline', { reason });
}

export interface ExaminerOpinionSubmission {
  criteria: Record<string, number>;
  overallComments: string;
  recommendation: string;
}

/**
 * Examiner submits their opinion / review form (accepted → submitted). The
 * server validates the scores against the token's rubric, recomputes the
 * total, and fills in submittedBy/submittedAt itself.
 */
export async function submitExaminerOpinion(token: string, opinion: ExaminerOpinionSubmission): Promise<void> {
  await postTokenAction(token, 'submit-opinion', { ...opinion });
}
