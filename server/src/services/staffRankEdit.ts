// services/staffRankEdit.ts
//
// Changing a supervisor's academic title and rank after their account exists
// (they are first set at signup, services/signupRequests.ts). Open to the
// administrative coordinator and every role above it, each within their own
// faculties. The rank decides who may supervise an Electrical thesis
// (config/staffRank.ts), so:
//   - nobody but a system_admin changes their own rank;
//   - an account that holds an admin-tier role is changed only by a system_admin;
//   - a change that bars someone from theses they already supervise needs
//     `confirm`. Those theses are kept; only new ones are blocked.

import { db } from '../config/firebase.js';
import { ADMIN_TIER_ROLES, holdsAdminTierRole, rolesOf } from '../config/permissionScopes.js';
import { barredFromThesis, STAFF_RANKS, STAFF_TITLES, type StaffRank, type StaffTitle } from '../config/staffRank.js';
import { effectiveFacultyIds, type AuthUser } from './scopeAuthorization.js';
import { linkPendingSupervisorAssignments } from './pendingSupervisorLink.js';
import { logAuditEvent } from './auditLog.js';

export const RANK_EDITOR_ROLES = ['administrative_secretary', ...ADMIN_TIER_ROLES];
const SUPERVISOR_ROLES = ['supervisor', 'secondary_supervisor'];

export class StaffRankError extends Error {
  constructor(public status: number, public code: string, public theses = 0) { super(code); }
}

/** The faculties whose supervisors this user may edit: the union of what
 *  each of their roles covers. */
export function rankEditFaculties(user: AuthUser): Set<string> | 'all' {
  const roles = rolesOf(user);
  if (roles.includes('system_admin')) return 'all';
  const ids = new Set<string>();
  let all = false;
  const add = (v: string[] | 'all') => { if (v === 'all') all = true; else v.forEach((f) => ids.add(f)); };
  if (roles.includes('faculty_admin')) add(effectiveFacultyIds(user, 'facultyAdminFacultyIds'));
  if (roles.includes('program_head')) add(effectiveFacultyIds(user, 'programHeadFacultyIds'));
  if (roles.includes('grad_school_head')) add(effectiveFacultyIds(user, 'gradSchoolHeadFacultyIds'));
  if (roles.includes('administrative_secretary') || roles.includes('school_head')) {
    if (user.coordinatorScopes.length > 0) user.coordinatorScopes.forEach((s) => add(s.facultyId === 'all' ? 'all' : [s.facultyId]));
    // As in withinCoordinatorScope: 'all' without scopes means none assigned yet.
    else if (roles.includes('administrative_secretary')) add([user.facultyId]);
  }
  if (roles.includes('dean') || roles.includes('division_head')) add([user.facultyId]);
  if (all) return 'all';
  ids.delete('all');
  ids.delete('');
  return ids;
}

type UserDoc = FirebaseFirestore.DocumentData;
const isSupervisor = (u: UserDoc) => rolesOf(u).some((r) => SUPERVISOR_ROLES.includes(r));

function mayEdit(editor: AuthUser, uid: string, target: UserDoc): boolean {
  if (rolesOf(editor).includes('system_admin')) return true;
  return uid !== editor.uid && !holdsAdminTierRole(target);
}

function inScope(faculties: Set<string> | 'all', target: UserDoc): boolean {
  return faculties === 'all' || faculties.has(target.facultyId);
}

export interface StaffRankRow {
  id: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  facultyId: string;
  academicTitle: StaffTitle | null;
  academicRank: StaffRank | null;
  canEdit: boolean;
}

export async function listStaffRanks(editor: AuthUser): Promise<StaffRankRow[]> {
  const faculties = rankEditFaculties(editor);
  const [byRole, byRoles] = await Promise.all([
    db.collection('users').where('role', 'in', SUPERVISOR_ROLES).get(),
    db.collection('users').where('roles', 'array-contains-any', SUPERVISOR_ROLES).get(),
  ]);
  const byId = new Map([...byRole.docs, ...byRoles.docs].map((d) => [d.id, d.data()]));
  return [...byId]
    .filter(([, u]) => u.isActive !== false && inScope(faculties, u))
    .map(([id, u]) => ({
      id,
      displayName: u.displayNameHe || u.displayName || '',
      displayNameEn: u.displayNameEn || u.displayName || '',
      email: u.email ?? '',
      facultyId: u.facultyId ?? '',
      academicTitle: u.academicTitle ?? null,
      academicRank: u.academicRank ?? null,
      canEdit: mayEdit(editor, id, u),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'he'));
}

/** Running theses this person supervises that `next` would bar them from. */
async function thesesBarredBy(uid: string, next: UserDoc): Promise<number> {
  const snaps = await Promise.all(['supervisorId', 'secondarySupervisorId'].map((f) => db.collection('projects').where(f, '==', uid).get()));
  const projects = new Map(snaps.flatMap((s) => s.docs).map((d) => [d.id, d.data()]));
  return [...projects.values()].filter((p) => p.projectType === 'thesis' && !p.isArchived && p.status !== 'completed'
    && barredFromThesis(next, p.facultyId)).length;
}

export async function setStaffRank(
  editor: AuthUser,
  uid: string,
  input: { academicTitle?: unknown; academicRank?: unknown; confirm?: unknown },
): Promise<{ academicTitle: StaffTitle; academicRank: StaffRank }> {
  const academicTitle = STAFF_TITLES.find((t) => t === input.academicTitle);
  const academicRank = STAFF_RANKS.find((r) => r === input.academicRank);
  if (!academicTitle || !academicRank) throw new StaffRankError(400, 'INVALID');
  const ref = db.collection('users').doc(uid);
  const target = (await ref.get()).data();
  if (!target || !isSupervisor(target)) throw new StaffRankError(404, 'NOT_FOUND');
  if (!inScope(rankEditFaculties(editor), target)) throw new StaffRankError(403, 'OUT_OF_SCOPE');
  if (!mayEdit(editor, uid, target)) throw new StaffRankError(403, uid === editor.uid ? 'OWN_RANK' : 'ADMIN_ONLY');

  const before = { academicTitle: target.academicTitle ?? null, academicRank: target.academicRank ?? null };
  const next = { academicTitle, academicRank };
  if (before.academicTitle === academicTitle && before.academicRank === academicRank) return next;
  if (before.academicRank !== academicRank && input.confirm !== true) {
    const theses = await thesesBarredBy(uid, { ...target, academicRank });
    if (theses > 0) throw new StaffRankError(409, 'THESES_AFFECTED', theses);
  }

  await ref.update({ ...next, updatedAt: new Date().toISOString() });
  await logAuditEvent({
    userId: editor.uid, userRole: editor.role, userDisplayName: editor.displayName,
    action: 'staff_rank_changed', entityType: 'user', entityId: uid, oldValue: before, newValue: next,
  });
  // Theses on the student list that waited because of the old rank.
  if (academicRank === 'senior_lecturer' && before.academicRank && before.academicRank !== academicRank) {
    await linkPendingSupervisorAssignments(uid);
  }
  return next;
}
