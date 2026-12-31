// lib/apiClient.ts
// Web counterpart to mobile/src/api/apiClient.ts. Same server, same
// Bearer-token-per-request pattern (server/src/middleware/auth.ts expects
// exactly this) — ported from axios to fetch so the web app needs no extra
// dependency. Add methods here as we port each mobile screen; this file is
// meant to grow the same way the mobile one did.

import type { SignupRequestItem } from '@/lib/signupRequests';
import type { StaffRank, StaffRankRow, StaffTitle } from '@/lib/staffRank';
import type { ProfileField, ProfileFieldValues, MyProfileFieldsResponse } from './profileFields';

/** A user's emails (server/src/services/userEmails.ts): the login email,
 *  extra ones, and the one notification emails go to. */
export interface UserEmails {
  loginEmail: string;
  extraEmails: string[];
  notificationEmail: string | null;
}
import type { SeminarAttempt, SeminarSlot } from './seminar';
import type { SemesterEndOptions, SemesterEndSpec } from './semesterEnd';
import type { ReportPreferences, ReportSetup } from '@/app/reports/types';
import { auth, appCheck } from './firebase';
import { getToken as getAppCheckToken } from 'firebase/app-check';
import { withTimeout } from './withTimeout';
import { signOut } from 'firebase/auth';
import { reportClientError, reportTransportFailure } from './errorReporting';
import type { DefenseLogisticsPayload, DefenseMode, DefenseStaffBasePath, DefenseZoomMeeting } from './defenseDisplay';

// No timeout existed anywhere in this client before — a hung request (dead
// server, bad network) would leave a fetch() pending forever with no
// system_admin visibility that anything was wrong. See errorReporting.ts.
const DEFAULT_TIMEOUT_MS = 20_000;

function getBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL || 'https://hit-organization.web.app';
}

export function getApiBaseUrl(): string {
  return getBaseUrl();
}

/** The three categories the administrative coordinator pays supervisors
 *  against — same split as the server's ProcessType (workflowTemplates.ts). */
/** One coordinator-picks defense the supervisor picks dates for (see
 *  server controllers/defenseDatePicksController.ts). */
export interface SupervisorDefenseDatePick {
  milestoneId: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  studentNames: string[];
  examinerNames: string[];
  status: 'awaiting_defense_date' | 'defense_date_coordinator';
  requiredDates: number;
  windowStart: string | null;
  windowEnd: string | null;
  /** This supervisor's submitted dates for the current round, or null. */
  myDates: string[] | null;
}

export type PaymentCategory = 'msc_thesis' | 'msc_project' | 'bsc_project';
export type PaymentCategoryCounts = Record<PaymentCategory, number>;
export type SupervisorPaymentRates = Record<string, Record<PaymentCategory, number | null>>;

/** Generic authenticated file download — fetches a binary response (e.g. an
 *  .xlsx export) with the same Bearer token apiClient attaches automatically
 *  elsewhere, then triggers a browser download. Used for any export/download
 *  endpoint that returns a file rather than JSON. With a `body` it's a POST. */
export async function downloadAuthenticatedFile(
  path: string,
  filename: string,
  params?: Record<string, string | number | boolean | undefined>,
  body?: unknown,
): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Not signed in.');
  const token = await currentUser.getIdToken();

  const url = new URL(path, getBaseUrl());
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    });
  }

  const downloadHeaders: Record<string, string> = { Authorization: `Bearer ${token}`, 'X-Client-Platform': 'web' };
  if (appCheck) {
    try {
      downloadHeaders['X-Firebase-AppCheck'] = (await getAppCheckToken(appCheck)).token;
    } catch {}
  }
  if (body !== undefined) downloadHeaders['Content-Type'] = 'application/json; charset=utf-8';
  const res = await fetch(url.toString(), body === undefined
    ? { headers: downloadHeaders }
    : { method: 'POST', headers: downloadHeaders, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Download failed — HTTP ${res.status}`);

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

/** Real HTTP-level failure (4xx/5xx/network) — callers can catch this and
 *  branch on `status`, e.g. redirect to /login on 401/403. */
/** thesis: false = may not supervise a thesis (server config/staffRank.ts). */
export interface IdeaSupervisorOption { id: string; name: string; nameHe: string; nameEn: string; thesis?: boolean }
export interface IdeaHistoryEntry {
  action: 'submitted' | 'forwarded' | 'accepted' | 'rejected' | 'withdrawn' | 'closed';
  byId: string; byName: string; toId?: string; toName?: string; note?: string; at: string;
}
export interface StudentIdea {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  facultyId: string;
  major: string | null;
  degreeType: string;
  title: string;
  projectType: 'project' | 'thesis';
  hasFile: boolean;
  fileName: string | null;
  explanation: string;
  status: 'pending' | 'processing' | 'accepted' | 'rejected' | 'withdrawn' | 'closed';
  requestedSupervisorId: string;
  requestedSupervisorName: string;
  currentReviewerId: string | null;
  currentReviewerName: string;
  history: IdeaHistoryEntry[];
  projectId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/** Response of mergeUsers — mirrors server/src/services/userMerge.ts's MergeResult. */
export interface UserMergeResult {
  dryRun: boolean;
  keep: { id: string; email: string; displayName: string; roles: string[]; facultyId: string | null };
  remove: { id: string; email: string; displayName: string; roles: string[]; facultyId: string | null };
  referencesByCollection: Record<string, number>;
  movedDocs: string[];
  totalDocuments: number;
  warnings: Array<'BOTH_ACTIVE_PROJECTS' | 'DIFFERENT_FACULTIES' | 'DIFFERENT_NAMES' | 'OVER_ACTIVE_PROJECT_CAP'>;
  keepAfter: { email: string; role: string; roles: string[] };
}

/** Shape of a project eraseUserBySystemAdmin's 409 body names when the block
 *  is SUPERVISOR_ACTIVE_PROJECTS — see server/src/services/accountDeletion.ts's
 *  BlockingProject. Cast ApiError.body to this when err.status === 409 and
 *  you need to offer the reassign-before-delete flow. */
export interface SupervisorBlockingProject {
  id: string;
  titleHe: string;
  titleEn: string;
  facultyId: string;
  role: 'primary' | 'secondary';
}
export interface EraseUserBlockedBody {
  message: string;
  code?: 'STUDENT_ACTIVE_PROJECT' | 'SUPERVISOR_ACTIVE_PROJECTS' | 'EXAMINER_PENDING_GRADING' | 'LAST_SYSTEM_ADMIN';
  blockingProjects?: SupervisorBlockingProject[];
}

/** The backend's "soft error" convention: HTTP 200 with { success:false,
 *  message }, for non-critical failures (see server/src/middleware/auth.ts
 *  `softError`). Thrown separately from ApiError so callers can tell the two
 *  apart if they need to, but most call sites can catch both the same way. */
export class SoftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SoftError';
  }
}

// See server/src/services/exceptionalActions.ts.
export interface ExceptionalActionRequest {
  id: string;
  type: 'deadline_override' | 'bulk_deadline_override';
  payload: Record<string, unknown>;
  reason: string;
  facultyId: string;
  requestedBy: string;
  requestedByRole: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  params?: Record<string, string | number | boolean | undefined | null | string[]>;
  body?: unknown;
  /** Set true when body is already a FormData/Blob/etc — skips JSON headers/stringify. */
  raw?: boolean;
  /** Overrides DEFAULT_TIMEOUT_MS for a call known to be slow (e.g. the
   *  System Health AI analysis, which runs a model call server-side). */
  timeoutMs?: number;
}

function buildUrl(path: string, params?: RequestOptions['params']): string {
  const url = new URL(path, getBaseUrl());
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        value.forEach((v) => url.searchParams.append(key, v));
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { params, body, raw, headers, signal: callerSignal, timeoutMs: timeoutOverride, ...rest } = options;
  const timeoutMs = timeoutOverride ?? DEFAULT_TIMEOUT_MS;

  const finalHeaders = new Headers(headers);
  finalHeaders.set('Accept', 'application/json');
  // Lets server/src/middleware/auth.ts enforce the right platform's
  // maintenance flag (web and mobile are toggled independently — see
  // services/maintenanceStatus.ts) for every authenticated request, not
  // just the one-time login-time check in useMaintenanceCheck.ts.
  finalHeaders.set('X-Client-Platform', 'web');
  // Lets the server localize error/response text to whatever language the
  // user currently has the UI in — same localStorage key
  // contexts/LanguageContext.tsx reads/writes, read directly here since this
  // is a plain module, not a component. Defaults to 'he' like that context
  // does, so a value outside {'he','en'} (or SSR, where window is undefined)
  // doesn't send a bogus header.
  if (typeof window !== 'undefined') {
    const storedLang = window.localStorage.getItem('hit-web-lang');
    finalHeaders.set('X-Lang', storedLang === 'en' ? 'en' : 'he');
  }
  if (!raw && body !== undefined) {
    finalHeaders.set('Content-Type', 'application/json; charset=utf-8');
  }

  // Right after a full page load Firebase is still restoring the saved
  // session, so currentUser is null for a moment — a call made on mount
  // (e.g. /setup-2fa's QR fetch after the TWO_FACTOR_REQUIRED redirect)
  // would otherwise go out with no token and get a 401.
  //
  // Each of these waits is bounded: none has a timeout of its own, and the
  // fetch timeout below only starts after them — an App Check token stuck
  // refreshing after a long idle tab used to hang the request indefinitely.
  await withTimeout(auth.authStateReady(), 10_000, 'auth.authStateReady').catch(() => {});
  const currentUser = auth.currentUser;
  if (currentUser) {
    try {
      const idToken = await withTimeout(currentUser.getIdToken(), 10_000, 'getIdToken');
      finalHeaders.set('Authorization', `Bearer ${idToken}`);
    } catch {}
  }
  if (appCheck) {
    try {
      const { token: appCheckToken } = await withTimeout(getAppCheckToken(appCheck), 10_000, 'appCheck.getToken');
      finalHeaders.set('X-Firebase-AppCheck', appCheckToken);
    } catch {}
  }

  // Combine our own timeout with any caller-supplied signal (e.g.
  // getReportProjects' cancel-on-refetch) — either one aborts the fetch;
  // only OUR timeout firing counts as an api_timeout report below, a
  // caller-initiated abort is expected behavior, not a system problem.
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs);
  if (callerSignal) {
    if (callerSignal.aborted) timeoutController.abort();
    else callerSignal.addEventListener('abort', () => timeoutController.abort(), { once: true });
  }

  let res: Response;
  const startedAt = Date.now();
  try {
    res = await fetch(buildUrl(path, params), {
      ...rest,
      headers: finalHeaders,
      body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
      signal: timeoutController.signal,
    });
  } catch (err) {
    clearTimeout(timeoutId);
    if (!callerSignal?.aborted) {
      const timedOut = err instanceof DOMException && err.name === 'AbortError';
      // Filtered for this-browser-only causes (offline, sleep, background
      // tab, multi-endpoint connectivity loss) — see errorReporting.ts.
      reportTransportFailure({
        kind: timedOut ? 'api_timeout' : 'network_failure',
        message: timedOut ? `Request to ${path} timed out after ${timeoutMs}ms` : (err instanceof Error ? err.message : String(err)),
        route: path,
        method: rest.method ?? 'GET',
        startedAt,
        timeoutMs,
      });
    }
    throw err;
  }
  clearTimeout(timeoutId);

  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => null) : await res.text();

  // A 5xx is the server's own failure, not a validation/permission issue —
  // exactly the "data-receiving problem" system_admin needs to hear about.
  if (res.status >= 500) {
    reportClientError({
      kind: 'network_failure',
      message: `HTTP ${res.status} from ${path}`,
      route: path,
      context: { method: rest.method ?? 'GET', httpStatus: res.status, durationMs: Date.now() - startedAt },
    });
  }

  // Maintenance flipped on mid-session (useMaintenanceCheck only checks
  // once, at login) — bounce to the same /maintenance screen a fresh login
  // would've redirected to, instead of surfacing a raw 503 to whatever
  // screen happened to be mid-fetch. window.location (not next/navigation's
  // router) because this is a plain module, not a component.
  if (res.status === 503 && data && typeof data === 'object' && (data as { error?: string }).error === 'MAINTENANCE_ACTIVE' && typeof window !== 'undefined') {
    const { title, endsAt } = data as { title?: string; endsAt?: string | null };
    const params = new URLSearchParams({ title: title ?? '', endsAt: endsAt ?? '' });
    window.location.href = `/maintenance?${params.toString()}`;
  }

  // 2FA-enforcement deadline passed (services/twoFactorEnforcement.ts) and
  // this account still hasn't set it up — bounce to the same QR-setup screen
  // the optional nudge already points at (see DashboardShell.tsx), same
  // mid-session-flip reasoning as the maintenance redirect above. The setup
  // screen's own calls (2fa/setup, 2fa/verify) are server-side allowlisted,
  // but app-wide background calls (chats, task badges) still 403 while on
  // it — reloading /setup-2fa for those looped the page twice a second.
  if (res.status === 403 && data && typeof data === 'object' && (data as { error?: string }).error === 'TWO_FACTOR_REQUIRED' && typeof window !== 'undefined' && window.location.pathname !== '/setup-2fa') {
    window.location.href = '/setup-2fa';
  }

  // 2FA is on but this sign-in session hasn't entered its code yet — the
  // server now checks that itself (server/src/services/twoFactorSessions.ts).
  if (res.status === 403 && data && typeof data === 'object' && (data as { error?: string }).error === 'TWO_FACTOR_VERIFICATION_REQUIRED' && typeof window !== 'undefined' && window.location.pathname !== '/verify-2fa') {
    window.location.href = '/verify-2fa';
  }

  // This session was signed in before the account's password was last
  // changed (server/src/middleware/auth.ts's tokensValidAfterMs) — e.g. a
  // tab left open on another computer — or a system_admin sign-in older
  // than 12 hours (ADMIN_MAX_SESSION_AGE_MS there). Sign out locally and go
  // to login.
  if (res.status === 401 && data && typeof data === 'object' && (data as { error?: string }).error === 'SESSION_REVOKED' && typeof window !== 'undefined') {
    await signOut(auth).catch(() => {});
    window.location.href = '/login';
  }

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && ('error' in data || 'message' in data) &&
        ((data as { error?: string; message?: string }).error ?? (data as { message?: string }).message)) ||
      `Request failed (${res.status})`;
    throw new ApiError(message, res.status, data);
  }

  if (data !== null && typeof data === 'object' && !Array.isArray(data) && (data as { success?: unknown }).success === false) {
    const message = (data as { message?: string }).message ?? 'Request failed';
    throw new SoftError(message);
  }

  return data as T;
}

// Request coalescing for GET /api/supervisor/dashboard specifically — the
// only endpoint in this app with confirmed duplicate concurrent callers:
// MyApplicationsWidget.tsx and MyProjectsWidget.tsx both fetch it
// independently on mount, and both are dropped onto the same page on 4
// different dashboards (coordinator/home, faculty_admin/dashboard,
// administrative_coordinator/dashboard, grad_school_head/dashboard) for any
// dual-role staff member who also holds `supervisor`. Concurrent callers
// share the SAME in-flight network request — they still get the response
// exactly as fast as a single fetch would (nothing here adds delay) — but
// once that request settles the reference clears, so a later deliberate
// refresh (e.g. after approving an application) always starts a fresh one
// rather than ever serving stale cached data.
interface SupervisorDashboardResponse {
  success: boolean;
  supervisorId: string;
  supervisorName: string;
  facultyId: string;
  myProjects: Array<Record<string, unknown> & { id: string }>;
  applications: Array<Record<string, unknown> & { id: string }>;
  pendingGrades: Array<Record<string, unknown> & { id: string }>;
}

const supervisorDashboardInFlight = new Map<string, Promise<SupervisorDashboardResponse>>();

// ── Electrical M.Sc. thesis closing form ("טופס מעקב בסיום תזה") ──────────
// Research proposal approval form (server: services/proposalApprovalForm.ts).
export type ProposalApprovalSectionRole = 'supervisor' | 'program_head' | 'grad_school_head';
export interface ProposalApprovalAutoFill {
  studentFirstName: string;
  studentLastName: string;
  studentIdNumber: string;
  academicUnitHe: string;
  titleHe: string;
  titleEn: string;
  workType: 'thesis';
  supervisorName: string;
  coSupervisorName: string | null;
}
export interface ProposalApprovalSupervisorAnswers {
  rank: string;
  affiliation: string;
  coSupervisorRank: string;
  coSupervisorAffiliation: string;
  agreed: boolean;
}
export interface ProposalApprovalProgramHeadAnswers { revisedPerReviewers: boolean }
export interface ProposalApprovalGradSchoolHeadAnswers { comments: string }
export interface ProposalApprovalSignature {
  signerName: string;
  role: string;
  positionHe: string;
  positionEn: string;
  facultyId: string;
  facultyNameHe: string;
  facultyNameEn: string;
  signedAt: string;
  code: string;
}
export interface ProposalApprovalFormView {
  milestoneId: string;
  projectId: string | null;
  milestoneName: { he: string; en: string };
  status: string;
  approved: boolean;
  /** Whose section is awaiting a signature now (null: nobody's yet / done). */
  currentRole: ProposalApprovalSectionRole | null;
  canSign: boolean;
  autoFill: ProposalApprovalAutoFill;
  sections: {
    supervisor?: { answers: ProposalApprovalSupervisorAnswers; signature: ProposalApprovalSignature };
    program_head?: { answers: ProposalApprovalProgramHeadAnswers; signature: ProposalApprovalSignature };
    grad_school_head?: { answers: ProposalApprovalGradSchoolHeadAnswers; signature: ProposalApprovalSignature };
  };
  validity: Partial<Record<ProposalApprovalSectionRole, boolean>>;
  lastReturn: { byRole: ProposalApprovalSectionRole; byName: string; reason: string; at: string } | null;
  finalApprovalDate: string | null;
}

export type ThesisClosingPublicationOutcome = 'published' | 'accepted' | 'under_review' | 'other_output' | 'none';
export interface ThesisClosingAutoFill {
  studentNames: string[];
  supervisorNames: string[];
  thesisTitle: string;
  completionDate: string | null;
  examiners: Array<{ name: string; institution: string }>;
  finalGrade: number | null;
}
export interface ThesisClosingAnswers {
  workSteps: string[];
  publicationOutcomes: ThesisClosingPublicationOutcome[];
  articleTitle: string;
  journalOrConference: string;
  publicationStatus: string;
  otherOutputs: string;
  generalImpression: string;
  confirmed: boolean;
}
export interface ThesisClosingSignature {
  signerName: string;
  positionHe: string;
  positionEn: string;
  facultyNameHe: string;
  facultyNameEn: string;
  signedAt: string;
  code: string;
}
export interface ThesisClosingFormView {
  projectId: string;
  viewer: 'supervisor' | 'staff';
  projectTitle: string;
  /** not_available: the final grade hasn't had its final approval yet. */
  status: 'not_available' | 'open' | 'submitted';
  canSubmit: boolean;
  autoFill?: ThesisClosingAutoFill;
  answers?: ThesisClosingAnswers;
  signature?: ThesisClosingSignature;
  signatureValid?: boolean;
  submittedAt?: string | null;
}
export interface ThesisClosingFormListItem {
  projectId: string;
  studentNames: string[];
  supervisorNames: string[];
  thesisTitle: string;
  finalGrade: number | null;
  submittedAt: string | null;
  submittedByName: string | null;
}

/** One student on the landing-page table (server services/studentTable.ts). */
export interface StudentTableRow {
  /** Null only for a project with no student enrolled. */
  studentId: string | null;
  studentName: string;
  email: string;
  projectId: string | null;
  projectTitleHe: string | null;
  projectTitleEn: string | null;
  facultyId: string;
  degreeType: string | null;
  track: 'thesis' | 'project' | null;
  supervisorId: string | null;
  supervisorName: string | null;
  milestoneHe: string | null;
  milestoneEn: string | null;
  milestoneOrder: number | null;
  daysInStage: number | null;
  daysInProject: number | null;
  status: Array<'active' | 'stuck' | 'overdue' | 'completed' | 'no_project' | 'applied' | 'left'>;
}

export const apiClient = {
  get:    <T = unknown>(path: string, options?: RequestOptions) => request<T>(path, { ...options, method: 'GET' }),
  post:   <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'POST', body }),
  put:    <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'PUT', body }),
  patch:  <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T = unknown>(path: string, options?: RequestOptions) => request<T>(path, { ...options, method: 'DELETE' }),

  // ─── 1. USER ───────────────────────────────────────────────────────────────
  /** POST /api/users/sync — student self-registration only; the server
   *  hard-rejects any other role here (see server/src/controllers/userController.ts
   *  syncData). Called once the signed-up account's email is verified. */
  async syncUserProfile(profileData: {
    newUid: string;
    email: string;
    displayName: string;
    role: 'student';
    facultyId: string;
    degreeType: 'bachelors' | 'masters';
    yearOfStudy: number;
    major: string;
    studentId: string;
    phoneNumber: string;
    /** Required only for a 'signup_choice' major (see lib/studentTrack.ts) —
     *  rejected by the server for any other program. */
    chosenTrack?: 'thesis' | 'project';
    /** Required only for a program with specializations (see lib/specialization.ts). */
    specialization?: string;
  }) {
    // acceptsApproval: this client can show "waiting for approval" — see
    // lib/signupRequests.ts. pendingApproval = no account was created yet.
    return request<{ success: boolean; message?: string; pendingApproval?: boolean }>('/api/users/sync', { method: 'POST', body: { ...profileData, acceptsApproval: true } });
  },

  /** The caller's own signup request — works for a login with no account. */
  async getMySignupRequest() {
    return request<{ status: 'none' | 'pending' | 'approved' | 'rejected' | 'expired'; reason: string | null; canResubmit: boolean }>('/api/signup-requests/mine', { method: 'GET' });
  },
  /** A verified @hit.ac.il login with no account yet asks to join as staff. */
  async submitStaffSignup(details: { displayName: string; facultyId: string; academicTitle: string; academicRank: string }) {
    return request<{ success: boolean; pendingApproval: boolean }>('/api/signup-requests/staff', { method: 'POST', body: details });
  },
  async getStaffRanks() {
    return request<{ staff: StaffRankRow[] }>('/api/admin/staff-ranks', { method: 'GET' });
  },
  async setStaffRank(id: string, body: { academicTitle: StaffTitle; academicRank: StaffRank; confirm: boolean }) {
    return request<{ academicTitle: StaffTitle; academicRank: StaffRank }>(`/api/admin/staff-ranks/${id}`, { method: 'PUT', body });
  },
  async getSignupRequests(view: 'pending' | 'decided') {
    return request<{ requests: SignupRequestItem[] }>('/api/signup-requests', { method: 'GET', params: { view, staff: '1' } });
  },
  async approveSignupRequest(id: string) {
    return request<{ success: boolean; emailSent: boolean }>(`/api/signup-requests/${id}/approve`, { method: 'POST', body: { identityChecked: true } });
  },
  async rejectSignupRequest(id: string, reason: string) {
    return request<{ success: boolean; emailSent: boolean }>(`/api/signup-requests/${id}/reject`, { method: 'POST', body: { reason } });
  },
  async getSignupRequestSettings() {
    return request<{ facultyIds: string[] }>('/api/signup-requests/settings', { method: 'GET' });
  },
  async setSignupRequestSettings(facultyIds: string[]) {
    return request<{ facultyIds: string[] }>('/api/signup-requests/settings', { method: 'PUT', body: { facultyIds } });
  },

  /** PUBLIC — no auth token exists yet at this point in signup. Fail-fast UX
   *  check only; POST /api/users/sync re-checks authoritatively before an
   *  account is actually created. */
  async verifyStudentEligibility(params: { studentId: string; facultyId: string; degreeType: string; major?: string | null }) {
    return request<{ eligible: boolean; message?: string; canRequestApproval?: boolean; requestEmailDomain?: string }>('/api/users/verify-eligibility', { method: 'POST', body: { ...params, acceptsApproval: true } });
  },

  /** Uploads (or replaces) the caller's own profile photo — see
   *  studentPhoto.ts. Stored as a Cloudinary `authenticated` asset; the
   *  returned photoUrl is a freshly-signed link, not the plain (401-ing)
   *  secure_url. */
  async uploadUserPhoto(file: File) {
    const formData = new FormData();
    formData.append('photo', file);
    return request<{ success: boolean; photoUrl: string | null }>('/api/users/photo', { method: 'POST', body: formData, raw: true });
  },

  /** Resolves ANY user's (e.g. a teammate's) photo into a fresh signed URL —
   *  the caller's own is also available this way, but getFullFirestore/
   *  getUserProfile already include a fresh photoUrl inline. */
  async getUserPhotoUrl(uid: string) {
    return request<{ photoUrl: string | null }>(`/api/users/${uid}/photo-url`, { method: 'GET' });
  },

  // ─── 2. MILESTONES ─────────────────────────────────────────────────────────
  async submitMilestone(milestoneId: string, formData: FormData) {
    return request(`/api/milestones/${milestoneId}/submit`, { method: 'POST', body: formData, raw: true });
  },

  async getMilestones(params: {
    projectId?: string;
    supervisorId?: string;
    studentId?: string;
    facultyId?: string;
    statusFilter?: string[];
  }) {
    return request<{ milestones: Array<Record<string, unknown> & { id: string }> }>('/api/milestones', { method: 'GET', params });
  },

  /** PUT /api/milestones/:id — coordinator/faculty_admin/administrative coordinator/
   *  system_admin adjusts a single milestone's due date (matches
   *  UPDATE_MILESTONE_ROLES + updateMilestoneByCoordinator in
   *  milestoneController.ts exactly). Distinct from bulkUpdateMilestoneDueDates
   *  below, which shifts the same date across many projects at once. */
  async updateMilestoneDueDate(id: string, payload: { dueDate: string; reason?: string }) {
    // coordinator/administrative coordinator now get a 202 + pendingApproval
    // instead of an immediate write — see P1 #12 / services/exceptionalActions.ts.
    // faculty_admin/system_admin still get an immediate 200.
    return request<{ success: boolean; message: string; pendingApproval?: boolean; request?: ExceptionalActionRequest }>(
      `/api/milestones/${id}`, { method: 'PUT', body: payload },
    );
  },

  // ─── 3. NOTIFICATIONS ───────────────────────────────────────────────────────
  async triggerNotification(payload: { recipientUid: string; title: string; body: string; data?: Record<string, unknown> }) {
    return request('/api/notifications/trigger', { method: 'POST', body: payload });
  },

  async markNotificationRead(notificationId: string) {
    return request(`/api/notifications/${notificationId}/read`, { method: 'PATCH' });
  },

  async getNotificationFeed() {
    return request<Array<Record<string, unknown> & { id: string; isRead: boolean }>>('/api/notifications/feed', { method: 'GET' });
  },

  async markAllNotificationsRead() {
    return request<{ success: boolean; updatedCount: number }>('/api/notifications/mark-all-read', { method: 'POST' });
  },

  /** Clears the unread count for one tab's badge — bulk-marks read every
   *  unread notification whose targetScreen is one of `targetScreens` and
   *  that was sent for `role` (or for no particular role). */
  async markNotificationsRead(targetScreens: string[], role?: string) {
    return request<{ success: boolean; message: string }>('/api/notifications/mark-read', {
      method: 'POST',
      body: { targetScreens, ...(role ? { role } : {}) },
    });
  },

  async reconcileTasks() {
    return request<{ success: boolean; resolved: number }>('/api/notifications/reconcile-tasks', { method: 'POST' });
  },

  // ─── 3b. CHAT ───────────────────────────────────────────────────────────────
  async getChatDashboard() {
    return request<{ chats: Array<Record<string, unknown> & { chatId: string }>; unreadTotal: number }>('/api/chats/dashboard', {
      method: 'GET',
    });
  },

  async getChatCandidates() {
    return request<{ myRole: string; candidates: Array<{ id: string; name: string; email: string; role: string; facultyId: string }> }>(
      '/api/chats/candidates',
      { method: 'GET' }
    );
  },

  async findOrCreateDirectChat(recipientId: string) {
    return request<{ chatId: string }>('/api/chats', { method: 'POST', body: { recipientId } });
  },

  /** Administrative coordinator → hand-picked students from the Students
   *  Report, over every channel (in-app/email/push/SMS/WhatsApp). */
  async sendStudentsMessage(payload: { studentIds: string[]; title: string; message: string }) {
    return request<{ success: boolean; sent: number; failed: number }>('/api/project-coordinator/students/message', { method: 'POST', body: payload });
  },

  async sendChatBroadcast(payload: { title: string; message: string }) {
    return request<{ success: boolean; count: number }>('/api/chats/broadcast', { method: 'POST', body: payload });
  },

  /** since — ISO timestamp of the last message already held locally. When
   *  passed, only messages newer than it come back (a steady-state poll
   *  with nothing new returns an empty array instead of re-transferring
   *  the whole thread). Omit for the initial load (most recent page). */
  async getChatMessages(chatId: string, since?: string) {
    return request<Array<{ id: string; type: 'text' | 'image'; text: string; imageUrl: string | null; senderId: string; createdAt: string | null }>>(`/api/chats/${chatId}/messages`, {
      method: 'GET',
      params: since ? { since } : undefined,
    });
  },

  /** Same as getChatMessages, plus the other participant's read position
   *  (ISO) for read-receipt ticks — a message I sent is "seen" once its
   *  createdAt <= otherReadAt. */
  async getChatMessagesWithReadState(chatId: string, since?: string) {
    return request<{
      messages: Array<{ id: string; type: 'text' | 'image'; text: string; imageUrl: string | null; senderId: string; createdAt: string | null }>;
      otherReadAt: string | null;
    }>(`/api/chats/${chatId}/messages`, {
      method: 'GET',
      params: since ? { since, withReadState: '1' } : { withReadState: '1' },
    });
  },

  async sendChatMessage(chatId: string, text: string, senderId: string) {
    return request<{ success: boolean }>(`/api/chats/${chatId}/messages`, { method: 'POST', body: { text, senderId } });
  },

  /** Image message — text is an optional caption. imageUrl must already be a
   *  Cloudinary URL from uploadChatImage below; the server independently
   *  re-validates the host, it doesn't trust this by itself. */
  async sendChatImageMessage(chatId: string, imageUrl: string, caption?: string) {
    return request<{ success: boolean }>(`/api/chats/${chatId}/messages`, { method: 'POST', body: { imageUrl, text: caption ?? '' } });
  },

  /** Uploads a chat image through the server (authenticated — the old path
   *  posted straight to Cloudinary via a hardcoded unsigned preset anyone
   *  could extract from the client bundle and abuse; see
   *  AUDIT_CODE_QUALITY_BUTTONS_CLOUDINARY_2026_09_24.md finding #1) and
   *  returns the hosted URL to pass to sendChatImageMessage. */
  async uploadChatImage(file: File, chatId: string): Promise<string> {
    const formData = new FormData();
    // The server only accepts an image for a chat the sender is in.
    formData.append('chatId', chatId);
    formData.append('file', file);
    const { url } = await request<{ url: string }>('/api/chats/upload-image', { method: 'POST', body: formData, raw: true });
    return url;
  },

  /** PDF / Word attachment — stored privately on the server (see the
   *  server's chatController.ts uploadChatFile); returns the id to send with
   *  sendChatFileMessage. Never a URL: opening it goes through getChatFileUrl. */
  async uploadChatFile(file: File, chatId: string) {
    const formData = new FormData();
    formData.append('chatId', chatId);
    formData.append('file', file);
    return request<ChatFileMeta>('/api/chats/upload-file', { method: 'POST', body: formData, raw: true });
  },

  async sendChatFileMessage(chatId: string, fileId: string, caption?: string) {
    return request<{ success: boolean }>(`/api/chats/${chatId}/messages`, { method: 'POST', body: { fileId, text: caption ?? '' } });
  },

  /** A fresh 5-minute signed link — only for participants of the chat. */
  async getChatFileUrl(chatId: string, fileId: string) {
    return request<{ url: string; name: string }>(`/api/chats/${chatId}/files/${fileId}/url`, { method: 'GET' });
  },

  async getChatMeta(chatId: string) {
    return request<{
      chatId: string;
      type: string;
      lastMessage: string;
      updatedAt: string | null;
      participants: Array<{ id: string; name: string; email: string; role: string; facultyId: string }>;
    }>(`/api/chats/${chatId}/meta`, { method: 'GET' });
  },

  /** upTo = createdAt (ISO) of the newest message actually on screen, so the
   *  sender's "seen" ticks never cover a message this client hasn't shown. */
  async markChatRead(chatId: string, upTo?: string) {
    return request<{ success: boolean }>(`/api/chats/${chatId}/read`, { method: 'POST', body: upTo ? { upTo } : {} });
  },

  async deleteChat(chatId: string) {
    return request<{ success: boolean; message: string }>(`/api/chats/${chatId}`, { method: 'DELETE' });
  },

  // ─── 3c. FEEDBACK ───────────────────────────────────────────────────────────
  async getMyFeedback() {
    return request<{ messages: Array<{ id: string; text: string; classification: 'pending' | 'real' | 'noise'; status: 'open' | 'resolved' | null; createdAt: string | null }> }>(
      '/api/feedback',
      { method: 'GET' }
    );
  },

  /** `context` is where it was sent from (see the server's FeedbackContext). */
  async submitFeedback(text: string, context?: { platform: 'web'; screen?: string; activeRole?: string; device?: string; language?: string }) {
    return request<{ success: boolean }>('/api/feedback', { method: 'POST', body: { text, ...(context ? { context } : {}) } });
  },

  // ─── 3c-2. NOTIFICATION SETTINGS ────────────────────────────────────────────
  /** The caller's own settings — see the server's notificationPrefs.ts. */
  async getNotificationPrefs() {
    return request<{ prefs: NotificationPrefs }>('/api/users/me/notification-prefs', { method: 'GET' });
  },

  async updateNotificationPrefs(prefs: NotificationPrefs) {
    return request<{ prefs: NotificationPrefs }>('/api/users/me/notification-prefs', { method: 'PUT', body: { prefs } });
  },

  /** GET /api/search — projects/students the caller can already open (see
   *  the server's searchController.ts). Screens are searched client-side. */
  async search(q: string) {
    return request<{
      projects: Array<{ id: string; titleHe: string; titleEn: string; supervisorId: string | null; facultyId: string; major: string | null; status: string }>;
      students: Array<{ id: string; displayName: string; major: string | null }>;
    }>('/api/search', { method: 'GET', params: { q } });
  },

  /** The caller's own saved grading-comment snippets (personal). */
  async getCommentTemplates() {
    return request<{ templates: CommentTemplate[] }>('/api/users/me/comment-templates', { method: 'GET' });
  },

  /** Replaces the whole list; an empty id means "new" (the server assigns one). */
  async updateCommentTemplates(templates: CommentTemplate[]) {
    return request<{ templates: CommentTemplate[] }>('/api/users/me/comment-templates', { method: 'PUT', body: { templates } });
  },

  /** Reminders the supervisor scheduled for this project's students — see
   *  the server's supervisorReminders.ts. */
  async getProjectReminders(projectId: string) {
    return request<{ reminders: ScheduledReminder[] }>(`/api/supervisor/projects/${projectId}/reminders`, { method: 'GET' });
  },

  async createProjectReminder(projectId: string, body: { milestoneId: string; daysBefore: number; note?: string }) {
    return request<{ reminder: ScheduledReminder }>(`/api/supervisor/projects/${projectId}/reminders`, { method: 'POST', body });
  },

  async deleteReminder(reminderId: string) {
    return request<{ success: boolean }>(`/api/supervisor/reminders/${reminderId}`, { method: 'DELETE' });
  },

  /** Free 1-hour windows from the caller's own Google Calendar (free/busy
   *  only), Sun–Thu 09:00–17:00 over the next two weeks. 409 with a message
   *  when the calendar isn't connected or needs reconnecting once. */
  async getCalendarFreeSlots() {
    return request<{ slots: Array<{ date: string; time: string }> }>('/api/supervisor/calendar/free-slots', { method: 'GET' });
  },

  // ─── 3d. HELP ASSISTANT ─────────────────────────────────────────────────────
  /** Answers from `role`'s user manual (see the server's assistantService.ts).
   *  `messages` is the whole conversation so far, alternating user/assistant
   *  and ending with the new user question — nothing is stored server-side. */
  async askAssistant(role: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
    return request<{ answer: string }>('/api/assistant/ask', { method: 'POST', body: { role, messages } });
  },

  // ─── 14. REPORTS ────────────────────────────────────────────────────────────
  /** GET /api/reports/:reportType — export (xlsx download) is a separate blob
   *  fetch, see app/reports/downloadExport.ts, since it isn't JSON. */
  async getReport(reportType: string, filters: Record<string, string | number | boolean | undefined>) {
    return request<{ reportType: string; filters: Record<string, unknown>; data: unknown }>(`/api/reports/${reportType}`, {
      method: 'GET',
      params: filters,
    });
  },

  /** GET /api/reports/setup — every report's columns plus what this user
   *  chose last time on the Reports screen, as this role. */
  async getReportSetup(role: string) {
    return request<ReportSetup>('/api/reports/setup', { method: 'GET', params: { role } });
  },

  async saveReportPreferences(role: string, preferences: ReportPreferences) {
    return request<{ saved: boolean }>('/api/reports/preferences', { method: 'PUT', body: { role, preferences } });
  },

  /** GET /api/reports/projects — the administrative coordinator's
   *  project-first Reports flow (AdminCoordinatorReportsFlow.tsx) picks one
   *  of these before picking a report type; system_admin's own
   *  SystemAdminReportsFlow.tsx passes the current filter bar so this list
   *  narrows the same way the reports themselves do. */
  async getReportProjects(filters?: Record<string, string | number | boolean | undefined>, signal?: AbortSignal) {
    return request<{ projects: Array<{ id: string; projectTitleHe: string; projectTitleEn: string; advisorName: string; startYearHebrew: string | null; studentNames?: string[]; projectType?: string; projectStatus?: string }> }>('/api/reports/projects', {
      method: 'GET',
      params: filters,
      signal,
    });
  },

  // ─── 4. LOGIN SECURITY — public/unauthenticated, matches loginSecurity.ts ──
  async reportFailedLogin(email: string, password: string): Promise<{ locked: boolean }> {
    return request('/api/auth/report-failed-login', { method: 'POST', body: { email, password } });
  },

  async getLoginSecurityIncident(code: string) {
    return request(`/api/auth/login-security/${encodeURIComponent(code)}`, { method: 'GET' });
  },

  async confirmLoginSecurityIncident(code: string, decision: 'owner' | 'attacker') {
    return request(`/api/auth/login-security/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: { decision } });
  },

  // ─── 4b. DEFENSE-DAY ACCESS — public/unauthenticated, matches
  // examinerAccessController.ts's getDefenseAccessStatus. Status is always
  // recomputed server-side; this is never trusted/cached client-side. ───────
  async getDefenseAccessStatus(grantCode: string) {
    return request<{
      status: 'not_yet_active' | 'active' | 'expired' | 'revoked';
      examinerName?: string;
      defenseDateISO?: string;
      activatesAt?: string;
      expiresAt?: string;
      projectTitleHe?: string;
      projectTitleEn?: string;
      room?: string | null;
      building?: string | null;
      time?: string | null;
      onlineDefenseLink?: string | null;
      defenseMode?: DefenseMode | null;
      zoomMeeting?: DefenseZoomMeeting | null;
    }>(`/api/examiner-access/defense/${encodeURIComponent(grantCode)}`, { method: 'GET' });
  },

  // ─── 5. ADMIN (system_admin only) ──────────────────────────────────────────
  async getAdminDashboardSummary() {
    return request<{
      users: Array<Record<string, unknown> & { id: string }>;
      projects: Array<Record<string, unknown> & { id: string }>;
      milestones: Array<Record<string, unknown> & { id: string }>;
      unreadCount: number;
    }>('/api/admin/dashboard-summary', { method: 'GET' });
  },

  /** GET /api/admin/staff — faculty_admin/program_head (own faculty) or
   *  grad_school_head (cross-faculty) listing the staff they can manage;
   *  excludes admin-tier accounts and students. See
   *  facultyAdminController.listManagedStaff. */
  async listManagedStaff() {
    return request<{ success: boolean; staff: Array<Record<string, unknown> & { id: string }> }>('/api/admin/staff', { method: 'GET' });
  },

  /** GET /api/admin/students-list — student roster for faculty_admin (own
   *  faculty, any major/degree), grad_school_head (masters only, narrowed to
   *  their coordinatorScopes majors if any are set, otherwise the whole
   *  faculty), and administrative_secretary (whatever her own
   *  coordinatorScopes name). See studentsListController.listStudentsForScope. */
  async getStudentsList() {
    return request<{
      success: boolean;
      students: Array<{
        id: string; displayName: string; email: string; studentId: string; facultyId: string;
        degreeType: string | null; major: string | null; yearOfStudy: number | null;
        isEligibleForProcess: boolean;
        track: 'thesis' | 'project' | null;
        trackPolicy: 'coordinator_gated' | 'signup_choice' | 'project_only' | null;
        trackLocked: boolean;
        thesisEligibility: { eligible: boolean; average?: number | null; method?: 'manual' | 'average'; threshold?: number | null } | null;
        hasActiveProject: boolean;
        supervisorId: string | null;
        isActive: boolean;
        /** When the student started (reports.ts's studentStart) — ISO. */
        startDate: string | null;
        /** Counted from startDate, for students with no stored yearOfStudy. */
        derivedYearOfStudy?: number | null;
      }>;
    }>('/api/admin/students-list', { method: 'GET' });
  },

  /** system_admin only — accounts currently disabled by the 3-strikes
   *  failed-login flow (server/src/services/loginSecurity.ts), still
   *  awaiting either the owner's own email link or an admin lifting it. */
  /** GET /api/admin/system-health — system_admin only (services/systemHealth.ts). */
  async getSystemHealth() {
    return request<SystemHealthResponse>('/api/admin/system-health', { method: 'GET' });
  },

  /** GET /api/admin/ai-credit — system_admin only (server services/aiCredit.ts). */
  async getAiCredit() {
    return request<AiCreditStatus>('/api/admin/ai-credit', { method: 'GET' });
  },

  /** POST /api/admin/ai-credit/check — asks the AI service right now. */
  async checkAiCredit() {
    return request<AiCreditStatus>('/api/admin/ai-credit/check', { method: 'POST' });
  },

  /** GET /api/admin/system-health/delivery-log — system_admin only: the
   *  individual sends behind one channel's counters, newest first. */
  async getDeliveryLog(channel: DeliveryChannel) {
    return request<{ channel: DeliveryChannel; entries: DeliveryLogEntry[] }>(`/api/admin/system-health/delivery-log?channel=${encodeURIComponent(channel)}`, { method: 'GET' });
  },

  async getLockedUsers() {
    return request<{ lockouts: Array<{ code: string; uid: string; email: string; displayName: string; ip: string; location: string; createdAt: string }> }>(
      '/api/admin/login-security/locked', { method: 'GET' }
    );
  },

  /** Re-enables the account, issues + emails a fresh temp password, clears
   *  the incident — same effect as the owner's own "yes, this was me" link. */
  async liftLoginLockout(code: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/login-security/${encodeURIComponent(code)}/lift`, { method: 'POST' });
  },

  async createAdminUser(payload: {
    displayName: string;
    email: string;
    phoneNumber?: string | null;
    role: string;
    facultyId: string;
    degreeType?: 'bachelors' | 'masters' | null;
    yearOfStudy?: number | null;
    major?: string | null;
    studentId?: string | null;
    /** Left blank to let the server auto-generate one via generateTempPassword(). */
    tempPassword?: string;
    /** Only meaningful when role is supervisor/secondary_supervisor — see
     *  adminController.ts's createAdminUser. Omitted/empty = unrestricted. */
    assignedMajors?: string[];
  }) {
    return request<{ success: boolean; id: string; tempPassword: string; message: string }>('/api/admin/users/create', {
      method: 'POST',
      body: payload,
    });
  },

  async updateUserRoleAdmin(
    userId: string,
    payload: {
      role: string;
      roles?: string[];
      facultyId?: string;
      assignedMajors?: string[];
      /** Narrows a CROSS-FACULTY account's (facultyId 'all' — e.g.
       *  system_admin) supervisor-like role down to specific faculties. By
       *  default such an account is a supervisor option in EVERY faculty;
       *  this only ever restricts that, never grants beyond it. Empty/unset
       *  means "available everywhere" — the common case. Not meaningful for
       *  a plain single-faculty supervisor. See adminController.ts's
       *  getSupervisorsList. */
      supervisorFacultyIds?: string[];
      /** Same idea, independently, for the `secondary_supervisor` role — see
       *  server/src/controllers/adminController.ts's getSupervisorsList. */
      secondarySupervisorFacultyIds?: string[];
      /** Same additive/restrictive idea, one field per role — see
       *  lib/roles.ts's UserDoc for the full explanation. */
      facultyAdminFacultyIds?: string[];
      programHeadFacultyIds?: string[];
      gradSchoolHeadFacultyIds?: string[];
      internalExaminerFacultyIds?: string[];
      /** system_admin, or a delegate (faculty_admin/program_head/
       *  grad_school_head) granting within their own scope — see
       *  server/src/config/permissionScopes.ts's DELEGATE_RESTRICTED_ACTIONS
       *  for what a delegate still can't grant. */
      permissionRules?: import('./permissions').ScopeRule[];
      coordinatorScopes?: import('./permissions').CoordinatorScope[];
      /** Student fields — department (major), degree level and year of
       *  study. Sent for any account holding the student role (primary or
       *  additional, see EditUserModal); omitted for everyone else and left
       *  untouched server-side. Changing an existing yearOfStudy needs
       *  system_admin/administrative_secretary; filling a missing one doesn't. */
      major?: string;
      degreeType?: 'bachelors' | 'masters';
      yearOfStudy?: number;
    }
  ) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${userId}/role-update`, {
      method: 'POST',
      body: payload,
    });
  },

  async toggleUserStatusAdmin(userId: string, isActive: boolean) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${userId}/toggle-status`, {
      method: 'POST',
      body: { isActive },
    });
  },

  async disableUser2FA(userId: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${userId}/disable-2fa`, { method: 'POST' });
  },

  /** GET /api/admin/system/2fa-enforcement-status — current state of the
   *  "enforce 2FA for everyone" policy (see Enforce2FAModal). */
  async getTwoFactorEnforcementStatus() {
    return request<{ active: boolean; announcedAt: string | null; deadline: string | null; createdBy: string | null; facultyIds?: string[]; audience?: 'staff' | 'students' | 'both' }>(
      '/api/admin/system/2fa-enforcement-status',
      { method: 'GET' },
    );
  },

  /** POST /api/admin/system/enforce-2fa — announces the deadline and
   *  bulk-notifies every user (in-app + email, bilingual instructions).
   *  graceDays defaults server-side to 7. */
  async activateTwoFactorEnforcement(graceDays?: number, facultyIds: string[] = [], audience: 'staff' | 'students' | 'both' = 'staff') {
    // facultyIds empty = every staff member; otherwise only those faculties'
    // staff are required and notified (server/src/services/facultyMembership.ts).
    return request<{ success: boolean; deadline: string; notified: number; failed: number; facultyIds?: string[] }>(
      '/api/admin/system/enforce-2fa',
      { method: 'POST', body: { ...(graceDays ? { graceDays } : {}), facultyIds, audience } },
    );
  },

  /** DELETE /api/admin/system/enforce-2fa — cancels the policy outright;
   *  nobody gets hard-blocked regardless of their individual deadline. */
  async deactivateTwoFactorEnforcement() {
    return request<{ success: boolean }>('/api/admin/system/enforce-2fa', { method: 'DELETE' });
  },

  /** POST /api/admin/users/:id/2fa-exempt — the only way one specific user
   *  can be spared from an active 2FA-enforcement policy. Persists until
   *  explicitly flipped back; no automatic expiry. */
  async setUserTwoFactorExempt(userId: string, exempt: boolean) {
    return request<{ success: boolean; exempt: boolean }>(
      `/api/admin/users/${userId}/2fa-exempt`,
      { method: 'POST', body: { exempt } },
    );
  },

  async eraseUserBySystemAdmin(userId: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${userId}/erase`, { method: 'POST' });
  },

  /** POST /api/admin/users/merge — system_admin only. Combines two accounts
   *  of the same person: keepUserId's login/email survive, removeUserId's
   *  login is deleted and every reference re-pointed. dryRun: true (the
   *  preview step) writes nothing. See server/src/services/userMerge.ts. */
  async mergeUsers(keepUserId: string, removeUserId: string, dryRun: boolean) {
    return request<UserMergeResult>('/api/admin/users/merge', {
      method: 'POST',
      body: { keepUserId, removeUserId, dryRun },
    });
  },

  /** POST /api/projects/:id/reassign-supervisor — system_admin only. Hands a
   *  project's primary or secondary supervisor role to someone else; pass
   *  newSupervisorId: null to clear a secondary slot (never valid for
   *  'primary' — the server rejects that). See services/projectReassignment.ts. */
  async reassignProjectSupervisor(projectId: string, role: 'primary' | 'secondary', newSupervisorId: string | null) {
    return request<{ success: boolean; message: string }>(`/api/projects/${projectId}/reassign-supervisor`, {
      method: 'POST',
      body: { role, newSupervisorId },
    });
  },

  /** POST /api/admin/users/:id/reset-password — system_admin (any user) or
   *  administrative_secretary (students within their own faculty/major scope
   *  only). Generates a new temp password (returned once) and forces a
   *  change on next login — see adminController.ts's resetUserPasswordAdmin. */
  async resetUserPasswordAdmin(userId: string) {
    return request<{ success: boolean; tempPassword: string; message: string }>(`/api/admin/users/${userId}/reset-password`, { method: 'POST' });
  },

  /** POST /api/admin/users/:id/reset-onboarding — clears the target user's
   *  `hasSeenOnboardingTour` + `seenFieldGuides`, so the app-wide onboarding
   *  tour and every per-screen field-guide walkthrough show again on their
   *  next visit. system_admin only — see adminController.ts's
   *  resetUserOnboardingAdmin. */
  async resetUserOnboardingAdmin(userId: string) {
    return request<{ success: boolean }>(`/api/admin/users/${userId}/reset-onboarding`, { method: 'POST' });
  },

  /** GET /api/admin/standard-supervisors — see
   *  adminController.ts's getStandardSupervisors. */
  async getStandardSupervisors() {
    return request<{
      supervisors: Array<{
        id: string; displayName: string; email: string; facultyId: string; assignedMajors: string[];
        standardSupervisorEligibility: { bachelor_project: boolean; masters_project: boolean; masters_thesis: boolean };
      }>;
    }>('/api/admin/standard-supervisors', { method: 'GET' });
  },

  /** POST /api/admin/users/:id/standard-supervisor — see
   *  adminController.ts's setStandardSupervisorFlag. */
  async setStandardSupervisorFlag(userId: string, category: 'bachelor_project' | 'masters_project' | 'masters_thesis', value: boolean) {
    return request<{ success: boolean }>(`/api/admin/users/${userId}/standard-supervisor`, { method: 'POST', body: { category, value } });
  },

  /** POST /api/admin/standard-supervisors/import-preview — reads the
   *  Standard Supervisor Excel template and matches rows to supervisors by
   *  name. Writes nothing; see adminController.ts's previewStandardSupervisorImport. */
  async previewStandardSupervisorImport(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return request<{
      matches: Array<{ rowNumber: number; name: string; supervisorId: string; flags: Partial<Record<'bachelor_project' | 'masters_project' | 'masters_thesis', boolean>> }>;
      unmatched: Array<{ rowNumber: number; name: string; reason: 'not_found' | 'ambiguous' | 'duplicate' }>;
    }>('/api/admin/standard-supervisors/import-preview', { method: 'POST', body: formData, raw: true });
  },

  /** GET /api/admin/external-examiners — see externalExaminersController.ts.
   *  `bankAccount` is present (possibly null) for administrative_secretary
   *  and entirely absent from the response for system_admin — never typed
   *  as required here so a caller can't assume it exists. */
  async getExternalExaminers() {
    return request<{
      examiners: Array<{
        token: string;
        examinerName: string;
        role: string | null;
        title: string | null;
        institution: string;
        projectTitle: string;
        evaluation:
          | { kind: 'online' }
          | { kind: 'document'; url: string; fileName: string | null }
          | { kind: 'pending' };
        taxDocument: { url: string; fileName: string } | null;
        bankAccount?: { bankName: string; branch: string; accountNumber: string; accountHolderName: string } | null;
      }>;
    }>('/api/admin/external-examiners', { method: 'GET' });
  },

  /** POST /api/admin/audit-log/delete — pass either `{ ids }` for a
   *  selected-rows delete or `{ all: true }` to wipe the entire audit log. */
  async deleteAuditLogEntries(payload: { ids?: string[]; all?: boolean }) {
    return request<{ success: boolean; deleted: number }>('/api/admin/audit-log/delete', { method: 'POST', body: payload });
  },

  /** POST /api/admin/projects — system_admin, faculty_admin, grad_school_head,
   *  administrative coordinator. One or more faculties fan out into one project
   *  doc each (see adminController.ts's createAdminProject) — `ids` has one
   *  entry per faculty selected; `id` is just `ids[0]`, kept for callers that
   *  only ever create a single-faculty project. */
  async createAdminProject(payload: {
    /** One or more supervisors (e.g. a primary + secondary) — server writes
     *  supervisorIds[0]/[1] to the back-compat supervisorId/
     *  secondarySupervisorId fields, plus the full array. */
    supervisorIds: string[];
    facultyIds: string[];
    titleHe: string;
    titleEn: string;
    descriptionHe: string;
    descriptionEn: string;
    degreeTypes: ('bachelors' | 'masters')[];
    projectTypes: ('project' | 'thesis')[];
    maxStudents: number;
    requiredSkills: string[];
    /** minGrade is optional per subject — omitted means "must have taken the
     *  course," no grade threshold. See PrerequisitesEditor. */
    prerequisites: Array<{ subject: string; minGrade?: number }>;
    /** Optional whole-transcript minimum preliminary average (0-100) — see
     *  PrerequisitesEditor. */
    minAverageGrade?: number;
    /** Optional minimum accumulated credit-points requirement — see
     *  PrerequisitesEditor. */
    minCreditPoints?: number;
    /** Optional single major shared across every selected faculty — see
     *  adminController.ts's createAdminProject. Omitted = open to every
     *  major in each faculty. */
    major?: string;
  }) {
    return request<{ success: boolean; id: string; ids: string[]; message: string }>('/api/admin/projects', { method: 'POST', body: payload });
  },

  /** GET /api/permissions/my-grants?action=X — faculties the calling user may
   *  exercise `action` in (see scopeAuthorization.ts's grantedFacultyIdsFor).
   *  Used to populate the faculty checkbox options in the Add Project flow. */
  async getMyGrants(action: string) {
    return request<{ facultyIds: string[] }>(`/api/permissions/my-grants?action=${encodeURIComponent(action)}`, { method: 'GET' });
  },

  /** Archives the project (see server's services/projectErasure.ts) — never
   *  a permanent delete, always restorable from the Archived tab. */
  async deleteAdminProject(projectId: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/projects/${projectId}`, { method: 'DELETE' });
  },

  // ─── Project erasure/archive protocol (coordinator + system_admin only,
  // except requestProjectErasure above which is supervisor-only) ────────────
  async listPendingErasureRequests() {
    return request<{ requests: Array<{
      id: string; projectId: string; projectTitleHe: string; projectTitleEn: string;
      facultyId: string; requestedBy: string; requestedByRole: string; reason: string;
      status: 'pending' | 'approved' | 'rejected'; createdAt: string | null;
    }> }>(`/api/projects/erasure-requests/pending`, { method: 'GET' });
  },

  async decideErasureRequest(requestId: string, decision: 'approved' | 'rejected', reason?: string) {
    return request<{ success: boolean }>(`/api/projects/erasure-requests/${requestId}/decide`, {
      method: 'POST',
      body: { decision, reason },
    });
  },

  async listArchivedProjects() {
    return request<{ projects: Array<{
      id: string; titleHe: string; titleEn: string; facultyId: string;
      supervisorId: string; supervisorName: string; enrolledStudentIds: string[];
      enrolledStudentNames: string[];
      supervisorNames?: string[]; academicYear?: string | null; semester?: string | null;
      deletedAt: string | null; erasedBy: string | null; milestones: any[];
    }> }>(`/api/projects/archived`, { method: 'GET' });
  },

  async restoreProject(projectId: string) {
    return request<{ success: boolean; message: string }>(`/api/projects/${projectId}/restore`, { method: 'POST' });
  },

  /** POST /api/admin/projects/:id/enroll-student — distinct from
   *  enrollStudentToProject below (that one is faculty_admin's /enroll path). */
  async enrollStudentAdmin(projectId: string, studentId: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/projects/${projectId}/enroll-student`, {
      method: 'POST',
      body: { studentId },
    });
  },

  /** GET /api/admin/milestones?projectId= — note the controller returns the
   *  bare array, not wrapped in an object. */
  /** Mark a milestone accomplished / not accomplished (system admin, or the
   *  administrative coordinator within her scope), optionally with the grade
   *  it got outside the system. Moving its due date here is system admin
   *  only. `reason` is required. */
  async adminOverrideMilestone(milestoneId: string, body: { reason: string; dueDate?: string; completed?: boolean; grade?: number }) {
    return request<{ success: boolean }>(`/api/admin/milestones/${encodeURIComponent(milestoneId)}/override`, { method: 'POST', body });
  },

  async getAdminProjectMilestones(projectId: string) {
    return request<Array<Record<string, unknown> & { id: string; projectId: string }>>('/api/admin/milestones', {
      method: 'GET',
      params: { projectId },
    });
  },

  /** GET /api/admin/supervisors?facultyIds=a&facultyIds=b — staff holding the
   *  'supervisor' role (primary or among additionalRoles/roles) in any of the
   *  given faculties. Returns [] without a request when facultyIds is empty —
   *  a supervisor list is only meaningful once at least one faculty is
   *  selected. */
  async getAdminSupervisors(facultyIds: string[]) {
    if (facultyIds.length === 0) return [];
    return request<Array<Record<string, unknown> & { id: string; displayName: string }>>('/api/admin/supervisors', {
      method: 'GET',
      params: { facultyIds },
    });
  },

  /** GET /api/admin/defense-access-grants?status= — external examiners who
   *  missed their defense-day window; status is the recomputed
   *  computedStatus, not necessarily the stored one. */
  async listDefenseAccessGrants(status?: 'not_yet_active' | 'active' | 'expired') {
    return request<{
      grants: Array<{
        code: string;
        examinerName: string;
        examinerEmail: string;
        defenseDateISO: string;
        computedStatus: 'not_yet_active' | 'active' | 'expired';
        projectId?: string;
      }>;
    }>('/api/admin/defense-access-grants', { method: 'GET', params: { status } });
  },

  async extendDefenseAccessGrant(grantCode: string, payload: { newExpiresAtISO: string; reason?: string }) {
    return request<{ success: boolean; message: string }>(`/api/admin/defense-access-grants/${encodeURIComponent(grantCode)}/extend`, {
      method: 'POST',
      body: payload,
    });
  },

  /** GET /api/feedback/admin?status=open|resolved — system_admin only. */
  async getAdminFeedback(status: 'open' | 'resolved') {
    return request<{
      messages: Array<{
        id: string;
        userId: string;
        userName: string;
        role: string;
        text: string;
        aiReasoning: string | null;
        category: 'bug' | 'feature_request' | 'ux' | 'question' | 'other' | null;
        urgency: 'high' | 'medium' | 'low' | null;
        summaryEn: string | null;
        duplicateOfId: string | null;
        context: Record<string, string> | null;
        status: 'open' | 'resolved';
        createdAt: string | null;
      }>;
    }>('/api/feedback/admin', { method: 'GET', params: { status } });
  },

  async resolveFeedback(id: string) {
    return request<{ success: boolean }>(`/api/feedback/admin/${id}/resolve`, { method: 'PATCH' });
  },

  /** Minimum mobile app build per platform (server/src/services/appVersion.ts)
   *  — system_admin, edited in the maintenance window. Mobile only. */
  async getAppVersionPolicyAdmin() {
    return request<{
      ios: { minBuild: number | null; storeUrl: string };
      android: { minBuild: number | null; storeUrl: string };
      updatedAt: string | null;
    }>('/api/admin/system/app-version', { method: 'GET' });
  },

  async updateAppVersionPolicy(body: Record<'ios' | 'android', { minBuild: number | null; storeUrl: string }>) {
    return request<unknown>('/api/admin/system/app-version', { method: 'PUT', body });
  },

  /** GET /api/system/maintenance-status?platform= — current on/off state for
   *  one platform, used by the admin panel to show what's live before/after
   *  toggling (not the same call useMaintenanceCheck makes at login). */
  async getMaintenanceStatusForPlatform(platform: 'web' | 'mobile') {
    return request<{ isActive: boolean; title: string; endsAt: string | null }>('/api/system/maintenance-status', {
      method: 'GET',
      params: { platform },
    });
  },

  /** POST /api/admin/system/maintenance — see maintenanceController.ts for
   *  the exact body shape (shutdownAt/maintenanceDurMs are both ms values,
   *  computed client-side from the warn/duration pickers). platform is
   *  which app this activates maintenance for — web and mobile are
   *  independent (see services/maintenanceStatus.ts). */
  async updateMaintenanceStatus(payload: { platform: 'web' | 'mobile'; title: string; shutdownAt: number; maintenanceDurMs: number; broadcastEnabled: boolean }) {
    return request<{ ok: boolean; platform: string }>('/api/admin/system/maintenance', { method: 'POST', body: payload });
  },

  /** DELETE /api/admin/system/maintenance — ends maintenance for one
   *  platform immediately, without waiting for its scheduled endsAt. */
  async deactivateMaintenanceStatus(platform: 'web' | 'mobile') {
    return request<{ ok: boolean; platform: string }>('/api/admin/system/maintenance', { method: 'DELETE', body: { platform } });
  },

  async getAcademicCalendar() {
    return request<{
      fallSemesterStartMonth: number;
      fallSemesterStartDay: number;
      springSemesterStartMonth: number;
      springSemesterStartDay: number;
    }>('/api/admin/academic-calendar', { method: 'GET' });
  },

  async updateAcademicCalendar(payload: {
    fallSemesterStartMonth: number;
    fallSemesterStartDay: number;
    springSemesterStartMonth: number;
    springSemesterStartDay: number;
  }) {
    return request<{
      fallSemesterStartMonth: number;
      fallSemesterStartDay: number;
      springSemesterStartMonth: number;
      springSemesterStartDay: number;
    }>('/api/admin/academic-calendar', { method: 'PUT', body: payload });
  },

  /** Any authenticated user — labels are shown wherever a student's status
   *  appears, not just to whoever can edit the option lists. */
  async getStudentStatusOptions() {
    return request<{
      primary: Array<{ key: string; labelHe: string; labelEn: string }>;
      secondary: Array<{ key: string; labelHe: string; labelEn: string }>;
    }>('/api/student-statuses', { method: 'GET' });
  },

  /** system_admin only — whole-list replace per axis (either key omitted
   *  leaves that axis unchanged). */
  async updateStudentStatusOptions(payload: {
    primary?: Array<{ key?: string; labelHe: string; labelEn: string }>;
    secondary?: Array<{ key?: string; labelHe: string; labelEn: string }>;
  }) {
    return request<{
      primary: Array<{ key: string; labelHe: string; labelEn: string }>;
      secondary: Array<{ key: string; labelHe: string; labelEn: string }>;
    }>('/api/admin/student-statuses', { method: 'PUT', body: payload });
  },

  /** system_admin (any student) or faculty_admin (own faculty only — server
   *  enforces this, a 403 comes back otherwise). Either field omitted leaves
   *  that one unchanged; pass null to clear it. */
  async setStudentStatus(studentId: string, payload: { primaryStatus?: string | null; secondaryStatus?: string | null }) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${studentId}/status`, {
      method: 'POST',
      body: payload,
    });
  },

  // ─── 6. COORDINATOR (coordinator / administrative coordinator / system_admin) ─
  async getCoordinatorDashboard() {
    return request<{
      facultyId: string;
      projects: Array<Record<string, unknown> & { id: string }>;
      pendingMilestones: Array<Record<string, unknown> & { id: string }>;
      unreadCount: number;
      stats: { totalProjects: number; activeProjects: number; pendingReviewCount: number };
    }>('/api/coordinator/dashboard', { method: 'GET' });
  },

  /** `forCoordinator`: only examiners of the caller's own faculties. */
  async getInternalExaminerList(forCoordinator = false) {
    return request<Array<Record<string, unknown> & { id: string }>>(`/api/examiner/get-list${forCoordinator ? '?for=coordinator' : ''}`, { method: 'GET' });
  },

  async getCoordinatorExaminerRecommendations() {
    return request<{ recommendations: Array<Record<string, unknown> & { id: string }> }>(
      '/api/coordinator/examiner-recommendations',
      { method: 'GET' }
    );
  },

  /** `recommendation` is only meaningful for a research_proposal milestone's
   *  coordinator_sign stage — see ProposalRecommendationModal.tsx. A comment
   *  is mandatory server-side when recommendation === 'approved_conditionally'.
   *  `files` is optional — whoever's turn it is at this stage (e.g. a
   *  supervisor's own approve-stage, see GradeMilestoneModal.tsx) may attach
   *  a file alongside the approval, for the record. Switches to multipart
   *  only when at least one file is given, same pattern as
   *  submitMilestoneGrade above — stageFormData isn't supported in that case
   *  (no current caller needs both at once). */
  async coordinatorApproveMilestone(
    milestoneId: string,
    comment?: string,
    recommendation?: 'approved' | 'approved_conditionally',
    stageFormData?: Record<string, unknown>,
    files?: File[],
    /** Required by the server when this is a research_proposal milestone's
     *  supervisor approve stage — see submitMilestoneGrade's identical
     *  param in this same file, and approveChainMilestone's gate in
     *  coordinatorController.ts. Ignored for every other role/milestone. */
    confirmedProposalRead?: boolean,
  ) {
    if (files && files.length > 0) {
      const formData = new FormData();
      if (comment) formData.append('comment', comment);
      if (recommendation) formData.append('recommendation', recommendation);
      if (confirmedProposalRead) formData.append('confirmedProposalRead', 'true');
      files.forEach((f) => formData.append('files', f));
      return request<{ success: boolean; message: string; partialSignoff?: boolean }>(`/api/coordinator/${milestoneId}/approve`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success: boolean; message: string; partialSignoff?: boolean }>(`/api/coordinator/${milestoneId}/approve`, {
      method: 'POST',
      body: (comment || recommendation || stageFormData || confirmedProposalRead) ? {
        ...(comment ? { comment } : {}),
        ...(recommendation ? { recommendation } : {}),
        ...(stageFormData ? { stageFormData } : {}),
        ...(confirmedProposalRead ? { confirmedProposalRead: true } : {}),
      } : undefined,
    });
  },

  /** `files` is optional, same treatment as coordinatorApproveMilestone above. */
  async coordinatorRejectMilestone(milestoneId: string, reason: string, files?: File[], confirmedProposalRead?: boolean) {
    if (files && files.length > 0) {
      const formData = new FormData();
      formData.append('reason', reason);
      if (confirmedProposalRead) formData.append('confirmedProposalRead', 'true');
      files.forEach((f) => formData.append('files', f));
      return request<{ success: boolean; message: string }>(`/api/coordinator/${milestoneId}/reject`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success: boolean; message: string }>(`/api/coordinator/${milestoneId}/reject`, {
      method: 'POST',
      body: { reason, ...(confirmedProposalRead ? { confirmedProposalRead: true } : {}) },
    });
  },

  async assignExaminers(
    projectId: string,
    payload: {
      examiners: Array<
        | { type: 'internal'; uid: string }
        | { type: 'external'; name: string; email: string; institution: string }
      >;
      milestoneId?: string;
      studentIds?: string[];
      /** Language for the external-examiner access-link email. Defaults to 'he' server-side. */
      lang?: 'he' | 'en';
      /** Fractions (0-1) — supervisorWeight + examiners.length *
       *  examinerWeight must sum to 1. Written onto the milestone's own
       *  gradeWeights field (see gradeEngine.ts) so the final grade is
       *  actually computed with them instead of the default split. Every
       *  examiner slot shares the same weight (see IdentityGradeWeights) —
       *  there's no per-slot asymmetric weighting. Requires milestoneId. */
      weights?: { supervisorWeight: number; examinerWeight: number };
    }
  ) {
    return request<{ message: string; internalAssigned: string[]; externalNotified: unknown[]; externalFailed: unknown[] }>(
      `/api/coordinator/projects/${projectId}/assign-examiners`,
      { method: 'POST', body: payload }
    );
  },

  async approveExaminerRecommendation(id: string) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/examiner-recommendations/${id}/approve`, {
      method: 'POST',
    });
  },

  async rejectExaminerRecommendation(id: string) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/examiner-recommendations/${id}/reject`, {
      method: 'POST',
    });
  },

  /** GET /api/projects/ActiveProjects (unusual casing — matches the server
   *  route exactly). Server-side role check allows coordinator / faculty_admin /
   *  admin / system_admin — administrative coordinator can still get a 403
   *  here even though she's allowed onto some pages that call this; callers
   *  should treat that as a soft failure (empty state), not a crash. */
  async getActiveProjects() {
    return request<{ InProgress: Array<Record<string, unknown> & { id: string }> }>('/api/projects/ActiveProjects', {
      method: 'GET',
    });
  },

  /** POST /api/coordinator/milestones/:milestoneId/resolve-date-conflict —
   *  either auto-pick a date keeping the same two examiners, or replace one
   *  examiner (by its `${type}:${ref}` panel key) and restart date matching
   *  for just them. See coordinatorController.ts resolveDefenseDateConflict. */
  async resolveDefenseDateConflict(
    milestoneId: string,
    payload:
      | { action: 'keep_examiners' }
      | {
          action: 'replace_examiner';
          replacedExaminerKey: string;
          newExaminer: { type: 'internal'; uid: string } | { type: 'external'; name: string; email: string; institution: string };
        }
  ) {
    return request<{ success: boolean; message: string; date?: string }>(
      `/api/coordinator/milestones/${milestoneId}/resolve-date-conflict`,
      { method: 'POST', body: payload }
    );
  },

  /** POST /api/coordinator/milestones/:milestoneId/reserve-defense-date — the
   *  coordinator fixes the defense date herself (YYYY-MM-DD, Sunday-Thursday)
   *  instead of waiting for the examiners' dates. See coordinatorController.ts
   *  reserveDefenseDateHandler. */
  async reserveDefenseDate(milestoneId: string, date: string) {
    return request<{ success: boolean; message: string; date: string }>(
      `/api/coordinator/milestones/${milestoneId}/reserve-defense-date`,
      { method: 'POST', body: { date } }
    );
  },

  /** GET /api/staff/:uid/deadlines — role-check server-side now includes
   *  supervisor/coordinator/faculty_admin (see staffController.ts
   *  getDeadLines); caller must pass their OWN uid, the server 403s
   *  otherwise. Always returns `{ deadlines }` — never `.rows` (that was a
   *  mobile-only bug, already fixed there; don't replicate it here). Each
   *  deadline is a raw milestone doc spread onto `{ id, deadline }`, so the
   *  exact fields present vary — treat everything but `id` as optional. */
  async getStaffDeadlines(uid: string) {
    return request<{ deadlines: Array<Record<string, unknown> & { id: string }> }>(`/api/staff/${uid}/deadlines`, {
      method: 'GET',
    });
  },

  /** Whatever examiner-invitation / final-grade sign-offs the calling user is
   *  currently authorized to act on, regardless of role — see
   *  services/pendingSignoffs.ts. Always "my own" (derived from the auth
   *  token), no uid param. */
  async getMyPendingSignoffs() {
    return request<{
      items: Array<{
        id: string;
        type: 'examiners' | 'final_grade' | 'chain_stage' | 'form_signature' | 'form_final_approval';
        studentName: string;
        facultyId: string;
        title: string;
        submittedAt: string;
        urgency: 'low' | 'medium' | 'high';
        /** Only for the form_* types — see services/pendingSignoffs.ts. */
        formKind?: 'evaluation' | 'opinion';
        formRoleLabelHe?: string;
        formRoleLabelEn?: string;
        /** Only present for type === 'chain_stage' — see
         *  services/pendingSignoffs.ts's PendingSignoffItem. */
        stageId?: string;
        stageFormFields?: Array<{
          key: string; labelHe: string; labelEn: string;
          type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno';
          required: boolean;
        }>;
      }>;
    }>('/api/staff/pending-signoffs', { method: 'GET' });
  },

  // ─── 7. STUDENT ─────────────────────────────────────────────────────────────
  async getMyProfile() {
    return request<Record<string, unknown>>('/api/users/profile', { method: 'GET' });
  },

  async logout() {
    return request<{ success?: boolean }>('/api/users/logout', { method: 'POST' });
  },

  /** POST /api/users/complete-onboarding-tour — permanently hides the
   *  first-login onboarding tour (see components/onboarding/OnboardingTour.tsx). */
  async completeOnboardingTour() {
    return request<{ success?: boolean }>('/api/users/complete-onboarding-tour', { method: 'POST' });
  },

  /** POST /api/users/mark-field-guide-seen — permanently hides one specific
   *  first-visit field-explanation walkthrough (see
   *  components/guidance/FieldGuideOverlay.tsx), keyed by guideKey. */
  async markFieldGuideSeen(guideKey: string) {
    return request<{ success?: boolean }>('/api/users/mark-field-guide-seen', {
      method: 'POST',
      body: { guideKey },
    });
  },

  /** POST /api/users/delete-account/request — starts the 14-day grace
   *  period (server/src/services/accountDeletion.ts). Server rejects this
   *  with 401 unless the ID token's auth_time is under 5 minutes old, so
   *  callers must reauthenticate (see components/DeleteAccountModal.tsx)
   *  and call `getIdToken(true)` right before this. A 409 means an active
   *  dependency blocks deletion (active project/advisees/last admin, etc) —
   *  the response body's `error` has the human-readable reason. */
  async requestAccountDeletion() {
    return request<{ success?: boolean }>('/api/users/delete-account/request', { method: 'POST' });
  },

  /** POST /api/users/delete-account/cancel — always allowed, no reauth
   *  required, regardless of deletionReason (self-requested or graduation
   *  sweep). */
  async cancelAccountDeletion() {
    return request<{ success?: boolean }>('/api/users/delete-account/cancel', { method: 'POST' });
  },

  async getStudentProject(projectId: string) {
    return request<Record<string, unknown> & { id: string }>(`/api/student/projects/${projectId}`, { method: 'GET' });
  },

  async getThesisTemplate() {
    return request<{ url: string; fileName: string }>('/api/student/thesis-template', { method: 'GET' });
  },

  /** GET /api/student/final-report-links — the signed-in student's own
   *  view-only final report link(s); see app/final-report/page.tsx. */
  async getMyFinalReportLinks() {
    return request<{ links: FinalReportLinkInfo[] }>('/api/student/final-report-links', { method: 'GET' });
  },

  /** GET /api/final-report/:token — PUBLIC, no sign-in. */
  /** Token in the POST body, never in a URL (server request logs). */
  async getFinalReport(token: string) {
    return request<FinalReportData>('/api/final-report', { method: 'POST', body: { token } });
  },

  async getPendingApplications() {
    return request<{ applications: Array<Record<string, unknown> & { id: string }> }>('/api/applications/pending', {
      method: 'GET',
    });
  },

  /** The transcript/CV URLs from the student's most recent application
   *  (any status) — lets the apply modal offer "reuse last file" instead of
   *  forcing a fresh upload every time. Empty strings if there's no prior
   *  application. */
  async getLastUploadedFiles() {
    // *ViewUrl: what "view file" opens — a protected (L8) stored URL 401s on
    // its own. Absent from an older server, hence optional.
    return request<{ transcriptUrl: string; cvUrl: string; transcriptViewUrl?: string; cvViewUrl?: string }>('/api/applications/last-uploaded-files', { method: 'GET' });
  },

  /** A signed link to an application's CV/transcript, after a server-side
   *  access check (L8 — new uploads are stored privately). A legacy public
   *  file's URL comes back unchanged. */
  async getApplicationDocumentUrl(applicationId: string, kind: 'cv' | 'transcript') {
    return request<{ url: string }>(`/api/applications/${encodeURIComponent(applicationId)}/document-url?kind=${kind}`, { method: 'GET' });
  },

  /** Runs the AI suggestion on an application again (server's
   *  applicationSuggestionModel.ts); the result is saved on the application.
   *  Reading the documents takes far longer than a normal request. */
  async refreshApplicationSuggestion(applicationId: string) {
    return request<{ aiSuggestion: unknown }>(`/api/applications/${encodeURIComponent(applicationId)}/ai-suggestion`, { method: 'POST', timeoutMs: 60_000 });
  },

  /** A signed link to one of a milestone's grade files / evaluation records /
   *  staff records, after a server-side access check (L8 — new uploads are
   *  stored privately). A legacy public file's URL comes back unchanged. */
  async getMilestoneFileUrl(milestoneId: string, url: string) {
    return request<{ url: string }>(`/api/milestones/${encodeURIComponent(milestoneId)}/file-url`, { method: 'POST', body: { url } });
  },

  async applyToProject(payload: { projectId: string; transcriptUrl: string; cvUrl: string; notes: string; selectedProjectType?: 'project' | 'thesis' }) {
    return request<{ success?: boolean; message?: string }>('/api/applications/apply', { method: 'POST', body: payload });
  },

  /** Uploads a transcript/CV PDF through the server (authenticated — the old
   *  path posted straight to Cloudinary via a hardcoded unsigned preset
   *  anyone could extract from the client bundle and abuse; see
   *  AUDIT_CODE_QUALITY_BUTTONS_CLOUDINARY_2026_09_24.md finding #1) and
   *  returns the hosted URL to pass to applyToProject. */
  async uploadApplicationDocument(file: File): Promise<string> {
    const formData = new FormData();
    formData.append('file', file);
    const { url } = await request<{ url: string }>('/api/applications/upload-document', { method: 'POST', body: formData, raw: true });
    return url;
  },

  // ── Student-submitted ideas (server controllers/ideaController.ts) ──
  async getIdeaOptions() {
    return request<{ supervisors: IdeaSupervisorOption[]; allowedTypes: Array<'project' | 'thesis'> }>('/api/ideas/options', { method: 'GET' });
  },
  async uploadIdeaFile(file: File): Promise<{ url: string; fileName: string }> {
    const formData = new FormData();
    formData.append('file', file);
    return request<{ url: string; fileName: string }>('/api/ideas/upload-file', { method: 'POST', body: formData, raw: true });
  },
  async submitIdea(payload: { supervisorId: string; title: string; projectType: 'project' | 'thesis'; fileUrl?: string | null; fileName?: string | null; explanation: string }) {
    return request<{ id: string }>('/api/ideas', { method: 'POST', body: payload });
  },
  async getMyIdeas() {
    return request<{ ideas: StudentIdea[] }>('/api/ideas/mine', { method: 'GET' });
  },
  async withdrawIdea(ideaId: string) {
    return request<{ ok: boolean }>(`/api/ideas/${encodeURIComponent(ideaId)}/withdraw`, { method: 'POST' });
  },
  async getIdeaInbox() {
    return request<{ ideas: Array<StudentIdea & { canDecide: boolean }> }>('/api/ideas/inbox', { method: 'GET' });
  },
  async getIdeaFileUrl(ideaId: string) {
    return request<{ url: string }>(`/api/ideas/${encodeURIComponent(ideaId)}/file-url`, { method: 'GET' });
  },
  async getIdeaForwardCandidates(ideaId: string) {
    return request<{ supervisors: IdeaSupervisorOption[] }>(`/api/ideas/${encodeURIComponent(ideaId)}/forward-candidates`, { method: 'GET' });
  },
  async decideIdea(ideaId: string, payload: { decision: 'accept' | 'reject' | 'forward'; note?: string; forwardToId?: string }) {
    return request<{ status: string; projectId?: string }>(`/api/ideas/${encodeURIComponent(ideaId)}/decision`, { method: 'POST', body: payload });
  },

  async withdrawApplication(applicationId: string) {
    return request<{ success?: boolean }>(`/api/applications/${applicationId}/withdraw`, { method: 'POST' });
  },

  /** What a student with no active project should see first — browse/apply
   *  to individually-posted projects, or browse/choose a supervisor instead
   *  — resolved from the approved workflow-template for the student's own
   *  faculty+degree. See workflowTemplates.ts's resolveFirstStepMode. */
  async getFirstStepMode() {
    return request<{ firstStepMode: 'browse_projects' | 'choose_supervisor'; supervisorSelectionRequiresApproval: boolean }>(
      '/api/student/first-step-mode', { method: 'GET' }
    );
  },

  /** Supervisor-grouped view of the student's eligible open projects —
   *  used by BrowseSupervisors.tsx when getFirstStepMode() resolves to
   *  'choose_supervisor'. */
  async getBrowseSupervisors() {
    return request<{
      supervisors: Array<{
        supervisorId: string; supervisorName: string;
        projects: Array<{
          id: string; titleHe: string; titleEn: string; descriptionHe: string; descriptionEn: string;
          projectTypes: string[]; major: string | null; remainingCapacity: number;
          prerequisites?: Array<{ subject: string; minGrade?: number }>; requiredSkills?: string[];
        }>;
      }>;
    }>('/api/student/browse-supervisors', { method: 'GET' });
  },

  /** Self-service, no-application, no-approval enrollment — only usable when
   *  getFirstStepMode() resolved supervisorSelectionRequiresApproval: false.
   *  Re-checked server-side regardless of what the client believes. */
  async joinProjectDirect(projectId: string) {
    return request<{ success?: boolean; message?: string }>('/api/student/join-project-direct', { method: 'POST', body: { projectId } });
  },

  /** A supervisor's approval only puts an application into
   *  'awaiting_student_confirmation' — this is the student's actual decision
   *  to start (or not) that project. 'yes' enrolls them and auto-closes
   *  every other pending/approved application they have; 'no' just declines
   *  this one and notifies the supervisor, leaving everything else as-is. */
  async confirmApplicationStart(applicationId: string, decision: 'yes' | 'no') {
    return request<{ success?: boolean; message?: string }>(`/api/applications/${applicationId}/confirm-start`, {
      method: 'POST',
      body: { decision },
    });
  },

  /** Student picks one of the supervisor's proposed meeting slots — see
   *  server/src/controllers/applicationController.ts's confirmMeetingSlot. */
  async confirmMeetingSlot(applicationId: string, selectedSlot: string) {
    return request<{ success: boolean; meetingDate: string; calendarLink: string | null }>(
      `/api/applications/${applicationId}/confirm-meeting`,
      { method: 'POST', body: { selectedSlot } },
    );
  },

  async getInfoFiles() {
    return request<{
      files: Array<{
        id: string; titleHe: string; titleEn: string; fileUrl: string; fileName: string;
        facultyIds: string[]; majors: string[]; degreeTypes: string[];
        /** A student's TRACK (thesis vs. project) — see
         *  lib/studentTrack.ts's resolveEffectiveTrack. */
        trackTypes: string[];
        /** Non-empty means this file targets specific project(s) instead of
         *  (mutually exclusive with) the faculty/major/degree axes above. */
        projectIds: string[];
        /** Only meaningful when projectIds is non-empty — the milestone type
         *  this file becomes visible from onward; null means visible as soon
         *  as the student is enrolled in one of projectIds. */
        milestoneType: string | null;
        /** Display label for milestoneType, saved at upload (absent on older files). */
        milestoneNameHe?: string | null;
        milestoneNameEn?: string | null;
        /** Manual staff on/off switch, independent of the milestone gate —
         *  both must pass for a student to see the file. */
        isVisible: boolean;
        /** Staff only — whether this viewer may replace / hide / delete the
         *  file (server-computed, same rules as PATCH/DELETE). Absent for
         *  students. */
        canManage?: boolean;
      }>;
    }>('/api/info-files', { method: 'GET' });
  },

  /** system_admin, coordinator, or supervisor (checked server-side) — a
   *  coordinator-mounted /api/coordinator/info-files duplicate of this same
   *  handler used to exist too, but nothing ever called it; removed rather
   *  than left as an unreachable second URL for the same feature. A
   *  supervisor must include projectIds (their own projects only, verified
   *  server-side) — they have no faculty-wide scope. */
  async uploadInfoFile(formData: FormData) {
    return request<{ success: boolean; id: string; fileUrl: string }>('/api/admin/info-files', { method: 'POST', body: formData, raw: true });
  },

  /** PATCH /api/admin/info-files/:id — replace the file's content and/or
   *  toggle its visibility in place (title/scope aren't editable here; that
   *  means delete + re-upload). formData may include a `file` and/or
   *  `isVisible` ('true'/'false'). Same role/ownership rules as delete. */
  async updateInfoFile(id: string, formData: FormData) {
    return request<{ success: boolean; message: string }>(`/api/admin/info-files/${id}`, { method: 'PATCH', body: formData, raw: true });
  },

  /** GET /api/admin/info-files/milestone-types — milestone options for a
   *  faculty-wide file's "available from milestone" picker, from the approved
   *  templates matching this audience (each empty array = unrestricted).
   *  system_admin or coordinator (own faculty only). */
  async getInfoFileMilestoneTypes(scope: { facultyIds: string[]; majors: string[]; degreeTypes: string[]; trackTypes: string[] }) {
    return request<{ milestoneTypes: Array<{ type: string; nameHe: string; nameEn: string; order: number }> }>('/api/admin/info-files/milestone-types', {
      method: 'GET',
      params: {
        facultyIds: JSON.stringify(scope.facultyIds),
        majors: JSON.stringify(scope.majors),
        degreeTypes: JSON.stringify(scope.degreeTypes),
        trackTypes: JSON.stringify(scope.trackTypes),
      },
    });
  },

  async deleteInfoFile(id: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/info-files/${id}`, { method: 'DELETE' });
  },

  /** Free-text faculty procedures/announcements — companion to info-files'
   *  file attachments (requirements doc section 15). */
  async getFacultyContent() {
    return request<{
      items: Array<{
        id: string; type: 'procedure' | 'announcement'; titleHe: string; titleEn: string;
        bodyHe: string; bodyEn: string; facultyIds: string[]; majors: string[]; degreeTypes: string[];
        createdAt: string | null;
        /** Staff only — whether this viewer may delete the item (server-computed). */
        canManage?: boolean;
      }>;
    }>('/api/faculty-content', { method: 'GET' });
  },

  async createFacultyContent(payload: {
    type: 'procedure' | 'announcement';
    titleHe: string; titleEn: string; bodyHe: string; bodyEn: string;
    facultyIds: string[]; majors: string[]; degreeTypes: string[];
  }) {
    return request<{ success: boolean; id: string }>('/api/admin/faculty-content', { method: 'POST', body: payload });
  },

  async deleteFacultyContent(id: string) {
    return request<{ success: boolean; message: string }>(`/api/admin/faculty-content/${id}`, { method: 'DELETE' });
  },

  /** Hides one announcement from the caller's own dashboard banner going forward. */
  async dismissFacultyContent(id: string) {
    return request<{ success: boolean }>(`/api/faculty-content/${id}/dismiss`, { method: 'POST' });
  },

  /** system_admin or administrative coordinator only (checked server-side). */
  async searchStudents(q: string) {
    return request<{
      students: Array<{
        id: string; displayName: string; email: string; studentId: string; facultyId: string;
        degreeType: string | null; major: string | null; yearOfStudy: number | null;
        isEligibleForProcess: boolean; academicYearHeld: boolean; academicYearHeldReason: string | null;
        completedCourses: { subject: string; grade?: number }[];
        trackPolicy: 'coordinator_gated' | 'signup_choice' | 'project_only';
        track: 'thesis' | 'project' | null;
        trackLocked: boolean;
        thesisEligibility: { eligible: boolean } | null;
      }>;
    }>('/api/admin/students/search', { method: 'GET', params: { q } });
  },

  async updateStudentAcademicYear(studentId: string, payload: { yearOfStudy?: number; heldBack?: boolean; reason?: string }) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${studentId}/academic-year`, { method: 'PUT', body: payload });
  },

  /** system_admin-only escape hatch — free-form override of a student's
   *  thesis/project track/lock/eligibility, bypassing the normal business
   *  rules (see server/src/services/studentTrack.ts's adminOverrideStudentTrack). */
  async overrideStudentTrack(
    studentId: string,
    payload: { track?: 'thesis' | 'project' | null; trackLocked?: boolean; thesisEligible?: boolean | null }
  ) {
    return request<{ success: boolean }>(`/api/admin/users/${studentId}/track-override`, { method: 'PUT', body: payload });
  },

  /** PUT /api/admin/users/:id/completed-courses — system_admin only. Manual
   *  stopgap for editing a student's completed courses + grades directly;
   *  the normal path is automatic extraction from transcripts during
   *  application review (see server/src/controllers/applicationController.ts). */
  async updateStudentCompletedCoursesAsAdmin(studentId: string, completedCourses: { subject: string; grade: number }[]) {
    return request<{ success: boolean; completedCourses: { subject: string; grade: number }[] }>(
      `/api/admin/users/${studentId}/completed-courses`,
      { method: 'PUT', body: { completedCourses } }
    );
  },

  // ─── Bulk role-based permissions — apply a scope+view+actions grant to
  // EVERY user of a role at once, instead of the per-user checkbox editor
  // (PermissionsEditorModal.tsx). system_admin: unscoped. faculty_admin:
  // locked server-side to their own faculty. grad_school_head: cross-faculty
  // by design. ─────────────────────────────────────────────────────────────
  async getUsersByRole(role: string) {
    return request<{ users: Array<{ id: string; displayName: string; facultyId: string | null }> }>(
      '/api/admin/permissions/users-by-role', { method: 'GET', params: { role } }
    );
  },

  async applyPermissionsToRole(payload: {
    targetRole: string;
    facultyId?: string;
    major?: string;
    degreeLevel?: 'bachelors' | 'masters';
    processType?: 'thesis' | 'project';
    view: string[];
    actions: string[];
  }) {
    return request<{ success: boolean; affectedCount: number; message?: string }>(
      '/api/admin/permissions/apply-to-role', { method: 'POST', body: payload }
    );
  },

  // ─── 15. BULK IMPORT/EXPORT (admin/coordinator) ────────────────────────────
  async importStaffExcel(scope: 'admin' | 'coordinator', formData: FormData) {
    const path = scope === 'admin' ? '/api/admin/staff/import' : '/api/coordinator/staff/import';
    return request<{
      summary: { totalRows: number; created: number; skipped: number; failed: number; details: Array<{ row: number; email: string; status: string; reason?: string }> };
    }>(path, { method: 'POST', body: formData, raw: true });
  },

  async importStudentRosterExcel(scope: 'admin' | 'coordinator', formData: FormData) {
    const path = scope === 'admin' ? '/api/admin/student-roster/import' : '/api/coordinator/student-roster/import';
    return request<{
      summary: { totalRows: number; imported: number; skipped: number; failed: number; projectsCreated?: number; studentsPlaced?: number; details: Array<{ row: number; studentId: string; status: string; reason?: string }> };
    }>(path, { method: 'POST', body: formData, raw: true });
  },

  /** GET /api/admin/student-roster — the pre-registration allowlist
   *  coordinators/system_admin upload before students can self-register
   *  (see server/src/services/studentRoster.ts); system_admin only. */
  async listStudentRoster(filter?: { facultyId?: string; degreeType?: 'bachelors' | 'masters'; used?: boolean; q?: string }) {
    return request<{
      success: boolean;
      entries: Array<{
        id: string;
        studentId: string;
        facultyId: string;
        degreeType: 'bachelors' | 'masters';
        major: string | null;
        fullName: string;
        used: boolean;
        usedByUid: string | null;
        usedAt: string | null;
        uploadedBy: string;
        uploadedAt: string;
      }>;
    }>('/api/admin/student-roster', { method: 'GET', params: { facultyId: filter?.facultyId, degreeType: filter?.degreeType, used: filter?.used, q: filter?.q } });
  },

  /** PATCH /api/admin/student-roster/:docId — edit a roster entry, or set
   *  `used: false` to re-open an ID for registration (e.g. after deleting a
   *  mistakenly-created account). */
  async updateStudentRosterEntry(
    docId: string,
    updates: Partial<{ fullName: string; major: string | null; used: boolean; facultyId: string; degreeType: 'bachelors' | 'masters'; studentId: string }>
  ) {
    return request<{ success: boolean }>(`/api/admin/student-roster/${encodeURIComponent(docId)}`, { method: 'PATCH', body: updates });
  },

  async deleteStudentRosterEntry(docId: string) {
    return request<{ success: boolean }>(`/api/admin/student-roster/${encodeURIComponent(docId)}`, { method: 'DELETE' });
  },

  /** POST /api/admin/student-roster — manual single-entry add, the "+"
   *  button counterpart to importStudentRosterExcel above. */
  async createStudentRosterEntry(data: {
    studentId: string;
    facultyId: string;
    degreeType: 'bachelors' | 'masters';
    fullName: string;
    major?: string | null;
  }) {
    return request<{
      success: boolean;
      entry: {
        id: string;
        studentId: string;
        facultyId: string;
        degreeType: 'bachelors' | 'masters';
        major: string | null;
        fullName: string;
        used: boolean;
        usedByUid: string | null;
        usedAt: string | null;
        uploadedBy: string;
        uploadedAt: string;
      };
    }>('/api/admin/student-roster', { method: 'POST', body: data });
  },

  // ─── 8. SUPERVISOR ──────────────────────────────────────────────────────────
  /** `view`: the supervisor view lists only projects the user supervises,
   *  the secondary-supervisor view only those they are secondary on. */
  async getSupervisorDashboard(view?: 'supervisor' | 'secondary_supervisor') {
    const key = view ?? '';
    const pending = supervisorDashboardInFlight.get(key);
    if (pending) return pending;
    const p = request<SupervisorDashboardResponse>(`/api/supervisor/dashboard${view ? `?as=${view}` : ''}`, { method: 'GET' })
      .finally(() => { supervisorDashboardInFlight.delete(key); });
    supervisorDashboardInFlight.set(key, p);
    return p;
  },

  async handleApplicationDecision(payload: {
    applicationId: string;
    decision: 'approved' | 'rejected' | 'meeting_requested';
    notes?: string;
  }) {
    return request<{ success: boolean; message: string }>('/api/supervisor/applications/decision', { method: 'POST', body: payload });
  },

  /** Proposes 1-5 candidate meeting times (ISO datetime strings) for an
   *  application — see server/src/controllers/supervisorController.ts's
   *  proposeMeeting. Unlike handleApplicationDecision, this never finalizes
   *  the application; it stays pending (approve/reject still work). */
  async proposeMeeting(applicationId: string, slots: string[]) {
    return request<{ success: boolean; meetingSlots: string[] }>(
      `/api/supervisor/applications/${applicationId}/propose-meeting`,
      { method: 'POST', body: { slots } },
    );
  },

  async getCalendarStatus() {
    return request<{ configured: boolean; connected: boolean }>('/api/supervisor/calendar/status', { method: 'GET' });
  },

  async getCalendarConnectUrl() {
    return request<{ url: string }>('/api/supervisor/calendar/connect', { method: 'GET' });
  },

  async disconnectCalendar() {
    return request<{ success: boolean }>('/api/supervisor/calendar/disconnect', { method: 'POST' });
  },

  async updateSupervisorProject(
    projectId: string,
    payload: {
      titleHe: string;
      titleEn: string;
      descriptionHe: string;
      descriptionEn: string;
      degreeType: string;
      projectType: string;
      requiredSkills: string[];
      prerequisites?: { subject: string; minGrade?: number }[];
      /** null clears the requirement. */
      minAverageGrade?: number | null;
      minCreditPoints?: number | null;
      /** Kept in sync with the legacy `NumberOfStudents` field server-side —
       *  see updateSupervisorProject's own comment. Also callable by a
       *  coordinator/faculty_admin/administrative_secretary/system_admin
       *  whose scope covers this project's faculty, not just its own
       *  supervisor — see withinCoordinatorScope in the same handler. */
      maxStudents?: number;
      /** yyyy-mm-dd — accepted only on a roster-imported project. */
      projectStartDate?: string;
    }
  ) {
    return request<{ success?: boolean; message?: string }>(`/api/supervisor/projects/${projectId}`, { method: 'PUT', body: payload });
  },

  /** Fixes what a roster import left temporary: the placeholder title
   *  and/or the start date. Same endpoint as updateSupervisorProject; also
   *  open to heads in scope (grad school / program / school / division
   *  head, dean) for these fields only. */
  async fixImportedProject(projectId: string, payload: { titleHe?: string; titleEn?: string; projectStartDate?: string }) {
    return request<{ success?: boolean; message?: string }>(`/api/supervisor/projects/${projectId}`, { method: 'PUT', body: payload });
  },

  async requestProjectErasure(projectId: string, reason: string) {
    return request<{ success: boolean; request: unknown }>(`/api/projects/${projectId}/request-erasure`, { method: 'POST', body: { reason } });
  },

  async getSupervisorProjectDetail(projectId: string) {
    return request<{
      templateMilestones: Array<{
        type: string; nameHe: string; nameEn: string; order: number;
        dateMode?: 'offset' | 'fixed' | 'semester_end'; dueDaysFromStart: number; fixedDate?: string; semesterEnd?: SemesterEndSpec;
        requiresExaminers: boolean;
        percentOfFinalGrade?: number;
        staffRecordMode?: 'none' | 'upload_or_form';
        staffFormFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table'; required: boolean }>;
        finalGradeComponents?: {
          supervisorEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number }>; weight: number };
          examinerProjectEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number }>; weight: number };
          examinerDefenseEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number }>; weight: number };
        };
      }>;
      students: Array<{
        studentId: string;
        studentName: string;
        /** Weighted across every milestone by the template's own
         *  percentOfFinalGrade per type — see gradeEngine.ts's
         *  computeProjectFinalGrade. null until every nonzero-weighted
         *  milestone is graded. */
        overallFinalGrade: number | null;
        milestones: Array<{
          id: string | null;
          type: string;
          status: string;
          dueDate: string | null;
          submittedAt: string | null;
          defenseDate: string | null;
          fileUrls: string[];
          submissionNote: string;
          staffRecordMode: 'none' | 'upload_or_form' | null;
          staffRecordSubmitted: boolean;
          hasFinalGradeComponents: boolean;
          supervisorEvaluationSubmitted: boolean;
          autoCalculatedFinalGrade: number | null;
          finalGrade: number | null;
          /** The supervisor's own last-submitted score — distinct from
           *  finalGrade (which may blend in examiner scores). */
          supervisorScore: number | null;
          /** File(s) the supervisor optionally attached alongside the grade. */
          supervisorGradeFileUrls: string[];
          gradeApproved: boolean;
          gradeOverrideStatus: 'pending' | 'approved' | 'rejected' | null;
          studentFormFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table'; tableColumns?: Array<{ key: string; labelHe: string; labelEn: string }>; locked?: boolean }> | null;
          studentFormData?: Record<string, unknown> | null;
          /** The milestone's own snapshotted approval chain — see
           *  ChainStage in server/src/services/workflowTemplates.ts. */
          routing?: Array<{
            id: string; role: string; action: 'grade' | 'approve' | 'notify';
            formFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno'; required: boolean }>;
            requireAllAssignedSupervisors?: boolean;
          }> | null;
          currentStageIndex?: number;
          /** File(s) a chain stage's actor optionally attached alongside
           *  their approve/reject decision — keyed by stage id. */
          stageAttachments?: Record<string, string[]> | null;
          /** Per-signer stamps for a requireAllAssignedSupervisors stage,
           *  keyed by uid — see server's getSupervisorProjectDetail. */
          supervisorApprovals?: Record<string, { signedAt: string | null; signedByName: string }> | null;
        }>;
      }>;
      createdAt: string | null;
      supervisorId?: string | null;
      secondarySupervisorId?: string | null;
      primarySupervisorName?: string | null;
      /** Read-only when the current stage doesn't require both to sign. */
      secondarySupervisorName?: string | null;
    }>(`/api/supervisor/projects/${projectId}/detail`, { method: 'GET' });
  },

  /** `files` is optional — a supervisor may attach a file (e.g. an annotated
   *  copy of the student's submission) alongside the grade, for the record.
   *  Switches to multipart only when at least one file is given; otherwise
   *  behaves exactly as before (plain JSON body). Same pattern as
   *  submitSupervisorEvaluation above. */
  async submitMilestoneGrade(
    milestoneId: string,
    payload: {
      givenScore: number;
      comments?: string;
      projectId: string;
      /** Optional — keyed by GradingComponentSpec.key when the milestone has
       *  a configured rubric (server recomputes givenScore from this rather
       *  than trusting it — see projectController.ts's submitMilestoneGrade);
       *  omitted entirely for a milestone with no configured rubric, which
       *  falls back to trusting the plain givenScore number. */
      criteria?: Record<string, number>;
      /** Required by the server when a supervisor overwrites a score they
       *  already submitted (see UpdateGradeModal.tsx) — omit on first-time
       *  grading. */
      reason?: string;
      /** Required by the server when this is a research_proposal
       *  milestone's supervisor grade stage — the supervisor confirming
       *  they read the proposal thoroughly before grading it. Meaningless
       *  (ignored server-side) for every other milestone type/stage. See
       *  GradeMilestoneModal.tsx's confirm-read checkbox. */
      confirmedProposalRead?: boolean;
    },
    files?: File[]
  ) {
    if (files && files.length > 0) {
      const formData = new FormData();
      formData.append('givenScore', String(payload.givenScore));
      if (payload.comments !== undefined) formData.append('comments', payload.comments);
      formData.append('projectId', payload.projectId);
      if (payload.criteria) formData.append('criteria', JSON.stringify(payload.criteria));
      if (payload.reason) formData.append('reason', payload.reason);
      if (payload.confirmedProposalRead) formData.append('confirmedProposalRead', 'true');
      files.forEach((f) => formData.append('files', f));
      return request<{ success?: boolean; message?: string }>(`/api/projects/milestones/${milestoneId}/grade`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success?: boolean; message?: string }>(`/api/projects/milestones/${milestoneId}/grade`, { method: 'POST', body: payload });
  },

  /** POST /api/projects/milestones/:id/individual-grade — group projects
   *  only: layers one student's personal component on top of the shared
   *  group score submitMilestoneGrade just recorded, so members of the
   *  same group can end up with different final grades (see
   *  submitIndividualGrade/computeFinalGradeByStudent server-side). */
  async submitIndividualGrade(milestoneId: string, payload: { studentId: string; score: number; comments?: string }) {
    return request<{ success: boolean }>(`/api/projects/milestones/${milestoneId}/individual-grade`, { method: 'POST', body: payload });
  },

  // ─── Three-rubric final-grade workflow (defense milestones with a
  // template-configured finalGradeComponents — see workflowTemplates.ts) ────
  /** `files` is optional — the rubric alone drives the computed grade, an
   *  attached file (e.g. the completed paper form) is just for the record.
   *  Switches to multipart only when at least one file is given; otherwise
   *  behaves exactly as before (plain JSON body). */
  async submitSupervisorEvaluation(milestoneId: string, payload: { scores: Record<string, number>; comment?: string }, files?: File[]) {
    if (files && files.length > 0) {
      const formData = new FormData();
      formData.append('scores', JSON.stringify(payload.scores));
      if (payload.comment) formData.append('comment', payload.comment);
      files.forEach((f) => formData.append('files', f));
      return request<{ success: boolean; total: number }>(`/api/projects/milestones/${milestoneId}/supervisor-evaluation`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success: boolean; total: number }>(`/api/projects/milestones/${milestoneId}/supervisor-evaluation`, { method: 'POST', body: payload });
  },

  async submitExaminerEvaluation(milestoneId: string, payload: { kind: 'project' | 'defense'; scores: Record<string, number>; comment?: string }, files?: File[]) {
    if (files && files.length > 0) {
      const formData = new FormData();
      formData.append('kind', payload.kind);
      formData.append('scores', JSON.stringify(payload.scores));
      if (payload.comment) formData.append('comment', payload.comment);
      files.forEach((f) => formData.append('files', f));
      return request<{ success: boolean; total: number }>(`/api/projects/milestones/${milestoneId}/examiner-evaluation`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success: boolean; total: number }>(`/api/projects/milestones/${milestoneId}/examiner-evaluation`, { method: 'POST', body: payload });
  },

  /** POST /api/projects/milestones/:id/examiner-form — non-scored examiner
   *  online form (see workflowTemplates.ts's examinerFormFields), e.g. the
   *  Industrial Engineering & Management "Presentation 1" yes/no form, or
   *  any other text/number/date field a template defines. Keyed by
   *  FormFieldSpec.key; a 'yesno' field's answer optionally carries a
   *  comment (required server-side per that field's commentRequiredOn
   *  rule) — every other type's value is just a plain string. */
  async submitExaminerFormAnswers(milestoneId: string, answers: Record<string, { value: string; comment?: string }>) {
    return request<{ success: boolean; status: string; isFinalized: boolean }>(
      `/api/projects/milestones/${milestoneId}/examiner-form`,
      { method: 'POST', body: { answers } }
    );
  },

  // ─── Examiner opinion form (thesis — see server's examinerOpinion.ts) ─────
  async getExaminerOpinionForm(milestoneId: string) {
    return request<ExaminerOpinionView>(`/api/projects/milestones/${milestoneId}/examiner-opinion`);
  },
  /** Uploads the examiner's filled Word form; returns the online form's pre-fill. */
  async parseExaminerOpinionUpload(milestoneId: string, file: File) {
    const formData = new FormData();
    formData.append('files', file);
    return request<ExaminerOpinionParseResult>(`/api/projects/milestones/${milestoneId}/examiner-opinion/parse`, { method: 'POST', body: formData, raw: true });
  },
  async submitExaminerOpinion(milestoneId: string, formData: FormData) {
    return request<{ success: boolean; outcome: string | null }>(`/api/projects/milestones/${milestoneId}/examiner-opinion`, { method: 'POST', body: formData, raw: true });
  },
  async getExternalExaminerOpinionForm(token: string) {
    return request<ExaminerOpinionView>(`/api/examiner-access/${encodeURIComponent(token)}/opinion-form`);
  },
  async parseExternalExaminerOpinionUpload(token: string, file: File) {
    const formData = new FormData();
    formData.append('files', file);
    return request<ExaminerOpinionParseResult>(`/api/examiner-access/${encodeURIComponent(token)}/opinion-form/parse`, { method: 'POST', body: formData, raw: true });
  },
  async submitExternalExaminerOpinion(token: string, formData: FormData) {
    return request<{ success: boolean; outcome: string | null }>(`/api/examiner-access/${encodeURIComponent(token)}/opinion-form`, { method: 'POST', body: formData, raw: true });
  },
  /** Administrative coordinator: enter + approve the thesis's final grade. */
  async approveThesisFinalGrade(milestoneId: string, grades: Record<string, number>) {
    return request<{ success: boolean; finalGrade: number }>(`/api/projects/milestones/${milestoneId}/examiner-opinion/final-grade`, { method: 'POST', body: { grades } });
  },
  /** Administrative coordinator: return the thesis to the student for corrections. */
  async sendThesisBackForCorrections(milestoneId: string, note: string) {
    return request<{ success: boolean; reReviewers: number }>(`/api/projects/milestones/${milestoneId}/examiner-opinion/send-back`, { method: 'POST', body: { note } });
  },
  async getThesisOpinionQueue() {
    return request<{ items: ThesisOpinionQueueItem[] }>('/api/project-coordinator/thesis-opinions');
  },
  /** The student's own gender (for gendered wording on official forms). */
  async setMyGender(gender: 'male' | 'female') {
    return request<{ success: boolean }>('/api/users/me/gender', { method: 'POST', body: { gender } });
  },
  /** Staff: correct a student's personal details — only the changed fields;
   *  all are saved or none (profileFieldsController.ts's updateStudentDetailsByStaff). */
  async updateStudentPersonalDetails(studentId: string, changes: Record<string, string | null>) {
    return request<{ success: boolean; changed: string[] }>(`/api/project-coordinator/students/${encodeURIComponent(studentId)}/personal-details`, { method: 'PUT', body: changes });
  },

  /** Missing profile details (server/src/controllers/profileFieldsController.ts).
   *  The caller's own — uid comes from the token, never the request. */
  async getMyConfirmDetails() {
    return request<MyConfirmDetails>('/api/users/me/confirm-details');
  },
  async confirmMyDetails(names: { displayNameHe?: string; displayNameEn?: string }) {
    return request<{ success: boolean }>('/api/users/me/confirm-details', { method: 'POST', body: names });
  },
  async getMyProfileFields() {
    return request<MyProfileFieldsResponse>('/api/users/me/profile-fields');
  },
  async updateMyProfileFields(fields: Partial<ProfileFieldValues>) {
    return request<MyProfileFieldsResponse & { success: boolean }>('/api/users/me/profile-fields', { method: 'PUT', body: fields });
  },

  /** The user's own phone is saved only after the SMS code is confirmed:
   *  step 1 sends a 5-digit code to the number. */
  async requestMyPhoneCode(phoneNumber: string) {
    return request<{ success: boolean; phoneNumber: string }>('/api/users/me/phone/request-code', { method: 'POST', body: { phoneNumber } });
  },

  /** Step 2: the code is checked; the phone is saved only if it matches. */
  async verifyMyPhoneCode(phoneNumber: string, code: string) {
    return request<MyProfileFieldsResponse & { success: boolean }>('/api/users/me/phone/verify', { method: 'POST', body: { phoneNumber, code } });
  },
  /** system_admin: every user's missing fields, keyed by uid (users with none are omitted). */
  async getAllMissingProfileFieldsAdmin() {
    return request<{ missing: Record<string, ProfileField[]> }>('/api/admin/users/missing-fields');
  },
  async getUserProfileFieldsAdmin(userId: string) {
    return request<{ values: ProfileFieldValues & { studentId: string }; missing: ProfileField[]; isStudent: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/profile-fields`);
  },
  async updateUserProfileFieldsAdmin(userId: string, fields: Partial<ProfileFieldValues & { studentId: string }>) {
    return request<{ success: boolean; missing: ProfileField[] }>(`/api/admin/users/${encodeURIComponent(userId)}/profile-fields`, { method: 'PUT', body: fields });
  },

  /** Extra emails + notification email (server/src/controllers/userEmailsController.ts).
   *  Self: adding needs the code emailed to the new address. */
  /** Admin overview: students on the uploaded roster vs. how many signed up. */
  async getStudentRosterStats() {
    return request<{ uploaded: number; registered: number }>('/api/admin/student-roster/stats');
  },
  async getMyEmails() {
    return request<UserEmails>('/api/users/me/emails');
  },
  async requestMyEmailCode(email: string) {
    return request<{ success: boolean }>('/api/users/me/emails/request-code', { method: 'POST', body: { email } });
  },
  async verifyMyEmailCode(email: string, code: string) {
    return request<UserEmails>('/api/users/me/emails/verify', { method: 'POST', body: { email, code } });
  },
  async removeMyEmail(email: string) {
    return request<UserEmails>('/api/users/me/emails/remove', { method: 'POST', body: { email } });
  },
  async setMyNotificationEmail(email: string) {
    return request<UserEmails>('/api/users/me/notification-email', { method: 'PUT', body: { email } });
  },
  /** system_admin: adds directly, no code. */
  async getUserEmailsAdmin(userId: string) {
    return request<UserEmails>(`/api/admin/users/${encodeURIComponent(userId)}/emails`);
  },
  async addUserEmailAdmin(userId: string, email: string) {
    return request<UserEmails>(`/api/admin/users/${encodeURIComponent(userId)}/emails`, { method: 'POST', body: { email } });
  },
  async removeUserEmailAdmin(userId: string, email: string) {
    return request<UserEmails>(`/api/admin/users/${encodeURIComponent(userId)}/emails/remove`, { method: 'POST', body: { email } });
  },
  async setUserNotificationEmailAdmin(userId: string, email: string) {
    return request<UserEmails>(`/api/admin/users/${encodeURIComponent(userId)}/notification-email`, { method: 'PUT', body: { email } });
  },

  /** Per-student evaluation form (finalGradeComponents.perStudent) — the
   *  whole paper form as the viewer may see it: header filled by the
   *  server, scores per student, signatures with their verification state.
   *  See server's evaluationFormController.ts. */
  async getEvaluationForm(milestoneId: string) {
    return request<EvaluationFormView>(`/api/projects/milestones/${milestoneId}/evaluation-form`);
  },

  /** The supervisor submits their rubric; an assigned examiner submits both
   *  examiner rubrics. Every enrolled student must be scored. Signed
   *  digitally server-side. */
  async submitEvaluationForm(milestoneId: string, payload: { scoresByStudent: Record<string, Record<string, number>>; comment?: string }) {
    return request<{ success: boolean }>(`/api/projects/milestones/${milestoneId}/evaluation-form`, { method: 'POST', body: payload });
  },

  /** Per-student variant of decideFinalGrade below — 'override' carries one
   *  grade per student. */
  async decidePerStudentFinalGrade(milestoneId: string, payload: { decision: 'approve' } | { decision: 'override'; grades: Record<string, number>; reason: string }) {
    return request<{ success: boolean }>(`/api/supervisor/milestones/${milestoneId}/final-grade-decision`, { method: 'POST', body: payload });
  },

  /** decision: 'approve' finalizes autoCalculatedFinalGrade directly; 'override'
   *  requires grade+reason and routes to the coordinator's grade-override
   *  queue instead (see decideGradeOverride below). `files` is optional —
   *  same "attach for the record, never required" treatment as the evaluations
   *  above. */
  async decideFinalGrade(milestoneId: string, payload: { decision: 'approve' } | { decision: 'override'; grade: number; reason: string }, files?: File[]) {
    if (files && files.length > 0) {
      const formData = new FormData();
      formData.append('decision', payload.decision);
      if (payload.decision === 'override') {
        formData.append('grade', String(payload.grade));
        formData.append('reason', payload.reason);
      }
      files.forEach((f) => formData.append('files', f));
      return request<{ success: boolean; finalGrade?: number; status?: string }>(`/api/supervisor/milestones/${milestoneId}/final-grade-decision`, { method: 'POST', body: formData, raw: true });
    }
    return request<{ success: boolean; finalGrade?: number; status?: string }>(`/api/supervisor/milestones/${milestoneId}/final-grade-decision`, { method: 'POST', body: payload });
  },

  /** decision: 'approve_override' applies the supervisor's proposed grade;
   *  'keep_auto' reverts to the automatically-computed one. Either way the
   *  grade is finalized (gradeApproved: true). */
  /** Sign a finished form as the staff role that's next (see formSignoffs.ts). */
  async signForm(milestoneId: string) {
    return request<{ success: boolean; nextRole: string | null }>(`/api/projects/milestones/${milestoneId}/form-signature`, { method: 'POST' });
  },

  async decideGradeOverride(milestoneId: string, decision: 'approve_override' | 'keep_auto') {
    return request<{ success: boolean; finalGrade: number }>(`/api/grad-school-head/milestones/${milestoneId}/grade-override-decision`, { method: 'POST', body: { decision } });
  },

  /** Either a file (FormData, field name 'files') or a JSON formData object —
   *  never both. Only meaningful on a research_proposal/progress_report
   *  milestone whose template set staffRecordMode: 'upload_or_form'. */
  async submitStaffRecordFile(milestoneId: string, formData: FormData) {
    return request<{ success: boolean }>(`/api/supervisor/milestones/${milestoneId}/staff-record`, { method: 'POST', body: formData, raw: true });
  },
  async submitStaffRecordForm(milestoneId: string, formData: Record<string, unknown>) {
    return request<{ success: boolean }>(`/api/supervisor/milestones/${milestoneId}/staff-record`, { method: 'POST', body: { formData } });
  },

  async getSupervisorExaminerRecommendations() {
    return request<{ recommendations: Array<Record<string, unknown> & { id: string }> }>('/api/supervisor/examiner-recommendations', {
      method: 'GET',
    });
  },

  /** POST /api/supervisor/projects — creation-only fields (maxStudents,
   *  prerequisites) on top of the same title/description/degree/type/skills
   *  set shared with updateSupervisorProject above. Note the server field is
   *  `NumberOfStudents`, not `maxStudents` (matches createSupervisorProject
   *  in supervisorController.ts exactly). */
  async createSupervisorProject(payload: {
    titleHe: string;
    titleEn: string;
    descriptionHe: string;
    descriptionEn: string;
    degreeTypes: ('bachelors' | 'masters')[];
    projectTypes: ('project' | 'thesis')[];
    requiredSkills: string[];
    /** minGrade is optional per subject — omitted means "must have taken the
     *  course," no grade threshold. See PrerequisitesEditor. */
    prerequisites: Array<{ subject: string; minGrade?: number }>;
    /** Optional whole-transcript minimum preliminary average (0-100) — see
     *  PrerequisitesEditor. */
    minAverageGrade?: number;
    /** Optional minimum accumulated credit-points requirement — see
     *  PrerequisitesEditor. */
    minCreditPoints?: number;
    NumberOfStudents: number;
    facultyId: string;
    /** Optional single major within facultyId, validated server-side against
     *  the calling supervisor's own assignedMajors restriction (if any) — see
     *  supervisorController.ts's createSupervisorProject. Omitted = open to
     *  every major in the faculty. */
    major?: string;
  }) {
    return request<{ success: boolean; projectId: string; message?: string }>('/api/supervisor/projects', {
      method: 'POST',
      body: payload,
    });
  },

  async createExaminerRecommendation(payload: {
    projectId: string;
    projectTitleHe?: string;
    projectTitleEn?: string;
    recommendedExaminers: Array<{
      type: 'internal' | 'external';
      internalUserId?: string;
      name: string;
      email?: string;
      institution?: string;
      expertise?: string;
      priority: number;
    }>;
  }) {
    return request<{ success: boolean; id: string }>('/api/supervisor/examiner-recommendations', { method: 'POST', body: payload });
  },

  // ─── 9. FACULTY ADMIN ───────────────────────────────────────────────────────
  async getFacultyAdminDashboard() {
    return request<{
      facultyId: string;
      unreadCount: number;
      users: Array<Record<string, unknown> & { id: string }>;
      projects: Array<Record<string, unknown> & { id: string }>;
      supervisors: Array<Record<string, unknown> & { id: string }>;
      availableStudents: Array<Record<string, unknown> & { id: string }>;
    }>('/api/admin/dashboard', { method: 'GET' });
  },

  /** Simpler than system_admin's role-update — only role + facultyId, no
   *  additional-roles array (matches updateUserPermissions exactly). */
  async updateUserPermissionsFacultyAdmin(userId: string, payload: { role: string; facultyId: string }) {
    return request<{ success: boolean }>(`/api/admin/users/${userId}`, { method: 'PATCH', body: payload });
  },

  async toggleUserActiveFacultyAdmin(userId: string, isActive: boolean) {
    return request<{ success: boolean; message: string }>(`/api/admin/users/${userId}/toggle-active`, {
      method: 'POST',
      body: { isActive },
    });
  },

  async enrollStudentToProject(projectId: string, studentId: string) {
    return request<{ success: boolean }>(`/api/admin/projects/${projectId}/enroll`, { method: 'POST', body: { studentId } });
  },

  // ─── 9b. FACULTY PROJECT TEMPLATES — a project/thesis-proposal catalog
  // supervisors submit to faculty admins for approval (distinct from the
  // workflow/milestone templates in section 9c below). See
  // server/src/controllers/facultyTemplateController.ts. ─────────────────────
  async getFacultyTemplateDashboard(facultyId: string) {
    return request<{
      facultyId: string;
      templates: Array<Record<string, unknown> & { id: string; status: string }>;
      proposals: Array<Record<string, unknown> & { id: string; status: string }>;
      counts: { total: number; approved: number; pending: number; rejected: number };
    }>('/api/faculty-templates/dashboard', { method: 'GET', params: { facultyId } });
  },

  async createFacultyTemplate(payload: {
    titleHe: string;
    titleEn: string;
    descriptionHe?: string;
    descriptionEn?: string;
    skills?: string;
    degree: 'bachelors' | 'masters';
    type: 'project' | 'thesis';
    supervisorId?: string;
  }) {
    return request<{ success: boolean; id: string; status: string; message: string }>('/api/faculty-templates', {
      method: 'POST',
      body: payload,
    });
  },

  /** Only a subset of fields need to be sent — updateFacultyTemplate applies
   *  whatever keys are present and leaves the rest untouched. */
  async updateFacultyTemplate(
    templateId: string,
    payload: Partial<{
      titleHe: string;
      titleEn: string;
      descriptionHe: string;
      descriptionEn: string;
      skills: string;
      degree: 'bachelors' | 'masters';
      type: 'project' | 'thesis';
    }>
  ) {
    return request<{ success: boolean; message: string }>(`/api/faculty-templates/${templateId}`, { method: 'PUT', body: payload });
  },

  async deleteFacultyTemplate(templateId: string) {
    return request<{ success: boolean; message: string }>(`/api/faculty-templates/${templateId}`, { method: 'DELETE' });
  },

  async approveTemplateProposal(templateId: string, note?: string) {
    return request<{ success: boolean; message: string }>(`/api/faculty-templates/proposals/${templateId}/approve`, {
      method: 'POST',
      body: { note },
    });
  },

  async rejectTemplateProposal(templateId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/faculty-templates/proposals/${templateId}/reject`, {
      method: 'POST',
      body: { reason },
    });
  },

  // ─── 9c. WORKFLOW TEMPLATES — faculty-configurable milestone lists per
  // process type (msc_thesis / msc_project / bsc_project). Proposals need
  // approval: grad_school_head/system_admin for master's processes,
  // faculty_admin/coordinator/system_admin for bachelor's — see
  // server/src/controllers/workflowTemplateController.ts's canApprove(). ─────
  async getWorkflowTemplates(facultyId?: string, major?: string | null) {
    return request<{
      facultyId: string | null;
      major: string | null;
      templates: Array<{
        id: string;
        facultyId: string;
        processType: 'msc_thesis' | 'msc_project' | 'bsc_project';
        major: string | null;
        version: number;
        status: 'pending_approval' | 'approved' | 'rejected' | 'superseded';
        milestones: Array<{
          type: string; nameHe: string; nameEn: string; order: number; dueDaysFromStart: number; requiresExaminers: boolean;
          gradingComponents?: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>;
          routing?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
        }>;
        createdBy: string;
        createdByMajor?: string | null;
        createdAt: string;
        proposedNote: string | null;
        applyMode: 'now' | 'from_now_on';
        defaultRouting?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
        examinerSignoffRole?: string;
        finalGradeSignoffRole?: string;
        finalReportSignatureRoles?: string[];
        approvedBy?: string;
        approvedAt?: string;
        retroactiveAppliedAt?: string;
        retroactiveAffectedCount?: number;
        rejectedBy?: string;
        rejectedAt?: string;
        rejectionReason?: string;
      }>;
      /** Programs of the faculty that have a template in force or pending. */
      available?: Array<{ processType: string; major: string | null; status: string }>;
    }>('/api/workflow-templates', { method: 'GET', params: { facultyId, major: major === null ? 'all' : major } });
  },

  /** Real semester end dates from HIT's calendar, for the editor. */
  async getSemesterEnds() {
    return request<SemesterEndOptions>('/api/workflow-templates/semester-ends', { method: 'GET' });
  },

  async createWorkflowTemplateProposal(payload: {
    processType: 'msc_thesis' | 'msc_project' | 'bsc_project';
    milestones: Array<{
      type: string; nameHe: string; nameEn: string; order: number; dueDaysFromStart: number; requiresExaminers: boolean;
      dateMode?: 'offset' | 'fixed' | 'semester_end'; fixedDate?: string; semesterEnd?: SemesterEndSpec;
      gradingComponents?: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>;
      routing?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
      /** research_proposal/progress_report only — see workflowTemplates.ts's staffRecordMode. */
      staffRecordMode?: 'none' | 'upload_or_form';
      staffFormFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno'; required: boolean; commentRequiredOn?: 'yes' | 'no'; tableColumns?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'number' | 'date' }> }>;
      /** 'defense' only — see workflowTemplates.ts's finalGradeComponents. */
      finalGradeComponents?: {
        supervisorEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
        examinerProjectEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
        examinerDefenseEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
      };
    }>;
    note?: string;
    /** system_admin only — proposes on behalf of another faculty. Ignored
     *  (and derived server-side from her own assigned subject) for
     *  administrative coordinator. */
    facultyId?: string;
    /** A major slug, or `null`/omitted for "all majors in this faculty." */
    major?: string | null;
    applyMode: 'now' | 'from_now_on';
    defaultRouting?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
    /** Who must sign off on examiner invitations before they go out — a
     *  ChainRole, or 'none' to skip the second tier. Valid for any process
     *  type. Omitted uses the server's legacy default. */
    examinerSignoffRole?: string;
    /** Who signs off on a defense milestone's already-computed final grade —
     *  a ChainRole (no 'none' option, this step is always required). Omitted
     *  uses the server's legacy default (grad_school_head). */
    finalGradeSignoffRole?: string;
    finalReportSignatureRoles?: string[];
    /** What a student with no active project sees first for this subject —
     *  omitted uses the server's default ('browse_projects', today's only
     *  behavior). See workflowTemplates.ts's resolveFirstStepMode. */
    firstStepMode?: 'browse_projects' | 'choose_supervisor';
    /** Only meaningful when firstStepMode === 'choose_supervisor'. Omitted
     *  uses the server's default (true — requires approval). */
    supervisorSelectionRequiresApproval?: boolean;
  }) {
    return request<{ success: boolean; id: string; status: string }>('/api/workflow-templates', {
      method: 'POST',
      body: { ...payload, major: payload.major === null ? 'all' : payload.major },
    });
  },

  /** Edits a still-pending proposal IN PLACE (same doc, same version, stays
   *  'pending_approval') — unlike createWorkflowTemplateProposal, which
   *  always creates a new version. Only valid while the target template's
   *  status is still 'pending_approval'; the server rejects it otherwise. */
  async updateWorkflowTemplateProposal(id: string, payload: {
    milestones: Array<{
      type: string; nameHe: string; nameEn: string; order: number; dueDaysFromStart: number; requiresExaminers: boolean;
      dateMode?: 'offset' | 'fixed' | 'semester_end'; fixedDate?: string; semesterEnd?: SemesterEndSpec;
      gradingComponents?: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>;
      routing?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
      staffRecordMode?: 'none' | 'upload_or_form';
      staffFormFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno'; required: boolean; commentRequiredOn?: 'yes' | 'no'; tableColumns?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'number' | 'date' }> }>;
      finalGradeComponents?: {
        supervisorEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
        examinerProjectEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
        examinerDefenseEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean }>; weight: number };
      };
    }>;
    note?: string;
    applyMode: 'now' | 'from_now_on';
    defaultRouting?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify'; rejectTo: string; onlyIfRequiresExaminers?: boolean }>;
    examinerSignoffRole?: string;
    finalGradeSignoffRole?: string;
    finalReportSignatureRoles?: string[];
    firstStepMode?: 'browse_projects' | 'choose_supervisor';
    supervisorSelectionRequiresApproval?: boolean;
  }) {
    return request<{ success: boolean; message: string }>(`/api/workflow-templates/${id}`, {
      method: 'PUT',
      body: payload,
    });
  },

  async approveWorkflowTemplate(id: string) {
    return request<{ success: boolean; message: string; retroactiveAffectedCount?: number }>(`/api/workflow-templates/${id}/approve`, { method: 'POST' });
  },

  async rejectWorkflowTemplate(id: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/workflow-templates/${id}/reject`, { method: 'POST', body: { reason } });
  },

  async deleteWorkflowTemplate(id: string) {
    return request<{ success: boolean; message: string }>(`/api/workflow-templates/${id}`, { method: 'DELETE' });
  },

  /** Pulls in ANOTHER faculty's currently-approved template (resolved by
   *  facultyId+processType+major, not a doc id — the caller may have no
   *  view access to that faculty at all) as a fresh pending_approval
   *  proposal for the caller's own target subject. See
   *  server/src/controllers/workflowTemplateController.ts's
   *  duplicateWorkflowTemplateController — for coordinator/faculty_admin/
   *  program_head, targetFacultyId/targetMajor are ignored server-side and
   *  forced to their own faculty regardless of what's passed here; only
   *  grad_school_head/system_admin (and administrative_secretary, within
   *  her own scope) can actually choose the target. `sourceMajor`/
   *  `targetMajor` null means "all majors in that faculty". */
  async duplicateWorkflowTemplate(params: {
    sourceFacultyId: string;
    sourceMajor: string | null;
    processType: 'msc_thesis' | 'msc_project' | 'bsc_project';
    targetFacultyId?: string;
    targetMajor?: string | null;
  }) {
    return request<{ success: boolean; id: string; status: string; facultyId: string; major: string | null }>(
      '/api/workflow-templates/duplicate',
      { method: 'POST', body: params }
    );
  },

  /** Read-only — how many in-progress projects/theses a "now" (retroactive)
   *  template choice would touch, shown before the proposer/approver
   *  confirms. See workflowTemplateRetroactiveApply.ts. */
  async getWorkflowTemplateRetroactivePreview(params: { facultyId?: string; major?: string | null; processType: 'msc_thesis' | 'msc_project' | 'bsc_project' }) {
    return request<{ count: number; projects: Array<{ id: string; studentNames: string[] }> }>('/api/workflow-templates/retroactive-preview', {
      method: 'GET',
      params: { facultyId: params.facultyId, major: params.major === null ? 'all' : params.major, processType: params.processType },
    });
  },

  /** GET /api/workflow-templates/:id/review — read-only review before
   *  approving: diff, warnings, walkthrough, per-project impact. See the
   *  server's workflowTemplateReview.ts. */
  async getWorkflowTemplateReview(id: string) {
    return request<WorkflowTemplateReview>(`/api/workflow-templates/${id}/review`, { method: 'GET' });
  },

  // ─── 10. PROGRAM HEAD (read-only dashboard — no mutation endpoints exist) ──
  async getProgramHeadDashboard(uid: string) {
    return request<{
      headName: string;
      facultyId: string;
      students: Array<{
        uid: string;
        projectId: string;
        studentName: string;
        trackType: 'thesis' | 'masters_project';
        supervisorName: string;
        currentMilestone: string;
        primaryStatus: string;
        subStatus: string;
        daysInStage: number;
        deadline: string | null;
        isOverdue: boolean;
        isActivelyPaused: boolean;
        facultyId: string;
      }>;
      pendingApprovals: Array<{ id: string; type: string; studentName: string; description: string; submittedAt: string }>;
      supervisorLoads: Array<{ supervisorName: string; supervisorEmail: string; activeStudents: number }>;
      stats: { totalStudents: number; activeStudents: number; overdueCount: number; pendingCount: number };
    }>(`/api/program-head/${uid}/dashboard`, { method: 'GET' });
  },

  // ─── 11. Administrative Coordinator (project-coordinator dashboard) ──────────
  async getProjectCoordinatorDashboard(uid: string) {
    return request<{
      coordinatorName: string;
      facultyId: string | null;
      /** The administrative coordinator's own assigned degree(s) — {facultyId, major?} tuples
       *  from her coordinatorScopes. Empty for system_admin (unfiltered view). */
      scopes?: Array<{ facultyId: string; major?: string }>;
      /** True when an administrative coordinator has no coordinatorScopes
       *  assigned yet — groups will be empty; surface this distinctly from
       *  "no groups in your degree" so it's clear an admin needs to assign
       *  her a scope, not that her degree genuinely has nothing in it. */
      noScopeAssigned?: boolean;
      groups: Array<{
        id: string;
        projectTitle: string;
        supervisorId: string | null;
        supervisorName: string;
        facultyId: string;
        major: string | null;
        trackType: 'bachelor_project' | 'masters_project';
        members: Array<{
          uid: string;
          name: string;
          milestones: Array<{ type: string; status: string; finalGrade: number | null; gradeApproved: boolean; fileUrls: string[]; submissionNote: string; examinerIds: string[]; examinerNames: string[] }>;
        }>;
        currentMilestone: string;
        currentMilestoneId: string | null;
        existingExaminerIds: string[];
        primaryStatus: string;
        defenseDate: string | null;
        defenseRoom: string | null;
        submissionsCount: number;
        overdueCount: number;
        isOverdue: boolean;
        isStuck?: boolean;
        daysInStage?: number;
      }>;
      stats: { totalGroups: number; activeGroups: number; scheduledDefenses: number; overdueGroups: number; stuckGroups?: number };
    }>(`/api/project-coordinator/${uid}/dashboard`, { method: 'GET' });
  },

  /** Full roster of every student in the administrative coordinator's
   *  assigned degree(s) — unlike getProjectCoordinatorDashboard above, this
   *  includes students who haven't enrolled in a project yet (null project/
   *  supervisor/milestone, a "searching for a project" day count instead).
   *  See server/src/controllers/projectCoordinatorController.ts's
   *  getStudentsReport. */
  async getStudentsReport() {
    return request<{
      noScopeAssigned?: boolean;
      students: Array<{
        id: string;
        name: string;
        facultyId: string | null;
        major: string | null;
        degreeType: 'bachelors' | 'masters' | null;
        studentIdNumber?: string;
        gender?: 'male' | 'female' | null;
        email?: string;
        phoneNumber?: string | null;
        /** null = not decided yet. */
        track?: 'project' | 'thesis' | null;
        status: 'not_in_project' | 'applied' | 'in_project' | 'awaiting_defense' | 'finished';
        /** Only populated when status === 'applied'. */
        appliedProjects: Array<{ titleHe: string; titleEn: string; projectType: 'project' | 'thesis' }>;
        /** Project vs thesis the student is doing — null when not enrolled. */
        projectType: 'project' | 'thesis' | null;
        projectTitleHe: string | null;
        projectTitleEn: string | null;
        supervisorName: string | null;
        milestoneNameHe: string | null;
        milestoneNameEn: string | null;
        /** Days until the current milestone's due date (in_project/awaiting_defense),
         *  days since signup while still searching (not_in_project/applied), or
         *  null (finished — nothing left to submit). */
        days: number | null;
        /** Median of whatever milestone finalGrades exist so far in the
         *  student's CURRENT project — null when not enrolled or nothing's
         *  been graded yet (shown as '-'), never a final/official grade. */
        medianGrade: number | null;
        /** Written by server/src/controllers/userController.ts's
         *  logLogin/logout handlers — ISO strings, null if never recorded. */
        lastLoginAt: string | null;
        lastLoginPlatform: 'web' | 'mobile' | null;
        lastLogoutAt: string | null;
        lastLogoutPlatform: 'web' | 'mobile' | null;
      }>;
    }>('/api/project-coordinator/students-report', { method: 'GET' });
  },

  /** Mark a student as withdrew / stopped studies: login off, project frozen. */
  async setStudentWithdrawal(studentId: string, kind: 'withdrew' | 'stopped_studies', reason?: string) {
    return request<{ success: boolean; projectFrozen: boolean }>(`/api/project-coordinator/students/${encodeURIComponent(studentId)}/withdrawal`, { method: 'POST', body: { kind, reason } });
  },

  /** Undo it: login back on, project unfrozen, open due dates moved forward. */
  async clearStudentWithdrawal(studentId: string) {
    return request<{ success: boolean; frozenDays: number; signInRestored: boolean }>(`/api/project-coordinator/students/${encodeURIComponent(studentId)}/withdrawal`, { method: 'DELETE' });
  },

  /** The landing-page student table of the graduate school head and the
   *  administrative coordinator (server studentTableController.ts). `role` =
   *  the role the viewer is acting in; it decides the scope. */
  async getStudentTable(role: 'grad_school_head' | 'administrative_secretary') {
    return request<{ students: StudentTableRow[] }>(`/api/project-coordinator/student-table?role=${role}`, { method: 'GET' });
  },

  /** Supervisors in scope with their current and past students. */
  async getSupervisorsOverview() {
    return request<{
      supervisors: Array<{
        id: string; name: string; email: string; facultyId: string | null; isActive: boolean;
        currentCount: number; pastCount: number;
        students: Array<{
          id: string; name: string; projectId: string; projectTitleHe: string; projectTitleEn: string;
          kind: 'thesis' | 'project'; supervisorRole: 'primary' | 'secondary'; current: boolean;
          left: 'withdrew' | 'stopped_studies' | null;
        }>;
      }>;
    }>('/api/project-coordinator/supervisors-overview', { method: 'GET' });
  },

  /** The student's event log, newest first (studentTimelineController.ts). */
  async getStudentTimeline(studentId: string) {
    return request<{
      events: Array<{
        id: string; source: 'record' | 'audit'; type: string;
        labelHe: string; labelEn: string; at: string | null;
        actorName: string | null; actorRole: string | null; projectId: string | null;
        milestoneNameHe: string | null; milestoneNameEn: string | null;
        reason: string | null; change: string | null;
      }>;
    }>(`/api/project-coordinator/students/${encodeURIComponent(studentId)}/timeline`, { method: 'GET' });
  },

  /** Single-student drill-down for a Students Report row — the student's
   *  profile, active project (if any), current milestone, and the full list
   *  of already-submitted milestones with their grades. See
   *  projectCoordinatorController.ts's getStudentDetail. */
  async getStudentDetail(studentId: string) {
    return request<{
      /** Final report link state — drives the staff "revoke link" action. */
      finalReport?: { hasLink: boolean; canRevoke: boolean };
      /** The viewer sees and edits personal details in the Students Report,
       *  so the student page leaves them out. */
      personalDetailsInList?: boolean;
      /** Average of the project's milestones graded so far. */
      averageGrade?: number | null;
      gradedCount?: number;
      student: {
        id: string;
        name: string;
        displayNameHe: string;
        displayNameEn: string;
        studentIdNumber: string;
        facultyId: string | null;
        major: string | null;
        degreeType: 'bachelors' | 'masters' | null;
        specialization: string | null;
        /** fall / spring / summer — the semester the studies started. */
        startSemester?: string | null;
        /** Nothing recorded — the default (fall) is shown. */
        startSemesterIsDefault?: boolean;
        /** Academic year the studies started, e.g. "2025-2026". */
        studiesStartYear?: string | null;
        specializationOptions: string[];
        gender?: 'male' | 'female' | null;
        completedCourses: { subject: string; grade?: number }[];
        prerequisiteSubjects: string[];
        email: string;
        phoneNumber: string | null;
        yearOfStudy: number | null;
        /** yearOfStudy was counted from the start date (not stored). */
        yearOfStudyDerived?: boolean;
        trackPolicy: 'coordinator_gated' | 'signup_choice' | 'project_only';
        track: 'thesis' | 'project' | null;
        trackLocked: boolean;
        thesisEligibility: {
          eligible: boolean;
          reason?: string | null;
          decidedAt?: string | null;
          /** 'manual' = a coordinator/program_head/administrative
           *  coordinator directly flipped it; 'average' = derived from the
           *  grade average below against THESIS_ELIGIBILITY_THRESHOLD. */
          method?: 'manual' | 'average';
          /** Only meaningful when method === 'average'. */
          average?: number | null;
          threshold?: number | null;
          computedScore?: number | null;
        } | null;
      };
      project: { id: string; titleHe: string; titleEn: string; supervisorName: string | null; supervisorNames?: string[]; semester?: string | null; academicYear: string | null; projectStartDate?: string | null; kind?: 'thesis' | 'project'; prerequisites?: { subject: string; minGrade?: number }[] } | null;
      /** Withdrew / stopped studies (studentWithdrawalController.ts). */
      withdrawal?: { kind: 'withdrew' | 'stopped_studies'; reason: string | null; at: string | null; byName: string | null; projectFrozen: boolean } | null;
      canSetWithdrawal?: boolean;
      /** Why the student counts as stuck / overdue (server studentProgress.ts). */
      stageProgress?: {
        isStuck: boolean; isOverdue: boolean; daysInStage: number; stuckAfterDays: number;
        since: string | null; sinceFrom: 'previous_milestone' | 'project_start' | 'stage';
      } | null;
      currentMilestone: { id: string; type: string; nameHe: string; nameEn: string; status: string; dueDate: string | null } | null;
      milestones: Array<{
        id: string;
        type: string;
        nameHe: string;
        nameEn: string;
        status: string;
        dueDate: string | null;
        submittedAt: string | null;
        finalGrade: number | null;
        gradeApproved: boolean;
      }>;
      /** Every milestone on the track (pending ones included), shaped for
       *  components/MilestoneTimeline's MilestoneData prop. */
      milestoneRoadmap: Array<{
        id: string;
        type: string;
        order?: number;
        status: string;
        dueDate: string | null;
        submittedAt: string | null;
        fileUrls: string[];
        submissionNote: string;
        finalGrade: number | null;
        supervisorScore: number | null;
        defenseDate: string | null;
        defenseRoom: string | null;
        defenseBuilding: string | null;
        defenseTime: string | null;
        onlineDefenseLink: string | null;
        defenseMode?: DefenseMode | null;
        zoomMeeting?: DefenseZoomMeeting | null;
        examinerNames: string[];
        examinerIds: string[];
        importedAsDone?: boolean;
        importedApprovalOnly?: boolean;
        /** Marking it completed by hand; null = not for this viewer. */
        manualCompletion?: { canComplete: boolean; canUndo: boolean; takesGrade: boolean } | null;
      }>;
    }>(`/api/project-coordinator/students/${studentId}/detail`, { method: 'GET' });
  },

  /** Grants/denies a coordinator_gated student (e.g. M.Sc Computer Science)
   *  the ability to choose their own thesis/project track — see
   *  server/src/services/studentTrack.ts's setThesisEligibility. */
  async setStudentThesisEligibility(studentId: string, eligible: boolean, reason?: string) {
    return request<{ success: boolean }>(`/api/project-coordinator/students/${studentId}/thesis-eligibility`, {
      method: 'POST',
      body: { eligible, reason },
    });
  },

  /** Sets thesis eligibility FROM a grade average (currently entered
   *  manually; see config/studentTrack.ts's doc comment for the planned
   *  future Michlol auto-import) instead of a direct manual boolean — see
   *  server/src/services/studentTrack.ts's setThesisEligibilityFromAverage.
   *  A subsequent setStudentThesisEligibility call can still override the
   *  result. */
  /** The students on one milestone with their contact details — phones are
   *  server-only (server/src/services/privateContact.ts), so the student
   *  forms get teammates' details here instead of reading users/{uid}. */
  async getMilestoneStudentContacts(milestoneId: string) {
    return request<{ students: Array<{
      uid: string; displayName: string; studentId: string | null; phoneNumber: string | null;
      email: string | null; accumulatedCredits: number | null;
    }> }>(`/api/milestones/${encodeURIComponent(milestoneId)}/student-contacts`, { method: 'GET' });
  },

  /** Revokes the student's final report link(s) and sends a fresh one —
   *  server/src/controllers/finalReportController.ts. */
  async revokeStudentFinalReportLinks(studentId: string) {
    return request<{ success: boolean; revoked: number; reissued: number }>(
      `/api/project-coordinator/students/${studentId}/final-report/revoke`,
      { method: 'POST', body: {} },
    );
  },

  /** Coordinator/administrative coordinator/system_admin — replaces the
   *  student's completed courses (checked against project prerequisites).
   *  See studentTrackController.ts's setStudentCompletedCourses. */
  async setStudentCompletedCourses(studentId: string, completedCourses: { subject: string; grade: number }[]) {
    return request<{ success: boolean; completedCourses: { subject: string; grade: number }[] }>(
      `/api/project-coordinator/students/${studentId}/completed-courses`,
      { method: 'PUT', body: { completedCourses } }
    );
  },

  async setStudentThesisAverage(studentId: string, average: number) {
    return request<{ success: boolean }>(`/api/project-coordinator/students/${studentId}/thesis-average`, {
      method: 'POST',
      body: { average },
    });
  },

  /** Every defense milestone with a pending grade override (see
   *  supervisorController.ts's decideFinalGrade) in the coordinator's
   *  assigned degree(s) — see projectCoordinatorController.ts's
   *  getPendingGradeOverrides. */
  async getPendingGradeOverrides() {
    return request<{
      overrides: Array<{
        milestoneId: string;
        projectId: string | null;
        projectTitleHe: string;
        projectTitleEn: string;
        studentNames: string[];
        kind: 'auto_confirmed' | 'override';
        autoCalculatedFinalGrade: number | null;
        proposedGrade: number | null;
        reason: string;
        proposedAt: string | null;
        supervisorEvaluationTotal: number | null;
        examinerProjectAvg: number | null;
        examinerDefenseAvg: number | null;
        supervisorEvaluationFileUrls: string[];
        examinerProjectFileUrls: string[];
        examinerDefenseFileUrls: string[];
        gradeOverrideFileUrls: string[];
        /** Per-student evaluation form — one computed/proposed grade per student. */
        perStudent?: boolean;
        milestoneNameHe?: string;
        milestoneNameEn?: string;
        students?: Array<{ id: string; name: string; autoCalculatedFinalGrade: number | null; proposedGrade: number | null }>;
      }>;
    }>('/api/project-coordinator/grade-overrides', { method: 'GET' });
  },

  /** The six statistics an administrative coordinator asked for (milestone
   *  distribution/completion, final grades, applications-by-faculty,
   *  on-time completion, year-of-study distribution) — omit `facultyId` for
   *  the aggregate view across every faculty in scope, or pass one to narrow
   *  to it. See projectCoordinatorController.ts's getCoordinatorStatistics.
   *  The matching /export endpoint (a multi-sheet .xlsx) is downloaded via
   *  downloadAuthenticatedFile directly, not through this method. */
  async getCoordinatorStatistics(facultyId?: string) {
    return request<{
      noScopeAssigned?: boolean;
      allowedFacultyIds: string[];
      milestoneDistribution: Array<{
        type: string; nameHe: string; nameEn: string; count: number; percent: number;
        students: Array<{
          studentId: string; studentName: string; facultyId: string;
          projectTitleHe: string; projectTitleEn: string;
          status: 'overdue' | 'stuck' | 'on_track'; daysInStage: number;
        }>;
      }>;
      milestoneCompletion: Array<{ type: string; nameHe: string; nameEn: string; totalReached: number; completed: number; percent: number }>;
      finalGrades: {
        byMilestoneType: Array<{
          type: string; nameHe: string; nameEn: string; gradedCount: number;
          averageFinalGrade: number | null;
          averageSupervisorEvaluation: number | null;
          averageExaminerProjectEvaluation: number | null;
          averageExaminerDefenseEvaluation: number | null;
        }>;
        byStudent: Array<{
          studentId: string; studentName: string; facultyId: string;
          projectId: string; projectTitleHe: string; projectTitleEn: string;
          finalGrade: number | null; unconfigured: boolean;
        }>;
        averageProjectFinalGrade: number | null;
      };
      applicationsByFaculty: Array<{ facultyId: string; count: number; percent: number }>;
      onTimeCompletion: Array<{ facultyId: string; onTime: number; late: number; total: number; percentOnTime: number }>;
      yearOfStudyDistribution: Array<{ yearOfStudy: number | 'unknown'; count: number; averageProgressPercent: number }>;
      supervisorPaymentRates: SupervisorPaymentRates;
      supervisorCreditPoints: Array<{
        facultyId: string; supervisorId: string; supervisorName: string;
        counts: PaymentCategoryCounts; totalProjects: number;
        points: Record<PaymentCategory, number | null>;
        totalPoints: number; incompleteRates: boolean;
      }>;
    }>('/api/project-coordinator/statistics', { method: 'GET', params: { facultyId } });
  },

  /** Saves the per-faculty×category credit-point rate an administrative
   *  coordinator uses to turn a supervisor's project counts into a payment
   *  total (see getCoordinatorStatistics's supervisorCreditPoints above) —
   *  only the faculties included in `rates` are touched, everything else in
   *  the stored table is left as-is. Returns the full merged table so the
   *  caller can refresh its local state without a second round-trip. */
  async updateSupervisorPaymentRates(rates: SupervisorPaymentRates) {
    return request<{ rates: SupervisorPaymentRates }>('/api/project-coordinator/supervisor-payment-rates', { method: 'PUT', body: { rates } });
  },

  /** Shared by coordinator, administrative coordinator, and system_admin — all
   *  three route to the same assignDefense controller (coordinatorController.ts),
   *  just mounted under different base paths ('admin' for the admin panel). */
  async assignDefenseLogistics(basePath: DefenseStaffBasePath, projectId: string, payload: DefenseLogisticsPayload) {
    return request<{ success: boolean; message: string; onlineDefenseLink: string | null; warning?: string }>(`/api/${basePath}/projects/${projectId}/assign-defense`, {
      method: 'POST',
      body: payload,
    });
  },

  /** Whether the server can create Zoom meetings itself (Zoom env configured)
   *  — otherwise the staff form asks for a pasted meeting link. */
  async getDefenseConfig(basePath: DefenseStaffBasePath) {
    return request<{ zoomConfigured: boolean }>(`/api/${basePath}/defense-config`, { method: 'GET' });
  },

  /** Fresh Zoom host link for a system-created defense meeting (staff only). */
  async getDefenseZoomStartUrl(basePath: DefenseStaffBasePath, milestoneId: string) {
    return request<{ startUrl: string }>(`/api/${basePath}/milestones/${encodeURIComponent(milestoneId)}/zoom-start-url`, { method: 'GET' });
  },

  /** Shared by coordinator / administrative coordinator / system_admin. Same
   *  pending-approval gate as updateMilestoneDueDate above for coordinator/
   *  administrative coordinator callers. */
  async bulkUpdateMilestoneDueDates(payload: { projectIds: string[]; milestoneType?: string; dueDate: string; reason: string }) {
    return request<{ success?: boolean; updatedCount?: number; message?: string; pendingApproval?: boolean; request?: ExceptionalActionRequest }>('/api/milestones/bulk-due-date', {
      method: 'PUT',
      body: payload,
    });
  },

  // ─── 18. EXCEPTIONAL ACTIONS — program_head/faculty_admin/grad_school_head/
  // system_admin review coordinator/administrative coordinator's deadline
  // overrides before they take effect (P1 #12). ──────────────────────────────
  async getPendingExceptionalActions() {
    return request<{ requests: ExceptionalActionRequest[] }>('/api/exceptional-actions/pending', { method: 'GET' });
  },

  async decideExceptionalAction(id: string, decision: 'approved' | 'rejected', reason?: string) {
    return request<{ success: boolean; request: ExceptionalActionRequest }>(`/api/exceptional-actions/${id}/decide`, {
      method: 'POST',
      body: { decision, reason },
    });
  },

  // ─── 12. GRAD SCHOOL HEAD ───────────────────────────────────────────────────
  async getGradSchoolHeadDashboard(uid: string) {
    return request<{
      headName: string;
      pendingApprovals: Array<{
        id: string;
        type: 'supervisor' | 'proposal' | 'thesis' | 'examiners' | 'final_grade' | 'template';
        studentName: string;
        facultyId: string;
        title: string;
        submittedAt: string;
        urgency: 'low' | 'medium' | 'high';
      }>;
      processSummaries: Array<{
        facultyId: string;
        facultyNameHe: string;
        facultyNameEn: string;
        total: number;
        active: number;
        stuck: number;
        completed: number;
        overdue: number;
      }>;
      facultyProjects?: Array<{
        id: string;
        facultyId: string;
        titleHe: string;
        titleEn: string;
        studentNames: string[];
        supervisorId: string;
        supervisorName: string;
        status: string;
        trackType: string;
        currentMilestone: string;
        currentMilestoneHe: string;
        daysInStage: number;
        students?: Array<{ id: string; name: string }>;
        active: boolean;
        stuck: boolean;
        completed: boolean;
        completedThisYearAt?: string | null;
        overdue: boolean;
      }>;
      stuckStudents: Array<{ studentName: string; supervisorName: string; facultyId: string; currentMilestone: string; daysInStage: number; trackType: string }>;
      examinerLoad: Array<{ examinerName: string; institution: string; activeReviews: number; pending: number; overdue: number }>;
      approvedFinalGrades: Array<{
        id: string;
        studentName: string;
        facultyId: string;
        title: string;
        finalGrade: number;
        approvedAt: string;
        michlolTransferStatus: string | null;
      }>;
      stats: { totalMasters: number; pendingCount: number; stuckCount: number; completedThisYear: number };
    }>(`/api/grad-school-head/${uid}/dashboard`, { method: 'GET' });
  },

  async approveFinalGrade(milestoneId: string) {
    return request<{ success: boolean; message: string }>(`/api/grad-school-head/milestones/${milestoneId}/approve-grade`, { method: 'POST' });
  },

  /** Reopens an already-approved final grade for correction — requires a reason. */
  async unlockFinalGrade(milestoneId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/grad-school-head/milestones/${milestoneId}/unlock-grade`, {
      method: 'POST',
      body: { reason },
    });
  },

  /** Rejects a computed (not yet approved) final grade, sending it back for
   *  re-grading — requires a reason. See gradSchoolHeadController.ts's rejectFinalGrade. */
  async rejectFinalGrade(milestoneId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/grad-school-head/milestones/${milestoneId}/reject-grade`, {
      method: 'POST',
      body: { reason },
    });
  },

  /** Second, cross-faculty sign-off for msc_thesis examiner lists a coordinator
   *  already approved — see gradSchoolHeadController.ts's approveExaminerRecommendationFinal (P1 #5). */
  async approveExaminerRecommendationFinal(recommendationId: string) {
    return request<{ success: boolean; message: string }>(`/api/grad-school-head/examiner-recommendations/${recommendationId}/approve`, { method: 'POST' });
  },

  async rejectExaminerRecommendationFinal(recommendationId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/grad-school-head/examiner-recommendations/${recommendationId}/reject`, {
      method: 'POST',
      body: { reason },
    });
  },

  // ─── 12b. SCHOOL HEAD ───────────────────────────────────────────────────────
  // Same shape as grad_school_head above, but scoped to one or more specific
  // majors (via coordinatorScopes) instead of whole faculties, and covering
  // both bachelor's and master's students — see server/src/controllers/
  // schoolHeadController.ts. The approve/reject/unlock actions below hit
  // dedicated /api/school-head/... routes that reuse the exact same handler
  // functions as grad_school_head's (they authorize generically via
  // resolveStaffForScope, not a hardcoded role check).
  async getSchoolHeadDashboard(uid: string) {
    return request<{
      headName: string;
      noScopeAssigned?: boolean;
      assignedMajors: string[];
      pendingApprovals: Array<{
        id: string;
        type: 'examiners' | 'final_grade' | 'template';
        studentName: string;
        major: string;
        title: string;
        submittedAt: string;
        urgency: 'low' | 'medium' | 'high';
      }>;
      processSummaries: Array<{
        major: string;
        majorNameHe: string;
        majorNameEn: string;
        total: number;
        active: number;
        stuck: number;
        completed: number;
        overdue: number;
      }>;
      majorProjects?: Array<{
        id: string; major: string; titleHe: string; titleEn: string;
        studentNames: string[]; supervisorName: string;
        students?: Array<{ id: string; name: string }>; currentMilestone?: string; currentMilestoneHe?: string; completedThisYearAt?: string | null;
        active: boolean; stuck: boolean; completed: boolean; overdue: boolean;
        overdueMs: number; daysInStage: number;
      }>;
      stuckStudents: Array<{ studentName: string; supervisorName: string; major: string; currentMilestone: string; daysInStage: number; trackType: string }>;
      examinerLoad: Array<{ examinerName: string; institution: string; activeReviews: number; pending: number; overdue: number }>;
      approvedFinalGrades: Array<{
        id: string;
        studentName: string;
        major: string;
        title: string;
        finalGrade: number;
        approvedAt: string;
        michlolTransferStatus: string | null;
      }>;
      stats: { totalStudents: number; pendingCount: number; stuckCount: number; completedThisYear: number };
    }>(`/api/school-head/${uid}/dashboard`, { method: 'GET' });
  },

  async schoolHeadApproveFinalGrade(milestoneId: string) {
    return request<{ success: boolean; message: string }>(`/api/school-head/milestones/${milestoneId}/approve-grade`, { method: 'POST' });
  },

  async schoolHeadUnlockFinalGrade(milestoneId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/school-head/milestones/${milestoneId}/unlock-grade`, {
      method: 'POST',
      body: { reason },
    });
  },

  async schoolHeadRejectFinalGrade(milestoneId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/school-head/milestones/${milestoneId}/reject-grade`, {
      method: 'POST',
      body: { reason },
    });
  },

  async schoolHeadApproveExaminerRecommendation(recommendationId: string) {
    return request<{ success: boolean; message: string }>(`/api/school-head/examiner-recommendations/${recommendationId}/approve`, { method: 'POST' });
  },

  async schoolHeadRejectExaminerRecommendation(recommendationId: string, reason: string) {
    return request<{ success: boolean; message: string }>(`/api/school-head/examiner-recommendations/${recommendationId}/reject`, {
      method: 'POST',
      body: { reason },
    });
  },

  // ─── 13. INTERNAL EXAMINER ──────────────────────────────────────────────────
  async getExaminerDashboard() {
    return request<{ milestones: Array<Record<string, unknown> & { id: string }> }>('/api/examiner/dashboard', { method: 'GET' });
  },

  async submitExaminerDefenseDates(milestoneId: string, candidateDates: string[]) {
    return request<{ success: boolean; matched?: boolean; matchedDate?: string; conflict?: boolean; toCoordinator?: boolean }>(
      `/api/examiner/milestones/${milestoneId}/defense-dates`,
      { method: 'POST', body: { candidateDates } }
    );
  },

  /** GET /api/supervisor/defense-date-picks — coordinator-picks defenses
   *  (server defenseScheduling.ts) where the supervisor picks dates too. */
  async getSupervisorDefenseDatePicks() {
    return request<{ items: SupervisorDefenseDatePick[] }>('/api/supervisor/defense-date-picks', { method: 'GET' });
  },

  /** POST /api/supervisor/milestones/:id/defense-dates — exactly 3 dates. */
  async submitSupervisorDefenseDates(milestoneId: string, candidateDates: string[]) {
    return request<{ success: boolean; toCoordinator?: boolean; waitingOn?: string[] }>(
      `/api/supervisor/milestones/${encodeURIComponent(milestoneId)}/defense-dates`,
      { method: 'POST', body: { candidateDates } }
    );
  },

  // ─── 16. EXTERNAL EXAMINER ACCESS (public, token-based) — matches
  // server/src/routes/examinerAccess.ts. Named distinctly from section 13's
  // internal-examiner methods above (getInternalExaminerList,
  // submitExaminerDefenseDates) since these hit a different, unauthenticated
  // set of endpoints keyed by the token itself, not a signed-in uid. ────────

  /** POST /api/examiner-access/:token/request-otp — sends (or resends) the
   *  one-time email code required before the examinerTokens/{token} document
   *  becomes readable (see firestore.rules + web/lib/examinerTokens.ts). */
  async requestExaminerOtp(token: string) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/request-otp`, { method: 'POST' });
  },

  /** POST /api/examiner-access/:token/verify-otp */
  async verifyExaminerOtp(token: string, code: string) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/verify-otp`, {
      method: 'POST',
      body: { code },
    });
  },

  /** POST /api/examiner-access/:token/access-log — 'opened' / 'downloaded_thesis'.
   *  This and the three below replaced lib/examinerTokens.ts's direct
   *  Firestore writes (L13); the server enforces status steps + timestamps. */
  async recordExaminerTokenAccess(token: string, action: 'opened' | 'downloaded_thesis') {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/access-log`, { method: 'POST', body: { action } });
  },

  /** POST /api/examiner-access/:token/accept — pending → accepted. */
  async acceptExaminerToken(token: string) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/accept`, { method: 'POST', body: {} });
  },

  /** POST /api/examiner-access/:token/decline — pending → declined. */
  async declineExaminerToken(token: string, reason: string) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/decline`, { method: 'POST', body: { reason } });
  },

  /** POST /api/examiner-access/:token/submit-opinion — accepted → submitted. */
  async submitExaminerTokenOpinion(token: string, opinion: { criteria: Record<string, number>; overallComments: string; recommendation: string }) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/submit-opinion`, { method: 'POST', body: opinion });
  },

  /** GET /api/change-signals/defense-schedule — public, data-free marker
   *  that moves whenever any defense's scheduling changes; polled by the
   *  external examiner pages (see hooks/usePolledDefenseScheduleRefresh.ts). */
  async getDefenseScheduleSignal() {
    return request<{ changedAt: number }>('/api/change-signals/defense-schedule', { method: 'GET' });
  },

  /** GET /api/examiner-access/:token/defense-dates — status + window info for
   *  the external examiner's defense-date submission (separate concern from
   *  the opinion/review flow above). */
  async getExaminerAccessDefenseDateStatus(token: string) {
    return request<{
      status: 'not_open' | 'awaiting_your_dates' | 'awaiting_other_examiners' | 'awaiting_coordinator' | 'matched';
      windowStart?: string;
      windowEnd?: string;
      matchedDate?: string | null;
      /** Coordinator-picks mode: exactly this many dates; null otherwise. */
      requiredDates?: number | null;
      myDates?: string[] | null;
    }>(`/api/examiner-access/${encodeURIComponent(token)}/defense-dates`, { method: 'GET' });
  },

  /** POST /api/examiner-access/:token/defense-dates */
  async submitExaminerAccessDefenseDates(token: string, candidateDates: string[]) {
    return request<{
      success: boolean;
      matched?: boolean;
      matchedDate?: string;
      conflict?: boolean;
      /** Examiner keys still to submit — see defenseScheduling.ts's
       *  SubmitDatesResult.waitingOn. */
      waitingOn?: string[];
      /** Coordinator-picks mode: everyone picked; the admin coordinator decides. */
      toCoordinator?: boolean;
    }>(`/api/examiner-access/${encodeURIComponent(token)}/defense-dates`, { method: 'POST', body: { candidateDates } });
  },

  /** POST /api/examiner-access/:token/examiner-evaluation — the data_science-
   *  only digitized paper form (Project_examiner.docx), external-examiner
   *  equivalent of submitExaminerEvaluation above. 400s for any token whose
   *  milestone doesn't use the three-rubric finalGradeComponents workflow. */
  async submitExaminerAccessEvaluation(token: string, data: { kind: 'project' | 'defense'; scores: Record<string, number>; comment?: string }) {
    return request<{ success: boolean; total: number }>(
      `/api/examiner-access/${encodeURIComponent(token)}/examiner-evaluation`,
      { method: 'POST', body: data }
    );
  },

  // ─── One-time examiner onboarding (identity/bank/tax/eval-upload) — see
  // examinerOnboardingController.ts. Same public, token-keyed auth model as
  // the rest of this section. ────────────────────────────────────────────
  async getExaminerOnboardingStatus(token: string) {
    return request<{
      identity: { role: string; title: string; institution: string } | null;
      hasBankAccount: boolean;
      hasTaxDocument: boolean;
      hasOnlineEvaluation: boolean;
      hasEvaluationDocument: boolean;
    }>(`/api/examiner-access/${encodeURIComponent(token)}/onboarding-status`, { method: 'GET' });
  },

  async submitExaminerIdentity(token: string, data: { role: string; title: string; institution: string }) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/onboarding/identity`, { method: 'POST', body: data });
  },

  /** Write-once — the server 409s if this examiner (by email) already has
   *  bank details on file. */
  async submitExaminerBankDetails(token: string, data: { bankName: string; branch: string; accountNumber: string; accountHolderName: string }) {
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/onboarding/bank-details`, { method: 'POST', body: data });
  },

  /** Write-once, same as bank details above. */
  async submitExaminerTaxDocument(token: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/onboarding/tax-document`, { method: 'POST', body: formData, raw: true });
  },

  /** Only accepted while this specific token has no online opinion yet — the
   *  online form and this upload are alternatives, not both required. */
  async submitExaminerEvaluationDocument(token: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return request<{ success: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/onboarding/evaluation-document`, { method: 'POST', body: formData, raw: true });
  },

  // ─── 17. GRADE HISTORY — read-only over `grades` + `auditLog`; access
  // matches getStudentProject (own project as student/supervisor, or any
  // staff role) ────────────────────────────────────────────────────────────
  async getProjectGradeHistory(projectId: string) {
    return request<{
      milestones: Array<{
        milestoneId: string;
        type: string | null;
        status: string | null;
        finalGrade: number | null;
        finalGradeByStudent: Record<string, number> | null;
        gradeApproved: boolean;
        gradeApprovedBy: string | null;
        gradeApprovedAt: string | null;
        grades: Array<{
          id: string;
          graderId: string;
          graderRole: string;
          comments: string;
          isFinalized: boolean;
          submittedAt: string | null;
          grading: Record<string, number> | null;
        }>;
        auditTrail: Array<{
          id: string;
          action: string;
          userId: string;
          userRole: string;
          oldValue: unknown;
          newValue: unknown;
          explanation: string | null;
          timestamp: string | null;
        }>;
      }>;
    }>(`/api/grades/history/${projectId}`, { method: 'GET' });
  },

  // ─── 17b. PROJECT RECORDS — permanent, read-only per-project timeline
  // (milestones + grades + examiners + messages + lifecycle events); see
  // server/src/services/projectRecords.ts. Access matches getStudentProject
  // (own project as student/supervisor) plus a faculty-scoped staff tier —
  // see projectRecordsController.ts's callerFacultyScope ────────────────────
  async getProjectRecord(projectId: string) {
    return request<{
      project: {
        id: string; titleHe: string; titleEn: string; supervisorId: string | null; status: string | null;
        /** Permanent per-faculty record number (see services/
         *  projectRecordNumber.ts), e.g. "ELEC-000042" — null for a project
         *  created before this feature existed and not yet backfilled. */
        recordNumber: string | null;
        /** Currently enrolled students. */
        students?: Array<{ id: string; displayName: string | null }>;
      };
      entries: Array<{
        id: string;
        type: string;
        actorId: string;
        actorRole: string;
        actorDisplayName: string | null;
        data: Record<string, unknown> | null;
        timestamp: string | null;
        /** Only ever present for system_admin — see
         *  projectRecordsController.ts's getProjectRecord. */
        edited?: boolean;
        editHistory?: Array<{
          previousData: Record<string, unknown> | null;
          editedBy: string; editedByName: string | null; editedAt: string | null; reason: string;
        }>;
        deleted?: boolean;
        deletedBy?: string | null;
        deletedByName?: string | null;
        deletedAt?: string | null;
        deleteReason?: string | null;
      }>;
      /** Whether the caller is system_admin — gates the edit/delete/
       *  restore/renumber controls client-side; server re-checks on every
       *  mutating call regardless. */
      canEdit: boolean;
    }>(`/api/project-records/${projectId}`, { method: 'GET' });
  },

  /** system_admin-only break-glass correction — see
   *  projectRecordsController.ts's editProjectRecordEntry. A reason is
   *  mandatory. */
  async editProjectRecordEntry(entryId: string, data: Record<string, unknown>, reason: string) {
    return request<{ success: boolean }>(`/api/project-records/entries/${entryId}`, {
      method: 'PATCH', body: { data, reason },
    });
  },

  /** system_admin-only soft-delete — see
   *  projectRecordsController.ts's deleteProjectRecordEntry. Reversible via
   *  restoreProjectRecordEntry below. */
  async deleteProjectRecordEntry(entryId: string, reason: string) {
    return request<{ success: boolean }>(`/api/project-records/entries/${entryId}`, {
      method: 'DELETE', body: { reason },
    });
  },

  async restoreProjectRecordEntry(entryId: string) {
    return request<{ success: boolean }>(`/api/project-records/entries/${entryId}/restore`, {
      method: 'POST',
    });
  },

  /** system_admin-only override of a project's permanent record number —
   *  see projectRecordsController.ts's updateProjectRecordNumber. */
  async updateProjectRecordNumber(projectId: string, recordNumber: string, reason: string) {
    return request<{ success: boolean; recordNumber: string }>(`/api/project-records/${projectId}/record-number`, {
      method: 'PATCH', body: { recordNumber, reason },
    });
  },

  async getMyProjectRecords() {
    return request<{
      projects: Array<{
        id: string; titleHe: string; titleEn: string; status: string | null;
        supervisorId: string | null; enrolledStudentCount: number; recordNumber: string | null;
      }>;
    }>('/api/project-records/my-projects', { method: 'GET' });
  },

  async getScopedSupervisorsForRecords() {
    return request<{
      supervisors: Array<{
        id: string; displayName: string; email: string; facultyId: string;
        /** Written by server/src/controllers/userController.ts's
         *  logLogin/logout handlers — ISO strings, null if never recorded. */
        lastLoginAt: string | null;
        lastLoginPlatform: 'web' | 'mobile' | null;
        lastLogoutAt: string | null;
        lastLogoutPlatform: 'web' | 'mobile' | null;
        /** Read-only monitoring: how many student submissions are
         *  currently awaiting this supervisor's review, and how long the
         *  oldest one has been waiting. See projectRecordsController.ts's
         *  getScopedSupervisors. */
        pendingReviewCount: number;
        oldestPendingSubmittedAt: string | null;
      }>;
    }>('/api/project-records/supervisors', { method: 'GET' });
  },

  async getSupervisorProjectRecords(supervisorId: string) {
    return request<{
      projects: Array<{
        id: string; titleHe: string; titleEn: string; status: string | null;
        supervisorId: string | null; enrolledStudentCount: number; recordNumber: string | null;
      }>;
    }>(`/api/project-records/supervisors/${supervisorId}/projects`, { method: 'GET' });
  },

  async getFacultyTaxonomyForRecords() {
    return request<{ faculties: Array<{ facultyId: string; majors: string[] }> }>(
      '/api/project-records/faculties', { method: 'GET' }
    );
  },

  // ─── 18. DEADLINE-CLOCK PAUSE — leave / reserve duty / maternity / illness;
  // coordinator, faculty_admin, program_head, administrative coordinator,
  // system_admin (matches CLOCK_PAUSE_ROLES in clockPauseController.ts) ──────
  async getClockPauseState(projectId: string) {
    return request<{
      activeClockPause: ClockPause | null;
      clockPauseHistory: ClockPause[];
    }>(`/api/projects/${projectId}/clock-pause`, { method: 'GET' });
  },

  async pauseProjectClock(projectId: string, reason: ClockPauseReason, note?: string) {
    return request<{ success: boolean; pause: ClockPause }>(`/api/projects/${projectId}/clock-pause`, {
      method: 'POST',
      body: { reason, note },
    });
  },

  async resumeProjectClock(projectId: string) {
    return request<{ success: boolean; pause: ClockPause }>(`/api/projects/${projectId}/clock-resume`, { method: 'POST' });
  },

  // ─── 19. TRACK CHANGE (thesis ↔ project) — coordinator, faculty_admin,
  // program_head, administrative coordinator, system_admin (matches
  // TRACK_CHANGE_ROLES in trackChangeController.ts) ──────────────────────────
  async changeProjectTrack(projectId: string, newTrack: 'thesis' | 'project', reason?: string) {
    return request<{ success: boolean; oldProjectId: string; newProjectId: string }>(
      `/api/projects/${projectId}/track-change`,
      { method: 'POST', body: { newTrack, reason } },
    );
  },

  // ─── 20. EXAMINER ESCALATION — coordinator/faculty_admin/administrative coordinator/
  // grad_school_head/system_admin manually chase or reassign a declined/overdue
  // external examiner (P1 #6; the scheduled sweep also does this automatically —
  // see server/src/services/examinerEscalation.ts). ──────────────────────────
  async getExaminerEscalations() {
    return request<{ escalations: ExaminerEscalation[] }>('/api/coordinator/examiner-escalations', { method: 'GET' });
  },

  async remindExaminer(tokenId: string) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/examiner-escalations/${tokenId}/remind`, { method: 'POST' });
  },

  async promoteNextExaminer(tokenId: string) {
    return request<{ success: boolean; message: string; promoted: { uid: string; displayName: string; activeLoad: number } | null }>(
      `/api/coordinator/examiner-escalations/${tokenId}/promote-next`,
      { method: 'POST' },
    );
  },

  // ─── 21. REVISION DECISION — advisor/coordinator decides what happens after
  // examiner opinions are in (P1 #13). ────────────────────────────────────────
  async getExaminerOpinions(milestoneId: string) {
    return request<{ opinions: ExaminerOpinion[]; allSubmitted: boolean; revisionDecisions: RevisionDecisionEntry[] }>(
      `/api/milestones/${milestoneId}/examiner-opinions`,
      { method: 'GET' },
    );
  },

  async submitRevisionDecision(milestoneId: string, decision: RevisionDecisionType, note?: string) {
    return request<{ success: boolean; status: string }>(`/api/milestones/${milestoneId}/revision-decision`, {
      method: 'POST',
      body: { decision, note },
    });
  },

  // ─── 22. COMMITTEES — thesis/final_project review panels per (facultyId,
  // major, type). See server/src/controllers/committeeController.ts and
  // committeeReviewController.ts. ─────────────────────────────────────────────
  async listCommittees(facultyId?: string) {
    return request<{ committees: CommitteeRecord[] }>('/api/committees', { method: 'GET', params: { facultyId } });
  },

  async getMyCommittees() {
    return request<{ committees: CommitteeRecord[] }>('/api/committees/mine', { method: 'GET' });
  },

  /** With `major` (Replace Committee Member), only active staff of that
   *  faculty+major — no students, system_admins, administrative coordinators
   *  or cross-faculty accounts. */
  async listEligibleCommitteeMembers(facultyId?: string, major?: string, committeeId?: string) {
    return request<{ members: Array<{ id: string; displayName: string; email: string; role: string; facultyId: string }> }>(
      '/api/committees/eligible-members',
      { method: 'GET', params: { facultyId, ...(major ? { major } : {}), ...(committeeId ? { committeeId } : {}) } },
    );
  },

  async createCommittee(payload: { facultyId: string; major: string; degreeLevel: 'bachelors' | 'masters'; type: 'thesis' | 'final_project'; chairmanId?: string; memberIds: string[] }) {
    return request<{ success: boolean; id: string }>('/api/committees', { method: 'POST', body: payload });
  },

  async updateCommittee(id: string, payload: { memberIds?: string[]; chairmanId?: string | null }) {
    return request<{ success: boolean }>(`/api/committees/${id}`, { method: 'PUT', body: payload });
  },

  // includeVoted: also return milestones you already voted on that still
  // await the chair — only the /committees page asks for these.
  async getMyPendingCommitteeReviews(opts?: { includeVoted?: boolean }) {
    const qs = opts?.includeVoted ? '?includeVoted=1' : '';
    return request<{ reviews: CommitteePendingReview[] }>(`/api/committees/mine/pending-reviews${qs}`, { method: 'GET' });
  },

  // See workflowTemplates.ts's preGradeSignoffs — the parallel sibling of
  // pending-reviews above, for milestones outside the sequential chain.
  async getMyPendingChairDecisions() {
    return request<{ reviews: ChairDecisionPendingReview[] }>('/api/committees/mine/pending-chair-decisions', { method: 'GET' });
  },

  async getCommitteeReview(milestoneId: string) {
    return request<CommitteeReviewDetail>(`/api/milestones/${milestoneId}/committee-review`, { method: 'GET' });
  },

  /** POST /api/milestones/:id/imported-grade — grade for a milestone the
   *  student finished before being imported into the system (importedAsDone). */
  /** Supervisor (or secondary) records whether the booked seminar took place. */
  async recordSeminarOutcomeAsSupervisor(milestoneId: string, performed: boolean, note?: string) {
    return request<{ success: boolean }>(`/api/milestones/${milestoneId}/seminar-outcome`, { method: 'POST', body: { performed, note } });
  },

  async setImportedMilestoneGrade(milestoneId: string, grade: number, comment?: string) {
    return request<{ success: boolean }>(`/api/milestones/${milestoneId}/imported-grade`, { method: 'POST', body: { grade, comment } });
  },

  /** POST /api/milestones/:id/staff-files — supervisor/coordinator attaches
   *  files the student already handed in earlier; added to the milestone's
   *  submitted files (staffMilestoneFilesController.ts). */
  async uploadStaffMilestoneFiles(milestoneId: string, files: File[]) {
    const formData = new FormData();
    files.forEach((f) => formData.append('files', f));
    return request<{ success: boolean; fileUrls: string[] }>(`/api/milestones/${encodeURIComponent(milestoneId)}/staff-files`, { method: 'POST', body: formData, raw: true });
  },

  async submitCommitteeVote(milestoneId: string, vote: 'approve' | 'reject', comment: string) {
    return request<{ success: boolean }>(`/api/milestones/${milestoneId}/committee-vote`, { method: 'POST', body: { vote, comment } });
  },

  async submitCommitteeDecision(milestoneId: string, decision: 'approve' | 'reject', comment: string, recipientId?: string) {
    return request<{ success: boolean; message: string }>(`/api/milestones/${milestoneId}/committee-decision`, { method: 'POST', body: { decision, comment, ...(recipientId ? { recipientId } : {}) } });
  },

  // CS-enabled-only (see server's decisionRelay.ts) — lets the chairman hand
  // a terminal decision to someone other than the student. enabled:false for
  // every other department, in which case the picker simply isn't rendered.
  async getCommitteeDecisionRecipients(milestoneId: string) {
    return request<{ enabled: boolean; candidates: DecisionRecipientCandidate[] }>(`/api/milestones/${milestoneId}/committee-decision-recipients`, { method: 'GET' });
  },

  // ─── Stuck-milestone escalation — see server's services/stuckMilestones.ts ──
  async getStuckMilestones() {
    return request<{ milestones: StuckMilestoneRow[]; dueSoon?: DueSoonMilestoneRow[] }>('/api/stuck-milestones', { method: 'GET' });
  },

  async remindStuckMilestone(milestoneId: string) {
    return request<{ success: boolean; reminded: number }>(`/api/stuck-milestones/${milestoneId}/remind`, { method: 'POST' });
  },

  /** system_admin only. */
  async getStuckLimits() {
    return request<{ templates: StuckLimitsTemplate[] }>('/api/stuck-milestones/limits', { method: 'GET' });
  },

  /** system_admin only. A null/0 value removes that milestone's limit. */
  async setStuckLimits(payload: { facultyId: string; processType: StuckLimitsTemplate['processType']; major: string | null; limits: Record<string, number | null> }) {
    return request<{ success: boolean; limits: Record<string, number> }>('/api/stuck-milestones/limits', { method: 'PUT', body: payload });
  },

  // ── CS M.Sc. thesis exam (server's services/thesisExam.ts) ──────────────
  // Electrical M.Sc. thesis closing form (server: services/thesisClosingForm.ts).
  async getProposalApprovalForm(milestoneId: string) {
    return request<ProposalApprovalFormView>(`/api/proposal-approval-forms/${encodeURIComponent(milestoneId)}`, { method: 'GET' });
  },
  /** Signing IS the chain approval of the current stage — see
   *  coordinatorController.ts's approveChainMilestone signedFormSection. */
  async signProposalApprovalForm(
    milestoneId: string,
    section: Partial<ProposalApprovalSupervisorAnswers> | ProposalApprovalProgramHeadAnswers | ProposalApprovalGradSchoolHeadAnswers,
  ) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/${milestoneId}/approve`, { method: 'POST', body: { signedFormSection: section } });
  },
  async getThesisClosingForm(projectId: string) {
    return request<ThesisClosingFormView>(`/api/thesis-closing-forms/${encodeURIComponent(projectId)}`, { method: 'GET' });
  },
  async submitThesisClosingForm(projectId: string, answers: ThesisClosingAnswers) {
    return request<{ success: boolean; signature: ThesisClosingSignature }>(`/api/thesis-closing-forms/${encodeURIComponent(projectId)}`, { method: 'POST', body: answers });
  },
  async listThesisClosingForms() {
    return request<{ forms: ThesisClosingFormListItem[] }>('/api/thesis-closing-forms', { method: 'GET' });
  },
  async getMyThesisExams() {
    return request<{ exams: ThesisExamCard[] }>('/api/thesis-exam/mine', { method: 'GET' });
  },
  async getThesisExamOverview(milestoneId: string) {
    return request<{ exam: ThesisExamOverview | null }>(`/api/thesis-exam/${milestoneId}/overview`, { method: 'GET' });
  },
  async getThesisExamCandidates(milestoneId: string) {
    return request<{ candidates: Array<{ uid: string; name: string; facultyId: string | null }> }>(`/api/thesis-exam/${milestoneId}/examiner-candidates`, { method: 'GET' });
  },
  async nominateThesisExaminers(milestoneId: string, examiners: ThesisExamNomineeInput[]) {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/nominate`, { method: 'POST', body: { examiners } });
  },
  async decideThesisExamNomination(milestoneId: string, decision: 'approve' | 'reject', reason = '') {
    return request<{ success: boolean; emailFailed?: string[] }>(`/api/thesis-exam/${milestoneId}/nomination-decision`, { method: 'POST', body: { decision, reason } });
  },
  async submitThesisExamAvailability(milestoneId: string, entries: ThesisExamAvailabilityEntry[]) {
    return request<{ success: boolean; resolved: boolean }>(`/api/thesis-exam/${milestoneId}/availability`, { method: 'POST', body: { entries } });
  },
  async enterThesisExamLateDates(milestoneId: string, participant: number, entries: ThesisExamAvailabilityEntry[]) {
    return request<{ success: boolean; resolved: boolean }>(`/api/thesis-exam/${milestoneId}/late-entry`, { method: 'POST', body: { participant, entries } });
  },
  async setThesisExamCoordinatorDate(milestoneId: string, body: { date: string; from: string; to: string; note?: string }) {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/coordinator-date`, { method: 'POST', body });
  },
  async decideThesisExamDate(milestoneId: string, decision: 'approve' | 'reject', reason = '') {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/date-decision`, { method: 'POST', body: { decision, reason } });
  },
  async getThesisExamForm(milestoneId: string, as?: 'supervisor') {
    return request<ThesisExamFormView>(`/api/thesis-exam/${milestoneId}/form${as ? `?as=${as}` : ''}`, { method: 'GET' });
  },
  /** The supervisor, as the exam's chairman, sends the exam form (= their signature). */
  async submitThesisExamChairForm(milestoneId: string, body: ThesisExamChairFormInput) {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/chair-form`, { method: 'POST', body });
  },
  /** An internal examiner signs the chairman's form in the app. */
  async signThesisExamForm(milestoneId: string) {
    return request<{ success: boolean; allIn: boolean }>(`/api/thesis-exam/${milestoneId}/sign`, { method: 'POST', body: {} });
  },
  /** The emailed sign link (public — the token is the credential). */
  async getThesisExamSignLink(signToken: string) {
    return request<{ examinerName: string; view: ThesisExamFormView }>(`/api/examiner-access/exam-sign/${encodeURIComponent(signToken)}`);
  },
  async signThesisExamByLink(signToken: string) {
    return request<{ success: boolean; allIn: boolean }>(`/api/examiner-access/exam-sign/${encodeURIComponent(signToken)}`, { method: 'POST', body: {} });
  },
  async submitThesisExamSupervisorGrade(milestoneId: string, research: number) {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/supervisor-grade`, { method: 'POST', body: { research } });
  },
  /** The grad school head approves or denies the computed final grade. */
  async reviewThesisExamFinalGrade(milestoneId: string, decision: 'approve' | 'deny', reason: string) {
    return request<{ success: boolean; status: ThesisExamStatus }>(`/api/thesis-exam/${milestoneId}/final-grade-review`, { method: 'POST', body: { decision, reason } });
  },
  /** The administrative coordinator's final approval — closes the thesis. */
  /** After a denial: the supervisor's fixed research grade (goes to the committee). */
  async fixThesisExamSupervisorGrade(milestoneId: string, research: number, note: string) {
    return request<{ success: boolean }>(`/api/thesis-exam/${milestoneId}/supervisor-fix`, { method: 'POST', body: { research, note } });
  },
  /** A committee member's opinion on the supervisor's fix. */
  async giveThesisExamFixOpinion(milestoneId: string, result: ThesisExamFixVote, note: string) {
    return request<{ success: boolean; allIn: boolean }>(`/api/thesis-exam/${milestoneId}/fix-opinion`, { method: 'POST', body: { result, note } });
  },
  /** The committee chairman's decision on the fix. */
  async decideThesisExamFix(milestoneId: string, result: ThesisExamFixVote, note: string) {
    return request<{ success: boolean; status: ThesisExamStatus }>(`/api/thesis-exam/${milestoneId}/fix-decision`, { method: 'POST', body: { result, note } });
  },
  async approveThesisExamFinalGrade(milestoneId: string, note: string) {
    return request<{ success: boolean; finalGradeByStudent: Record<string, number> }>(`/api/thesis-exam/${milestoneId}/final-approval`, { method: 'POST', body: { note } });
  },
  async getExternalThesisExam(token: string) {
    return request<{ exam: ThesisExamCard | null }>(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam`);
  },
  async submitExternalThesisExamAvailability(token: string, entries: ThesisExamAvailabilityEntry[]) {
    return request<{ success: boolean; resolved: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/availability`, { method: 'POST', body: { entries } });
  },
  async getExternalThesisExamForm(token: string) {
    return request<ThesisExamFormView>(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/form`);
  },
  async signExternalThesisExamForm(token: string) {
    return request<{ success: boolean; allIn: boolean }>(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/sign`, { method: 'POST', body: {} });
  },

  async getMyRelayTasks() {
    return request<{ tasks: RelayTask[] }>('/api/relay-tasks/mine', { method: 'GET' });
  },

  // action 'committee'/'supervisor' — administrative coordinator only, comment required.
  async resolveRelayTask(id: string, action: RelayTaskAction = 'student', comment = '') {
    return request<{ success: boolean }>(`/api/relay-tasks/${id}/resolve`, { method: 'POST', body: { action, comment } });
  },

  // system_admin-only — which majors the chairman recipient-choice feature
  // is turned on for. See server's decisionRelayConfig.ts.
  async getDecisionRelayConfig() {
    return request<{ enabledMajors: string[] }>('/api/admin/decision-relay-config', { method: 'GET' });
  },

  async updateDecisionRelayConfig(enabledMajors: string[]) {
    return request<{ success: boolean; enabledMajors: string[] }>('/api/admin/decision-relay-config', { method: 'POST', body: { enabledMajors } });
  },

  // See workflowTemplates.ts's preGradeSignoffs — independent, parallel
  // signoffs unlocked at student-submission time (distinct from the
  // sequential committee-decision chain above).
  async getParallelSignoffStatus(milestoneId: string) {
    return request<ParallelSignoffStatus>(`/api/milestones/${milestoneId}/parallel-signoffs`, { method: 'GET' });
  },

  async submitCommitteeChairDecision(milestoneId: string, decision: 'continue' | 'not_continue', reason: string) {
    return request<{ success: boolean }>(`/api/milestones/${milestoneId}/committee-chair-decision`, { method: 'POST', body: { decision, reason } });
  },

  async submitExaminerOneSignoff(milestoneId: string) {
    return request<{ success: boolean }>(`/api/milestones/${milestoneId}/examiner-one-signoff`, { method: 'POST', body: {} });
  },

  // "Replace Committee Member" — administrative_secretary's conflict-of-
  // interest tab. See server/src/services/committeeConflicts.ts.
  async getCommitteeConflicts() {
    return request<{ conflicts: CommitteeConflict[] }>('/api/committees/conflicts', { method: 'GET' });
  },

  /** The administrative coordinator's seminar calendar — see
   *  server/src/controllers/seminarController.ts. */
  async getSeminars() {
    return request<{ seminars: SeminarRow[]; defenses: SeminarCalendarDefense[]; today: string }>('/api/coordinator/seminars', { method: 'GET' });
  },

  async scheduleSeminar(milestoneId: string, payload: { date: string; time: string; location: string; note: string }) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/seminars/${milestoneId}/schedule`, { method: 'POST', body: payload });
  },

  async recordSeminarOutcome(milestoneId: string, payload: { performed: boolean; note: string; early?: boolean }) {
    return request<{ success: boolean; message: string }>(`/api/coordinator/seminars/${milestoneId}/outcome`, { method: 'POST', body: payload });
  },

  async contactSeminarCoordinator(milestoneId: string, message: string) {
    return request<{ success: boolean; message: string }>(`/api/milestones/${milestoneId}/seminar-contact`, { method: 'POST', body: { message } });
  },

  /** `milestoneId` (CS pilot) scopes the swap to that one milestone and
   *  releases its conflict-of-interest hold; omitted = whole-project swap. */
  async substituteCommitteeMember(projectId: string, originalUserId: string, replacementUserId: string, milestoneId?: string) {
    return request<{ success: boolean }>(`/api/committees/projects/${projectId}/substitute-member`, {
      method: 'POST',
      body: { originalUserId, replacementUserId, ...(milestoneId ? { milestoneId } : {}) },
    });
  },

  /** Which CS-pilot behaviors apply to this milestone (see server's
   *  config/csPilot.ts) — the client never keeps its own copy of that list. */
  async getMilestonePilotFeatures(milestoneId: string) {
    return request<{ csPilot: boolean }>(`/api/milestones/${milestoneId}/pilot-features`, { method: 'GET' });
  },
};

export interface SeminarRow {
  milestoneId: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: string;
  major: string;
  nameHe: string;
  nameEn: string;
  status: string;
  students: { id: string; name: string }[];
  supervisorName: string;
  schedule: SeminarSlot | null;
  attempts: SeminarAttempt[];
  contactRequests: { id: string; studentId: string; studentName: string; message: string; createdAt: string | null }[];
}

export interface SeminarCalendarDefense {
  milestoneId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  date: string;
  time: string;
}

export interface CommitteeConflict {
  projectId: string;
  milestoneId: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: string;
  major: string;
  conflictedUserId: string;
  conflictedUserName: string;
  conflictRole: 'chairman' | 'member';
  supervisorRole: 'supervisor' | 'secondary_supervisor';
  /** True when the milestone is actually held back from the committee until
   *  a replacement is chosen (CS pilot). */
  blocking: boolean;
  /** A CS thesis exam whose committee still includes the supervisor — the
   *  exam goes on; the pick joins its committee and covers the whole project. */
  thesisExam?: boolean;
  /** Last stand-in used for this person elsewhere in the project — pre-selected. */
  suggestedReplacementId: string | null;
  /** Current members (chairman included) — left out of the picker. */
  committeeMemberIds: string[];
}

export interface ParallelSignoffStatus {
  preGradeSignoffs: { committee?: boolean; examinerOne?: boolean } | null;
  committeeChairDecision: { decision: 'continue' | 'not_continue'; reason: string; decidedBy: string; decidedAt: string } | null;
  examinerOneSignoff: { approvedBy: string; approvedAt: string } | null;
  examinerOneId: string | null;
}

export interface CommitteeRecord {
  id: string;
  facultyId: string;
  major: string;
  degreeLevel: 'bachelors' | 'masters';
  type: 'thesis' | 'final_project';
  chairmanId: string | null;
  memberIds: string[];
  /** Only populated by listCommittees (system_admin's "All Committees" view) — resolved live from memberIds, never stored. */
  members?: { id: string; displayName: string; email: string }[];
}

export interface CommitteePendingReview {
  milestoneId: string;
  type: string;
  projectId: string | null;
  projectTitleHe: string;
  projectTitleEn: string;
  committeeId: string;
  isChairman: boolean;
  alreadyVoted: boolean;
  /** Your own vote — set only when alreadyVoted. */
  myVote?: 'approve' | 'reject' | null;
  /** Effective chair's name — set only when alreadyVoted. */
  chairmanName?: string;
  voteCount: number;
  memberCount: number;
}

export interface ChairDecisionPendingReview {
  milestoneId: string;
  type: string;
  nameHe: string;
  nameEn: string;
  projectId: string | null;
  projectTitleHe: string;
  projectTitleEn: string;
  studentNames: string[];
  submittedAt: string | null;
}

export interface CommitteeVoteRecord {
  memberId: string;
  vote: 'approve' | 'reject';
  comment: string;
  votedAt: string;
}

export interface CommitteeReviewDetail {
  milestoneId: string;
  type: string;
  submissionNote: string;
  fileUrls: string[];
  committee: { id: string; chairmanId: string | null; memberIds: string[]; memberNames: Record<string, string> };
  isChairman: boolean;
  votes: CommitteeVoteRecord[];
}

// See server/src/services/decisionRelay.ts.
export interface DecisionRecipientCandidate {
  id: string;
  name: string;
  role: 'supervisor' | 'secondary_supervisor' | 'coordinator' | 'administrative_secretary' | 'program_head';
}

export interface RelayTask {
  id: string;
  projectId: string;
  milestoneId: string;
  studentIds: string[];
  decision: 'approve' | 'reject';
  comment: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  projectTitleHe: string;
  projectTitleEn: string;
  decidedByName: string;
  recipientRole: string;
  createdAt: string | { seconds: number } | null;
  // Administrative-coordinator recipients only — see server's relayTaskController.ts.
  canReturnToCommittee: boolean;
  canReturnToSupervisor: boolean;
}

/** Who a stuck milestone is waiting on — 'student' or a chain role. */
export type StuckWaitingRole =
  | 'student' | 'supervisor' | 'examiner' | 'coordinator' | 'faculty_admin' | 'administrative_secretary'
  | 'grad_school_head' | 'school_head' | 'program_head' | 'division_head' | 'dean' | 'committee';

export interface StuckMilestoneRow {
  milestoneId: string;
  projectId: string | null;
  milestoneNameHe: string;
  milestoneNameEn: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: string | null;
  studentNames: string[];
  waitingRole: StuckWaitingRole | null;
  waitingNames: string[];
  daysStuck: number;
  limitDays: number | null;
  since: string | null;
  lastManualReminderAt: string | null;
}

/** A milestone still on the student whose due date is within 7 days. */
export interface DueSoonMilestoneRow {
  milestoneId: string;
  projectId: string | null;
  milestoneNameHe: string;
  milestoneNameEn: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: string | null;
  studentNames: string[];
  dueDate: string;
  status: 'pending' | 'rejected';
}

export interface StuckLimitsTemplate {
  templateId: string;
  facultyId: string;
  processType: 'msc_thesis' | 'msc_project' | 'bsc_project';
  major: string | null;
  milestones: Array<{ type: string; nameHe: string; nameEn: string; order: number }>;
  limits: Record<string, number>;
}

export type RelayTaskAction = 'student' | 'committee' | 'supervisor';

// See the server's supervisorReminders.ts.
export interface ScheduledReminder {
  id: string;
  milestoneId: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  daysBefore: number;
  sendAt: string;
  note: string | null;
}

// See the server's commentTemplatesController.ts.
export interface CommentTemplate {
  id: string;
  text: string;
}

// See the server's chatController.ts uploadChatFile.
export interface ChatFileMeta {
  fileId: string;
  name: string;
  size: number;
  mime: string;
}

// See server/src/services/notificationPrefs.ts.
export type NotificationCategory = 'messages' | 'deadlines' | 'workflow' | 'announcements';
export type NotificationChannel = 'email' | 'push' | 'sms' | 'whatsapp';
export interface NotificationPrefs {
  channels: Record<NotificationCategory, Record<NotificationChannel, boolean>>;
  emailDigest: boolean;
}

// See server/src/services/workflowTemplateReview.ts.
export interface TemplateReviewFieldChange {
  field: string;
  label: { he: string; en: string };
  before: string;
  after: string;
}

export interface WorkflowTemplateReview {
  template: { id: string; version: number; status: string; applyMode: string; processType: string; facultyId: string; major: string | null };
  /** isDefault: nothing approved governs this subject yet — compared with the app default. */
  baseline: { id: string | null; version: number | null; major: string | null; isDefault: boolean };
  milestones: Array<{ type: string; nameHe: string; nameEn: string; change: 'added' | 'removed' | 'changed' | 'unchanged'; fields: TemplateReviewFieldChange[] }>;
  settings: TemplateReviewFieldChange[];
  warnings: Array<{ severity: 'error' | 'warning' | 'info'; milestoneType: string | null; he: string; en: string }>;
  walkthrough: Array<{
    type: string;
    nameHe: string;
    nameEn: string;
    order: number;
    due: { kind: 'offset'; days: number } | { kind: 'fixed'; date: string } | ({ kind: 'semester_end' } & SemesterEndSpec) | { kind: 'synced'; withType: string };
    sampleDueDate: string;
    percentOfFinalGrade: number | null;
    stages: Array<{
      role: string;
      action: 'grade' | 'approve' | 'notify';
      rejectTo: string;
      who: { kind: 'project' } | { kind: 'staff'; count: number; names: string[] } | { kind: 'committee'; name: string | null; memberCount: number | null };
    }>;
  }>;
  /** null unless the version is pending with applyMode 'now'. */
  impact: Array<{
    id: string;
    studentNames: string[];
    changes: Array<{ type: string; nameHe: string; nameEn: string; action: 'update' | 'create' | 'keep_started' | 'keep_removed'; status: string | null; dueBefore: string | null; dueAfter: string | null }>;
  }> | null;
}

// See server/src/services/aiCredit.ts.
export interface AiCreditStatus {
  /** The AI account has no prepaid credit left. */
  out: boolean;
  sinceMs: number | null;
  /** Where to add credit. */
  url: string;
  /** Only after a check: whether the AI answered just now. */
  works: boolean | null;
}

// See server/src/services/systemHealth.ts.
export interface SystemJobHealth {
  id: string;
  labelHe: string;
  labelEn: string;
  intervalMs: number;
  lastStartedAtMs: number | null;
  lastFinishedAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastFailureAtMs: number | null;
  lastOk: boolean | null;
  lastError: string | null;
  lastDurationMs: number | null;
  runs: number;
  failures: number;
}

export type DeliveryChannel = 'email' | 'push' | 'sms' | 'whatsapp';

export interface DeliveryDay {
  /** YYYY-MM-DD, Israel time. */
  day: string;
  /** Counts per outcome: sent | failed | skipped | invalid_number. */
  channels: Record<DeliveryChannel, Record<string, number>>;
  lastErrors: Partial<Record<DeliveryChannel, { message: string; atMs: number | null }>>;
}

export interface DeliveryLogEntry {
  id: string;
  atMs: number | null;
  recipientName: string;
  /** Masked address/number ("da***@gmail.com", "***4567"); null if none. */
  recipientMasked: string | null;
  /** Notification type, e.g. defense_dates_requested_supervisor. */
  type: string;
  /** sent | failed | skipped | opted_out | digest | invalid_number */
  status: string;
  error: string | null;
}

export interface SystemHealthResponse {
  jobs: SystemJobHealth[];
  /** Newest day first. */
  delivery: DeliveryDay[];
  nowMs: number;
}

// See server/src/services/revisionDecisions.ts (P1 #13).
export type RevisionDecisionType = 'proceed_to_defense' | 'require_corrections' | 're_judge' | 'add_examiner';

export interface ExaminerOpinion {
  tokenId: string;
  examinerName: string;
  status: 'pending' | 'accepted' | 'declined' | 'submitted' | 'superseded';
  opinion: { criteria?: Record<string, number>; total?: number; recommendation?: string; comments?: string } | null;
  submittedAt: string | null;
}

export interface RevisionDecisionEntry {
  decision: RevisionDecisionType;
  note: string | null;
  decidedBy: string;
  decidedByRole: string;
  decidedAt: string;
}

export interface ExaminerEscalation {
  tokenId: string;
  examinerName: string;
  studentName: string;
  thesisTitle: string;
  status: 'pending' | 'accepted' | 'declined';
  isOverdue: boolean;
  projectId: string | null;
  facultyId: string;
}

export type ClockPauseReason = 'reserve_duty' | 'illness' | 'maternity_paternity' | 'other';

export interface ClockPause {
  id: string;
  reason: ClockPauseReason;
  note: string | null;
  pausedBy: string;
  pausedAt: string;
  resumedBy: string | null;
  resumedAt: string | null;
}

// ─── Final report (view-only link) — see server/src/services/finalReport.ts ──
export interface FinalReportLinkInfo {
  link: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  expiresAt: string | null;
}

export interface FinalReportData {
  student: {
    name: string;
    /** Masked server-side — last 4 digits only. */
    idNumber: string | null;
    email: string | null;
    facultyId: string;
    major: string | null;
    degreeType: string | null;
    specialization: string | null;
  };
  faculty: { he: string; en: string };
  project: {
    titleHe: string;
    titleEn: string;
    projectType: string | null;
    academicYear: string | null;
    academicYearHebrew: string | null;
    recordNumber: string | null;
  };
  supervisors: string[];
  milestones: Array<{ type: string; nameHe: string | null; nameEn: string | null; grade: number | null; completedAt: string | null }>;
  finalGrade: number | null;
  finalGradeApprovedAt: string | null;
  signatures: Array<{ role: string; name: string | null; signedAt: string | null }>;
  generatedAt: string;
}

// ─── Per-student evaluation form (see server's evaluationFormController.ts) ──
export interface EvaluationFormComponent {
  key: string;
  labelHe: string;
  labelEn: string;
  maxScore: number;
  groupHe?: string;
  groupEn?: string;
}

export interface EvaluationFormSignature {
  signerName: string;
  role: 'supervisor' | 'examiner' | 'coordinator';
  positionHe: string;
  positionEn: string;
  facultyId: string;
  facultyNameHe: string;
  facultyNameEn: string;
  signedAt: string;
  code: string;
  /** False when the signature or any score it covers changed after signing. */
  valid: boolean;
}

/** One staff signature line on a finished form (see formSignoffs.ts). */
export interface FormSignoffLine {
  role: string;
  labelHe: string;
  labelEn: string;
  signature: EvaluationFormSignature | null;
  canSign: boolean;
}

export interface EvaluationFormSection {
  milestoneId: string;
  nameHe: string;
  nameEn: string;
  type: string;
  /** This milestone's share of the project's final grade. */
  percent: number;
  totalsDisplay: 'points' | 'weighted';
  formLayout: 'criteria' | 'graderColumns';
  rubrics: Array<{
    kind: 'supervisorEvaluation' | 'examinerDefenseEvaluation' | 'examinerProjectEvaluation';
    giver: 'supervisor' | 'examiner';
    weight: number;
    percentOfTotal: number;
    percentPerGrader: number;
    components: EvaluationFormComponent[];
  }>;
  viewer: {
    role: 'supervisor' | 'examiner' | null;
    canEdit: boolean;
    lockedReasonHe: string | null;
    lockedReasonEn: string | null;
    positionHe: string | null;
    positionEn: string | null;
    /** This viewer's place on the examiner panel, -1 when not on it. */
    examinerIndex: number;
  };
  /** scores: studentId -> componentKey -> score; null when hidden from this viewer. */
  supervisor: {
    uid: string;
    name: string;
    submitted: boolean;
    submittedAt: string | null;
    scores: Record<string, Record<string, number>> | null;
    comment: string | null;
    signature: EvaluationFormSignature | null;
  };
  examiners: Array<{
    uid: string;
    name: string;
    positionHe: string;
    positionEn: string;
    submitted: boolean;
    submittedAt: string | null;
    scores: Record<string, Record<string, number>> | null;
    comment: string | null;
    signature: EvaluationFormSignature | null;
  }>;
  totals: Array<{
    studentId: string;
    points: number | null;
    maxPoints: number;
    milestoneGrade: number | null;
    contribution: number | null;
  }>;
  gradeApproved: boolean;
  gradeOverrideStatus: 'pending' | 'approved' | 'rejected' | null;
  formSignoffs: FormSignoffLine[];
  approvals: { supervisor: EvaluationFormSignature | null; coordinator: EvaluationFormSignature | null };
}

export interface EvaluationFormView {
  milestoneId: string;
  projectId: string | null;
  facultyId: string;
  titleHe: string;
  titleEn: string;
  header: Array<{ key: string; labelHe: string; labelEn: string; value: string | null }>;
  students: Array<{ id: string; name: string; idNumber: string | null }>;
  viewerIsStaff: boolean;
  /** One per milestone of the form (a form split across milestones has several). */
  sections: EvaluationFormSection[];
  studentTotals: Array<{
    studentId: string;
    otherMilestones: Array<{ type: string; nameHe: string; nameEn: string; percent: number; grade: number | null; comment: string | null }>;
    projectFinalGrade: number | null;
    /** False while it's computed from grades that aren't approved yet. */
    projectFinalGradeIsFinal: boolean;
  }>;
}

// ─── Examiner opinion form (see server's services/examinerOpinion.ts) ────────
export interface ExaminerOpinionChoice { value: string; labelHe: string; labelEn: string }

export interface ExaminerOpinionEntry {
  conclusion: string;
  confidentiality: string;
  opinion: string;
  /** Only for staff and the examiner themself. */
  confidentialOpinion: string | null;
  institution: string | null;
  examinerName?: string;
  fileUrls: string[];
  uploadedFormUrl: string | null;
  submittedAt: string;
  round: number;
  signature: (EvaluationFormSignature) | null;
  /** True when the supervisor sees it without the examiner's name. */
  signedAnonymously: boolean;
}

export interface ExaminerOpinionView {
  milestoneId: string;
  titleHe: string;
  titleEn: string;
  header: Array<{ key: string; labelHe: string; labelEn: string; value: string | null; valueEn: string | null }>;
  conclusions: Array<ExaminerOpinionChoice & { outcome: 'continue' | 'revise' | 'reject' }>;
  confidentialityOptions: Array<ExaminerOpinionChoice & { effect: 'none' | 'hide_name' | 'hide_marked' }>;
  round: number;
  viewer: {
    kind: 'examiner' | 'supervisor' | 'staff';
    canEdit: boolean;
    lockedReasonHe: string | null;
    lockedReasonEn: string | null;
    defaultName: string | null;
    defaultInstitution: string;
  };
  examiners: Array<{ index: number; submitted: boolean; isSelf: boolean; key: string | null; name: string | null; opinion: ExaminerOpinionEntry | null }>;
  outcome: { result: 'continue' | 'revise' | 'reject'; decidedAt: string; round: number } | null;
  sendBack: { at: string; note: string; round: number } | null;
  finalGrade: number | null;
  finalGradeByStudent: Record<string, number> | null;
  gradeApproved: boolean;
  students: Array<{ id: string; name: string }>;
  history: Array<ExaminerOpinionEntry>;
  /** Absent on an external examiner's view. */
  formSignoffs?: FormSignoffLine[];
}

export interface ExaminerOpinionParseResult {
  prefill: { conclusion: string | null; confidentiality: string | null; examinerName: string; institution: string; extraText: string };
  uploadedFormUrl: string;
}

export interface ThesisOpinionQueueItem {
  milestoneId: string;
  projectId: string | null;
  projectTitleHe: string;
  projectTitleEn: string;
  students: Array<{ id: string; name: string }>;
  outcome: 'continue' | 'revise' | 'reject';
  decidedAt: string | null;
  round: number;
  examinerCount: number;
}

// ── CS M.Sc. thesis exam — see server's services/thesisExam.ts ─────────────
export type ThesisExamStatus =
  | 'exam_nomination' | 'exam_nomination_review' | 'exam_availability' | 'exam_date_coordinator'
  | 'exam_date_review' | 'exam_date_final_review' | 'exam_scheduled' | 'exam_committee_review'
  | 'exam_grades_pending' | 'exam_grade_review' | 'exam_grade_denied' | 'exam_returned_to_supervisor'
  | 'exam_coordinator_approval' | 'exam_completed' | 'exam_supervisor_fix' | 'exam_fix_committee_review'
  | 'exam_signatures';
export type ThesisExamAction = 'nominate' | 'review_nomination' | 'availability' | 'late_entry' | 'set_date' | 'review_date' | 'form' | 'view_forms' | 'supervisor_grade' | 'review_final_grade' | 'final_approval' | 'supervisor_fix' | 'fix_opinion' | 'fix_decide'
  | 'chair_form' | 'sign' | 'unsigned_examiners';
/** A committee member's / the chairman's answer on a supervisor's grade fix. */
export type ThesisExamFixVote = 'approve' | 'reject';
/** How the final grade is made — every template milestone with its weight
 *  and each student's grade on it, and the weighted result. */
export interface ThesisExamGradeBreakdown {
  computedAt: string;
  students: Array<{ id: string; name: string }>;
  rows: Array<{ type: string; nameHe: string; nameEn: string; percent: number; isExam: boolean; grades: Record<string, number | null> }>;
  exam: { research: number | null; writing: number | null; defense: number | null; examGrade: number | null };
  finalGradeByStudent: Record<string, number | null>;
  missing: Array<{ he: string; en: string }>;
}
export interface ThesisExamAvailabilityEntry { date: string; from: string; to: string }
export interface ThesisExamSlot { date: string; from: string; to: string }
export type ThesisExamNomineeInput =
  | { type: 'internal'; uid: string }
  | { type: 'external'; name: string; email: string; institution?: string };
/** Staff oversight of one exam (GET /api/thesis-exam/:milestoneId/overview). */
export interface ThesisExamOverview {
  status: ThesisExamStatus;
  requiredExaminers: number;
  /** email / accessEmailSent only for coordinator-tier viewers (incl. system_admin). */
  examiners: Array<{ name: string; type: 'internal' | 'external'; institution: string | null; email: string | null; accessEmailSent: boolean | null }>;
  examinersApproved: boolean;
  availabilityRound: number;
  window: { start: string; end: string } | null;
  /** Submit deadline of the current round (48h rule); null on older rounds. */
  pickDeadline: string | null;
  /** While the administrative coordinator may enter late participants' dates. */
  lateEntryDeadline: string | null;
  /** Left out of the match after the coordinator's 24h. */
  excludedNames: string[];
  coordinatorTask: 'set_date' | 'set_hours' | null;
  /** The common window the coordinator is setting hours in. */
  hoursWindow: ThesisExamSlot | null;
  /** Only while dates are being picked (exam_availability). */
  participants: Array<{ name: string; roles: Array<'student' | 'supervisor' | 'committee' | 'examiner'>; submitted: boolean }>;
}
export interface ThesisExamCard {
  milestoneId: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  studentNames: string[];
  supervisorName: string;
  status: ThesisExamStatus;
  actions: ThesisExamAction[];
  myRoles: { student: boolean; supervisor: boolean; examiner: boolean; committee: boolean; gradSchoolHead: boolean; programHead: boolean; adminCoordinator: boolean };
  nomination: { examiners: Array<{ type: 'internal' | 'external'; name: string; email: string | null; institution: string | null }>; submittedByName: string; submittedAt: string } | null;
  lastNominationRejection: { reason: string; decidedByName: string; decidedAt: string } | null;
  examinerNames: string[];
  availabilityRound: number;
  window: { start: string; end: string } | null;
  myAvailability: ThesisExamAvailabilityEntry[] | null;
  participantCount: number;
  submittedCount: number;
  pendingParticipants: Array<{ name: string; roles: string[] }>;
  /** Submit deadline of the current round (48h rule); null on older rounds. */
  pickDeadline: string | null;
  /** Set while the administrative coordinator may enter late participants' dates. */
  lateEntryDeadline: string | null;
  /** Administrative coordinator only, during late entry: who to call. */
  lateParticipants: Array<{ index: number; name: string; roles: string[]; email: string | null; phone: string | null }>;
  /** Staff only — left out of the match after the coordinator's 24h. */
  excludedNames: string[];
  proposedSlot: ThesisExamSlot | null;
  /** Where the proposed time came from — the system's match or the administrative coordinator. */
  slotSource: 'matched' | 'coordinator';
  /** In exam_date_coordinator: 'set_hours' — a common window was found
   *  (hoursWindow) and the coordinator sets the exam hours inside it;
   *  'set_date' — no common time, she sets date and hours. */
  coordinatorTask: 'set_date' | 'set_hours' | null;
  hoursWindow: ThesisExamSlot | null;
  /** True when the caller only reaches this exam through the system_admin
   *  override — its steps aren't their job (no alert). */
  viaSystemAdminOnly?: boolean;
  /** Everyone's picks — only for the administrative coordinator setting the time. */
  availabilityPicks: Array<{ name: string; roles: string[]; entries: ThesisExamAvailabilityEntry[] }>;
  remainingSlots: number | null;
  rejectedSlots: Array<{ slot: ThesisExamSlot; by: 'program_head' | 'grad_school_head'; byName: string; reason: string; at: string }>;
  schedule: ThesisExamSlot | null;
  formsSubmittedCount: number;
  examinerCount: number;
  myFormSubmitted: boolean;
  supervisorGradeGiven?: boolean;
  /** The supervisor (exam chairman) sent the exam form. */
  chairFormSubmitted?: boolean;
  /** This examiner already signed the chairman's form. */
  mySignatureGiven?: boolean;
  signedCount?: number;
  /** In exam_signatures: who hasn't signed. Contact details for the
   *  administrative coordinator only; alertedAt = the urgent alert went out. */
  unsignedExaminers?: Array<{ name: string; email: string | null; phone: string | null; institution: string | null; external: boolean; alertedAt: string | null }>;
  formOpen: boolean;
  /** Supervisor, grad school head, program head, administrative coordinator only. */
  gradeBreakdown: ThesisExamGradeBreakdown | null;
  gradeReview: { decision: 'approve' | 'deny'; reason: string; byName: string; at: string } | null;
  finalApproval: { byName: string; at: string; note: string } | null;
  /** A student's own final grade, once finally approved. */
  myFinalGrade: number | null;
  /** After a denial: the request to the supervisor and, once sent, the fix
   *  (supervisor, heads, coordinator, and the committee while it reviews). */
  supervisorFix: {
    round: number;
    requestedBy: 'grad_school_head' | 'committee';
    requestedByName: string;
    reason: string;
    requestedAt: string;
    previousResearch: number | null;
    newResearch: number | null;
    note: string;
    submittedAt: string | null;
  } | null;
  /** The committee's review of the fix — every member but the chairman
   *  gives an opinion, then the chairman decides. */
  fixCommittee: {
    chairmanName: string | null;
    isChairman: boolean;
    members: Array<{ name: string; isMe: boolean; opinion: { result: ThesisExamFixVote; note: string; at: string } | null }>;
    missingNames: string[];
  } | null;
  /** minPassingFinalGrade: below it, an approved grade returns to the supervisor. */
  rules: { examinerCount: number; datesPerParticipant: number; windowDays: number; minExamMinutes: number; minPassingFinalGrade: number | null };
}
/** The chairman's (supervisor's) exam form: research, writing, defense 1–100. */
export interface ThesisExamChairFormInput {
  components: Record<string, number>;
  comments: string;
}
export interface ThesisExamSignatureInfo { code: string; signerName: string; signedAt: string; positionHe: string; positionEn: string }
export interface ThesisExamChairForm {
  research: number;
  writing: number | null;
  defense: number | null;
  finalGrade: number | null;
  comments: string;
  chairName: string;
  submittedAt: string;
  signature: ThesisExamSignatureInfo;
}
export interface ThesisExamSubmittedForm {
  examinerName: string;
  external: boolean;
  ratings: Record<string, number>;
  comments: string;
  /** Only the examiner-owned components (writing). */
  components: Record<string, number>;
  /** This examiner's share of the defense component: mean(q1..q5) × 10. */
  defenseContribution: number;
  submittedAt: string;
  signature: { code: string; signerName: string; signedAt: string; positionHe: string; positionEn: string };
}
export interface ThesisExamSupervisorGrade {
  research: number;
  supervisorName: string;
  submittedAt: string;
  signature: { code: string; signerName: string; signedAt: string; positionHe: string; positionEn: string };
}
export interface ThesisExamGradeSummary {
  research: number | null;
  writing: number | null;
  defense: number | null;
  finalGrade: number | null;
}
export interface ThesisExamFormView {
  milestoneId: string;
  form: {
    titleHe: string;
    titleEn: string;
    ratingScale: { min: number; max: number; minLabelHe: string; maxLabelHe: string; minLabelEn: string; maxLabelEn: string };
    questions: Array<{ key: string; labelHe: string; labelEn: string }>;
    /** Every component is filled by the exam's chairman (the supervisor); noteHe/En says how it is set. */
    gradeComponents: Array<{ key: string; labelHe: string; labelEn: string; weight: number; source: 'chair'; noteHe: string; noteEn: string }>;
    gradeKey: Array<{ range: string; statusHe: string; statusEn: string; publicationHe: string; publicationEn: string }>;
  };
  header: Array<{ key: string; labelHe: string; labelEn: string; value: string | null }>;
  status: ThesisExamStatus;
  canEdit: boolean;
  /** An examiner who may sign the chairman's form now. */
  canSign: boolean;
  /** Older exams only: the supervisor's separate research grade is open. */
  legacyResearchOpen: boolean;
  lockedReasonHe: string | null;
  lockedReasonEn: string | null;
  /** The chairman's form, once sent. */
  chair: ThesisExamChairForm | null;
  signatures: Array<{ index: number; name: string; signed: boolean; signedAt: string | null; signature: ThesisExamSignatureInfo | null; isMe: boolean }>;
  signedCount: number;
  /** Older exam — the examiners filled their own forms (mine / all / summary). */
  legacy: boolean;
  submittedCount: number;
  examinerCount: number;
  viewerKind: 'examiner' | 'supervisor' | 'reviewer';
  mine: ThesisExamSubmittedForm | null;
  supervisorGrade: ThesisExamSupervisorGrade | null;
  summary: ThesisExamGradeSummary | null;
  all: Array<{ index: number; name: string; submitted: boolean; form: ThesisExamSubmittedForm | null }> | null;
}

/** GET /api/users/me/confirm-details (server services/placeholderUsers.ts). */
export interface MyConfirmDetails {
  needsConfirmation: boolean;
  isStaff: boolean;
  displayNameHe: string;
  displayNameEn: string;
  editableNames: boolean;
  email: string;
  studentId: string | null;
  facultyId: string | null;
  facultyLabelHe: string | null;
  degreeType: string | null;
  major: string | null;
  programLabelHe: string | null;
  roles: string[];
  projects: Array<{ id: string; titleHe: string; titleEn: string; projectType: string | null; supervisorName: string | null; role: 'student' | 'supervisor' | 'secondary_supervisor' }>;
}
