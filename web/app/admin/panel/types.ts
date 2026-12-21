// app/admin/panel/types.ts
import type { DefenseMode, DefenseZoomMeeting } from '@/lib/defenseDisplay';
import type { AppRole, FacultyId } from '@/lib/roles';
import type { ScopeRule, CoordinatorScope } from '@/lib/permissions';

/** Shape of each entry in dashboard-summary's `users` array — a raw
 *  Firestore doc spread (`{ id, ...doc.data() }`), so treat optional
 *  fields as genuinely optional rather than assuming full UserDoc shape. */
export interface AdminUserRecord {
  id: string;
  displayName: string;
  displayNameHe?: string;
  displayNameEn?: string;
  email: string;
  role: AppRole;
  roles?: AppRole[];
  facultyId: FacultyId;
  isActive: boolean;
  totp_enabled?: boolean;
  /** system_admin-only discard from the global 2FA-enforcement policy (see
   *  server/src/services/twoFactorEnforcement.ts) — persists until an admin
   *  explicitly re-enforces it for this user. */
  twoFactorExempt?: boolean;
  mustChangePassword?: boolean;
  /** Restricts a supervisor/secondary_supervisor to specific majors within
   *  their faculty. Empty/unset means unrestricted (all majors in their
   *  faculty) — see server/src/controllers/adminController.ts. */
  assignedMajors?: string[];
  /** Extra faculties this user is offered as `supervisor` in, beyond their
   *  own facultyId — a restriction for a cross-faculty ('all') account, an
   *  addition for a normal single-faculty account. See
   *  server/src/controllers/adminController.ts's getSupervisorsList. */
  supervisorFacultyIds?: string[];
  /** Same as supervisorFacultyIds, independently, for the `secondary_supervisor`
   *  role — lets a user be a full supervisor in one faculty and only a
   *  co-supervisor in another. */
  secondarySupervisorFacultyIds?: string[];
  /** Same additive/restrictive idea as supervisorFacultyIds, one field per
   *  role — faculty_admin/program_head/grad_school_head/internal_examiner
   *  can each independently be granted extra faculties for that role. See
   *  lib/roles.ts's UserDoc for the full explanation. */
  facultyAdminFacultyIds?: string[];
  programHeadFacultyIds?: string[];
  gradSchoolHeadFacultyIds?: string[];
  internalExaminerFacultyIds?: string[];
  /** Admin-manageable Primary/Secondary status keys — only meaningful when
   *  role === 'student'. Resolve to display labels via a fetched
   *  StudentStatusConfig (see server/src/services/studentStatuses.ts). */
  primaryStatus?: string;
  secondaryStatus?: string;
  /** Granular per-user permission grants (system_admin-managed) — see lib/permissions.ts. */
  permissionRules?: ScopeRule[];
  /** A coordinator's own operational scope narrowing beyond their facultyId. */
  coordinatorScopes?: CoordinatorScope[];
  /** Student-only. See lib/facultyColors.ts's getDegreeTypeColor/getTrackColor
   *  for the color-coding these two feed on the Users tab. */
  degreeType?: 'bachelors' | 'masters' | null;
  major?: string | null;
  yearOfStudy?: number | null;
  track?: 'thesis' | 'project' | null;
  /** Written by server/src/controllers/userController.ts's logLogin/logout
   *  handlers — ISO strings, absent for an account that's never done the
   *  corresponding action since this was added. */
  lastLoginAt?: string | null;
  lastLoginPlatform?: 'web' | 'mobile' | null;
  /** Successful sign-ins — atomic increment in logLogin, backfilled from
   *  audit 'login' events (server/src/scripts/backfillLoginCounts.ts). */
  loginCount?: number;
  lastLogoutAt?: string | null;
  lastLogoutPlatform?: 'web' | 'mobile' | null;
}

/** Mirrors apiClient.getStudentStatusOptions()'s response shape (see
 *  lib/apiClient.ts and server/src/services/studentStatuses.ts). */
export interface StudentStatusOption {
  key: string;
  labelHe: string;
  labelEn: string;
}

export interface StudentStatusConfig {
  primary: StudentStatusOption[];
  secondary: StudentStatusOption[];
}

export interface AdminProjectRecord {
  id: string;
  titleHe?: string;
  titleEn?: string;
  descriptionHe?: string;
  descriptionEn?: string;
  facultyId: FacultyId;
  status: string;
  supervisorId?: string;
  supervisorName?: string;
  /** Primary/first value — prefer degreeTypes/projectTypes (the full
   *  multi-select set) for anything eligibility- or filter-related. */
  degreeType?: 'bachelors' | 'masters';
  projectType?: 'project' | 'thesis';
  degreeTypes?: ('bachelors' | 'masters')[];
  projectTypes?: ('project' | 'thesis')[];
  /** Links sibling docs created from one multi-faculty Add Project
   *  submission — see adminController.ts's createAdminProject. */
  postingGroupId?: string | null;
  maxStudents?: number;
  requiredSkills?: string[];
  prerequisites?: string[];
  enrolledStudentIds?: string[];
  /** Parallel to enrolledStudentIds — resolved server-side by
   *  getAdminDashboardSummary. */
  enrolledStudentNames?: string[];
  academicYear?: string;
  /** fall / spring / summer — null until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];
  createdAt?: string;
  // Defense logistics mirrored onto the project by assignDefense (raw doc
  // spread, so the date arrives as a serialized Admin-SDK Timestamp).
  defenseDate?: string | { _seconds?: number } | null;
  defenseSchedulingState?: string;
  defenseMode?: DefenseMode | null;
  defenseTime?: string | null;
  defenseBuilding?: string | null;
  defenseRoom?: string | null;
  onlineDefenseLink?: string | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  defenseDurationMinutes?: number | null;
}

export interface AdminMilestoneRecord {
  id: string;
  projectId: string;
  type?: string;
  status: string;
  projectTitleHe?: string;
  projectTitleEn?: string;
  facultyId?: FacultyId;
  dueDate?: string | null;
  submittedAt?: string | null;
  studentNames?: string[];
  fileUrls?: string[];
  submissionNote?: string;
}

/** Shape returned by listDefenseAccessGrants — external examiners who missed
 *  their defense-day access window (see adminController.listDefenseAccessGrants). */
export interface DefenseAccessGrant {
  code: string;
  examinerName: string;
  examinerEmail: string;
  defenseDateISO: string;
  computedStatus: 'not_yet_active' | 'active' | 'expired';
  projectId?: string;
}

/** One row of the pre-registration student allowlist (see
 *  server/src/services/studentRoster.ts) — coordinators/system_admin upload
 *  these before students can self-register; `used` locks once a matching
 *  account has actually been created. */
export interface RosterEntry {
  id: string;
  studentId: string;
  facultyId: FacultyId;
  degreeType: 'bachelors' | 'masters';
  major: string | null;
  fullName: string;
  used: boolean;
  usedByUid: string | null;
  usedAt: string | null;
  uploadedBy: string;
  uploadedAt: string;
  /** Uploaded as already part-way through (roster InProgress columns). */
  inProgress?: RosterInProgressInfo | null;
  placedProjectId?: string;
  placementWaitingForSupervisor?: boolean;
  /** The admin label, computed by the server (studentRosterController.ts):
   *  uploaded = never signed in (הועלה); free = signed in, not in a
   *  project/thesis (פנוי); in_project = in the middle of one with at least
   *  one milestone passed (בפרויקט/תזה). */
  rosterState?: RosterState;
}

export type RosterState = 'uploaded' | 'free' | 'in_project';

export const ROSTER_STATE_LABEL: Record<RosterState, { he: string; en: string; cls: string; explainHe: string; explainEn: string }> = {
  uploaded: {
    he: 'הועלה', en: 'Uploaded', cls: 'bg-paper text-muted',
    explainHe: 'הועלה לרשימה ועדיין לא נרשם/התחבר למערכת',
    explainEn: 'On the uploaded list, has not signed up yet',
  },
  free: {
    he: 'פנוי', en: 'Free', cls: 'bg-primary/10 text-primary',
    explainHe: 'נרשם והתחבר למערכת, ואינו באמצע פרויקט/תזה',
    explainEn: 'Signed up and signed in, not in the middle of a project/thesis',
  },
  in_project: {
    he: 'בפרויקט/תזה', en: 'In project/thesis', cls: 'bg-[#DCFCE7] text-[#15803D]',
    explainHe: 'באמצע פרויקט/תזה, ולפחות אבן דרך אחת הושלמה',
    explainEn: 'In the middle of a project/thesis, at least one milestone done',
  },
};

/** A supervisor email with supervisorId null has no account yet — linked
 *  automatically once it exists (server services/pendingSupervisorLink.ts). */
export interface RosterInProgressInfo {
  projectType: 'project' | 'thesis';
  titleHe: string;
  supervisorEmail: string;
  supervisorId: string | null;
  supervisorName?: string | null;
  secondarySupervisorEmail: string | null;
  secondarySupervisorId: string | null;
  secondarySupervisorName?: string | null;
  completedMilestones: number;
}

/** Where a roster entry stands with its supervisor(s). */
export type RosterLinkStatus = 'not_in_progress' | 'linked' | 'waiting';
export function rosterLinkStatus(e: RosterEntry): RosterLinkStatus {
  const ip = e.inProgress;
  if (!ip) return 'not_in_progress';
  if (!ip.supervisorId || (ip.secondarySupervisorEmail && !ip.secondarySupervisorId)) return 'waiting';
  return 'linked';
}

/** Shape returned by getAdminFeedback — real (non-noise) feedback messages,
 *  one-way (see feedbackController.ts — never replied to in-thread). */
export interface AdminFeedbackMessage {
  id: string;
  userId: string;
  userName: string;
  role: string;
  text: string;
  aiReasoning?: string | null;
  /** AI triage — null when the classifier was unavailable. */
  category?: 'bug' | 'feature_request' | 'ux' | 'question' | 'other' | null;
  urgency?: 'high' | 'medium' | 'low' | null;
  summaryEn?: string | null;
  /** Id of an earlier open item reporting the same issue. */
  duplicateOfId?: string | null;
  /** Where it was sent from — collected by the client at send time. */
  context?: {
    platform?: 'web' | 'ios' | 'android';
    appVersion?: string;
    screen?: string;
    activeRole?: string;
    device?: string;
    language?: string;
    serverRevision?: string;
  } | null;
  status: 'open' | 'resolved';
  createdAt: string | null;
}
