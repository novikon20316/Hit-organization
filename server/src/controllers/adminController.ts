// src/controllers/adminController.ts

import { assertMaySuperviseThesis, ThesisSupervisorError } from '../services/thesisSupervision.js';
import * as XLSX from 'xlsx';
import { Response } from 'express';
import admin from 'firebase-admin';
import crypto from 'crypto';
import { AuthenticatedRequest, hasAnyRole, getUserRoles, forgetTokensValidAfter } from '../middleware/auth.js';
import { enrollStudentInProject } from '../services/projectEnrollment.js';
import { checkDeletionEligibility, purgeAccount, getEffectiveRoles } from '../services/accountDeletion.js';
import { L } from '../utils/localize.js';
import { validateProjectSemester, projectCardFields } from '../services/projectCardInfo.js';
import { clientMessage } from '../utils/clientError.js';
import { VALID_ROLES, generateTempPassword, setTempPasswordHash, activatePlaceholderStaff } from '../services/userImportExport.js';
import { blockSignIn } from '../services/accountSignIn.js';
import { listPendingLockouts, liftLockout, clearStalePendingIncident } from '../services/loginSecurity.js';
import { getAiCreditStatus } from '../services/aiCredit.js';
import { pingModel } from '../services/anthropicClient.js';
import { getSystemHealth, getDeliveryLog, DELIVERY_CHANNELS, type DeliveryChannel } from '../services/systemHealth.js';
import { eraseProjectDirectly } from '../services/projectErasure.js';
import { logAuditEvent } from '../services/auditLog.js';
import { VALID_MAJORS, majorsForFaculty } from '../config/majors.js';
import { resolveTrackPolicy } from '../config/studentTrack.js';
import { WEBSITE_URL, APP_LINK_URL_IOS, APP_LINK_URL_ANDROID } from '../config/links.js';
import {
  validateScopeRule, validateCoordinatorScope,
  ADMIN_TIER_ROLES, DELEGATE_ADMIN_ROLES, DELEGATE_RESTRICTED_ACTIONS, holdsAdminTierRole, isStudentOnly,
  VALID_SCOPE_FACULTY_IDS,
  type ScopeRule, type CoordinatorScope,
} from '../config/permissionScopes.js';
import { hasActionGrant, withinCoordinatorScope, effectiveFacultyIds, facultyIdMatches, isStudentWithinStaffScope, type RoleFacultyField } from '../services/scopeAuthorization.js';
import { normalizePrerequisites, normalizeCompletedCourses, normalizeMinAverageGrade, normalizeMinCreditPoints } from '../services/prerequisites.js';
import { resolveWorkflowTemplateRefs, DEGREE_TYPE_ORDER, PROJECT_TYPE_ORDER } from '../services/workflowTemplates.js';
import { assignProjectRecordNumber } from '../services/projectRecordNumber.js';
import { isValidEmailFormat, domainHasMailServer } from '../services/emailValidation.js';
import { notifyUser } from '../services/notify.js';
import { sendNotificationEmail } from '../services/emailService.js';
import { validateSystemAdminPassword, validateStandardPassword, computeIsEligible } from './userController.js';
import { isValidDocId } from '../services/idValidation.js';
import { mergeUsers, MergeError } from '../services/userMerge.js';
import { linkPendingSupervisorAssignments } from '../services/pendingSupervisorLink.js';
import { findUserByAnyEmail } from '../services/userEmails.js';
import { removeAllDevices } from '../services/biometricDevices.js';
import { appendCappedAccessLog } from '../services/examinerAccess.js';
import { syncSecondarySupervisorRole } from '../services/secondarySupervisorRole.js';

const db = admin.firestore();

// Which *FacultyIds field a delegate's own faculty-admin-tier role reads for
// its self-serve scope check below — grad_school_head used to be exempt
// entirely (any faculty was "their own"); now it's scoped like the other two,
// just against its own field. Roles not listed here (e.g. system_admin, which
// never reaches this check) return no match.
const DELEGATE_FACULTY_FIELD: Record<string, RoleFacultyField> = {
  faculty_admin: 'facultyAdminFacultyIds',
  program_head: 'programHeadFacultyIds',
  grad_school_head: 'gradSchoolHeadFacultyIds',
};

/** Is `facultyIdToCheck` within this delegate-admin caller's own scope for
 *  their role (own facultyId, or an extra faculty granted for that role)? */
function facultyIdWithinDelegateScope(
  user: AuthenticatedRequest['user'],
  callerRole: string,
  facultyIdToCheck: unknown
): boolean {
  if (!user || typeof facultyIdToCheck !== 'string') return false;
  const field = DELEGATE_FACULTY_FIELD[callerRole];
  if (!field) return false;
  return facultyIdMatches(user, facultyIdToCheck, field);
}

// Logs a denied attempt at a system_admin-only endpoint to the same
// `auditLog` collection the "Live Transportation" table reads — never blocks
// or throws, matching logAuditEvent's own fire-and-forget contract.
async function logPermissionDenied(req: AuthenticatedRequest, entityType: string, entityId: string | string[] | undefined) {
  await logAuditEvent({
    userId: req.user?.uid ?? 'unknown',
    userRole: req.user?.role ?? 'unknown',
    action: 'permission_denied',
    entityType,
    entityId: typeof entityId === 'string' ? entityId : 'unknown',
    explanation: `Denied: ${entityType} requires system_admin.`,
    userDisplayName: req.user?.displayName,
  });
}

/**
 * GET /api/admin/dashboard-summary
 * Returns all users, projects, milestones and unread count for system_admin panel.
 * Only accessible by system_admin role.
 */
export const getAdminDashboardSummary = async (req: AuthenticatedRequest, res: Response) => {
  const uid  = req.user?.uid;
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];

  if (role !== 'system_admin' && !roles.includes('system_admin')) {
    await logPermissionDenied(req, 'admin_dashboard_summary', uid ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  try {
    // Fetch everything in parallel
    const [usersSnap, projectsSnap, milestonesSnap, notifSnap] = await Promise.all([
      db.collection('users').get(),
      db.collection('projects').get(),
      db.collection('milestones').get(),
      db.collection('notifications')
        .where('recipientId', '==', uid)
        .where('isRead', '==', false)
        .get(),
    ]);

    const users = usersSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
    }));

    // Resolves each project's supervisorId to a display name — without this,
    // ProjectsTab.tsx's `p.supervisorName || 'No Supervisor'` fallback always
    // wins (the field was never set at all, regardless of whether
    // supervisorId is actually populated in Firestore), showing every
    // project as unsupervised. usersSnap is already fetched above, so this
    // is a free in-memory lookup, not an extra query.
    const usersById: Record<string, string> = {};
    usersSnap.docs.forEach((d) => { usersById[d.id] = d.data()?.displayName ?? 'Unknown'; });

    // Archived projects (services/projectErasure.ts) belong in the Archived
    // tab, not the normal project list — filtered in-memory since Firestore
    // can't match `isArchived == false` against docs that predate the field.
    const liveProjectDocs = projectsSnap.docs.filter((d) => !d.data().isArchived);
    // Semester + supervisor names (main first) — names come from usersById.
    const cardFields = await projectCardFields(liveProjectDocs.map((d) => d.data()), usersById);
    const projects = liveProjectDocs
      .map((d, i) => {
        const data = d.data();
        return {
          id: d.id,
          ...data,
          ...cardFields[i]!,
          supervisorName: data.supervisorId ? (usersById[data.supervisorId] ?? 'Unknown') : 'Unassigned',
          // Same free lookup — the project cards used to show only a count.
          enrolledStudentNames: ((data.enrolledStudentIds ?? []) as string[]).map((sid) => usersById[sid] ?? 'Unknown'),
        };
      });

    const milestones = milestonesSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
    }));

    return res.status(200).json({
      users,
      projects,
      milestones,
      unreadCount: notifSnap.size,
    });
  } catch (error: any) {
    console.error('getAdminDashboardSummary error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load admin dashboard data.', 'טעינת נתוני לוח הבקרה של המערכת נכשלה.') });
  }
};

/**
 * GET /api/admin/milestones
 * Returns milestones filtered by a specific projectId for the system_admin panel.
 */
export const getAdminProjectMilestones = async (req: AuthenticatedRequest, res: Response) => {
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];

  if (role !== 'system_admin' && !roles.includes('system_admin')) {
    await logPermissionDenied(req, 'admin_project_milestones', typeof req.query.projectId === 'string' ? req.query.projectId : 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  try {
    const { projectId } = req.query;

    if (!projectId) {
      return res.status(400).json({ message: L(req, 'Missing required projectId query parameter.', 'חסר פרמטר projectId הנדרש בבקשה.') });
    }

    console.log(`📡 Admin fetching milestones for project: ${projectId}`);

    // Query Firestore explicitly for documents matching this project
    const milestonesSnap = await db.collection('milestones')
      .where('projectId', '==', projectId)
      .get();

    const milestones = milestonesSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
    }));

    return res.status(200).json(milestones);
  } catch (error: any) {
    console.error('getAdminProjectMilestones error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load project milestones.', 'טעינת אבני הדרך של הפרויקט נכשלה.') });
  }
};

// Whoever may post a project may also see the supervisor pool to assign one
// to it — same roles createAdminProject itself authorizes below.
const PROJECT_CREATOR_ROLES = ['faculty_admin', 'system_admin', 'grad_school_head', 'administrative_secretary'];

/**
 * 2. GET /api/admin/supervisors?facultyIds=a&facultyIds=b
 * Staff holding the 'supervisor' role — either as their primary role or
 * among their additionalRoles/roles (a program_head or coordinator can also
 * supervise) — in any of the given faculties. Previously system_admin-only
 * and ignored the faculty filter entirely (returned every supervisor,
 * institution-wide, regardless of what was requested); that 403'd every
 * other Add Project modal that calls this (faculty_admin/grad_school_head/
 * administrative coordinator), which silently rendered as an empty dropdown
 * since the client swallows the error.
 */
// Every real facultyId (never 'all') the caller may request supervisors for
// — system_admin and administrative_secretary stay unrestricted (the latter
// is provisioned facultyId==='all' for this endpoint's purposes); faculty_admin
// and grad_school_head are capped to their own effective faculty set, same as
// everywhere else in this file, so they can't enumerate another faculty's
// staff just by guessing a facultyId from the (small, well-known) taxonomy.
function callerAllowedFacultyIds(user: AuthenticatedRequest['user']): string[] | 'all' {
  if (!user) return [];
  const roles = getUserRoles(user);
  if (roles.includes('system_admin') || roles.includes('administrative_secretary')) return 'all';
  const sets: string[][] = [];
  if (roles.includes('faculty_admin')) {
    const eff = effectiveFacultyIds(user, 'facultyAdminFacultyIds');
    if (eff === 'all') return 'all';
    sets.push(eff);
  }
  if (roles.includes('grad_school_head')) {
    const eff = effectiveFacultyIds(user, 'gradSchoolHeadFacultyIds');
    if (eff === 'all') return 'all';
    sets.push(eff);
  }
  if (sets.length > 0) return [...new Set(sets.flat())];
  return user.facultyId === 'all' ? 'all' : [user.facultyId];
}

export const getSupervisorsList = async (req: AuthenticatedRequest, res: Response) => {
  const role  = req.user?.role;
  const roles = req.user?.roles ?? [];
  const isAuthorized = PROJECT_CREATOR_ROLES.includes(role ?? '') || roles.some((r) => PROJECT_CREATOR_ROLES.includes(r));
  if (!isAuthorized) {
    return res.status(403).json({ message: L(req, 'Access denied: faculty_admin, grad_school_head, administrative_secretary, or system_admin only.', 'הגישה נדחתה: מיועד למנהל פקולטה, ראש בית ספר לתארים מתקדמים, מזכירה אדמיניסטרטיבית או מנהל מערכת בלבד.') });
  }

  const rawFacultyIds = req.query.facultyIds;
  const requestedFacultyIds: string[] = Array.isArray(rawFacultyIds)
    ? rawFacultyIds.filter((id): id is string => typeof id === 'string')
    : typeof rawFacultyIds === 'string' && rawFacultyIds
    ? [rawFacultyIds]
    : [];
  const allowedFacultyIds = callerAllowedFacultyIds(req.user);
  const facultyIds = allowedFacultyIds === 'all'
    ? requestedFacultyIds
    : requestedFacultyIds.filter((id) => allowedFacultyIds.includes(id));
  // A supervisor list is only meaningful once at least one faculty is
  // selected — matches every caller's own client-side gating.
  if (facultyIds.length === 0) {
    return res.status(200).json([]);
  }

  try {
    // Four queries, merged by id: staff with a real facultyId matching the
    // selection; every cross-faculty account (facultyId === 'all' —
    // system_admin, grad_school_head, administrative coordinator,
    // internal_examiner); and, independently per role, any real-faculty
    // account granted an EXTRA faculty for that specific role via
    // supervisorFacultyIds/secondarySupervisorFacultyIds (array-contains-any)
    // — this is what lets e.g. a Data Science supervisor also be offered as
    // secondary_supervisor in Engineering, without becoming a facultyId==='all'
    // account. Firestore 'in'/'array-contains-any' both cap at 30 values —
    // the canonical faculty list is a handful of entries, nowhere near that.
    const [byOwnFaculty, crossFacultySnap, bySupervisorGrant, bySecondaryGrant] = await Promise.all([
      db.collection('users').where('facultyId', 'in', facultyIds).get(),
      db.collection('users').where('facultyId', '==', 'all').get(),
      db.collection('users').where('supervisorFacultyIds', 'array-contains-any', facultyIds).get(),
      db.collection('users').where('secondarySupervisorFacultyIds', 'array-contains-any', facultyIds).get(),
    ]);

    // Eligibility for role R at the requested faculty/ies: holds R (by
    // effective role), AND (their own facultyId is one of the requested ones
    // — or, for a cross-faculty 'all' account, unrestricted for R — OR
    // they've been granted an extra faculty for R that intersects the
    // requested ones).
    const eligibleForRole = (
      u: Record<string, unknown>,
      roleKey: 'supervisor' | 'secondary_supervisor',
      extraField: 'supervisorFacultyIds' | 'secondarySupervisorFacultyIds'
    ): boolean => {
      if (!getEffectiveRoles(u).includes(roleKey)) return false;
      const eff = effectiveFacultyIds(u, extraField);
      return eff === 'all' || eff.some((id) => facultyIds.includes(id));
    };

    const usersById = new Map<string, Record<string, unknown> & { id: string }>();
    [...byOwnFaculty.docs, ...crossFacultySnap.docs, ...bySupervisorGrant.docs, ...bySecondaryGrant.docs].forEach((doc) => {
      if (!usersById.has(doc.id)) usersById.set(doc.id, { id: doc.id, ...doc.data() });
    });

    const result = [...usersById.values()]
      .map((u) => ({
        ...u,
        eligibleAsSupervisor: eligibleForRole(u, 'supervisor', 'supervisorFacultyIds'),
        // Any supervisor can be named secondary supervisor — the
        // secondary_supervisor role is then added automatically
        // (services/secondarySupervisorRole.ts), it isn't a precondition.
        eligibleAsSecondary: eligibleForRole(u, 'secondary_supervisor', 'secondarySupervisorFacultyIds')
          || eligibleForRole(u, 'supervisor', 'supervisorFacultyIds'),
      }))
      .filter((u) => u.eligibleAsSupervisor || u.eligibleAsSecondary);

    return res.status(200).json(result);
  } catch (error: any) {
    console.error('getSupervisorsList Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to fetch supervisors.', 'טעינת רשימת המנחים נכשלה.') });
  }
};

const STANDARD_SUPERVISOR_ROLES = ['supervisor', 'secondary_supervisor'];
export const STANDARD_SUPERVISOR_CATEGORIES = ['bachelor_project', 'masters_project', 'masters_thesis'] as const;
export type StandardSupervisorCategory = typeof STANDARD_SUPERVISOR_CATEGORIES[number];

/**
 * GET /api/admin/standard-supervisors
 * Every supervisor/secondary_supervisor within the caller's scope, with
 * their per-degree-category "standard supervisor" eligibility (see
 * setStandardSupervisorFlag below) — system_admin sees everyone;
 * administrative_secretary sees only supervisors within her own
 * coordinatorScopes (faculty, and major when she's scoped to specific
 * majors). Scoping is faculty+major only — it doesn't additionally check a
 * supervisor's own supervisorFacultyIds/secondarySupervisorFacultyIds extra
 * grants (unlike getSupervisorsList above), since this table is about a
 * supervisor's home faculty/majors, not every faculty they've been granted
 * as an extra.
 */
/** Every supervisor the caller may manage on the Standard Supervisor screen —
 *  everyone for system_admin, otherwise only those within her own
 *  coordinatorScopes (by faculty + assignedMajors). Shared by the list
 *  endpoint and the Excel import preview, so both see the same set. */
async function listScopedStandardSupervisors(req: AuthenticatedRequest, isSystemAdmin: boolean) {
  const [byRole, byRoles] = await Promise.all([
    db.collection('users').where('role', 'in', STANDARD_SUPERVISOR_ROLES).get(),
    db.collection('users').where('roles', 'array-contains-any', STANDARD_SUPERVISOR_ROLES).get(),
  ]);
  const byId = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  [...byRole.docs, ...byRoles.docs].forEach((doc) => byId.set(doc.id, doc));

  return [...byId.values()]
    .map((doc) => ({ id: doc.id, ...doc.data() }) as Record<string, any>)
    .filter((u) => {
      if (isSystemAdmin) return true;
      const majors: (string | undefined)[] = u.assignedMajors?.length ? u.assignedMajors : [undefined];
      return majors.some((major) => withinCoordinatorScope(req.user, { facultyId: u.facultyId ?? '', ...(major ? { major } : {}) }));
    })
    .map((u) => ({
      id: u.id as string,
      displayName: (u.displayName ?? 'Unknown') as string,
      email: (u.email ?? '') as string,
      facultyId: (u.facultyId ?? '') as string,
      assignedMajors: (u.assignedMajors ?? []) as string[],
      standardSupervisorEligibility: {
        bachelor_project: !!u.standardSupervisorEligibility?.bachelor_project,
        masters_project: !!u.standardSupervisorEligibility?.masters_project,
        masters_thesis: !!u.standardSupervisorEligibility?.masters_thesis,
      },
    }));
}

export const getStandardSupervisors = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  const isAdminCoordinator = hasAnyRole(req.user, ['administrative_secretary']);
  if (!isSystemAdmin && !isAdminCoordinator) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    const supervisors = await listScopedStandardSupervisors(req, isSystemAdmin);

    return res.status(200).json({ supervisors });
  } catch (error: any) {
    console.error('getStandardSupervisors error:', error);
    return res.status(500).json({ message: L(req, 'Failed to fetch supervisors.', 'טעינת רשימת המנחים נכשלה.') });
  }
};

/**
 * POST /api/admin/users/:id/standard-supervisor
 * Sets one degree-category's "standard supervisor" flag on a supervisor —
 * i.e. whether they're qualified to open that category of final
 * project/thesis alone, without a co-supervisor. system_admin can set this
 * for any supervisor; administrative_secretary only within her own
 * coordinatorScopes (same faculty/major check as resetUserPasswordAdmin
 * above).
 */
export const setStandardSupervisorFlag = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  const isAdminCoordinator = hasAnyRole(req.user, ['administrative_secretary']);
  if (!isSystemAdmin && !isAdminCoordinator) {
    await logPermissionDenied(req, 'user', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  const { id: userId } = req.params;
  if (!isValidDocId(userId)) return res.status(400).json({ message: L(req, 'Missing userId.', 'חסר מזהה משתמש.') });
  const { category, value } = req.body ?? {};
  if (!STANDARD_SUPERVISOR_CATEGORIES.includes(category)) {
    return res.status(400).json({ message: L(req, 'Invalid category.', 'קטגוריה לא תקינה.') });
  }
  if (typeof value !== 'boolean') {
    return res.status(400).json({ message: L(req, 'value must be a boolean.', 'השדה value חייב להיות ערך בוליאני (true/false).') });
  }

  try {
    const targetSnap = await db.collection('users').doc(userId).get();
    if (!targetSnap.exists) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const target = targetSnap.data()!;

    if (!getEffectiveRoles(target).some((r) => STANDARD_SUPERVISOR_ROLES.includes(r))) {
      return res.status(400).json({ message: L(req, 'Not a supervisor.', 'המשתמש אינו מנחה.') });
    }

    if (!isSystemAdmin) {
      const majors: (string | undefined)[] = target.assignedMajors?.length ? target.assignedMajors : [undefined];
      const inScope = majors.some((major) => withinCoordinatorScope(req.user, { facultyId: target.facultyId ?? '', ...(major ? { major } : {}) }));
      if (!inScope) {
        await logPermissionDenied(req, 'user', userId);
        return res.status(403).json({ message: L(req, 'Access denied: supervisor is outside your faculty/major scope.', 'הגישה נדחתה: המנחה אינו בתחום הפקולטה/החטיבה שלך.') });
      }
    }

    await db.collection('users').doc(userId).update({
      [`standardSupervisorEligibility.${category}`]: value,
      updatedAt: new Date().toISOString(),
    });

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role ?? '',
      action: 'standard_supervisor_flag_set',
      entityType: 'user',
      entityId: userId,
      explanation: `Set standardSupervisorEligibility.${category}=${value} for ${target.email ?? userId}`,
      userDisplayName: req.user?.displayName,
    });

    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('setStandardSupervisorFlag error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update supervisor.', 'עדכון המנחה נכשל.') });
  }
};


// Header text (as in the administrative coordinator's Excel template) → the
// category it fills. Compared after normalizeSheetText, so spacing/quote
// variants in a hand-edited header still resolve.
const STANDARD_SUPERVISOR_IMPORT_HEADERS: Record<string, string> = {
  'פרויקט גמר תואר ראשון': 'bachelor_project',
  'פרויקט גמר תואר שני': 'masters_project',
  'תזה': 'masters_thesis',
};
const STANDARD_SUPERVISOR_NAME_HEADERS = ['שם מנחה', 'מנחה', 'שם'];
const MAX_STANDARD_SUPERVISOR_IMPORT_ROWS = 500;

/** Trims, collapses whitespace, lowercases, and unifies the quote
 *  characters Hebrew names/abbreviations get typed with (" ״ ” ' ׳ ’) — so
 *  a name typed with ״ in the file still matches one stored with ". */
function normalizeSheetText(value: unknown): string {
  return String(value ?? '')
    .replace(/[״“”„″"]/g, '"')
    .replace(/[׳‘’′']/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** A ticked Excel checkbox arrives as boolean true; also accept the text
 *  people type by hand instead (TRUE, כן, V, X, 1, ✓). Anything else —
 *  including an empty cell — is "not eligible". */
function sheetCellIsChecked(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return ['true', 'כן', 'v', 'x', '1', '✓', '✔', 'yes'].includes(normalizeSheetText(value));
}

/**
 * POST /api/admin/standard-supervisors/import-preview  (multipart, field "file")
 * Reads the Standard Supervisor Excel template — a supervisor-name column
 * plus one checkbox column per category — and matches each row by name to
 * the supervisors the caller may manage (same set as getStandardSupervisors).
 * Writes NOTHING: the screen fills its checkboxes from this, and only the
 * administrative coordinator's own "Save" applies them through the regular
 * per-flag endpoint (so every change is still scope-checked and audited).
 */
export const previewStandardSupervisorImport = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  const isAdminCoordinator = hasAnyRole(req.user, ['administrative_secretary']);
  if (!isSystemAdmin && !isAdminCoordinator) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });

  let rows: unknown[][];
  try {
    const workbook = XLSX.read(file.buffer, { type: 'buffer', sheetRows: MAX_STANDARD_SUPERVISOR_IMPORT_ROWS + 1 });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ''];
    if (!sheet) throw new Error('empty workbook');
    rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  } catch {
    return res.status(400).json({ message: L(req, 'Could not read the file — please upload an Excel (.xlsx) file.', 'לא ניתן לקרוא את הקובץ — יש להעלות קובץ אקסל (.xlsx).') });
  }

  const header = (rows[0] ?? []).map(normalizeSheetText);
  const nameCol = header.findIndex((h) => STANDARD_SUPERVISOR_NAME_HEADERS.includes(h));
  const categoryCols: Array<{ col: number; category: string }> = [];
  header.forEach((h, col) => {
    const category = Object.entries(STANDARD_SUPERVISOR_IMPORT_HEADERS).find(([label]) => normalizeSheetText(label) === h)?.[1];
    if (category) categoryCols.push({ col, category });
  });
  if (nameCol === -1 || categoryCols.length === 0) {
    return res.status(400).json({ message: L(
      req,
      'The file does not match the template — the first row must contain "שם מנחה" and at least one of: פרויקט גמר תואר ראשון, פרויקט גמר תואר שני, תזה.',
      'הקובץ אינו תואם לתבנית — השורה הראשונה חייבת לכלול "שם מנחה" ולפחות אחת מהעמודות: פרויקט גמר תואר ראשון, פרויקט גמר תואר שני, תזה.',
    ) });
  }

  try {
    const supervisors = await listScopedStandardSupervisors(req, isSystemAdmin);
    const byName = new Map<string, typeof supervisors>();
    supervisors.forEach((s) => {
      const key = normalizeSheetText(s.displayName);
      byName.set(key, [...(byName.get(key) ?? []), s]);
    });

    const matches: Array<{ rowNumber: number; name: string; supervisorId: string; flags: Record<string, boolean> }> = [];
    const unmatched: Array<{ rowNumber: number; name: string; reason: 'not_found' | 'ambiguous' | 'duplicate' }> = [];
    const seen = new Set<string>();
    rows.slice(1).forEach((row, i) => {
      const rowNumber = i + 2; // as Excel numbers it (row 1 is the header)
      const rawName = String(row?.[nameCol] ?? '').trim();
      if (!rawName) return; // the template's blank rows
      const candidates = byName.get(normalizeSheetText(rawName)) ?? [];
      if (candidates.length !== 1) {
        unmatched.push({ rowNumber, name: rawName, reason: candidates.length === 0 ? 'not_found' : 'ambiguous' });
        return;
      }
      const supervisor = candidates[0]!;
      if (seen.has(supervisor.id)) {
        unmatched.push({ rowNumber, name: rawName, reason: 'duplicate' });
        return;
      }
      seen.add(supervisor.id);
      const flags: Record<string, boolean> = {};
      categoryCols.forEach(({ col, category }) => { flags[category] = sheetCellIsChecked(row?.[col]); });
      matches.push({ rowNumber, name: rawName, supervisorId: supervisor.id, flags });
    });

    return res.status(200).json({ matches, unmatched });
  } catch (error: any) {
    console.error('previewStandardSupervisorImport error:', error);
    return res.status(500).json({ message: L(req, 'Failed to read the supervisors file.', 'קריאת קובץ המנחים נכשלה.') });
  }
};

// ==========================================
// POST FUNCTIONS (6)
// ==========================================

const VALID_FACULTY_IDS_NO_ALL = VALID_SCOPE_FACULTY_IDS.filter((id) => id !== 'all');

/**
 * 4. POST /api/admin/projects
 * Force-creates a new project from the admin panel — one sibling doc per
 * selected faculty (a "fan-out"), sharing a postingGroupId when more than one
 * faculty is selected. facultyId/degreeType/projectType stay scalar on every
 * doc (the "primary" value, first in canonical order) so every existing
 * reader of those fields keeps working unchanged; degreeTypes/projectTypes
 * carry the full multi-select set for the new array-aware consumers (student
 * browse query, applyApplication eligibility check).
 */
export const createAdminProject = async (req: AuthenticatedRequest, res: Response) => {
  const role  = req.user?.role;
  const roles = req.user?.roles ?? [];
  const isAuthorized = PROJECT_CREATOR_ROLES.includes(role ?? '') || roles.some((r) => PROJECT_CREATOR_ROLES.includes(r));
  if (!isAuthorized) {
    return res.status(403).json({ message: L(req, 'Access denied: faculty_admin, grad_school_head, administrative_secretary, or system_admin only.', 'הגישה נדחתה: מיועד למנהל פקולטה, ראש בית ספר לתארים מתקדמים, מזכירה אדמיניסטרטיבית או מנהל מערכת בלבד.') });
  }
  try {
    const projectData = req.body;

    // Backward-compatible input shape: accept either the new array fields or
    // the old scalar ones (wrapped into a single-item array).
    const facultyIds: string[] = Array.isArray(projectData.facultyIds)
      ? projectData.facultyIds
      : projectData.facultyId ? [projectData.facultyId] : [];
    const degreeTypesInput: string[] = Array.isArray(projectData.degreeTypes)
      ? projectData.degreeTypes
      : projectData.degreeType ? [projectData.degreeType] : [];
    const projectTypesInput: string[] = Array.isArray(projectData.projectTypes)
      ? projectData.projectTypes
      : projectData.projectType ? [projectData.projectType] : [];
    // A project can now have more than one supervisor (e.g. a primary +
    // secondary) — supervisorId (old singular field) is accepted as a
    // fallback for any caller still on the old shape.
    const supervisorIds: string[] = Array.isArray(projectData.supervisorIds)
      ? projectData.supervisorIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
      : projectData.supervisorId ? [projectData.supervisorId] : [];

    if (facultyIds.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one faculty must be selected.', 'יש לבחור פקולטה אחת לפחות.') });
    }
    if (supervisorIds.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one supervisor must be selected.', 'יש לבחור מנחה אחד לפחות.') });
    }
    if (facultyIds.some((id) => !VALID_FACULTY_IDS_NO_ALL.includes(id))) {
      return res.status(400).json({ message: L(req, 'One or more selected faculties are invalid.', 'אחת או יותר מהפקולטות שנבחרו אינה תקינה.') });
    }
    const degreeTypes = DEGREE_TYPE_ORDER.filter((d) => degreeTypesInput.includes(d));
    const projectTypes = PROJECT_TYPE_ORDER.filter((t) => projectTypesInput.includes(t));
    if (degreeTypes.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one degree type must be selected.', 'יש לבחור סוג תואר אחד לפחות.') });
    }
    if (projectTypes.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one project type must be selected.', 'יש לבחור סוג פרויקט אחד לפחות.') });
    }

    // Previously unscoped — facultyId came straight from the request body, so
    // a faculty_admin could plant a project in a faculty other than their
    // own. Confine each selected faculty to one this staff member is
    // actually authorized in unless an explicit add_projects grant covers it
    // — reject the whole request if any one selected faculty fails, so a
    // partially-authorized submission never creates a partial fan-out.
    const isSystemAdmin = role === 'system_admin' || roles.includes('system_admin');
    if (!isSystemAdmin) {
      for (const facultyId of facultyIds) {
        const requestedScope = {
          facultyId,
          major: projectData.major,
          degreeLevel: degreeTypes[0]!,
          processType: projectTypes[0]!,
        };
        // administrative_secretary (also in PROJECT_CREATOR_ROLES) is
        // provisioned with facultyId 'all' (see CROSS_FACULTY_ROLES in
        // userController.ts) — a plain facultyId equality check here always
        // failed for her, since a real project faculty is never the literal
        // string 'all'. That silently forced her onto the hasActionGrant
        // fallback for every faculty, including the degree she's actually
        // assigned to via coordinatorScopes — she'd 403 creating a project in
        // her own scope unless someone had separately configured an explicit
        // permissionRule. withinCoordinatorScope covers both cases: a real
        // single facultyId (faculty_admin/grad_school_head, unchanged) or a
        // coordinatorScopes match (administrative_secretary/coordinator).
        const withinOwnFaculty = withinCoordinatorScope(req.user, requestedScope);
        if (!withinOwnFaculty && !hasActionGrant(req.user, 'add_projects', requestedScope)) {
          return res.status(403).json({ message: L(req, `Cannot create a project in faculty "${facultyId}" — outside your assigned scope.`, `לא ניתן ליצור פרויקט בפקולטה "${facultyId}" — מעבר לתחום שהוקצה לך.`) });
        }
      }
    }

    if (projectTypes.includes('thesis')) await assertMaySuperviseThesis(supervisorIds, facultyIds);

    // A project's major is optional — omitted means open to every major in
    // its faculty (today's implicit behavior, unchanged for existing
    // projects with no major field). If set, it must be a real program of
    // EVERY selected faculty, and — within EVERY selected supervisor's own
    // assignedMajors restriction, if they have one. Enforced for real by
    // applyApplication + firestore.rules.
    if (projectData.major) {
      for (const facultyId of facultyIds) {
        const validForFaculty = majorsForFaculty(facultyId);
        if (!validForFaculty.includes(projectData.major)) {
          return res.status(400).json({ message: L(req, `Invalid major "${projectData.major}" for faculty "${facultyId}".`, `המגמה "${projectData.major}" אינה תקינה עבור הפקולטה "${facultyId}".`) });
        }
      }
      for (const supervisorId of supervisorIds) {
        const supervisorSnap = await db.collection('users').doc(supervisorId).get();
        const supervisorMajors: string[] = supervisorSnap.data()?.assignedMajors ?? [];
        if (supervisorMajors.length > 0 && !supervisorMajors.includes(projectData.major)) {
          return res.status(400).json({ message: L(req, `Major "${projectData.major}" is outside supervisor "${supervisorSnap.data()?.displayName ?? supervisorId}"'s assigned majors.`, `המגמה "${projectData.major}" אינה בין המגמות המוקצות למנחה "${supervisorSnap.data()?.displayName ?? supervisorId}".`) });
        }
      }
    }

    // Every new project must be explicitly based on the faculty's currently-
    // approved workflow template for each (degreeType, projectType)
    // combination it's open to — resolved per selected faculty (a template
    // is faculty-scoped). Block creation entirely (nothing gets written) if
    // any faculty/combination has no approved template yet, rather than
    // silently falling back to the generic defaults.
    const refsByFaculty = new Map<string, Awaited<ReturnType<typeof resolveWorkflowTemplateRefs>>['refs']>();
    const missingMessages: string[] = [];
    for (const facultyId of facultyIds) {
      const { refs, missing } = await resolveWorkflowTemplateRefs(facultyId, degreeTypes, projectTypes, projectData.major ?? null);
      refsByFaculty.set(facultyId, refs);
      missing.forEach((m) => missingMessages.push(L(req, `${facultyId}: no approved workflow template for ${m.degreeType}/${m.projectType} — approve one in Workflow Templates first.`, `${facultyId}: אין תבנית תהליך מאושרת עבור ${m.degreeType}/${m.projectType} — יש לאשר תבנית בתבניות התהליך לפני כן.`)));
    }
    if (missingMessages.length > 0) {
      return res.status(400).json({ message: missingMessages.join(' ') });
    }

    const postingGroupId = facultyIds.length > 1 ? crypto.randomUUID() : null;
    const {
      facultyId: _omitFacultyId, facultyIds: _omitFacultyIds,
      degreeType: _omitDegreeType, degreeTypes: _omitDegreeTypes,
      projectType: _omitProjectType, projectTypes: _omitProjectTypes,
      supervisorId: _omitSupervisorId, supervisorIds: _omitSupervisorIds,
      prerequisites: _omitPrerequisites,
      minAverageGrade: _omitMinAverageGrade, minCreditPoints: _omitMinCreditPoints,
      semester: _omitSemester,
      ...sharedFields
    } = projectData;
    // Fall / spring / summer only (services/projectCardInfo.ts).
    const semester = validateProjectSemester(projectData.semester ?? null);
    if (!semester.ok) return res.status(400).json({ message: L(req, 'Semester must be fall, spring or summer.', 'הסמסטר חייב להיות סתיו, אביב או קיץ.') });
    // Pulled out of the spread and normalized explicitly (courses a student
    // must have completed, optionally with a minimum grade — see
    // services/prerequisites.ts) rather than trusted as raw client input,
    // matching createSupervisorProject.
    const prerequisites = normalizePrerequisites(projectData.prerequisites);
    // Same explicit-normalize treatment as prerequisites above — the
    // project's optional whole-transcript minimum average / accumulated
    // credit-points requirements (see prerequisites.ts's
    // normalizeMinAverageGrade/normalizeMinCreditPoints and
    // applicationSuggestionModel.ts's buildSuggestion).
    const minAverageGrade = normalizeMinAverageGrade(projectData.minAverageGrade);
    const minCreditPoints = normalizeMinCreditPoints(projectData.minCreditPoints);

    const batch = db.batch();
    const createdIds: string[] = [];
    for (const facultyId of facultyIds) {
      const newProjectRef = db.collection('projects').doc();
      createdIds.push(newProjectRef.id);
      // Permanent per-faculty record number (see services/projectRecordNumber.ts)
      // — assigned once, here, never recomputed. One per facultyId, even
      // when this call posts the same project across several faculties at
      // once (postingGroupId above).
      const recordNumber = await assignProjectRecordNumber(facultyId);
      batch.set(newProjectRef, {
        ...sharedFields,
        facultyId,
        recordNumber,
        degreeType: degreeTypes[0]!,
        degreeTypes,
        projectType: projectTypes[0]!,
        projectTypes,
        // supervisorId/secondarySupervisorId stay scalar (the "primary"/
        // "second" value, in submitted order) so every existing reader of
        // those two fields keeps working unchanged; supervisorIds carries
        // the full set for a future 3rd+ supervisor, which nothing else
        // reads yet.
        supervisorId: supervisorIds[0]!,
        secondarySupervisorId: supervisorIds[1] ?? null,
        supervisorIds,
        ...(semester.value ? { semester: semester.value } : {}),
        prerequisites,
        minAverageGrade,
        minCreditPoints,
        workflowTemplateRefs: refsByFaculty.get(facultyId),
        postingGroupId,
        projectId: newProjectRef.id,
        status: projectData.status || 'active',
        createdAt: new Date().toISOString(),
      });
    }
    await batch.commit();
    // Named secondary supervisor → the secondary_supervisor role is added.
    await syncSecondarySupervisorRole(supervisorIds[1]);

    return res.status(201).json({ success: true, id: createdIds[0], ids: createdIds, message: 'Project created.' });
  } catch (error: any) {
    if (error instanceof ThesisSupervisorError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
    console.error('createAdminProject Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to create project.', 'יצירת הפרויקט נכשלה.') });
  }
};

/**
 * 5. POST /api/admin/users/create
 * Registers a new user — creates the Firebase Auth account (Firestore doc ID
 * IS the Auth UID, matching every other part of this codebase that looks
 * users up by req.user.uid) with either an admin-supplied temporary password
 * or an auto-generated one, then emails the temp password and forces a
 * change on first login. Mirrors services/userImportExport.ts's
 * createImportedUserAccount — see that function for the reference pattern.
 */
// The only fields createAdminUser stores from the request body (see there).
const CREATE_USER_FIELDS = new Set([
  'email', 'displayName', 'displayNameHe', 'displayNameEn', 'phoneNumber', 'gender',
  'role', 'facultyId', 'degreeType', 'yearOfStudy', 'major', 'studentId', 'assignedMajors',
]);

export const createAdminUser = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');

  try {
    // tempPassword is never persisted to Firestore — split it out of the
    // spread so an admin-supplied plaintext password can't leak into the
    // user doc.
    //
    // SECURITY: only the fields the create forms actually send are kept.
    // This used to spread the whole request body into users/{uid}, so a
    // delegate (faculty_admin/program_head/grad_school_head, an admin
    // coordinator adding a student, or anyone holding add_users) could pass
    // `roles: [..., 'system_admin']`, permissionRules, coordinatorScopes,
    // *FacultyIds or twoFactorExempt — the admin-tier check below only looks
    // at `role` — and get a system_admin account plus its temp password back.
    // Roles beyond the primary one, grants and scopes are set afterwards
    // through role-update, which checks them.
    const { tempPassword: requestedTempPassword, ...rawUserData } = req.body ?? {};
    const userData: Record<string, any> = Object.fromEntries(
      Object.entries(rawUserData).filter(([key]) => CREATE_USER_FIELDS.has(key)),
    );

    if (typeof userData.role !== 'string' || !VALID_ROLES.includes(userData.role)) {
      return res.status(400).json({ message: L(req, `Invalid role: ${String(userData.role)}`, `תפקיד לא תקין: ${String(userData.role)}`) });
    }

    if (!userData.email || typeof userData.email !== 'string') {
      return res.status(400).json({ message: L(req, 'Email is required.', 'יש להזין כתובת אימייל.') });
    }
    if (!isValidEmailFormat(userData.email)) {
      return res.status(400).json({ message: L(req, `Invalid email format: "${userData.email}"`, `פורמט אימייל לא תקין: "${userData.email}"`) });
    }
    // Not restricted to a fixed domain allowlist (unlike student self-signup)
    // since staff/supervisors can have any real institutional or personal
    // address — instead verify the domain can actually receive mail at all,
    // catching typos (e.g. "gnail.com") before they waste a welcome email
    // send and confuse whoever's expecting the new account to work.
    if (!(await domainHasMailServer(userData.email))) {
      return res.status(400).json({ message: L(req, `This email's domain doesn't appear to accept mail: "${userData.email}"`, `הדומיין של כתובת האימייל הזו אינו נראה כמקבל דואר: "${userData.email}"`) });
    }
    if (!userData.displayName || typeof userData.displayName !== 'string') {
      return res.status(400).json({ message: L(req, 'Display name is required.', 'יש להזין שם תצוגה.') });
    }

    // A student's major must always be one of the canonical program slugs —
    // never free text or a facultyId fallback — since scope-matching (e.g.
    // coordinator assignment by major) depends on it being reliable.
    if (userData.role === 'student' && !VALID_MAJORS.has(userData.major)) {
      return res.status(400).json({ message: L(req, `Invalid major: "${userData.major}"`, `מגמה לא תקינה: "${userData.major}"`) });
    }

    // Supervisors/secondary_supervisors can optionally be restricted to a
    // subset of their faculty's majors — an empty/omitted list means
    // unrestricted (all majors in the faculty), matching today's implicit
    // behavior. Enforced for real at project-creation time (createSupervisorProject/
    // createAdminProject) and at application time (applyApplication).
    if (['supervisor', 'secondary_supervisor'].includes(userData.role)) {
      const assignedMajors = Array.isArray(userData.assignedMajors) ? userData.assignedMajors : [];
      const validForFaculty = majorsForFaculty(userData.facultyId);
      const invalid = assignedMajors.filter((m: unknown) => typeof m !== 'string' || !validForFaculty.includes(m));
      if (invalid.length > 0) {
        return res.status(400).json({ message: L(req, `Invalid major(s) for faculty "${userData.facultyId}": ${invalid.join(', ')}`, `מגמה(ות) לא תקינה(ות) לפקולטה "${userData.facultyId}": ${invalid.join(', ')}`) });
      }
      userData.assignedMajors = assignedMajors;
    } else {
      delete userData.assignedMajors;
    }

    // Previously system_admin-only with no delegation path at all. Two ways
    // in for a non-system_admin now: (a) faculty_admin/program_head/
    // grad_school_head acting within their own natural scope — no grant
    // needed, that's the whole point of letting them self-serve — or (b) an
    // explicit add_users grant (see scopeAuthorization.ts) scoped to the new
    // account's facultyId/major, for anyone else it's been delegated to.
    // Neither path may ever create an admin-tier account.
    if (!isSystemAdmin) {
      if (ADMIN_TIER_ROLES.includes(userData.role)) {
        return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
      }
      const requestedScope = { facultyId: userData.facultyId, major: userData.major };
      if (userData.role === 'student') {
        // "Add Student" (Users tab): administrative_secretary ("administrative
        // coordinator") and grad_school_head may self-serve within their own
        // scope — the exact same scope studentsListController's roster
        // already shows them, never looser (see isStudentWithinStaffScope).
        // Falls back to an explicit add_users grant for anyone else it's
        // been delegated to, same as every other role below.
        const allowed =
          isStudentWithinStaffScope(req.user, { facultyId: userData.facultyId, major: userData.major, degreeType: userData.degreeType }) ||
          hasActionGrant(req.user, 'add_users', requestedScope);
        if (!allowed) {
          return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
        }
      } else {
        const callerRole = req.user?.role ?? '';
        const isDelegateAdmin = DELEGATE_ADMIN_ROLES.includes(callerRole);
        const inOwnFacultyScope = isDelegateAdmin && facultyIdWithinDelegateScope(req.user, callerRole, userData.facultyId);
        if (!inOwnFacultyScope && !hasActionGrant(req.user, 'add_users', requestedScope)) {
          return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
        }
      }
    }

    // Already someone's extra email (services/userEmails.ts) — same person,
    // don't create a second account for them.
    const extraEmailOwner = await findUserByAnyEmail(userData.email);
    // An account made for this email from the student roster and never used
    // (services/placeholderUsers.ts): activate it with these details.
    if (extraEmailOwner && extraEmailOwner.data().isPlaceholder === true && userData.role !== 'student'
      && String(extraEmailOwner.data().email ?? '').toLowerCase() === String(userData.email).toLowerCase()) {
      const placeholderUid = extraEmailOwner.id;
      const tempPassword = await activatePlaceholderStaff(placeholderUid, { ...userData, hasSeenOnboardingTour: false, seenFieldGuides: [] });
      if (tempPassword) {
        try {
          await notifyUser({
            recipientId: placeholderUid,
            type: 'account_created',
            titleHe: '🎓 ברוך הבא למערכת',
            titleEn: '🎓 Welcome to the System',
            bodyHe: `מנהל המערכת הוסיף אותך למערכת ניהול פרויקטי הגמר. בדוק את תיבת הדוא"ל שלך לפרטי ההתחברות. כניסה למערכת: ${WEBSITE_URL}`,
            bodyEn: `The system administrator added you to the Projects & Thesis Management System. Check your email for login details. Log in at: ${WEBSITE_URL}`,
            emailData: { email: userData.email, tempPassword, appLinkIos: APP_LINK_URL_IOS, appLinkAndroid: APP_LINK_URL_ANDROID },
          });
        } catch (notifyError) {
          console.error(`Welcome notification failed for ${userData.email}:`, notifyError);
        }
        return res.status(201).json({ success: true, id: placeholderUid, tempPassword, activatedRosterAccount: true, message: 'User created.' });
      }
    }
    if (extraEmailOwner) {
      return res.status(409).json({ message: L(
        req,
        `This email already belongs to ${extraEmailOwner.data().email ?? 'another user'} (as an extra email).`,
        `כתובת זו כבר שייכת ל-${extraEmailOwner.data().email ?? 'משתמש אחר'} (כאימייל נוסף).`,
      ) });
    }

    let tempPassword: string;
    if (requestedTempPassword) {
      if (typeof requestedTempPassword !== 'string') {
        return res.status(400).json({ message: L(req, 'Invalid temporary password.', 'סיסמה זמנית לא תקינה.') });
      }
      // Same policy userController.ts's changePassword enforces — a custom
      // temp password shouldn't get to skip the bar the account's real
      // password will be held to a moment later anyway.
      const policyError = userData.role === 'system_admin'
        ? validateSystemAdminPassword(requestedTempPassword)
        : validateStandardPassword(requestedTempPassword);
      if (policyError) return res.status(400).json({ message: policyError });
      tempPassword = requestedTempPassword;
    } else {
      tempPassword = generateTempPassword();
    }

    let authUser;
    try {
      authUser = await admin.auth().createUser({
        email: userData.email,
        password: tempPassword,
        displayName: userData.displayName,
        // Admin-provisioned accounts are trusted (created directly by
        // system_admin) — not self-registered, so login.tsx's
        // emailVerified gate (meant for self-signup students) doesn't
        // apply here. Without this every admin-created account would be
        // locked out on first login with "please verify your email."
        emailVerified: true,
      });
    } catch (authError: any) {
      if (authError?.code === 'auth/email-already-exists') {
        return res.status(409).json({ message: L(req, 'A user with this email already exists.', 'משתמש עם כתובת אימייל זו קיים כבר.') });
      }
      throw authError;
    }

    await db.collection('users').doc(authUser.uid).set({
      ...userData,
      uid: authUser.uid,
      isValidated: true,
      totp_enabled: false,       // becomes true after they complete setup2fa
      totp_last_verified: null,
      isActive: true,
      mustChangePassword: true, // enforced in-app on first login — see /api/users/change-password
      hasSeenOnboardingTour: false,
      seenFieldGuides: [],
      createdAt: new Date().toISOString()
    });
    await setTempPasswordHash(authUser.uid, tempPassword);
    // A supervisor named on the student roster before they had an account
    // gets linked to those students/projects now (services/pendingSupervisorLink.ts).
    await linkPendingSupervisorAssignments(authUser.uid);

    try {
      // Also attempts SMS (iff a phoneNumber was given) and push (naturally
      // skipped — no expoPushToken exists yet for a brand-new account).
      // Delivery outcome for every channel is persisted on the created
      // notification doc — see services/notify.ts.
      await notifyUser({
        recipientId: authUser.uid,
        type: 'account_created',
        titleHe: '🎓 ברוך הבא למערכת',
        titleEn: '🎓 Welcome to the System',
        bodyHe: `מנהל המערכת הוסיף אותך למערכת ניהול פרויקטי הגמר. בדוק את תיבת הדוא"ל שלך לפרטי ההתחברות. כניסה למערכת: ${WEBSITE_URL}`,
        bodyEn: `The system administrator added you to the Projects & Thesis Management System. Check your email for login details. Log in at: ${WEBSITE_URL}`,
        emailData: {
          email: userData.email,
          tempPassword,
          appLinkIos:     APP_LINK_URL_IOS,
          appLinkAndroid: APP_LINK_URL_ANDROID,
        },
      });
    } catch (notifyError) {
      console.error(`Welcome notification failed for ${userData.email}:`, notifyError);
    }

    return res.status(201).json({ success: true, id: authUser.uid, tempPassword, message: 'User created.' });
  } catch (error: any) {
    console.error('createAdminUser Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to create user.', 'יצירת המשתמש נכשלה.') });
  }
};

/**
 * 6. POST /api/admin/projects/:id/enroll-student
 * Manually forces a student enrollment into a specific project.
 */
export const enrollStudentAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'project', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { id: projectId } = req.params;
  // track: optional explicit choice of which track (degreeType/projectType)
  // to enroll this student under, for a project open to more than one —
  // defaults to the project's own primary values when omitted.
  const { studentId, track } = req.body;

  if (!isValidDocId(studentId)) return res.status(400).json({ message: L(req, 'Missing studentId in request body.', 'חסר מזהה סטודנט (studentId) בגוף הבקשה.') });
  if (!isValidDocId(projectId)) {
    return res.status(400).json({
        success:false,
        message: L(req, 'projectId is not good', 'מזהה הפרויקט (projectId) אינו תקין.')
    })
  }
  try {
    const projectRef = db.collection('projects').doc(projectId);
    const [projectSnap, studentSnap] = await Promise.all([
      projectRef.get(),
      db.collection('users').doc(studentId).get(),
    ]);

    if (!projectSnap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    if (!studentSnap.exists || studentSnap.data()?.hasActiveProject) {
      return res.status(400).json({ message: L(req, 'Student not found or already assigned to a project.', 'הסטודנט לא נמצא, או שהוא כבר משובץ לפרויקט.') });
    }

    const projectData = projectSnap.data()!;
    try {
      await enrollStudentInProject(projectId, studentId, projectData.supervisorId, projectData.facultyId, track);
    } catch (enrollError: any) {
      if (enrollError?.message === 'This project has already reached its student capacity.') {
        return res.status(409).json({ message: enrollError.message });
      }
      throw enrollError;
    }

    return res.status(200).json({ success: true, message: 'Student officially enrolled.' });
  } catch (error: any) {
    if (error instanceof ThesisSupervisorError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
    console.error('enrollStudentAdmin Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to enroll student.', 'שיבוץ הסטודנט נכשל.') });
  }
};

/**
 * 7. POST /api/admin/users/:id/role-update
 * Changes a user's operational privileges (e.g., 'student' -> 'supervisor').
 */
export const updateUserRoleAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');

  const { id: userId } = req.params;
  const {
    role, roles, facultyId, assignedMajors, supervisorFacultyIds, secondarySupervisorFacultyIds,
    facultyAdminFacultyIds, programHeadFacultyIds, gradSchoolHeadFacultyIds, internalExaminerFacultyIds,
    permissionRules, coordinatorScopes, degreeType, major, yearOfStudy,
  } = req.body;

  if (!role) return res.status(400).json({ message: L(req, 'Missing role parameter.', 'חסר פרמטר role (תפקיד).') });
  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ message: L(req, `Invalid role: ${role}`, `תפקיד לא תקין: ${role}`) });
  }
  if (roles !== undefined) {
    if (!Array.isArray(roles) || !roles.every((r: string) => VALID_ROLES.includes(r))) {
      return res.status(400).json({ message: L(req, 'Invalid roles array.', 'מערך roles לא תקין.') });
    }
  }
  if (!isValidDocId(userId)) {
    return res.status(400).json({
        success:false,
        message: L(req, 'userId is not valid', 'מזהה המשתמש (userId) אינו תקין.')
    })
  }

  const callerRole = req.user?.role ?? '';
  const isDelegateAdmin = DELEGATE_ADMIN_ROLES.includes(callerRole);
  // A delegate's own scope for their role — own facultyId, or an extra
  // faculty granted for that role (see facultyIdWithinDelegateScope).
  // grad_school_head used to be exempt entirely (any faculty was "their
  // own"); it's now scoped like faculty_admin/program_head, just against
  // its own gradSchoolHeadFacultyIds field.
  const scopeAllowedForCaller = (facultyIdToCheck: unknown) =>
    facultyIdWithinDelegateScope(req.user, callerRole, facultyIdToCheck);

  // Previously system_admin-only with no delegation path at all for the
  // granular grant fields. Now: faculty_admin/program_head/grad_school_head
  // may set permissionRules/coordinatorScopes too, but only within their own
  // scope, and never the two most sensitive actions (delete_users,
  // all_actions) — those stay system_admin-exclusive even for delegates.
  // Anyone else non-system_admin still can't touch these fields at all.
  if (!isSystemAdmin) {
    // SECURITY: the additional roles count too — checking only `role` let a
    // delegate send {role:'supervisor', roles:['supervisor','system_admin']}
    // and make any account (their own second one included) a system_admin.
    const requestedRoles = [role, ...(Array.isArray(roles) ? roles : [])];
    if (requestedRoles.some((r) => ADMIN_TIER_ROLES.includes(r))) {
      return res.status(403).json({ message: L(req, 'Cannot grant an admin-tier role.', 'לא ניתן להעניק תפקיד בדרגת ניהול (admin).') });
    }
    if (permissionRules !== undefined || coordinatorScopes !== undefined) {
      if (!isDelegateAdmin) {
        return res.status(403).json({ message: L(req, 'Only system_admin may modify granular permissions.', 'רק מנהל מערכת יכול לשנות הרשאות מפורטות.') });
      }
      for (const rule of Array.isArray(permissionRules) ? permissionRules : []) {
        if (Array.isArray(rule?.actions) && rule.actions.some((a: string) => DELEGATE_RESTRICTED_ACTIONS.includes(a as any))) {
          return res.status(403).json({ message: L(req, 'Only system_admin may grant delete_users or all_actions.', 'רק מנהל מערכת יכול להעניק את ההרשאות delete_users או all_actions.') });
        }
        if (!scopeAllowedForCaller(rule?.facultyId)) {
          return res.status(403).json({ message: L(req, 'Cannot grant a permission scoped outside your own faculty.', 'לא ניתן להעניק הרשאה החוסה מעבר לפקולטה שלך.') });
        }
      }
      for (const scope of Array.isArray(coordinatorScopes) ? coordinatorScopes : []) {
        if (!scopeAllowedForCaller(scope?.facultyId)) {
          return res.status(403).json({ message: L(req, 'Cannot grant a coordinator scope outside your own faculty.', 'לא ניתן להעניק תחום סמכות של רכז מעבר לפקולטה שלך.') });
        }
      }
    }
  }

  // Granular per-user permission grants and a coordinator's own operational
  // scope — see lib/permissions.ts (web) / constants/permissions.ts (mobile)
  // and server/src/services/scopeAuthorization.ts for how these get enforced.
  let resolvedPermissionRules: ScopeRule[] | undefined;
  if (permissionRules !== undefined) {
    if (!Array.isArray(permissionRules)) {
      return res.status(400).json({ message: L(req, 'Invalid permissionRules: expected an array.', 'permissionRules לא תקין: נדרש מערך.') });
    }
    for (const rule of permissionRules) {
      const error = validateScopeRule(rule);
      if (error) return res.status(400).json({ message: L(req, `Invalid permission rule: ${error}`, `כלל הרשאה לא תקין: ${error}`) });
    }
    resolvedPermissionRules = permissionRules as ScopeRule[];
  }

  let resolvedCoordinatorScopes: CoordinatorScope[] | undefined;
  if (coordinatorScopes !== undefined) {
    if (!Array.isArray(coordinatorScopes)) {
      return res.status(400).json({ message: L(req, 'Invalid coordinatorScopes: expected an array.', 'coordinatorScopes לא תקין: נדרש מערך.') });
    }
    for (const scope of coordinatorScopes) {
      const error = validateCoordinatorScope(scope);
      if (error) return res.status(400).json({ message: L(req, `Invalid coordinator scope: ${error}`, `תחום סמכות רכז לא תקין: ${error}`) });
    }
    resolvedCoordinatorScopes = coordinatorScopes as CoordinatorScope[];
  }

  // "Supervisor-like" by EFFECTIVE role (primary or additional) — a
  // system_admin/grad_school_head etc. who holds 'supervisor' as an
  // additional role is supervisor-like too, matching EditUserModal's own
  // isSupervisorLike check. Previously this only checked the primary
  // `role`, so assignedMajors collected by the modal for such an account
  // was silently dropped here.
  const isSupervisorLikeRole =
    ['supervisor', 'secondary_supervisor'].includes(role) ||
    (Array.isArray(roles) && roles.some((r: string) => ['supervisor', 'secondary_supervisor'].includes(r)));

  // Effective-role check for the student-only `major`/`degreeType` fields
  // below, same pattern as isSupervisorLikeRole above.
  const isStudentRole =
    role === 'student' || (Array.isArray(roles) && roles.includes('student'));

  // A student's department (major) and degree level, editable here for the
  // first time (previously only settable at account-creation time via
  // createAdminUser) — EditUserModal sends these for any account holding
  // the student role (primary or additional), and both are optional per-field:
  // a caller that omits them (editing a non-student, or an older screen that
  // hasn't been updated) leaves whatever is already on the doc untouched —
  // never wiped, since scope-matching (coordinatorScopes/permissionRules)
  // and trackPolicy (see lib/studentTrack.ts) both depend on these being
  // reliable. Same canonical-slug + faculty validation as createAdminUser.
  let resolvedMajor: string | undefined;
  if (isStudentRole && major !== undefined) {
    if (typeof major !== 'string' || !VALID_MAJORS.has(major)) {
      return res.status(400).json({ message: L(req, `Invalid major: "${major}"`, `מגמה לא תקינה: "${major}"`) });
    }
    const validForFaculty = majorsForFaculty(facultyId);
    if (!validForFaculty.includes(major)) {
      return res.status(400).json({ message: L(req, `Invalid major "${major}" for faculty "${facultyId}".`, `המגמה "${major}" אינה תקינה עבור הפקולטה "${facultyId}".`) });
    }
    resolvedMajor = major;
  }

  let resolvedDegreeType: 'bachelors' | 'masters' | undefined;
  if (isStudentRole && degreeType !== undefined) {
    if (degreeType !== 'bachelors' && degreeType !== 'masters') {
      return res.status(400).json({ message: L(req, `Invalid degreeType: "${degreeType}"`, `סוג תואר לא תקין: "${degreeType}"`) });
    }
    resolvedDegreeType = degreeType;
  }

  // Year of study — same 1..10 integer rule as updateStudentAcademicYear.
  // Sent by EditUserModal for any account holding the student role (incl. a
  // staff member who's also a student elsewhere — that dedicated endpoint
  // refuses non-primary students). Who may CHANGE an existing value is
  // checked below once the current doc is loaded.
  let resolvedYearOfStudy: number | undefined;
  if (isStudentRole && yearOfStudy !== undefined && yearOfStudy !== null) {
    if (typeof yearOfStudy !== 'number' || !Number.isInteger(yearOfStudy) || yearOfStudy < 1 || yearOfStudy > 10) {
      return res.status(400).json({ message: L(req, 'yearOfStudy must be an integer between 1 and 10.', 'yearOfStudy חייב להיות מספר שלם בין 1 ל-10.') });
    }
    resolvedYearOfStudy = yearOfStudy;
  }

  // Supervisors/secondary_supervisors can optionally be restricted to a
  // subset of their (possibly just-changed) faculty's majors — same
  // validation/semantics as createAdminUser. Only meaningful alongside a
  // facultyId, so validate against whatever facultyId this request is
  // actually setting.
  let resolvedAssignedMajors: string[] | undefined;
  if (isSupervisorLikeRole) {
    resolvedAssignedMajors = Array.isArray(assignedMajors) ? assignedMajors : [];
    const validForFaculty = majorsForFaculty(facultyId);
    const invalid = resolvedAssignedMajors.filter((m: unknown) => typeof m !== 'string' || !validForFaculty.includes(m));
    if (invalid.length > 0) {
      return res.status(400).json({ message: L(req, `Invalid major(s) for faculty "${facultyId}": ${invalid.join(', ')}`, `מגמה(ות) לא תקינה(ות) לפקולטה "${facultyId}": ${invalid.join(', ')}`) });
    }
  }

  // Extra faculties this user is offered as `supervisor`/`secondary_supervisor`
  // in, beyond their own facultyId — tracked independently per role so the
  // same person can be a full supervisor in one faculty and only a
  // co-supervisor in another (see getSupervisorsList's eligibleAsSupervisor/
  // eligibleAsSecondary). For a CROSS-FACULTY account (facultyId === 'all')
  // this is a restriction (unset/empty = every faculty, unchanged legacy
  // behavior); for a normal single-faculty account it's an addition on top
  // of their own facultyId.
  const isSupervisorRole =
    role === 'supervisor' || (Array.isArray(roles) && roles.includes('supervisor'));
  const isSecondarySupervisorRole =
    role === 'secondary_supervisor' || (Array.isArray(roles) && roles.includes('secondary_supervisor'));

  const validateFacultyIdList = (input: unknown): { ok: true; value: string[] } | { ok: false; invalid: string[] } => {
    const value = Array.isArray(input) ? input.filter((id: unknown): id is string => typeof id === 'string') : [];
    const invalid = value.filter((id) => !VALID_FACULTY_IDS_NO_ALL.includes(id));
    return invalid.length > 0 ? { ok: false, invalid } : { ok: true, value };
  };

  let resolvedSupervisorFacultyIds: string[] | undefined;
  if (isSupervisorRole) {
    const result = validateFacultyIdList(supervisorFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedSupervisorFacultyIds = result.value;
  }

  let resolvedSecondarySupervisorFacultyIds: string[] | undefined;
  if (isSecondarySupervisorRole) {
    const result = validateFacultyIdList(secondarySupervisorFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedSecondarySupervisorFacultyIds = result.value;
  }

  // Same additive/restrictive extra-faculty idea, one independent field per
  // role — see effectiveFacultyIds in scopeAuthorization.ts. Unlike
  // supervisor/secondary_supervisor, these four can also be the request's
  // PRIMARY role (not just an additional one) since a user only ever has one
  // primary role — `isXRole` below checks both, matching isSupervisorRole.
  const isFacultyAdminRole =
    role === 'faculty_admin' || (Array.isArray(roles) && roles.includes('faculty_admin'));
  const isProgramHeadRole =
    role === 'program_head' || (Array.isArray(roles) && roles.includes('program_head'));
  const isGradSchoolHeadRole =
    role === 'grad_school_head' || (Array.isArray(roles) && roles.includes('grad_school_head'));
  const isInternalExaminerRole =
    role === 'internal_examiner' || (Array.isArray(roles) && roles.includes('internal_examiner'));

  let resolvedFacultyAdminFacultyIds: string[] | undefined;
  if (isFacultyAdminRole) {
    const result = validateFacultyIdList(facultyAdminFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedFacultyAdminFacultyIds = result.value;
  }

  let resolvedProgramHeadFacultyIds: string[] | undefined;
  if (isProgramHeadRole) {
    const result = validateFacultyIdList(programHeadFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedProgramHeadFacultyIds = result.value;
  }

  let resolvedGradSchoolHeadFacultyIds: string[] | undefined;
  if (isGradSchoolHeadRole) {
    const result = validateFacultyIdList(gradSchoolHeadFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedGradSchoolHeadFacultyIds = result.value;
  }

  let resolvedInternalExaminerFacultyIds: string[] | undefined;
  if (isInternalExaminerRole) {
    const result = validateFacultyIdList(internalExaminerFacultyIds);
    if (!result.ok) return res.status(400).json({ message: L(req, `Invalid faculty id(s): ${result.invalid.join(', ')}`, `מזהה(י) פקולטה לא תקין(ים): ${result.invalid.join(', ')}`) });
    resolvedInternalExaminerFacultyIds = result.value;
  }

  try {
    const beforeSnap = await db.collection('users').doc(userId).get();
    const before = beforeSnap.data();

    if (!isSystemAdmin) {
      if (!before) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
      // Every role the target holds, not only the primary one — an account
      // with an admin-tier role in roles[] behind a non-admin primary role
      // is still an admin-tier account.
      if (holdsAdminTierRole(before)) {
        return res.status(403).json({ message: L(req, 'Cannot modify an admin-tier account.', 'לא ניתן לשנות חשבון בדרגת ניהול (admin).') });
      }
      const currentScope = { facultyId: before.facultyId, major: before.major };
      const newFacultyId = typeof facultyId === 'string' && facultyId ? facultyId : before.facultyId;
      const newScope = { facultyId: newFacultyId, major: before.major };
      // A delegate acting within their own faculty (any faculty, for
      // grad_school_head) needs no pre-existing grant — that's the point of
      // letting them self-serve. Anyone else (e.g. a coordinator holding an
      // explicit edit_users grant) still goes through the grant check.
      const inOwnFacultyScope = isDelegateAdmin && scopeAllowedForCaller(currentScope.facultyId) && scopeAllowedForCaller(newScope.facultyId);
      if (!inOwnFacultyScope && (!hasActionGrant(req.user, 'edit_users', currentScope) || !hasActionGrant(req.user, 'edit_users', newScope))) {
        return res.status(403).json({ message: L(req, 'Cannot modify a user outside your assigned scope.', 'לא ניתן לשנות משתמש מעבר לתחום שהוקצה לך.') });
      }
    }

    // Changing an EXISTING year of study is an academic-year decision (it
    // drives eligibility) — reserved for the same roles as
    // updateStudentAcademicYear. Filling in a missing one is allowed for
    // anyone who may edit this user, so a delegate isn't stuck on the form.
    if (resolvedYearOfStudy !== undefined && before?.yearOfStudy != null &&
        before.yearOfStudy !== resolvedYearOfStudy && !hasAnyRole(req.user, ACADEMIC_YEAR_ROLES)) {
      return res.status(403).json({ message: L(req, "Only system_admin or administrative_secretary may change a student's academic year.", 'רק מנהל מערכת או מזכירה אדמיניסטרטיבית יכולים לשנות את שנת הלימודים של סטודנט.') });
    }

    // Keep the stored eligibility flag in step whenever any of its three
    // inputs changes here (getMyProfile recomputes it live too, but other
    // readers use the stored value).
    const eligibilityInputsChanged = resolvedYearOfStudy !== undefined || resolvedMajor !== undefined || resolvedDegreeType !== undefined;
    const nextIsEligible = isStudentRole && eligibilityInputsChanged
      ? computeIsEligible(
          resolvedDegreeType ?? before?.degreeType ?? null,
          resolvedMajor ?? before?.major ?? null,
          resolvedYearOfStudy ?? before?.yearOfStudy ?? null,
        )
      : undefined;

    await db.collection('users').doc(userId).update({
      role: role,
      ...(resolvedYearOfStudy !== undefined ? { yearOfStudy: resolvedYearOfStudy } : {}),
      ...(nextIsEligible !== undefined ? { isEligibleForProcess: nextIsEligible } : {}),
      // Additional roles (e.g. secondary_supervisor on top of supervisor) —
      // previously collected by the Edit User modal but silently dropped here.
      roles: Array.isArray(roles) ? roles : admin.firestore.FieldValue.delete(),
      // facultyId was collected by the Edit User modal but never actually
      // persisted here until now — needed so a supervisor's assignedMajors
      // (below) always corresponds to their real, saved faculty.
      ...(typeof facultyId === 'string' && facultyId ? { facultyId } : {}),
      ...(resolvedMajor !== undefined ? { major: resolvedMajor } : {}),
      ...(resolvedDegreeType !== undefined ? { degreeType: resolvedDegreeType } : {}),
      assignedMajors: resolvedAssignedMajors ?? admin.firestore.FieldValue.delete(),
      supervisorFacultyIds: resolvedSupervisorFacultyIds ?? admin.firestore.FieldValue.delete(),
      secondarySupervisorFacultyIds: resolvedSecondarySupervisorFacultyIds ?? admin.firestore.FieldValue.delete(),
      facultyAdminFacultyIds: resolvedFacultyAdminFacultyIds ?? admin.firestore.FieldValue.delete(),
      programHeadFacultyIds: resolvedProgramHeadFacultyIds ?? admin.firestore.FieldValue.delete(),
      gradSchoolHeadFacultyIds: resolvedGradSchoolHeadFacultyIds ?? admin.firestore.FieldValue.delete(),
      internalExaminerFacultyIds: resolvedInternalExaminerFacultyIds ?? admin.firestore.FieldValue.delete(),
      permissionRules: resolvedPermissionRules?.length ? resolvedPermissionRules : admin.firestore.FieldValue.delete(),
      coordinatorScopes: resolvedCoordinatorScopes?.length ? resolvedCoordinatorScopes : admin.firestore.FieldValue.delete(),
      // Flattened mirror of coordinatorScopes' facultyId values, kept in sync
      // here so mobile/firestore.rules can check it cheaply — Firestore
      // rules can't iterate an array-of-objects field to pull out just the
      // facultyId of each entry, so this is the one thing rules actually
      // needs duplicated. 'all' is a real possible entry (a coordinator
      // scope can itself be facultyId:'all'), checked for directly by the
      // rules the same way every other *FacultyIds field's 'all' sentinel
      // already is. See H7 in AUDIT_WEB_SERVER_SECURITY_BUGS_2026_10_07.md.
      coordinatorScopeFacultyIds: resolvedCoordinatorScopes?.length
        ? [...new Set(resolvedCoordinatorScopes.map((s) => s.facultyId))]
        : admin.firestore.FieldValue.delete(),
      updatedAt: new Date().toISOString()
    });

    // Privilege changes are exactly the kind of action this app's prior
    // security audits have flagged as needing a trail — log after the write
    // commits so a logging failure can never block the role change itself.
    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      action: 'role_changed',
      entityType: 'user',
      entityId: userId,
      oldValue: {
        role: before?.role ?? null,
        roles: before?.roles ?? [],
        permissionRuleCount: (before?.permissionRules ?? []).length,
        coordinatorScopeCount: (before?.coordinatorScopes ?? []).length,
        yearOfStudy: before?.yearOfStudy ?? null,
      },
      newValue: {
        role,
        roles: Array.isArray(roles) ? roles : [],
        permissionRuleCount: resolvedPermissionRules?.length ?? 0,
        coordinatorScopeCount: resolvedCoordinatorScopes?.length ?? 0,
        yearOfStudy: resolvedYearOfStudy ?? before?.yearOfStudy ?? null,
      },
    });

    // A supervisor named on the student roster before they had an account
    // gets linked to those students/projects now (services/pendingSupervisorLink.ts).
    await linkPendingSupervisorAssignments(userId);

    return res.status(200).json({ success: true, message: `User role updated to ${role}.` });
  } catch (error: any) {
    console.error('updateUserRoleAdmin Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update user role.', 'עדכון תפקיד המשתמש נכשל.') });
  }
};

/**
 * 8. POST /api/admin/users/:id/toggle-status
 * Suspends or activates a user account.
 */
export const toggleUserStatusAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'user', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { id: userId } = req.params;
  const { isActive } = req.body;

  if (typeof isActive !== 'boolean') {
    return res.status(400).json({ message: L(req, 'isActive must be a boolean value.', 'השדה isActive חייב להיות ערך בוליאני (true/false).') });
  }
  if (!isValidDocId(userId)) {
    return res.status(400).json({
        success:false,
        message: L(req, 'userId is not valid', 'מזהה המשתמש (userId) אינו תקין.')
    })
  }
  try {
    await db.collection('users').doc(userId).update({
      isActive: isActive,
      updatedAt: new Date().toISOString()
    });

    // Reactivating also clears the Auth-level `disabled` flag — the only
    // recovery path for an account the login-security flow locked (an
    // unresolved 3-failed-attempts incident) and the owner never responded
    // to. Without this an admin could flip isActive back on here and the
    // account would still be unable to sign in at all.
    if (isActive) {
      await admin.auth().updateUser(userId, { disabled: false }).catch((err) => {
        console.error(`Failed to clear Auth-level disabled flag for ${userId}:`, err);
      });
      // Same stale-incident bug as resetUserPasswordAdmin — see
      // clearStalePendingIncident's comment.
      await clearStalePendingIncident(userId);
      // A reactivated supervisor picks up anything that waited on their email.
      await linkPendingSupervisorAssignments(userId);
    } else {
      // Stop sign-in and direct Firestore access too — see services/accountSignIn.ts.
      await blockSignIn(userId);
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      action: 'user_active_toggled',
      entityType: 'user',
      entityId: userId,
      newValue: { isActive },
    });
    return res.status(200).json({ success: true, message: `User status updated to ${isActive ? 'Active' : 'Suspended'}.` });
  } catch (error: any) {
    console.error('toggleUserStatusAdmin Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to toggle user status.', 'עדכון סטטוס המשתמש נכשל.') });
  }
};

/**
 * POST /api/admin/users/:id/reset-onboarding
 * Clears a user's dismissed-walkthrough state so the app-wide onboarding
 * tour and every per-screen field-guide walkthrough (student-apply-project,
 * new-project-form, etc. — see FieldGuideOverlay/markFieldGuideSeen) show
 * again on their next visit. system_admin only, since this touches another
 * user's doc directly rather than the self-serve endpoints in
 * userController.ts (completeOnboardingTour/markFieldGuideSeen), which only
 * ever write the caller's own uid.
 */
export const resetUserOnboardingAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'user', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { id: userId } = req.params;
  if (!isValidDocId(userId)) {
    return res.status(400).json({ message: L(req, 'Missing user id.', 'חסר מזהה משתמש.') });
  }

  try {
    await db.collection('users').doc(userId).update({
      hasSeenOnboardingTour: false,
      seenFieldGuides: [],
    });

    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('resetUserOnboardingAdmin Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reset onboarding walkthroughs.', 'איפוס מסכי ההכרה נכשל.') });
  }
};

/**
 * POST /api/admin/users/:id/reset-password
 * Generates a new temporary password for a user and forces a change on
 * their next login — the supported alternative to erasing and recreating an
 * account just to give it a new password. Mirrors the exact Admin-SDK +
 * mustChangePassword/tempPasswordHash convention already used by
 * createAdminUser and loginSecurity.ts's resolveIncident (owner decision).
 *
 * system_admin may reset anyone. administrative_secretary ("administrative
 * coordinator") may additionally reset a *student's* password, scoped to
 * their own faculty/major via withinCoordinatorScope — same scoping
 * convention as getStudentDetail/listStudentsForScope, since a coordinator's
 * real jurisdiction is "the students in their faculty/major", not staff or
 * students outside it.
 */
export const resetUserPasswordAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  const isAdminCoordinator = hasAnyRole(req.user, ['administrative_secretary']);
  if (!isSystemAdmin && !isAdminCoordinator) {
    await logPermissionDenied(req, 'user', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  const { id: userId } = req.params;
  if (!isValidDocId(userId)) return res.status(400).json({ message: L(req, 'Missing userId.', 'חסר מזהה משתמש.') });

  // This always issues a random temp password + forces a change on next
  // login (see this function's own doc comment) — exactly what you don't
  // want on your own account, where you already know what you're trying to
  // set. Self-targeting here used to silently lock the admin out of their
  // own session (disabled: false is a no-op when you're not disabled, but
  // the password still changes out from under you mid-session) for no
  // reason: the real tool for changing your own password is the normal
  // account-settings Change Password screen, which lets you pick the exact
  // value directly instead of being forced through this recovery flow.
  if (userId === req.user?.uid) {
    return res.status(400).json({ message: L(req, "Cannot reset your own password here — use Change Password in your account settings instead.", "לא ניתן לאפס כאן את הסיסמה שלך — יש להשתמש באפשרות 'שינוי סיסמה' בהגדרות החשבון שלך.") });
  }

  try {
    const targetSnap = await db.collection('users').doc(userId).get();
    if (!targetSnap.exists) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const target = targetSnap.data()!;

    if (!isSystemAdmin) {
      // administrative_secretary: student only, and only within their own
      // faculty/major scope — never another coordinator, supervisor, or a
      // student outside their jurisdiction.
      // Student and nothing else — a multi-role account whose primary role
      // is student (e.g. also a supervisor) would otherwise hand its staff
      // identity to whoever resets the password.
      if (!isStudentOnly(target)) {
        await logPermissionDenied(req, 'user', userId);
        return res.status(403).json({ message: L(req, 'Access denied: can only reset passwords for students in your faculty.', 'הגישה נדחתה: ניתן לאפס סיסמאות רק לסטודנטים בפקולטה שלך.') });
      }
      if (!withinCoordinatorScope(req.user, { facultyId: target.facultyId ?? '', major: target.major || undefined })) {
        await logPermissionDenied(req, 'user', userId);
        return res.status(403).json({ message: L(req, 'Access denied: student is outside your faculty/major scope.', 'הגישה נדחתה: הסטודנט אינו בתחום הפקולטה/החטיבה שלך.') });
      }
    }

    const tempPassword = generateTempPassword();
    // Also clears the Auth-level `disabled` flag — same recovery rationale as
    // toggleUserStatusAdmin's reactivation branch — but leaves Firestore
    // `isActive` untouched, since that's a separate, deliberate suspension
    // flag with its own toggle.
    await admin.auth().updateUser(userId, { password: tempPassword, disabled: false });
    forgetTokensValidAfter(userId);
    await db.collection('users').doc(userId).update({
      mustChangePassword: true,
      updatedAt: new Date().toISOString(),
    });
    await setTempPasswordHash(userId, tempPassword);
    // Re-enabling here bypasses the normal lift-lockout flow — if this user
    // had a 3-strikes incident outstanding, resolve it too so it doesn't
    // stay stuck at 'pending' forever. See clearStalePendingIncident's own
    // comment for the real incident this fixes.
    await clearStalePendingIncident(userId);
    // A registered phone signs in without the password — unregister them all
    // so the reset actually locks out whoever had access before.
    await removeAllDevices(userId);

    try {
      await sendNotificationEmail({
        toEmail: target.email,
        type: 'temp_password_issued',
        lang: target.language === 'en' ? 'en' : 'he',
        data: { name: target.displayName || '', tempPassword },
      });
    } catch (err) {
      console.error(`Failed to send temp_password_issued email for ${userId}:`, err);
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role ?? '',
      action: 'password_reset_by_admin',
      entityType: 'user',
      entityId: userId,
      explanation: `Password reset for ${target.email ?? userId} by admin`,
      userDisplayName: req.user?.displayName,
    });

    // tempPassword is returned directly (not just emailed) so the admin can
    // hand it over immediately even if delivery is delayed — see the known
    // Brevo/Gmail freemail-sender deferral issue.
    return res.status(200).json({ success: true, tempPassword, message: 'Password reset.' });
  } catch (error: any) {
    console.error('resetUserPasswordAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reset password.', 'איפוס הסיסמה נכשל.') });
  }
};

/**
 * GET /api/admin/system-health — system_admin only. Background-job runs and
 * the last 7 days of notification delivery counts (services/systemHealth.ts).
 */
export const getSystemHealthAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'system', 'system-health');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  try {
    return res.status(200).json(await getSystemHealth());
  } catch (error: any) {
    console.error('getSystemHealthAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load system health.', 'טעינת מצב המערכת נכשלה.') });
  }
};

/**
 * GET  /api/admin/ai-credit        whether the AI account ran out of credit
 * POST /api/admin/ai-credit/check  asks the AI service now, then the same
 * system_admin only (services/aiCredit.ts).
 */
export const getAiCreditAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'system', 'ai-credit');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  try {
    const works = req.method === 'POST' ? await pingModel() : null;
    return res.status(200).json({ ...(await getAiCreditStatus()), works });
  } catch (error: any) {
    console.error('getAiCreditAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to check the AI credit.', 'בדיקת הקרדיט של ה-AI נכשלה.') });
  }
};

/**
 * GET /api/admin/system-health/delivery-log?channel=email — system_admin
 * only. The individual sends behind one channel's delivery counters
 * (services/systemHealth.ts getDeliveryLog): time, recipient (masked),
 * notification type, status and scrubbed error.
 */
export const getDeliveryLogAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'system', 'system-health-delivery-log');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const channel = String(req.query.channel ?? 'email') as DeliveryChannel;
  if (!(DELIVERY_CHANNELS as readonly string[]).includes(channel)) {
    return res.status(400).json({ message: L(req, 'Unknown channel.', 'ערוץ לא מוכר.') });
  }
  try {
    return res.status(200).json({ channel, entries: await getDeliveryLog(channel) });
  } catch (error: any) {
    console.error('getDeliveryLogAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the delivery log.', 'טעינת יומן השליחות נכשלה.') });
  }
};

/**
 * GET /api/admin/login-security/locked — system_admin only.
 * Every account currently disabled by the 3-strikes flow (see
 * services/loginSecurity.ts) and still awaiting resolution — the owner's
 * own email link, or an admin lifting it directly via the endpoint below.
 */
export const getLockedUsers = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'user', 'login-security-locked-list');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  try {
    const lockouts = await listPendingLockouts();
    return res.status(200).json({ lockouts });
  } catch (error: any) {
    console.error('getLockedUsers error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load locked accounts.', 'טעינת רשימת החשבונות הנעולים נכשלה.') });
  }
};

/**
 * POST /api/admin/login-security/:code/lift — system_admin only.
 * Reuses the same recovery path the account owner's own "was this you? →
 * yes" email link triggers: re-enables the account, issues + emails a fresh
 * temp password, clears the pending incident. Deliberately does NOT skip
 * straight to "attacker" — an admin lifting a lockout is vouching this is
 * safe to re-enable, same intent as the owner confirming it themselves.
 */
export const liftLoginLockout = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'user', req.params.code ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { code } = req.params;
  if (!isValidDocId(code)) return res.status(400).json({ message: L(req, 'Missing code.', 'חסר קוד.') });

  try {
    const result = await liftLockout(code);
    if (!result.ok) {
      const status = result.reason === 'not_found' ? 404 : 409;
      return res.status(status).json({ message: `Lockout ${result.reason.replace('_', ' ')}.` });
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role ?? '',
      action: 'login_lockout_lifted_by_admin',
      entityType: 'user',
      entityId: code,
      explanation: `Login lockout (incident ${code}) lifted by admin`,
      userDisplayName: req.user?.displayName,
    });

    return res.status(200).json({ success: true, message: 'Lockout lifted.' });
  } catch (error: any) {
    console.error('liftLoginLockout error:', error);
    return res.status(500).json({ message: L(req, 'Failed to lift lockout.', 'שחרור הנעילה נכשל.') });
  }
};

// ==========================================
// DELETE FUNCTIONS (1)
// ==========================================

/**
 * 10. DELETE /api/admin/projects/:id
 * Erases a project — archives it (see services/projectErasure.ts), never a
 * permanent delete, so it always shows up restorable in the Archived tab.
 */
export const deleteAdminProject = async (req: AuthenticatedRequest, res: Response) => {
  const isSystemAdmin = req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');

  const { id: projectId } = req.params;
  if (!isValidDocId(projectId)) {
        return res.status(400).json({
            success:false,
            message: L(req, 'projectId is not valid', 'מזהה הפרויקט (projectId) אינו תקין.')
        })
    }
  try {
    const projectRef = db.collection('projects').doc(projectId);
    const snap = await projectRef.get();

    if (!snap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });

    if (!isSystemAdmin) {
      const project = snap.data()!;
      const scope = { facultyId: project.facultyId, major: project.major, degreeLevel: project.degreeType, processType: project.projectType };
      if (!hasActionGrant(req.user, 'delete_projects', scope)) {
        return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
      }
    }

    await eraseProjectDirectly({ projectId, erasedBy: req.user!.uid, erasedByRole: req.user!.role });

    return res.status(200).json({ success: true, message: 'Project archived.' });
  } catch (error: any) {
    console.error('deleteAdminProject Error:', error);
    return res.status(400).json({ message: clientMessage(error, L(req, 'Failed to erase project.', 'מחיקת הפרויקט נכשלה.')) });
  }
};

/**
 * POST /api/admin/users/:id/disable-2fa
 * Disables 2FA for a specific user. Accessible by system_admin and faculty_admin.
 */
export const disableUser2FA = async (req: AuthenticatedRequest, res: Response) => {
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];

  const isAuthorized = role === 'system_admin' ||  roles.includes('system_admin') ;
  if (!isAuthorized) {
    await logPermissionDenied(req, 'user', req.params.id ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: admin only.', 'הגישה נדחתה: למנהלים בלבד.') });
  }

  const { id: userId } = req.params;
  if (!isValidDocId(userId)) return res.status(400).json({ message: L(req, 'Missing userId.', 'חסר מזהה משתמש.') });

  try {
    await Promise.all([
      db.collection('users').doc(userId).update({
        totp_enabled:      false,
        totp_last_verified: null,
        updatedAt:         new Date().toISOString(),
      }),
      // Actual secret lives in the private subcollection now — must be cleared
      // there too, or the old secret keeps working even though totp_enabled is false.
      db.collection('users').doc(userId).collection('private').doc('totp').delete(),
    ]);
    // A 2FA reset: sign out every session and unregister every phone, so
    // whatever access existed under the old authenticator ends here too.
    await removeAllDevices(userId);
    await admin.auth().revokeRefreshTokens(userId);
    forgetTokensValidAfter(userId);

    const target = (await db.collection('users').doc(userId).get()).data();
    if (target?.email) {
      const lang = target.language === 'en' ? 'en' : 'he';
      await sendNotificationEmail({
        toEmail: target.email,
        type: 'general',
        lang,
        data: {
          name: target.displayName || '',
          message: lang === 'en'
            ? 'A system administrator turned off two-factor authentication on your account. All devices were signed out and biometric login was turned off. If you didn\'t ask for this, contact the system administrator right away.'
            : 'מנהל המערכת ביטל את האימות הדו-שלבי בחשבונך. כל המכשירים נותקו והכניסה הביומטרית בוטלה. אם לא ביקשת זאת, יש לפנות מיד למנהל המערכת.',
        },
      }).catch((err) => console.error(`Failed to send 2FA-disabled notice for ${userId}:`, err));
    }

    return res.status(200).json({ success: true, message: '2FA disabled for user.' });
  } catch (error: any) {
    console.error('disableUser2FA error:', error);
    return res.status(500).json({ message: L(req, 'Failed to disable 2FA.', 'ביטול האימות הדו-שלבי (2FA) נכשל.') });
  }
};

/**
 * POST /api/admin/users/:id/erase
 * Permanently deletes a user's Firebase Auth account + Firestore data —
 * system_admin, or administrative_secretary/grad_school_head deleting a
 * student within their own scope (isStudentWithinStaffScope — the "Delete
 * Student" action on their own Users tab), or anyone else holding an
 * explicit delete_users grant. Immediate, no grace period (matches existing
 * admin-action conventions like deleteAdminProject/toggleUserStatusAdmin).
 * Runs the same eligibility check as self-service deletion — no caller can
 * bypass it either, to avoid orphaning a supervisor's active students, a
 * student's own active project, or an unfinished defense-grading assignment.
 */
export const eraseUserBySystemAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];
  const isSystemAdmin = role === 'system_admin' || roles.includes('system_admin');

  const { id: userId } = req.params;
  if (!isValidDocId(userId)) return res.status(400).json({ message: L(req, 'Missing userId.', 'חסר מזהה משתמש.') });

  try {
    if (!isSystemAdmin) {
      const targetSnap = await db.collection('users').doc(userId).get();
      if (!targetSnap.exists) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
      const target = targetSnap.data()!;
      if (holdsAdminTierRole(target)) {
        return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
      }
      const scope = { facultyId: target.facultyId, major: target.major };
      // "Delete Student" (Users tab): administrative_secretary and
      // grad_school_head may self-serve within their own scope, same as the
      // Add Student path above — never looser than what studentsListController
      // already shows them. Falls back to an explicit delete_users grant
      // (never delegable — see DELEGATE_RESTRICTED_ACTIONS) for anyone else
      // it's been granted to.
      const isScopedStudentDelete =
        isStudentOnly(target) &&
        isStudentWithinStaffScope(req.user, { facultyId: target.facultyId, major: target.major, degreeType: target.degreeType });
      if (!isScopedStudentDelete && !hasActionGrant(req.user, 'delete_users', scope)) {
        return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
      }
    }

    const result = await checkDeletionEligibility(userId, 'admin', req.lang);
    if (!result.eligible) {
      // code/blockingProjects let the web admin panel offer a reassign-then-
      // delete flow for SUPERVISOR_ACTIVE_PROJECTS instead of a dead end —
      // see services/projectReassignment.ts.
      return res.status(409).json({ message: result.reason, code: result.code, blockingProjects: result.blockingProjects });
    }

    await purgeAccount(userId);
    return res.status(200).json({ success: true, message: L(req, 'User erased.', 'המשתמש נמחק.') });
  } catch (error: any) {
    console.error('eraseUserBySystemAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to erase user.', 'מחיקת המשתמש נכשלה.') });
  }
};

/**
 * POST /api/admin/audit-log/delete
 * Deletes entries from the `auditLog` collection that back the "Live
 * Transportation" recent-actions table — system_admin only, since this is
 * the audit trail itself (see services/auditLog.ts). Body is either
 * `{ ids: string[] }` for a selected-rows delete, or `{ all: true }` to wipe
 * the entire collection. The purge itself is logged as a fresh audit entry
 * afterward (written after any deletion completes, so it isn't wiped by its
 * own `all: true` pass) — otherwise clearing the audit trail would leave no
 * trace that it happened at all.
 */
export const deleteAuditLogEntries = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'auditLog', 'delete');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { ids, all } = req.body ?? {};

  try {
    let deleted = 0;

    if (all === true) {
      // Loop-delete in batches — a single query+batch can't cover a
      // collection that may hold more than Firestore's 500-write batch limit.
      while (true) {
        const snap = await db.collection('auditLog').limit(500).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        deleted += snap.size;
      }
    } else {
      if (!Array.isArray(ids) || ids.length === 0 || ids.some((id: unknown) => typeof id !== 'string')) {
        return res.status(400).json({ message: L(req, 'Provide ids (non-empty string array) or all: true.', 'יש לציין ids (מערך מחרוזות לא ריק) או all: true.') });
      }
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const batch = db.batch();
        chunk.forEach((id: string) => batch.delete(db.collection('auditLog').doc(id)));
        await batch.commit();
        deleted += chunk.length;
      }
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role ?? '',
      action: all === true ? 'audit_log_purged' : 'audit_log_entries_deleted',
      entityType: 'auditLog',
      entityId: all === true ? 'all' : `${deleted} entries`,
      explanation: `${deleted} entr${deleted === 1 ? 'y' : 'ies'} deleted`,
      userDisplayName: req.user?.displayName,
    });

    return res.status(200).json({ success: true, deleted });
  } catch (error: any) {
    console.error('deleteAuditLogEntries error:', error);
    return res.status(500).json({ message: L(req, 'Failed to delete audit log entries.', 'מחיקת רשומות יומן הביקורת נכשלה.') });
  }
};

/**
 * GET /api/admin/defense-access-grants?status=expired
 * Lists defense-day access grants, optionally filtered by their CURRENT
 * (computed) status — the stored `status` field can be stale since nothing
 * flips it at midnight, so we recompute before filtering.
 */
export const listDefenseAccessGrants = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'defenseAccessGrants', 'list');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  try {
    const { status: statusFilter } = req.query;
    const snap = await db.collection('defenseAccessGrants').get();
    const now = new Date();

    const grants = snap.docs
      .map((d) => {
        const g = d.data();
        const activatesAt = new Date(g.activatesAt);
        const effectiveExpiresAt = g.status === 'admin_extended' && g.adminExtension?.newExpiresAt
          ? new Date(g.adminExtension.newExpiresAt)
          : new Date(g.expiresAt);
        const computedStatus = now < activatesAt ? 'not_yet_active' : now > effectiveExpiresAt ? 'expired' : 'active';
        return { id: d.id, ...g, computedStatus };
      })
      .filter((g) => !statusFilter || g.computedStatus === statusFilter);

    return res.status(200).json({ grants });
  } catch (error: any) {
    console.error('listDefenseAccessGrants error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load defense access grants.', 'טעינת היתרי הגישה ליום ההגנה נכשלה.') });
  }
};

/**
 * POST /api/admin/defense-access-grants/:grantCode/extend
 * The "they missed the defense-day window" recovery path — only usable once
 * a grant has actually expired, per the requirement that this is a recovery
 * action, not a way to pre-extend an active window.
 * Body: { newExpiresAtISO: string, reason?: string }
 */
export const extendDefenseAccessGrant = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'defenseAccessGrant', req.params.grantCode ?? 'unknown');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const { grantCode } = req.params;
  const { newExpiresAtISO, reason } = req.body;
  const adminUid = req.user!.uid;

  if (!isValidDocId(grantCode)) {
    return res.status(400).json({ message: L(req, 'Missing grantCode.', 'חסר קוד היתר (grantCode).') });
  }
  if (!newExpiresAtISO || isNaN(new Date(newExpiresAtISO).getTime())) {
    return res.status(400).json({ message: L(req, 'newExpiresAtISO must be a valid ISO date string.', 'newExpiresAtISO חייב להיות מחרוזת תאריך תקינה בפורמט ISO.') });
  }

  try {
    const grantRef = db.collection('defenseAccessGrants').doc(grantCode);
    const now = new Date();

    // Transaction, not a plain get()-then-update(): two near-simultaneous
    // extensions on the same expired grant could otherwise both pass the
    // "not yet extended" check below, and the second update()'s accessLog
    // (built from the same stale pre-write read) would silently lose the
    // first's just-added log entry and overwrite its adminExtension.
    // arrayUnion for the log entry closes that specific field's race
    // outright; the transaction's fresh re-read covers the expiry check.
    try {
      await db.runTransaction(async (transaction) => {
        const grantSnap = await transaction.get(grantRef);
        if (!grantSnap.exists) throw new Error('NOT_FOUND');
        const grant = grantSnap.data()!;

        const currentExpiresAt = grant.status === 'admin_extended' && grant.adminExtension?.newExpiresAt
          ? new Date(grant.adminExtension.newExpiresAt)
          : new Date(grant.expiresAt);
        if (now <= currentExpiresAt) throw new Error('NOT_EXPIRED');

        transaction.update(grantRef, {
          status: 'admin_extended',
          adminExtension: {
            extendedBy: adminUid,
            extendedAt: now.toISOString(),
            newExpiresAt: newExpiresAtISO,
            reason: reason ?? '',
          },
          // Capped (L10); built from this transaction's fresh read, so it's race-safe too.
          accessLog: appendCappedAccessLog(grant.accessLog, { action: 'admin_extended', timestamp: now.toISOString() }),
        });
      });
    } catch (err: any) {
      if (err?.message === 'NOT_FOUND') return res.status(404).json({ message: L(req, 'Access grant not found.', 'היתר הגישה לא נמצא.') });
      if (err?.message === 'NOT_EXPIRED') {
        return res.status(400).json({ message: L(req, 'This grant has not expired yet — extension is only for missed windows.', 'היתר זה עדיין לא פג — ההרחבה מיועדת רק לחלונות זמן שהוחמצו.') });
      }
      throw err;
    }

    return res.status(200).json({ success: true, message: 'Access grant extended.' });
  } catch (error: any) {
    console.error('extendDefenseAccessGrant error:', error);
    return res.status(500).json({ message: L(req, 'Failed to extend access grant.', 'הרחבת היתר הגישה נכשלה.') });
  }
};

/**
 * PUT /api/admin/users/:id/academic-year
 * Body: { yearOfStudy?: number, heldBack?: boolean, reason?: string }
 *
 * Previously there was NO way at all to correct/advance a student's
 * yearOfStudy after account creation (see userController.ts's
 * computeIsEligible fix — a student stuck as "ineligible" had no path out
 * even once they reached their real final year). `heldBack` additionally
 * lets staff explicitly record "keep this student in the same academic
 * year" (a genuine hold-back), distinct from simply correcting a wrong
 * number — visible elsewhere as an academicYearHeld badge/audit trail.
 */
const ACADEMIC_YEAR_ROLES = ['system_admin', 'administrative_secretary'];
// searchStudents' own, narrower allowlist — program_head/grad_school_head
// need to find a student to manage thesis-eligibility/average for (see
// studentTrackController.ts), but must NOT gain the academic-year/completed-
// courses editing endpoints above that ACADEMIC_YEAR_ROLES also gates.
const STUDENT_SEARCH_ROLES = [...ACADEMIC_YEAR_ROLES, 'program_head', 'grad_school_head'];

export const updateStudentAcademicYear = async (req: AuthenticatedRequest, res: Response) => {
  const callerUid = req.user?.uid;
  if (!callerUid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מאומת.') });
  if (!req.user || !hasAnyRole(req.user, ACADEMIC_YEAR_ROLES)) {
    return res.status(403).json({ message: L(req, "Only system_admin or administrative_secretary may change a student's academic year.", 'רק מנהל מערכת או מזכירה אדמיניסטרטיבית יכולים לשנות את שנת הלימודים של סטודנט.') });
  }

  const { id: studentId } = req.params;
  const { yearOfStudy, heldBack, reason } = req.body;
  if (!studentId || typeof studentId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') });
  }
  if (yearOfStudy !== undefined && (typeof yearOfStudy !== 'number' || !Number.isInteger(yearOfStudy) || yearOfStudy < 1 || yearOfStudy > 10)) {
    return res.status(400).json({ message: L(req, 'yearOfStudy must be an integer between 1 and 10.', 'yearOfStudy חייב להיות מספר שלם בין 1 ל-10.') });
  }
  if (heldBack === true && (!reason || typeof reason !== 'string' || !reason.trim())) {
    return res.status(400).json({ message: L(req, 'A reason is required to hold a student back in the same academic year.', 'יש לציין סיבה כדי להשאיר סטודנט באותה שנת לימודים.') });
  }

  try {
    const studentRef = db.collection('users').doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) return res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    const student = studentSnap.data()!;
    if (student.role !== 'student') {
      return res.status(400).json({ message: L(req, 'This action only applies to student accounts.', 'פעולה זו חלה רק על חשבונות סטודנטים.') });
    }
    // HIGH FIX: administrative coordinator's facultyId is always the literal
    // string 'all' (see CROSS_FACULTY_ROLES in userController.ts) — her real
    // scope lives in coordinatorScopes. This endpoint had no scope check at
    // all, so an administrative coordinator assigned only to e.g. "sciences" could change the
    // academic year (and thus thesis eligibility) of a student in any other
    // faculty. Every other administrative coordinator-facing endpoint in this
    // codebase already enforces this the same way.
    // SECURITY FIX: this used req.user.role === 'administrative_secretary'
    // (singular-role only), so a caller who holds administrative_secretary
    // only as a secondary role in roles[] (primary role something else,
    // e.g. coordinator) skipped this scope check entirely — the exact bug
    // class already fixed in this file's searchStudents. hasAnyRole checks
    // both role and roles[].
    if (hasAnyRole(req.user, ['administrative_secretary']) &&
        !withinCoordinatorScope(req.user, { facultyId: student.facultyId ?? '', major: student.major || undefined })) {
      return res.status(403).json({ message: L(req, 'This student is outside your assigned scope.', 'סטודנט זה אינו בתחום שהוקצה לך.') });
    }

    const newYearOfStudy = yearOfStudy !== undefined ? yearOfStudy : (student.yearOfStudy ?? null);
    const isEligibleForProcess = computeIsEligible(student.degreeType ?? null, student.major ?? null, newYearOfStudy);

    const update: Record<string, any> = {
      isEligibleForProcess,
      updatedAt: new Date().toISOString(),
    };
    if (yearOfStudy !== undefined) update.yearOfStudy = yearOfStudy;

    if (heldBack === true) {
      update.academicYearHeld = true;
      update.academicYearHeldReason = reason.trim();
      update.academicYearHeldBy = callerUid;
      update.academicYearHeldAt = admin.firestore.FieldValue.serverTimestamp();
    } else if (heldBack === false) {
      update.academicYearHeld = false;
      update.academicYearHeldReason = admin.firestore.FieldValue.delete();
      update.academicYearHeldBy = admin.firestore.FieldValue.delete();
      update.academicYearHeldAt = admin.firestore.FieldValue.delete();
    }

    await studentRef.update(update);

    await logAuditEvent({
      userId: callerUid,
      userRole: req.user.role,
      action: 'academic_year_updated',
      entityType: 'user',
      entityId: studentId,
      oldValue: { yearOfStudy: student.yearOfStudy ?? null, academicYearHeld: student.academicYearHeld ?? false },
      newValue: { yearOfStudy: newYearOfStudy, academicYearHeld: heldBack ?? student.academicYearHeld ?? false },
      explanation: typeof reason === 'string' ? reason : undefined,
    });

    return res.status(200).json({ success: true, message: 'Academic year updated.' });
  } catch (error: any) {
    console.error('updateStudentAcademicYear error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update academic year.', 'עדכון שנת הלימודים נכשל.') });
  }
};

/**
 * GET /api/admin/students/search?q=...
 * Backs the academic-year management screen — Firestore has no full-text
 * search, so this fetches every student and filters in-memory by
 * displayName/email/studentId substring match. Fine at this system's scale
 * (a university department's student roster, not millions of rows).
 */
export const searchStudents = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, STUDENT_SEARCH_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  const q = (req.query.q as string | undefined)?.trim().toLowerCase();
  if (!q || q.length < 2) {
    return res.status(400).json({ message: L(req, 'Provide at least 2 characters to search.', 'יש להזין לפחות 2 תווים לחיפוש.') });
  }

  try {
    const snap = await db.collection('users').where('role', '==', 'student').get();
    const students = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u: any) =>
        (u.displayName ?? '').toLowerCase().includes(q) ||
        (u.email ?? '').toLowerCase().includes(q) ||
        (u.studentId ?? '').toLowerCase().includes(q)
      )
      // HIGH FIX: same administrative coordinator scoping gap as
      // updateStudentAcademicYear above — without this, her search returned
      // every student in the institution, not just her assigned degree(s).
      // program_head is scoped the same way (their own coordinatorScopes, if
      // assigned one — see scopeAuthorization.ts's withinCoordinatorScope).
      // grad_school_head was missing from this list entirely — role alone
      // (STUDENT_SEARCH_ROLES) let her search return every student in the
      // institution too, same bug class, just never caught because her
      // eligibility use of this search (studentTrackController.ts) only
      // surfaces coordinator_gated results in practice. Checked against the
      // full role set (not just the primary role) — a multi-role account
      // holding administrative_secretary/program_head/grad_school_head only
      // as a secondary role must still be scoped, not treated as unrestricted
      // just because their primary role isn't one of these three.
      .filter((u: any) =>
        !hasAnyRole(req.user, ['administrative_secretary', 'program_head', 'grad_school_head']) ||
        hasAnyRole(req.user, ['system_admin']) ||
        withinCoordinatorScope(req.user, { facultyId: u.facultyId ?? '', major: u.major || undefined })
      )
      .slice(0, 25)
      .map((u: any) => ({
        id: u.id,
        displayName: u.displayName ?? '',
        email: u.email ?? '',
        studentId: u.studentId ?? '',
        facultyId: u.facultyId ?? '',
        degreeType: u.degreeType ?? null,
        major: u.major ?? null,
        yearOfStudy: u.yearOfStudy ?? null,
        isEligibleForProcess: !!u.isEligibleForProcess,
        academicYearHeld: !!u.academicYearHeld,
        academicYearHeldReason: u.academicYearHeldReason ?? null,
        completedCourses: normalizeCompletedCourses(u.completedCourses),
        trackPolicy: resolveTrackPolicy(u.degreeType ?? null, u.major ?? null),
        track: u.track ?? null,
        trackLocked: !!u.trackLocked,
        thesisEligibility: u.thesisEligibility ?? null,
      }));

    return res.status(200).json({ students });
  } catch (error: any) {
    console.error('searchStudents error:', error);
    return res.status(500).json({ message: L(req, 'Failed to search students.', 'חיפוש הסטודנטים נכשל.') });
  }
};

// ─── PUT /api/admin/users/:id/completed-courses ──────────────────────────────
// Manual stopgap for a system_admin to set/correct a student's completed
// courses + grades directly — for now, system_admin only (unlike academic
// year above, NOT extended to administrative_secretary). The real source of
// truth is meant to be automatic: applicationController.ts populates this
// from whatever the AI review reads off an actual uploaded transcript. This
// exists for courses that AI pass never saw (no application submitted yet,
// unreadable PDF, a course outside any project's prerequisites) until a
// fuller transcript-import feature exists.
export const updateStudentCompletedCoursesAsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const callerUid = req.user?.uid;
  if (!callerUid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מאומת.') });
  const isSystemAdmin = req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');
  if (!isSystemAdmin) {
    return res.status(403).json({ message: L(req, 'Only system_admin may manually edit a student\'s completed courses.', 'רק מנהל מערכת יכול לערוך ידנית את הקורסים שהושלמו של סטודנט.') });
  }

  const { id: studentId } = req.params;
  const { completedCourses } = req.body;
  if (!studentId || typeof studentId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') });
  }
  if (!Array.isArray(completedCourses)) {
    return res.status(400).json({ message: L(req, 'completedCourses must be an array.', 'completedCourses חייב להיות מערך.') });
  }

  const normalized: { subject: string; grade: number }[] = [];
  for (const entry of completedCourses) {
    const subject = typeof entry?.subject === 'string' ? entry.subject.trim() : '';
    const grade = Number(entry?.grade);
    if (!subject) return res.status(400).json({ message: L(req, 'Each course needs a subject name.', 'לכל קורס יש להזין שם מקצוע.') });
    if (!Number.isFinite(grade) || grade < 0 || grade > 100) {
      return res.status(400).json({ message: L(req, `Invalid grade for "${subject}" — must be 0-100.`, `ציון לא תקין עבור "${subject}" — חייב להיות בין 0 ל-100.`) });
    }
    normalized.push({ subject, grade });
  }

  try {
    const studentRef = db.collection('users').doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) return res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    const student = studentSnap.data()!;
    if (student.role !== 'student') {
      return res.status(400).json({ message: L(req, 'This action only applies to student accounts.', 'פעולה זו חלה רק על חשבונות סטודנטים.') });
    }

    await studentRef.update({ completedCourses: normalized });

    await logAuditEvent({
      userId: callerUid,
      userRole: req.user!.role!,
      action: 'completed_courses_updated_by_admin',
      entityType: 'user',
      entityId: studentId,
      oldValue: { completedCourses: normalizeCompletedCourses(student.completedCourses) },
      newValue: { completedCourses: normalized },
    });

    return res.status(200).json({ success: true, completedCourses: normalized });
  } catch (error: any) {
    console.error('updateStudentCompletedCoursesAsAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update completed courses.', 'עדכון הקורסים שהושלמו נכשל.') });
  }
};
/**
 * POST /api/admin/users/merge
 * system_admin only. Combines two accounts of the same person into one —
 * see services/userMerge.ts. Body: { keepUserId, removeUserId, dryRun }.
 * keepUserId's login/email survive; removeUserId's login is deleted and
 * every reference to it is re-pointed at keepUserId. dryRun: true returns
 * the same summary without writing anything (the web panel's preview step).
 */
export const mergeUsersAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    await logPermissionDenied(req, 'users', 'merge');
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const { keepUserId, removeUserId, dryRun } = req.body ?? {};
  if (!isValidDocId(keepUserId) || !isValidDocId(removeUserId)) {
    return res.status(400).json({ message: L(req, 'Missing user ids.', 'חסרים מזהי משתמשים.') });
  }
  try {
    const result = await mergeUsers({
      keepUid: keepUserId,
      removeUid: removeUserId,
      dryRun: dryRun !== false,
      actingAdminUid: req.user!.uid,
      actingAdminRole: req.user!.role ?? '',
      actingAdminDisplayName: req.user?.displayName,
    });
    return res.status(200).json(result);
  } catch (error: any) {
    if (error instanceof MergeError) {
      const he = {
        SAME_USER: 'יש לבחור שני משתמשים שונים.',
        SELF_REMOVE: 'לא ניתן למזג את החשבון שאיתו את/ה מחובר/ת לתוך חשבון אחר — יש לשמור אותו.',
        NOT_FOUND: 'המשתמש לא נמצא.',
      }[error.code];
      return res.status(error.code === 'NOT_FOUND' ? 404 : 400).json({ message: L(req, error.message, he), code: error.code });
    }
    console.error('mergeUsersAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to merge users.', 'מיזוג המשתמשים נכשל.') });
  }
};
