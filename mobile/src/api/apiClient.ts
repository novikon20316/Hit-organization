// src/api/apiClient.ts
import axios, { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { Alert, Platform } from 'react-native';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { auth, appCheck } from '../firebase/firebase';
import { getToken as getAppCheckToken } from 'firebase/app-check';
import { signOut } from 'firebase/auth';
import { reportClientError, reportTransportFailure } from './errorReporting';
import { getCurrentLang } from './currentLang';
import { configureConnectivity, markOnline, checkConnection, waitForConnection } from './connectivity';

declare module 'axios' {
  interface InternalAxiosRequestConfig {
    /** Set by the request interceptor below — see the error interceptor. */
    startedAt?: number;
    /** How many times the error interceptor has re-sent this request. */
    retryCount?: number;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

function getBaseUrl(): string {
  // Always hit the deployed server (value baked in via app.json extra) —
  // dev client and production builds alike. Previously this derived
  // http://<LAN-IP>:5000 from Metro's hostUri whenever a dev client was
  // connected, silently ignoring apiUrl and requiring a local `npm run dev`
  // server to be running; that's gone now that the deployed backend (Firebase
  // Hosting, which rewrites /api/** to the Cloud Run "api" service) is used
  // for day-to-day testing.
  const configuredApiUrl = Constants.expoConfig?.extra?.apiUrl as string | undefined;
  if (configuredApiUrl) return configuredApiUrl;

  // Last resort emulator fallback (only reachable if apiUrl is ever unset)
  return Platform.OS === 'android'
    ? 'http://10.0.2.2:5000'
    : 'http://127.0.0.1:5000';
}

const SERVER_URL = getBaseUrl();
configureConnectivity(SERVER_URL);

// Requests re-sent automatically when they get no answer at all (offline,
// dropped connection): reads, and uploads whose only effect is storing a
// file and returning its id — a duplicate there leaves an unused file, never
// a duplicate submission or message. Every other write fails as before, and
// the offline banner tells the user why.
const RETRYABLE_UPLOAD_PATHS = new Set([
  '/api/chats/upload-image',
  '/api/chats/upload-file',
  '/api/users/photo',
  '/api/supervisor/projects/upload-file',
]);
const MAX_RETRIES = 2;
const OFFLINE_WAIT_MS = 30_000;

function isRetryable(config: InternalAxiosRequestConfig | undefined): boolean {
  if (!config) return false;
  const method = (config.method ?? 'get').toLowerCase();
  if (method === 'get' || method === 'head') return true;
  const path = (config.url ?? '').split('?')[0] ?? '';
  return method === 'post' && RETRYABLE_UPLOAD_PATHS.has(path);
}

// Current route, kept in sync by app/_layout.tsx. The 403 2FA redirects below
// fire for *any* rejected request — including background ones like the 25s
// presence heartbeat — so without this they re-`replace` the 2FA screen the
// user is already on, remounting it and wiping the code being typed.
let currentPathname = '';
export function setCurrentPathname(path: string): void {
  currentPathname = path;
}
/** '/(auth)/verify2fa' → '/verify2fa' (usePathname() never includes groups). */
export function stripRouteGroups(path: string): string {
  return path.replace(/\/\([^/]+\)/g, '') || '/';
}
function isOnRoute(name: string): boolean {
  return stripRouteGroups(currentPathname) === `/${name}`;
}

export function getApiBaseUrl(): string {
  return SERVER_URL;
}


// Research proposal approval form (server: services/proposalApprovalForm.ts).
export type ProposalApprovalSectionRole = 'supervisor' | 'program_head' | 'grad_school_head';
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
  currentRole: ProposalApprovalSectionRole | null;
  canSign: boolean;
  autoFill: {
    studentFirstName: string;
    studentLastName: string;
    studentIdNumber: string;
    academicUnitHe: string;
    titleHe: string;
    titleEn: string;
    workType: 'thesis';
    supervisorName: string;
    coSupervisorName: string | null;
  };
  sections: {
    supervisor?: { answers: { rank: string; affiliation: string; coSupervisorRank: string; coSupervisorAffiliation: string; agreed: boolean }; signature: ProposalApprovalSignature };
    program_head?: { answers: { revisedPerReviewers: boolean }; signature: ProposalApprovalSignature };
    grad_school_head?: { answers: { comments: string }; signature: ProposalApprovalSignature };
  };
  validity: Partial<Record<ProposalApprovalSectionRole, boolean>>;
  lastReturn: { byRole: ProposalApprovalSectionRole; byName: string; reason: string; at: string } | null;
  finalApprovalDate: string | null;
}

export type ThesisClosingPublicationOutcome = 'published' | 'accepted' | 'under_review' | 'other_output' | 'none';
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
export interface ThesisClosingFormView {
  projectId: string;
  viewer: 'supervisor' | 'staff';
  projectTitle: string;
  status: 'not_available' | 'open' | 'submitted';
  canSubmit: boolean;
  autoFill?: {
    studentNames: string[];
    supervisorNames: string[];
    thesisTitle: string;
    completionDate: string | null;
    examiners: Array<{ name: string; institution: string }>;
    finalGrade: number | null;
  };
  answers?: ThesisClosingAnswers;
  signature?: { signerName: string; positionHe: string; positionEn: string; facultyNameHe: string; facultyNameEn: string; signedAt: string; code: string };
  signatureValid?: boolean;
  submittedAt?: string | null;
}

class ApiClient {
  private api: AxiosInstance;

  constructor() {
    this.api = axios.create({
      baseURL: SERVER_URL,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Accept':       'application/json',
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    // ── Request interceptor: attach fresh Firebase ID token ──────────────────
    this.api.interceptors.request.use(
      async (config: InternalAxiosRequestConfig) => {
        try {
          const currentUser = auth.currentUser;
          if (currentUser) {
            const idToken = await currentUser.getIdToken(true);
            config.headers.Authorization = `Bearer ${idToken}`;
          } else {
          }
        } catch {}
        if (appCheck) {
          try {
            const { token } = await getAppCheckToken(appCheck);
            config.headers['X-Firebase-AppCheck'] = token;
          } catch {}
        }
        // Lets server/src/middleware/auth.ts enforce mobile's own
        // maintenance flag on every request — separate from web's (see
        // server/src/services/maintenanceStatus.ts).
        config.headers['X-Client-Platform'] = 'mobile';
        // Lets the server localize error/response text — mobile has no
        // separate language toggle of its own, so this mirrors the account's
        // stored language field (see src/api/currentLang.ts).
        config.headers['X-Lang'] = getCurrentLang();
        // Read back in the error interceptor to spot a timeout that only
        // "fired" because the device was asleep.
        config.startedAt = Date.now();
        return config;
      },
      (error) => Promise.reject(error)
    );

    // ── Response interceptor: handle { success: false } soft errors ──────────
    //
    // The backend returns HTTP 200 with { success: false, message } for
    // non-critical failures (e.g. a Firestore write that failed after auth passed).
    // This interceptor catches those in one place so no screen needs to check for it.
    //
    // Real HTTP error codes (401, 403, 404, 400) are NOT caught here —
    // they still throw so the app can handle them structurally (e.g. redirect to login).
    this.api.interceptors.response.use(
      (response) => {
        markOnline();
        const data = response.data;

        // Only trigger for objects that explicitly set success: false
        if (
          data !== null &&
          typeof data === 'object' &&
          !Array.isArray(data) &&           // don't interfere with feed arrays
          data.success === false &&
          typeof data.message === 'string'
        ) {

          Alert.alert(
            'שגיאה / Error',
            data.message,
            [{ text: 'OK', style: 'default' }]
          );
        }

        // Always return the response so the calling code still gets its data
        return response;
      },
      async (error) => {
        if (error.response) markOnline();

        // No answer at all — check whether the device is offline, and re-send
        // a safe request once the connection is back (see isRetryable).
        if (!error.response && !axios.isCancel(error)) {
          const reachable = await checkConnection();
          const config = error.config as InternalAxiosRequestConfig | undefined;
          if (config && isRetryable(config) && (config.retryCount ?? 0) < MAX_RETRIES) {
            config.retryCount = (config.retryCount ?? 0) + 1;
            if (reachable) await new Promise((r) => setTimeout(r, 1_500 * config.retryCount!));
            else await waitForConnection(OFFLINE_WAIT_MS);
            return this.api.request(config);
          }
        }

        // Maintenance flipped on mid-session (useMaintenanceCheck only
        // checks once, at login/2FA) — bounce to the same /maintenance
        // screen a fresh login would've redirected to, instead of letting
        // a raw 503 surface on whatever screen happened to be mid-request.
        if (error.response?.status === 503 && error.response?.data?.error === 'MAINTENANCE_ACTIVE') {
          const { title, endsAt } = error.response.data;
          try {
            router.replace({
              pathname: '/maintenance',
              params: { title: title ?? '', endsAt: endsAt ?? '' },
            } as any);
          } catch {}
        }

        // 2FA-enforcement deadline passed (server/src/services/
        // twoFactorEnforcement.ts) and this account still hasn't set it up —
        // bounce to the same forced QR-setup screen app/_layout.tsx's own
        // re-check effect uses. /(auth)/setup2fa's own calls (2fa/setup,
        // 2fa/verify) are server-side allowlisted, so this never loops.
        if (error.response?.status === 403 && error.response?.data?.error === 'TWO_FACTOR_REQUIRED' && !isOnRoute('setup2fa')) {
          try {
            router.replace('/(auth)/setup2fa' as any);
          } catch {}
        }

        // 2FA is on but this sign-in session hasn't entered its code yet —
        // checked by the server (server/src/services/twoFactorSessions.ts).
        if (error.response?.status === 403 && error.response?.data?.error === 'TWO_FACTOR_VERIFICATION_REQUIRED' && !isOnRoute('verify2fa')) {
          try {
            router.replace('/(auth)/verify2fa' as any);
          } catch {}
        }

        // Session signed in before the account's last password change
        // (server/src/middleware/auth.ts's tokensValidAfterMs), or a
        // system_admin sign-in older than 12 hours (ADMIN_MAX_SESSION_AGE_MS
        // there) — sign out locally and return to login.
        if (error.response?.status === 401 && error.response?.data?.error === 'SESSION_REVOKED') {
          signOut(auth).catch(() => {});
          try {
            router.replace('/(auth)/login' as any);
          } catch {}
        }
        // No error.response at all means the request never got a reply —
        // either the 15s timeout above fired (error.code === 'ECONNABORTED')
        // or the device genuinely couldn't reach the server (no connectivity,
        // DNS failure, etc.) — both are exactly what system_admin needs to
        // hear about. A real HTTP error (4xx/5xx) — reported only for 5xx,
        // since 4xx is normal business-logic rejection, not a system problem.
        // Filtered for this-device-only causes (app backgrounded/just
        // resumed, sleep, multi-endpoint connectivity loss) — see
        // errorReporting.ts. A deliberate cancel (axios.isCancel) is the
        // caller's choice, not a failure at all.
        if (!error.response) {
          if (!axios.isCancel(error)) {
            reportTransportFailure({
              kind: error.code === 'ECONNABORTED' ? 'api_timeout' : 'network_failure',
              message: error.message || 'Request failed with no response',
              route: error.config?.url ?? null,
              method: error.config?.method ?? null,
              startedAt: error.config?.startedAt,
              timeoutMs: error.config?.timeout || REQUEST_TIMEOUT_MS,
            });
          }
        } else if (error.response.status >= 500) {
          const startedAt = error.config?.startedAt;
          reportClientError({
            kind: 'network_failure',
            message: `HTTP ${error.response.status} from ${error.config?.url}`,
            route: error.config?.url,
            context: {
              method: error.config?.method ?? null,
              httpStatus: error.response.status,
              durationMs: startedAt !== undefined ? Date.now() - startedAt : null,
            },
          });
        }

        // Real HTTP errors (4xx / 5xx / network timeout) — let them propagate
        // so the app can handle auth failures, redirects, etc. as before.
        return Promise.reject(error);
      }
    );
  }

  // ─── Base HTTP methods ────────────────────────────────────────────────────

  public async get<T = any>(url: string, config?: any) {
    return this.api.get<T>(url, config);
  }

  public async post<T = any>(url: string, data?: any, config?: any) {
    return this.api.post<T>(url, data, config);
  }

  public async put<T = any>(url: string, data?: any, config?: any) {
    return this.api.put<T>(url, data, config);
  }

  public async patch<T = any>(url: string, data?: any, config?: any) {
    return this.api.patch<T>(url, data, config);
  }

  public async delete<T = any>(url: string, config?: any) {
    return this.api.delete<T>(url, config);
  }

  // ─── 1. USER ENDPOINTS ───────────────────────────────────────────────────

  async syncUserProfile(profileData: {
    newUid:         string;
    email:          string;
    displayNameHe:  string;
    displayNameEn:  string;
    role:           'student' | 'supervisor' | 'examiner' | 'coordinator' | 'faculty_admin' | 'system_admin';
    facultyId:      string;
    degreeType?:    'bachelors' | 'masters' | null;
    yearOfStudy?:   number | null;
    major?:         string | null;
    studentId?:     string | null;
  }) {
    const response = await this.api.post('/api/users/sync', profileData);
    return response.data;
  }

  // ─── 2. MILESTONE ENDPOINTS ───────────────────────────────────────────────

  async submitMilestone(milestoneId: string, formData: FormData) {
    const response = await this.api.post(
      `/api/milestones/${milestoneId}/submit`,
      formData,
      {
        headers:          { 'Content-Type': 'multipart/form-data' },
        transformRequest: (data) => data,
      }
    );
    return response.data;
  }

  async getMilestones(params: {
    projectId?:    string;
    supervisorId?: string;
    studentId?:    string;
    facultyId?:    string;
    statusFilter?: string[];
  }) {
    const response = await this.api.get('/api/milestones', { params });
    return response.data;
  }

  // ─── 3. NOTIFICATION ENDPOINTS ───────────────────────────────────────────

  async triggerNotification(payload: {
    recipientUid: string;
    title:        string;
    body:         string;
    data?:        Record<string, any>;
  }) {
    const response = await this.api.post('/api/notifications/trigger', payload);
    return response.data;
  }

  async markNotificationRead(notificationId: string) {
    const response = await this.api.patch(`/api/notifications/${notificationId}/read`);
    return response.data;
  }

  /** Clears the unread count for one tab's badge — bulk-marks read every
   *  unread notification whose targetScreen is one of `targetScreens` and
   *  that was sent for `role` (or for no particular role). */
  async markNotificationsRead(targetScreens: string[], role?: string) {
    const response = await this.api.post('/api/notifications/mark-read', { targetScreens, ...(role ? { role } : {}) });
    return response.data;
  }

  async reconcileTasks() {
    const response = await this.api.post('/api/notifications/reconcile-tasks');
    return response.data;
  }

  // ─── 4. LOGIN SECURITY ENDPOINTS ─────────────────────────────────────────
  // All three are public/unauthenticated server-side (see server/src/routes/
  // loginSecurity.ts) — a failed login has no token to attach.

  /** Called right after catching a client-side wrong-password error. */
  async reportFailedLogin(email: string, password: string): Promise<{ locked: boolean }> {
    const response = await this.api.post('/api/auth/report-failed-login', { email, password });
    return response.data;
  }

  async getLoginSecurityIncident(code: string) {
    const response = await this.api.get(`/api/auth/login-security/${encodeURIComponent(code)}`);
    return response.data;
  }

  async confirmLoginSecurityIncident(code: string, decision: 'owner' | 'attacker') {
    const response = await this.api.post(`/api/auth/login-security/${encodeURIComponent(code)}/confirm`, { decision });
    return response.data;
  }

  // ─── 4b. LOGIN SECURITY — system_admin panel view ────────────────────────
  /** Accounts currently disabled by the 3-strikes failed-login flow, still
   *  awaiting either the owner's own email link or an admin lifting it. */
  async getLockedUsers() {
    const response = await this.api.get('/api/admin/login-security/locked');
    return response.data as { lockouts: Array<{ code: string; uid: string; email: string; displayName: string; ip: string; location: string; createdAt: string }> };
  }

  /** Re-enables the account, issues + emails a fresh temp password, clears
   *  the incident — same effect as the owner's own "yes, this was me" link. */
  async liftLoginLockout(code: string) {
    const response = await this.api.post(`/api/admin/login-security/${encodeURIComponent(code)}/lift`);
    return response.data as { success: boolean; message: string };
  }

  // ─── 5. GRADE HISTORY — read-only over `grades` + `auditLog` ─────────────
  async getProjectGradeHistory(projectId: string) {
    const response = await this.api.get(`/api/grades/history/${projectId}`);
    return response.data;
  }

  // ─── 5b. PROJECT RECORDS — permanent, read-only per-project timeline
  // (milestones + grades + examiners + messages + lifecycle events); see
  // server/src/services/projectRecords.ts ──────────────────────────────────
  async getProjectRecord(projectId: string) {
    const response = await this.api.get(`/api/project-records/${projectId}`);
    return response.data as {
      project: {
        id: string; titleHe: string; titleEn: string; supervisorId: string | null; status: string | null; recordNumber: string | null;
        /** Currently enrolled students. */
        students?: Array<{ id: string; displayName: string | null }>;
      };
      entries: Array<{
        id: string; type: string; actorId: string; actorRole: string;
        actorDisplayName: string | null; data: Record<string, unknown> | null; timestamp: string | null;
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
    };
  }

  /** system_admin-only break-glass correction — see
   *  projectRecordsController.ts's editProjectRecordEntry. A reason is
   *  mandatory. */
  async editProjectRecordEntry(entryId: string, data: Record<string, unknown>, reason: string) {
    const response = await this.api.patch(`/api/project-records/entries/${entryId}`, { data, reason });
    return response.data as { success: boolean };
  }

  /** system_admin-only soft-delete — reversible via
   *  restoreProjectRecordEntry below. */
  async deleteProjectRecordEntry(entryId: string, reason: string) {
    const response = await this.api.delete(`/api/project-records/entries/${entryId}`, { data: { reason } });
    return response.data as { success: boolean };
  }

  async restoreProjectRecordEntry(entryId: string) {
    const response = await this.api.post(`/api/project-records/entries/${entryId}/restore`);
    return response.data as { success: boolean };
  }

  /** system_admin-only override of a project's permanent record number. */
  async updateProjectRecordNumber(projectId: string, recordNumber: string, reason: string) {
    const response = await this.api.patch(`/api/project-records/${projectId}/record-number`, { recordNumber, reason });
    return response.data as { success: boolean; recordNumber: string };
  }

  async getMyProjectRecords() {
    const response = await this.api.get('/api/project-records/my-projects');
    return response.data as { projects: Array<{
      id: string; titleHe: string; titleEn: string; status: string | null;
      supervisorId: string | null; enrolledStudentCount: number; recordNumber: string | null;
    }> };
  }

  /** Mirrors web's apiClient.getCoordinatorStatistics's supervisorPaymentRates
   *  + supervisorCreditPoints fields — used only by the standalone Supervisor
   *  Credit Points screen (mobile has no Statistics screen at all, see
   *  constants/adminMenu.ts's comment), so the other statistics fields
   *  aren't typed here. */
  async getSupervisorCreditPointsData() {
    const response = await this.api.get('/api/project-coordinator/statistics');
    return response.data as {
      noScopeAssigned?: boolean;
      allowedFacultyIds: string[];
      supervisorPaymentRates: Record<string, Record<'msc_thesis' | 'msc_project' | 'bsc_project', number | null>>;
      supervisorCreditPoints: Array<{
        facultyId: string; supervisorId: string; supervisorName: string;
        counts: Record<'msc_thesis' | 'msc_project' | 'bsc_project', number>;
        totalPoints: number; incompleteRates: boolean;
      }>;
    };
  }

  async updateSupervisorPaymentRates(rates: Record<string, Record<'msc_thesis' | 'msc_project' | 'bsc_project', number | null>>) {
    const response = await this.api.put('/api/project-coordinator/supervisor-payment-rates', { rates });
    return response.data as { rates: typeof rates };
  }

  async getScopedSupervisorsForRecords() {
    const response = await this.api.get('/api/project-records/supervisors');
    return response.data as {
      supervisors: Array<{
        id: string; displayName: string; email: string; facultyId: string;
        lastLoginAt: string | null;
        lastLoginPlatform: 'web' | 'mobile' | null;
        lastLogoutAt: string | null;
        lastLogoutPlatform: 'web' | 'mobile' | null;
        pendingReviewCount: number;
        oldestPendingSubmittedAt: string | null;
      }>
    };
  }

  async getSupervisorProjectRecords(supervisorId: string) {
    const response = await this.api.get(`/api/project-records/supervisors/${supervisorId}/projects`);
    return response.data as { projects: Array<{
      id: string; titleHe: string; titleEn: string; status: string | null;
      supervisorId: string | null; enrolledStudentCount: number; recordNumber: string | null;
    }> };
  }

  async getFacultyTaxonomyForRecords() {
    const response = await this.api.get('/api/project-records/faculties');
    return response.data as { faculties: Array<{ facultyId: string; majors: string[] }> };
  }

  // ─── 6. PROJECT ERASURE/ARCHIVE PROTOCOL ─────────────────────────────────
  // See server/src/services/projectErasure.ts. Supervisors request; only
  // coordinator/system_admin may decide, erase directly, restore, or view
  // the archive.

  async requestProjectErasure(projectId: string, reason: string) {
    const response = await this.api.post(`/api/projects/${projectId}/request-erasure`, { reason });
    return response.data;
  }

  async listPendingErasureRequests() {
    const response = await this.api.get('/api/projects/erasure-requests/pending');
    return response.data as { requests: Array<{
      id: string; projectId: string; projectTitleHe: string; projectTitleEn: string;
      facultyId: string; requestedBy: string; requestedByRole: string; reason: string;
      status: 'pending' | 'approved' | 'rejected'; createdAt: string | null;
    }> };
  }

  async decideErasureRequest(requestId: string, decision: 'approved' | 'rejected', reason?: string) {
    const response = await this.api.post(`/api/projects/erasure-requests/${requestId}/decide`, { decision, reason });
    return response.data as { success: boolean };
  }

  async listArchivedProjects() {
    const response = await this.api.get('/api/projects/archived');
    return response.data as { projects: Array<{
      id: string; titleHe: string; titleEn: string; facultyId: string;
      supervisorId: string; supervisorName: string; enrolledStudentIds: string[];
      enrolledStudentNames: string[];
      deletedAt: string | null; erasedBy: string | null; milestones: any[];
    }> };
  }

  async restoreProject(projectId: string) {
    const response = await this.api.post(`/api/projects/${projectId}/restore`);
    return response.data as { success: boolean; message: string };
  }

  // ─── COMMITTEES — see server's committeeReviewController.ts /
  // parallelSignoffController.ts. Same endpoints web's /committees uses ────
  /** system_admin: every committee (with member names). */
  async listCommittees() {
    const response = await this.api.get('/api/committees');
    return response.data as { committees: CommitteeRecord[] };
  }

  /** With `committeeId` (a chairman editing their committee): only staff the
   *  save will accept, plus the committee's current members. */
  async listEligibleCommitteeMembers(facultyId?: string, committeeId?: string) {
    const params = { ...(facultyId ? { facultyId } : {}), ...(committeeId ? { committeeId } : {}) };
    const response = await this.api.get('/api/committees/eligible-members', { params });
    return response.data as { members: { id: string; displayName: string; email: string; role: string; facultyId: string }[] };
  }

  /** system_admin only — upserts the one committee for this combination. */
  async createCommittee(payload: { facultyId: string; major: string; degreeLevel: 'bachelors' | 'masters'; type: 'thesis' | 'final_project'; chairmanId?: string; memberIds: string[] }) {
    const response = await this.api.post('/api/committees', payload);
    return response.data as { success: boolean; id: string };
  }

  /** system_admin, or the committee's own chairman. */
  async updateCommittee(id: string, payload: { memberIds: string[]; chairmanId: string | null }) {
    const response = await this.api.put(`/api/committees/${id}`, payload);
    return response.data as { success: boolean };
  }

  async getMyCommittees() {
    const response = await this.api.get('/api/committees/mine');
    return response.data as { committees: CommitteeRecord[] };
  }

  // includeVoted: also return milestones you already voted on that still
  // await the chair — only the committees screen asks for these.
  async getMyPendingCommitteeReviews(opts?: { includeVoted?: boolean }) {
    const response = await this.api.get('/api/committees/mine/pending-reviews', { params: opts?.includeVoted ? { includeVoted: '1' } : undefined });
    return response.data as { reviews: CommitteePendingReview[] };
  }

  async getMyPendingChairDecisions() {
    const response = await this.api.get('/api/committees/mine/pending-chair-decisions');
    return response.data as { reviews: ChairDecisionPendingReview[] };
  }

  async getCommitteeReview(milestoneId: string) {
    const response = await this.api.get(`/api/milestones/${milestoneId}/committee-review`);
    return response.data as CommitteeReviewDetail;
  }

  async submitCommitteeVote(milestoneId: string, vote: 'approve' | 'reject', comment: string) {
    const response = await this.api.post(`/api/milestones/${milestoneId}/committee-vote`, { vote, comment });
    return response.data as { success: boolean };
  }

  async submitCommitteeDecision(milestoneId: string, decision: 'approve' | 'reject', comment: string, recipientId?: string) {
    const response = await this.api.post(`/api/milestones/${milestoneId}/committee-decision`, { decision, comment, ...(recipientId ? { recipientId } : {}) });
    return response.data as { success: boolean; message: string };
  }

  async getCommitteeDecisionRecipients(milestoneId: string) {
    const response = await this.api.get(`/api/milestones/${milestoneId}/committee-decision-recipients`);
    return response.data as { enabled: boolean; candidates: DecisionRecipientCandidate[] };
  }

  async submitCommitteeChairDecision(milestoneId: string, decision: 'continue' | 'not_continue', reason: string) {
    const response = await this.api.post(`/api/milestones/${milestoneId}/committee-chair-decision`, { decision, reason });
    return response.data as { success: boolean };
  }

  // ─── CS M.Sc. THESIS EXAM — see server/src/services/thesisExam.ts ─────────
  async getMyThesisExams() {
    const response = await this.api.get('/api/thesis-exam/mine');
    return response.data as { exams: ThesisExamCard[] };
  }
  async getThesisExamCandidates(milestoneId: string) {
    const response = await this.api.get(`/api/thesis-exam/${milestoneId}/examiner-candidates`);
    return response.data as { candidates: Array<{ uid: string; name: string; facultyId: string | null }> };
  }
  async nominateThesisExaminers(milestoneId: string, examiners: ThesisExamNomineeInput[]) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/nominate`, { examiners });
    return response.data as { success: boolean };
  }
  async decideThesisExamNomination(milestoneId: string, decision: 'approve' | 'reject', reason = '') {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/nomination-decision`, { decision, reason });
    return response.data as { success: boolean; emailFailed?: string[] };
  }
  async submitThesisExamAvailability(milestoneId: string, entries: ThesisExamAvailabilityEntry[]) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/availability`, { entries });
    return response.data as { success: boolean; resolved: boolean };
  }
  async enterThesisExamLateDates(milestoneId: string, participant: number, entries: ThesisExamAvailabilityEntry[]) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/late-entry`, { participant, entries });
    return response.data as { success: boolean; resolved: boolean };
  }
  async setThesisExamCoordinatorDate(milestoneId: string, body: { date: string; from: string; to: string; note?: string }) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/coordinator-date`, body);
    return response.data as { success: boolean };
  }
  async decideThesisExamDate(milestoneId: string, decision: 'approve' | 'reject', reason = '') {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/date-decision`, { decision, reason });
    return response.data as { success: boolean };
  }
  async getThesisExamForm(milestoneId: string, as?: 'supervisor') {
    const response = await this.api.get(`/api/thesis-exam/${milestoneId}/form${as ? `?as=${as}` : ''}`);
    return response.data as ThesisExamFormView;
  }
  /** The grad school head approves or denies the computed final grade. */
  async reviewThesisExamFinalGrade(milestoneId: string, decision: 'approve' | 'deny', reason: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/final-grade-review`, { decision, reason });
    return response.data as { success: boolean; status: ThesisExamStatus };
  }
  /** The administrative coordinator's final approval — closes the thesis. */
  /** After a denial: the supervisor's fixed research grade (goes to the committee). */
  async fixThesisExamSupervisorGrade(milestoneId: string, research: number, note: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/supervisor-fix`, { research, note });
    return response.data as { success: boolean };
  }
  /** A committee member's opinion on the supervisor's fix. */
  async giveThesisExamFixOpinion(milestoneId: string, result: ThesisExamFixVote, note: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/fix-opinion`, { result, note });
    return response.data as { success: boolean; allIn: boolean };
  }
  /** The committee chairman's decision on the fix. */
  async decideThesisExamFix(milestoneId: string, result: ThesisExamFixVote, note: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/fix-decision`, { result, note });
    return response.data as { success: boolean; status: ThesisExamStatus };
  }
  async approveThesisExamFinalGrade(milestoneId: string, note: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/final-approval`, { note });
    return response.data as { success: boolean; finalGradeByStudent: Record<string, number> };
  }
  async submitThesisExamSupervisorGrade(milestoneId: string, research: number) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/supervisor-grade`, { research });
    return response.data as { success: boolean };
  }
  /** The supervisor, as the exam's chairman, sends the exam form (= their signature). */
  async submitThesisExamChairForm(milestoneId: string, body: ThesisExamChairFormInput) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/chair-form`, body);
    return response.data as { success: boolean };
  }
  /** An internal examiner signs the chairman's form in the app. */
  async signThesisExamForm(milestoneId: string) {
    const response = await this.api.post(`/api/thesis-exam/${milestoneId}/sign`, {});
    return response.data as { success: boolean; allIn: boolean };
  }
  async getExternalThesisExam(token: string) {
    const response = await this.api.get(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam`);
    return response.data as { exam: ThesisExamCard | null };
  }
  async submitExternalThesisExamAvailability(token: string, entries: ThesisExamAvailabilityEntry[]) {
    const response = await this.api.post(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/availability`, { entries });
    return response.data as { success: boolean; resolved: boolean };
  }
  async getExternalThesisExamForm(token: string) {
    const response = await this.api.get(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/form`);
    return response.data as ThesisExamFormView;
  }
  async signExternalThesisExamForm(token: string) {
    const response = await this.api.post(`/api/examiner-access/${encodeURIComponent(token)}/thesis-exam/sign`, {});
    return response.data as { success: boolean; allIn: boolean };
  }

  // ─── RELAY TASKS — see server/src/services/decisionRelay.ts. A committee
  // chairman (CS-enabled only, for now) can route a terminal decision to
  // someone other than the student; that person is responsible for passing
  // the outcome on, tracked here until they mark it done ──────────────────
  // Electrical M.Sc. thesis closing form (server: services/thesisClosingForm.ts).
  async getProposalApprovalForm(milestoneId: string) {
    const response = await this.api.get(`/api/proposal-approval-forms/${encodeURIComponent(milestoneId)}`);
    return response.data as ProposalApprovalFormView;
  }

  /** Signing IS the chain approval of the current stage. */
  async signProposalApprovalForm(milestoneId: string, section: Record<string, unknown>) {
    const response = await this.api.post(`/api/coordinator/${milestoneId}/approve`, { signedFormSection: section });
    return response.data as { success: boolean; message: string };
  }

  async returnProposalApprovalForm(milestoneId: string, reason: string) {
    const response = await this.api.post(`/api/coordinator/${milestoneId}/reject`, { reason });
    return response.data as { success: boolean; message: string };
  }

  async getThesisClosingForm(projectId: string) {
    const response = await this.api.get(`/api/thesis-closing-forms/${encodeURIComponent(projectId)}`);
    return response.data as ThesisClosingFormView;
  }

  async submitThesisClosingForm(projectId: string, answers: ThesisClosingAnswers) {
    const response = await this.api.post(`/api/thesis-closing-forms/${encodeURIComponent(projectId)}`, answers);
    return response.data as { success: boolean };
  }

  async listThesisClosingForms() {
    const response = await this.api.get('/api/thesis-closing-forms');
    return response.data as { forms: Array<{ projectId: string; studentNames: string[]; supervisorNames: string[]; thesisTitle: string; finalGrade: number | null; submittedAt: string | null }> };
  }

  async getMyRelayTasks() {
    const response = await this.api.get('/api/relay-tasks/mine');
    return response.data as { tasks: Array<{
      id: string; projectId: string; milestoneId: string; studentIds: string[];
      decision: 'approve' | 'reject'; comment: string;
      milestoneNameHe: string; milestoneNameEn: string;
      projectTitleHe: string; projectTitleEn: string;
      decidedByName: string; recipientRole: string; createdAt: string | { seconds: number } | null;
      canReturnToCommittee: boolean; canReturnToSupervisor: boolean;
    }> };
  }

  // action 'committee'/'supervisor' — administrative coordinator only, comment required.
  async resolveRelayTask(id: string, action: 'student' | 'committee' | 'supervisor' = 'student', comment = '') {
    const response = await this.api.post(`/api/relay-tasks/${id}/resolve`, { action, comment });
    return response.data as { success: boolean };
  }
}

export const apiClient = new ApiClient();

// Committee shapes — mirror web's lib/apiClient.ts.
export interface CommitteeRecord {
  id: string;
  facultyId: string;
  major: string;
  degreeLevel: 'bachelors' | 'masters';
  type: 'thesis' | 'final_project';
  chairmanId: string | null;
  memberIds: string[];
  /** Only on GET /api/committees (system_admin list) — names resolved live. */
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

export interface CommitteeReviewDetail {
  milestoneId: string;
  type: string;
  submissionNote: string;
  fileUrls: string[];
  committee: { id: string; chairmanId: string | null; memberIds: string[]; memberNames: Record<string, string> };
  isChairman: boolean;
  votes: { memberId: string; vote: 'approve' | 'reject'; comment: string; votedAt: string }[];
}

export interface DecisionRecipientCandidate {
  id: string;
  name: string;
  role: 'supervisor' | 'secondary_supervisor' | 'coordinator' | 'administrative_secretary' | 'program_head';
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
/** How the final grade is made — see web's lib/apiClient.ts. */
export interface ThesisExamGradeBreakdown {
  computedAt: string;
  students: { id: string; name: string }[];
  rows: { type: string; nameHe: string; nameEn: string; percent: number; isExam: boolean; grades: Record<string, number | null> }[];
  exam: { research: number | null; writing: number | null; defense: number | null; examGrade: number | null };
  finalGradeByStudent: Record<string, number | null>;
  missing: { he: string; en: string }[];
}
export interface ThesisExamAvailabilityEntry { date: string; from: string; to: string }
export interface ThesisExamSlot { date: string; from: string; to: string }
export type ThesisExamNomineeInput =
  | { type: 'internal'; uid: string }
  | { type: 'external'; name: string; email: string; institution?: string };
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
  /** In exam_date_coordinator: 'set_hours' — common window found (hoursWindow),
   *  coordinator sets the hours inside it; 'set_date' — no common time. */
  coordinatorTask: 'set_date' | 'set_hours' | null;
  hoursWindow: ThesisExamSlot | null;
  /** Reached only through the system_admin override — no alert. */
  viaSystemAdminOnly?: boolean;
  proposedSlot: ThesisExamSlot | null;
  /** Where the proposed time came from — the system's match or the administrative coordinator. */
  slotSource: 'matched' | 'coordinator';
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
  unsignedExaminers?: { name: string; email: string | null; phone: string | null; institution: string | null; external: boolean; alertedAt: string | null }[];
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
    members: { name: string; isMe: boolean; opinion: { result: ThesisExamFixVote; note: string; at: string } | null }[];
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
