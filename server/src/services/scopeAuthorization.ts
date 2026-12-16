// src/services/scopeAuthorization.ts
//
// Resource-scope-aware authorization for the "detailed permissions" model
// (config/permissionScopes.ts's ScopeRule/CoordinatorScope) — DISTINCT from
// services/permissions.ts's static role->permission PERMISSION_MAP, which
// stays untouched (see that file's own header comment for why it's
// deliberately left unwired).
//
// This file answers a different question: given a user who may hold any
// number of per-scope grants (facultyId -> optional major -> optional degree
// level -> optional process type), does a specific action/view apply to a
// specific resource (a project, milestone, or user)? All checks here are
// ADDITIVE — they widen who is allowed to act, layered on top of whatever
// role/ownership check already gates an endpoint; they never narrow existing
// access for a role that already had it (except withinCoordinatorScope's
// facultyId baseline, which restores a pre-existing implicit contract that
// write endpoints had never actually enforced — see the endpoints wiring
// this in for the "why").

import { db } from '../config/firebase.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import type { ActionType, ViewType, ScopeDescriptor } from '../config/permissionScopes.js';
import { VALID_SCOPE_FACULTY_IDS } from '../config/permissionScopes.js';
import type { ChainRole } from './workflowTemplates.js';

export type AuthUser = NonNullable<AuthenticatedRequest['user']>;

export interface ResourceScope {
  facultyId: string;
  major?: string;
  degreeLevel?: 'bachelors' | 'masters';
  processType?: 'thesis' | 'project';
}

function isSystemAdmin(user: AuthUser): boolean {
  return user.role === 'system_admin' || user.roles.includes('system_admin');
}

/** Does `descriptor` (a granted scope) cover `resource` (the thing being acted on)?
 *  Any narrowing field left unset on the descriptor is a wildcard for that axis.
 *  A resource with no major/degreeLevel/processType set of its own (e.g. a project
 *  open to every major) is treated as within scope regardless of the descriptor's
 *  narrowing on that axis — it's institution-wide on that axis, not out of scope. */
export function scopeMatches(descriptor: ScopeDescriptor, resource: ResourceScope): boolean {
  if (descriptor.facultyId !== 'all' && descriptor.facultyId !== resource.facultyId) return false;
  if (descriptor.major && resource.major && descriptor.major !== resource.major) return false;
  if (descriptor.degreeLevel && resource.degreeLevel && descriptor.degreeLevel !== resource.degreeLevel) return false;
  if (descriptor.degreeLevel === 'masters' && descriptor.processType && resource.processType && descriptor.processType !== resource.processType) {
    return false;
  }
  return true;
}

/** True if `user` holds a permissionRule granting `action` (or 'all_actions') over `resource`. system_admin always true. */
export function hasActionGrant(user: AuthUser | undefined, action: ActionType, resource: ResourceScope): boolean {
  if (!user) return false;
  if (isSystemAdmin(user)) return true;
  return user.permissionRules.some(
    (rule) => scopeMatches(rule, resource) && (rule.actions.includes(action) || rule.actions.includes('all_actions'))
  );
}

/** Enumerates every facultyId `user` may exercise `action` in — the faculty
 *  checkbox options for the multi-faculty Add Project flow. Unlike
 *  hasActionGrant (which answers "does this one candidate resource match"),
 *  this lists every match. system_admin gets every real faculty (never the
 *  'all' sentinel itself, which isn't a postable faculty). Everyone else
 *  starts from their own facultyId (mirrors createAdminProject's existing
 *  withinOwnFaculty bypass — no explicit grant needed for a staff member's
 *  own faculty) plus whatever permissionRules explicitly grant the action,
 *  expanding a rule's facultyId:'all' to every real faculty. */
export function grantedFacultyIdsFor(user: AuthUser | undefined, action: ActionType): string[] {
  if (!user) return [];
  const realFacultyIds = VALID_SCOPE_FACULTY_IDS.filter((id) => id !== 'all');
  if (isSystemAdmin(user)) return realFacultyIds;

  const ids = new Set<string>();
  if (user.facultyId && user.facultyId !== 'all') ids.add(user.facultyId);
  for (const rule of user.permissionRules) {
    if (!(rule.actions.includes(action) || rule.actions.includes('all_actions'))) continue;
    if (rule.facultyId === 'all') realFacultyIds.forEach((id) => ids.add(id));
    else ids.add(rule.facultyId);
  }
  return [...ids];
}

/** True if `user` holds a permissionRule granting `view` over `resource`. system_admin always true. */
export function hasViewGrant(user: AuthUser | undefined, view: ViewType, resource: ResourceScope): boolean {
  if (!user) return false;
  if (isSystemAdmin(user)) return true;
  return user.permissionRules.some((rule) => scopeMatches(rule, resource) && rule.view.includes(view));
}

/**
 * True if `resource` falls within `user`'s coordinator scope. system_admin
 * always true. If the user has explicit coordinatorScopes configured, the
 * resource must match at least one. Otherwise falls back to the implicit
 * contract every coordinator-facing dashboard already assumes: confined to
 * their own facultyId (or 'all' for cross-faculty accounts like
 * administrative coordinator) — a baseline the write endpoints below never
 * actually enforced until now.
 */
export function withinCoordinatorScope(user: AuthUser | undefined, resource: ResourceScope): boolean {
  if (!user) return false;
  if (isSystemAdmin(user)) return true;
  if (user.coordinatorScopes.length > 0) {
    return user.coordinatorScopes.some((scope) => scopeMatches(scope, resource));
  }
  // facultyId 'all' is how the always-cross-faculty roles (administrative
  // coordinator, system_admin — see CROSS_FACULTY_ROLES in userController.ts;
  // grad_school_head/internal_examiner are no longer automatically among
  // them, though a system_admin can still explicitly set one to 'all') are
  // provisioned; it is not a real faculty and must never satisfy this
  // fallback. Without an explicit coordinatorScopes entry,
  // an 'all'-provisioned account has no assigned degree yet — deny rather than
  // silently granting institution-wide access. Only a real single facultyId
  // (the 'coordinator' role's own baseline) may fall back this way.
  return user.facultyId !== 'all' && user.facultyId === resource.facultyId;
}

/** Student-facing content a coordinator publishes (info files, faculty
 *  procedures/announcements) is confined to their own single faculty: the
 *  scope must name only that faculty. An empty scope means "everyone" and is
 *  out of their reach; an 'all'-provisioned account is not a real faculty and
 *  never satisfies this. Used for both creating and changing/deleting such
 *  content. */
export function coordinatorOwnsFacultyScope(ownFacultyId: unknown, facultyIds: string[]): boolean {
  return typeof ownFacultyId === 'string' && !!ownFacultyId && ownFacultyId !== 'all'
    && facultyIds.length > 0 && facultyIds.every((f) => f === ownFacultyId);
}

/** Field names holding a role's extra-faculty grants — see effectiveFacultyIds. */
export type RoleFacultyField =
  | 'supervisorFacultyIds' | 'secondarySupervisorFacultyIds'
  | 'facultyAdminFacultyIds' | 'programHeadFacultyIds'
  | 'gradSchoolHeadFacultyIds' | 'internalExaminerFacultyIds';

/** Generalizes getSupervisorsList's own eligibleForRole logic (the original,
 *  supervisor-only version of this) to any role that holds one of the
 *  RoleFacultyField arrays. For a cross-faculty account (facultyId === 'all')
 *  the field RESTRICTS which faculties the role applies to (empty/unset =
 *  every faculty, returned as the 'all' sentinel); for a normal
 *  single-faculty account the field ADDS extra faculties on top of their own.
 *  Takes a loose structural type so it works equally on a fully-typed
 *  AuthUser (the caller) or a raw Firestore user doc (a target being
 *  evaluated), matching the existing convention in this file/adminController. */
export function effectiveFacultyIds(
  user: { facultyId?: unknown } & Record<string, unknown>,
  field: RoleFacultyField
): string[] | 'all' {
  const extra = Array.isArray(user[field]) ? (user[field] as string[]) : [];
  if (user.facultyId === 'all') return extra.length > 0 ? extra : 'all';
  return [user.facultyId as string, ...extra];
}

/** True if `target` (a facultyId) is covered by `user`'s effective faculty
 *  set for `field` — see effectiveFacultyIds. */
export function facultyIdMatches(
  user: { facultyId?: unknown } & Record<string, unknown>,
  target: string,
  field: RoleFacultyField
): boolean {
  const eff = effectiveFacultyIds(user, field);
  return eff === 'all' || eff.includes(target);
}

function hasRole(user: AuthUser, r: string): boolean {
  return user.role === r || user.roles.includes(r);
}

/** True if `user` holds a coordinatorScope naming a specific major for
 *  `student`'s faculty (or a cross-faculty 'all' scope). No such scope at
 *  all means unrestricted on the major axis — "the entire faculty's
 *  masters degree if they have no specific major assigned". */
function studentMajorAllowed(user: AuthUser, student: { facultyId: string; major?: string | null }): boolean {
  const majorScopes = user.coordinatorScopes.filter((s) => s.major && (s.facultyId === 'all' || s.facultyId === student.facultyId));
  if (majorScopes.length === 0) return true;
  return majorScopes.some((s) => s.major === student.major);
}

/**
 * True if `student` falls within `user`'s scope for the staff roles that
 * manage individual student accounts — the Students List tab
 * (studentsListController.ts's listStudentsForScope) and the Add/Delete
 * Student actions on it (adminController.ts's createAdminUser/
 * eraseUserBySystemAdmin). Shared by the read side and both write endpoints
 * so a coordinator can never create or delete a student they wouldn't even
 * be shown in their own roster.
 *
 * faculty_admin: whole faculty, any major/degree.
 * grad_school_head: masters students only, narrowed to whichever majors
 * their coordinatorScopes name (or the whole faculty's masters students if
 * none are set).
 * administrative_secretary ("administrative coordinator"): whatever her own
 * coordinatorScopes name — she has no *FacultyIds field of her own, unlike
 * the two roles above.
 * system_admin: always.
 */
export function isStudentWithinStaffScope(
  user: AuthUser | undefined,
  student: { facultyId: string; major?: string | null; degreeType?: string | null }
): boolean {
  if (!user) return false;
  if (isSystemAdmin(user)) return true;
  if (hasRole(user, 'faculty_admin')) {
    return facultyIdMatches(user, student.facultyId, 'facultyAdminFacultyIds');
  }
  if (hasRole(user, 'grad_school_head')) {
    if (student.degreeType !== 'masters') return false;
    if (!facultyIdMatches(user, student.facultyId, 'gradSchoolHeadFacultyIds')) return false;
    return studentMajorAllowed(user, student);
  }
  if (hasRole(user, 'administrative_secretary')) {
    return withinCoordinatorScope(user, { facultyId: student.facultyId, ...(student.major ? { major: student.major } : {}) });
  }
  if (hasRole(user, 'school_head')) {
    // Unlike grad_school_head/administrative_secretary above, an EMPTY
    // coordinatorScopes here means no access at all, not "whole faculty" —
    // being scoped to a specific major is this role's entire reason to
    // exist (see the "head of school" feature request: a CS school_head
    // must never see Applied Math data just because both share a faculty).
    // Deliberately no degree-level restriction (unlike grad_school_head's
    // masters-only check above) — covers both bachelor's and master's
    // students in the assigned major(s).
    if (user.coordinatorScopes.length === 0) return false;
    return user.coordinatorScopes.some((s) => scopeMatches(s, { facultyId: student.facultyId, ...(student.major ? { major: student.major } : {}) }));
  }
  return false;
}

/** True if a student with this faculty/major/degree is in the range `user`'s
 *  reports cover (reportsController.ts's resolveFacultyScope): their
 *  coordinatorScopes/own faculty, or a faculty granted to them as
 *  faculty_admin, program_head or grad_school_head (masters only) — still
 *  narrowed by major when their scopes name one. */
function coversStudent(user: AuthUser, student: { facultyId: string; major?: string | null; degreeType?: string | null }): boolean {
  if (withinCoordinatorScope(user, { facultyId: student.facultyId, ...(student.major ? { major: student.major } : {}) })) return true;
  if (!student.facultyId || !studentMajorAllowed(user, student)) return false;
  if (hasRole(user, 'faculty_admin') && facultyIdMatches(user, student.facultyId, 'facultyAdminFacultyIds')) return true;
  if (hasRole(user, 'program_head') && facultyIdMatches(user, student.facultyId, 'programHeadFacultyIds')) return true;
  return hasRole(user, 'grad_school_head') && student.degreeType === 'masters'
    && facultyIdMatches(user, student.facultyId, 'gradSchoolHeadFacultyIds');
}

/** May `user` open (and, within their role, edit) this student's personal
 *  page? By the student's own program, or by the active project they're on —
 *  a report lists students by their project, and a student may be on a
 *  project of another faculty. Callers check the role first. */
export async function canAccessStudentRecord(user: AuthUser | undefined, student: FirebaseFirestore.DocumentData): Promise<boolean> {
  if (!user) return false;
  if (coversStudent(user, { facultyId: student.facultyId ?? '', major: student.major, degreeType: student.degreeType })) return true;
  if (!student.hasActiveProject || !student.activeProjectId) return false;
  const project = (await db.collection('projects').doc(student.activeProjectId).get()).data();
  if (!project?.facultyId || project.facultyId === student.facultyId) return false;
  return coversStudent(user, { facultyId: project.facultyId, major: project.major, degreeType: project.degreeType });
}

/** Resolves a project doc's scope-relevant fields for scope-matching against
 *  a ScopeRule/CoordinatorScope. Returns null if the project doesn't exist. */
export async function resolveProjectScope(projectId: string | undefined | null): Promise<ResourceScope | null> {
  if (!projectId) return null;
  const snap = await db.collection('projects').doc(projectId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  return {
    facultyId: data.facultyId ?? '',
    major: data.major || undefined,
    degreeLevel: data.degreeType || undefined,
    processType: data.projectType || undefined,
  };
}

// Some accounts only ever got the singular `role` field set — created
// before `roles` existed, or never re-saved through the Edit User modal
// (the only place that backfills `roles`, and only on save — see
// adminController.ts's updateUserRoleAdmin). Querying `roles` alone
// silently drops them from every fan-out this file drives: milestone
// notifications, signoffs, defense scheduling, examiner escalation, etc.
// Same role/roles combination staffController.ts's getDeadLines already
// does defensively — just as two queries here since Firestore can't OR
// across two different fields in one query.
const COORDINATOR_TIER_ROLES = new Set<string>(['coordinator', 'administrative_secretary']);

/** Chain roles that carry their own extra-faculty grant field (see
 *  RoleFacultyField / effectiveFacultyIds). */
const ROLE_FACULTY_FIELD: Partial<Record<ChainRole, RoleFacultyField>> = {
  faculty_admin: 'facultyAdminFacultyIds',
  program_head: 'programHeadFacultyIds',
  grad_school_head: 'gradSchoolHeadFacultyIds',
};

async function usersWithRole(role: string): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const [byRoles, byRole] = await Promise.all([
    db.collection('users').where('roles', 'array-contains', role).get(),
    db.collection('users').where('role', '==', role).get(),
  ]);
  const byId = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  [...byRoles.docs, ...byRole.docs].forEach((doc) => byId.set(doc.id, doc));
  return [...byId.values()];
}

/** Resolves an abstract chain role (see workflowTemplates.ts's ChainRole) to
 *  concrete candidate uids for a resource scope — "any one suffices"
 *  semantics, matching the existing convention of fanning out to every match
 *  rather than picking one. Replaces the ad hoc "notify coordinators" queries
 *  in defenseScheduling.ts/examinerEscalation.ts/notificationScheduler.ts,
 *  each of which only matched a plain facultyId equality and so silently
 *  missed administrative coordinator-style accounts whose real scope lives in
 *  coordinatorScopes instead of facultyId. */
export async function resolveStaffForScope(
  role: ChainRole,
  resource: ResourceScope,
  projectSupervisorIds: string[],
  // A milestone-level panel assignment (like supervisor, not a broadly-held
  // staff role) — see workflowTemplates.ts's ChainRole doc comment. Optional
  // and defaulted so every existing call site (none of which ever configures
  // an 'examiner' stage) is unaffected.
  milestoneExaminerIds: string[] = [],
  // system_admin is folded in by default to match the isSystemAdmin() bypass
  // convention used by every other function in this file — correct when the
  // result is used for an authorization check ("is this uid allowed to act
  // here"), since an admin should pass every such check. It is WRONG when the
  // result instead becomes a notification recipient list: system_admin only
  // wants emails/messages the system itself flags as an error, bug, or a
  // user-submitted improvement note from the feedback tab — not routine
  // business events like "a milestone was submitted". Callers building a
  // notification fan-out must pass includeSystemAdmin: false explicitly.
  includeSystemAdmin: boolean = true
): Promise<string[]> {
  if (role === 'supervisor') return [...new Set(projectSupervisorIds.filter(Boolean))];
  if (role === 'examiner') return [...new Set(milestoneExaminerIds.filter(Boolean))];

  const uids = new Set<string>();

  const roleDocs = await usersWithRole(role);
  roleDocs.forEach((doc) => {
    const data = doc.data();
    const descriptor: ScopeDescriptor = { facultyId: data.facultyId ?? '' };
    const coordinatorScopes: ScopeDescriptor[] = data.coordinatorScopes ?? [];
    // Coordinator-tier: explicit coordinatorScopes REPLACE facultyId, same as
    // withinCoordinatorScope and the coordinator dashboard. A coordinator of
    // one faculty who supervises in another has facultyId = that other
    // faculty — matching it too notified them (and let them act) on
    // milestones their Pending tab never shows.
    if (COORDINATOR_TIER_ROLES.has(role) && coordinatorScopes.length > 0) {
      if (coordinatorScopes.some((scope) => scopeMatches(scope, resource))) uids.add(doc.id);
      return;
    }
    // facultyId 'all' is a provisioning marker, not a faculty (see
    // withinCoordinatorScope) — it used to match every faculty here, so an
    // 'all' account holding a chain role could act on any project's stage
    // regardless of its real scope (audit M20). Such accounts are matched
    // only by their coordinatorScopes or the role's own faculty grant below.
    const ownFacultyMatches = descriptor.facultyId !== 'all' && scopeMatches(descriptor, resource);
    if (ownFacultyMatches || coordinatorScopes.some((scope) => scopeMatches(scope, resource))) {
      uids.add(doc.id);
      return;
    }
    // The role's own extra-faculty grant (e.g. gradSchoolHeadFacultyIds — a
    // grad school head who serves every faculty) — the same field that role's
    // dashboard is already scoped by, so a chain stage reaches whoever that
    // dashboard shows the project to.
    const roleField = ROLE_FACULTY_FIELD[role];
    if (roleField && resource.facultyId && facultyIdMatches(data, resource.facultyId, roleField)) {
      uids.add(doc.id);
    }
  });

  if (includeSystemAdmin) {
    const adminDocs = await usersWithRole('system_admin');
    adminDocs.forEach((doc) => uids.add(doc.id));
  }

  return [...uids];
}

/** Resolves a milestone's scope for scope-matching, preferring its parent
 *  project's major/degreeLevel/processType (milestones don't carry those
 *  fields themselves) and falling back to just the milestone's own facultyId
 *  if the project lookup fails. Returns null if the milestone doesn't exist. */
export async function resolveMilestoneScope(milestoneId: string): Promise<ResourceScope | null> {
  const snap = await db.collection('milestones').doc(milestoneId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  const projectScope = await resolveProjectScope(data.projectId);
  return projectScope ?? { facultyId: data.facultyId ?? '' };
}

/**
 * Can `user` act on a project with this scope in a project-management
 * role? system_admin always; coordinator-tier roles within their
 * coordinatorScopes (withinCoordinatorScope); faculty_admin / program_head /
 * grad_school_head within their own faculty plus that role's extra-faculty
 * grant. Used by the project actions that used to check the role alone
 * (track change, clock pause), which let any coordinator act on any
 * faculty's project.
 */
export function canManageProjectInScope(user: AuthUser | undefined, scope: ResourceScope): boolean {
  if (!user) return false;
  if (isSystemAdmin(user)) return true;
  if ((hasRole(user, 'coordinator') || hasRole(user, 'administrative_secretary')) && withinCoordinatorScope(user, scope)) return true;
  if (hasRole(user, 'faculty_admin') && facultyIdMatches(user, scope.facultyId, 'facultyAdminFacultyIds')) return true;
  if (hasRole(user, 'program_head') && facultyIdMatches(user, scope.facultyId, 'programHeadFacultyIds')) return true;
  if (hasRole(user, 'grad_school_head') && facultyIdMatches(user, scope.facultyId, 'gradSchoolHeadFacultyIds')) return true;
  return false;
}

/** canManageProjectInScope for a project id; false if the project doesn't exist. */
export async function canManageProject(user: AuthUser | undefined, projectId: string): Promise<boolean> {
  const scope = await resolveProjectScope(projectId);
  return !!scope && canManageProjectInScope(user, scope);
}
