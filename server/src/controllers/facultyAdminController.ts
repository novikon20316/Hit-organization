import { ThesisSupervisorError } from '../services/thesisSupervision.js';
import { Response } from 'express';
import admin from 'firebase-admin';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { enrollStudentInProject } from '../services/projectEnrollment.js';
import { VALID_ROLES } from '../services/userImportExport.js';
import { hasActionGrant, withinCoordinatorScope, effectiveFacultyIds, facultyIdMatches, type RoleFacultyField } from '../services/scopeAuthorization.js';
import { ADMIN_TIER_ROLES, DELEGATE_ADMIN_ROLES, holdsAdminTierRole } from '../config/permissionScopes.js';
import { L } from '../utils/localize.js';
import { projectCardFields } from '../services/projectCardInfo.js';
import { blockSignIn, allowSignInUnlessLocked } from '../services/accountSignIn.js';
import { logAuditEvent } from '../services/auditLog.js';

const FACULTY_ADMIN_ROLES = ['faculty_admin', 'system_admin'];

const db = admin.firestore();

// Which *FacultyIds field a delegate-admin's own faculty scope reads from,
// based on whichever DELEGATE_ADMIN_ROLES role they hold — used by
// listManagedStaff/toggleUserActive below so grad_school_head (no longer
// automatically cross-faculty) is scoped the same way faculty_admin/
// program_head already are, just against its own field.
function delegateFacultyField(user: AuthenticatedRequest['user']): RoleFacultyField | undefined {
  const hasRole = (r: string) => user?.role === r || (user?.roles ?? []).includes(r);
  if (hasRole('faculty_admin')) return 'facultyAdminFacultyIds';
  if (hasRole('program_head')) return 'programHeadFacultyIds';
  if (hasRole('grad_school_head')) return 'gradSchoolHeadFacultyIds';
  return undefined;
}

export const getAdminDashboardData = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });

  try {
    const adminSnap = await db.collection('users').doc(uid).get();
    const adminData = adminSnap.data();
    const isFacultyAdmin = adminData?.role === 'faculty_admin' || (adminData?.roles ?? []).includes('faculty_admin');
    if (!adminSnap.exists || !isFacultyAdmin) {
      return res.status(403).json({ message: L(req, 'Access denied: Administration rights required', 'הגישה נדחתה: נדרשות הרשאות ניהול.') });
    }

    const adminFacultyId = adminData?.facultyId;
    // Own faculty plus any extra faculties granted via facultyAdminFacultyIds
    // (see effectiveFacultyIds) — 'all' means this faculty_admin has been
    // explicitly made cross-faculty, unrestricted.
    const facultyIds = effectiveFacultyIds(adminData ?? {}, 'facultyAdminFacultyIds');

    const notifSnap = await db.collection('notifications')
      .where('recipientId', '==', uid)
      .where('isRead', '==', false)
      .get();

    const [usersSnap, projectsSnap] = await Promise.all([
      facultyIds === 'all'
        ? db.collection('users').get()
        : db.collection('users').where('facultyId', 'in', facultyIds).get(),
      facultyIds === 'all'
        ? db.collection('projects').get()
        : db.collection('projects').where('facultyId', 'in', facultyIds).get(),
    ]);

    const users: any[] = [];
    const supervisors: any[] = [];
    const availableStudents: any[] = [];

    usersSnap.forEach((doc) => {
      const uData = doc.data();
      const mappedUser = { id: doc.id, ...uData };
      users.push(mappedUser);

      if (uData.role === 'supervisor') supervisors.push(mappedUser);
      if (uData.role === 'student' && !uData.hasActiveProject) availableStudents.push(mappedUser);
    });

    const projects: any[] = [];
    for (const pDoc of projectsSnap.docs) {
      const pData = pDoc.data();
      if (pData.isArchived) continue; // archived — see services/projectErasure.ts
      let supervisorName = 'Unassigned';
      if (pData.supervisorId) {
        const sMatch = users.find(u => u.id === pData.supervisorId);
        supervisorName = sMatch ? sMatch.displayName : 'External/Unknown';
      }
      projects.push({ id: pDoc.id, ...pData, supervisorName });
    }
    // Semester + supervisor names (main first, then secondary) for the cards.
    const knownNames = Object.fromEntries(users.map((u) => [u.id, u.displayName ?? '']));
    const cardFields = await projectCardFields(projects, knownNames);
    projects.forEach((p, i) => Object.assign(p, cardFields[i]));

    return res.status(200).json({
      facultyId: adminFacultyId,
      unreadCount: notifSnap.size,
      users,
      projects,
      supervisors,
      availableStudents
    });

  } catch (error) {
    console.error('Admin aggregation failed:', error);
    return res.status(500).json({ message: L(req, 'Internal operational compilation failure.', 'כשל פנימי בעיבוד הנתונים.') });
  }
};

export const updateUserPermissions = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, FACULTY_ADMIN_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: faculty_admin or system_admin only.', 'הגישה נדחתה: מנהל פקולטה או מנהל מערכת בלבד.') });
  }

  const { userId } = req.params;
  const { role, facultyId } = req.body;

  if (typeof userId !== 'string' || !userId || !role || !facultyId) {
    return res.status(400).json({ message: L(req, 'Malformed update request items', 'פרטי בקשת העדכון שגויים.') });
  }
  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ message: L(req, `Invalid role: ${role}`, `תפקיד לא תקין: ${role}`) });
  }

  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  if (!isSystemAdmin && ADMIN_TIER_ROLES.includes(role)) {
    return res.status(403).json({ message: L(req, 'faculty_admin cannot grant an admin-tier role.', 'מנהל פקולטה אינו יכול להעניק תפקיד בדרגת ניהול מערכת.') });
  }

  try {
    const targetSnap = await db.collection('users').doc(userId).get();
    if (!targetSnap.exists) return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    const target = targetSnap.data()!;

    // Previously unscoped entirely — a faculty_admin could edit any user in
    // any faculty and reassign them anywhere. Confine to their own faculty
    // (matching toggleUserActive's existing precedent) unless a delegated
    // edit_users grant covers both the user's current AND requested scope.
    if (!isSystemAdmin) {
      if (holdsAdminTierRole(target)) {
        return res.status(403).json({ message: L(req, 'Cannot modify an admin-tier account.', 'לא ניתן לערוך חשבון בדרגת ניהול מערכת.') });
      }
      const currentScope = { facultyId: target.facultyId, major: target.major };
      const newScope = { facultyId, major: target.major };
      const withinOwnFaculty =
        facultyIdMatches(req.user, target.facultyId, 'facultyAdminFacultyIds') &&
        facultyIdMatches(req.user, facultyId, 'facultyAdminFacultyIds');
      const delegateGranted = hasActionGrant(req.user, 'edit_users', currentScope) && hasActionGrant(req.user, 'edit_users', newScope);
      if (!withinOwnFaculty && !delegateGranted) {
        return res.status(403).json({ message: L(req, 'Cannot modify a user outside your assigned scope.', 'לא ניתן לערוך משתמש מעבר לתחום הסמכות שהוקצה לך.') });
      }
    }

    await db.collection('users').doc(userId).update({
      role,
      facultyId,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ message: L(req, 'Failed to complete configuration edits', 'השלמת שינויי ההגדרות נכשלה.') });
  }
};

export const enrollStudentToProject = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, FACULTY_ADMIN_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: faculty_admin or system_admin only.', 'הגישה נדחתה: מנהל פקולטה או מנהל מערכת בלבד.') });
  }

  const { projectId } = req.params;
  // track: optional explicit choice of which track (degreeType/projectType)
  // to enroll this student under, for a project open to more than one —
  // defaults to the project's own primary values when omitted.
  const { studentId, track } = req.body;

  if (typeof projectId !== 'string' || !projectId || !studentId) {
    return res.status(400).json({ message: L(req, 'Invalid target identifier arguments', 'פרטי המזהה שהוזנו אינם תקינים.') });
  }

  try {
    const projectRef = db.collection('projects').doc(projectId);
    const [pSnap, sSnap] = await Promise.all([
      projectRef.get(),
      db.collection('users').doc(studentId).get(),
    ]);

    if (!pSnap.exists) throw new Error('Project references do not exist');
    if (!sSnap.exists || sSnap.data()?.hasActiveProject) {
      throw new Error('Target student already assigned or missing record');
    }

    const pData = pSnap.data()!;

    // Previously unscoped — a faculty_admin from any faculty could enroll a
    // student into a project belonging to a different faculty.
    const enrollScope = { facultyId: pData.facultyId, major: pData.major, degreeLevel: pData.degreeType, processType: pData.projectType };
    if (!withinCoordinatorScope(req.user, enrollScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', enrollScope)) {
      return res.status(403).json({ message: L(req, 'This project is outside your assigned scope.', 'פרויקט זה מעבר לתחום הסמכות שהוקצה לך.') });
    }

    try {
      await enrollStudentInProject(projectId, studentId, pData.supervisorId, pData.facultyId, track);
    } catch (enrollError: any) {
      if (enrollError?.message === 'This project has already reached its student capacity.') {
        return res.status(409).json({ message: enrollError.message });
      }
      throw enrollError;
    }

    return res.status(200).json({ success: true });
  } catch (error: any) {
    if (error instanceof ThesisSupervisorError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
    console.error(error);
    return res.status(500).json({ message: L(req, 'Enrollment pipeline execution failure.', 'תהליך הרישום לפרויקט נכשל.') });
  }
};

/**
 * POST /api/admin/users/:userId/toggle-active
 * FIX: this endpoint was called from faculty_admin/dashboard.tsx but had no
 *      matching controller function anywhere. Added here.
 *      Note: adminController.ts has a similar toggleUserStatusAdmin on the
 *      path /api/admin/users/:id/toggle-status (used by the system_admin panel).
 *      This one is scoped to faculty_admin and uses the same field (isActive)
 *      so the Firestore data shape stays consistent.
 */
export const toggleUserActive = async (req: AuthenticatedRequest, res: Response) => {
  const hasRole = (r: string) => req.user?.role === r || (req.user?.roles ?? []).includes(r);
  const isSystemAdmin = hasRole('system_admin');
  const isDelegateAdmin = DELEGATE_ADMIN_ROLES.some(hasRole);
  if (!isSystemAdmin && !isDelegateAdmin) {
    return res.status(403).json({ message: L(req, 'Access denied: faculty_admin, program_head, grad_school_head, or system_admin only.', 'הגישה נדחתה: מנהל פקולטה, ראש תוכנית, ראש בית ספר לתארים מתקדמים או מנהל מערכת בלבד.') });
  }

  const { userId } = req.params;
  const { isActive } = req.body;

  if (typeof userId !== 'string' || !userId) {
    return res.status(400).json({ message: L(req, 'Invalid or missing userId.', 'מזהה משתמש חסר או לא תקין.') });
  }

  if (typeof isActive !== 'boolean') {
    return res.status(400).json({ message: L(req, 'isActive must be a boolean value.', 'isActive חייב להיות ערך בוליאני.') });
  }

  try {
    const userRef = db.collection('users').doc(userId);
    const userSnap = await userRef.get();

    if (!userSnap.exists) {
      return res.status(404).json({ message: L(req, 'User not found.', 'המשתמש לא נמצא.') });
    }
    const target = userSnap.data();

    if (!isSystemAdmin) {
      // Was previously missing entirely — nothing stopped a delegate from
      // deactivating an admin-tier account (including another faculty_admin
      // in the same faculty, or — once grad_school_head/program_head were
      // added to isAuthorized below — anyone at all, since the old check
      // only ever compared facultyId for the literal 'faculty_admin' role).
      if (holdsAdminTierRole(target)) {
        return res.status(403).json({ message: L(req, 'Cannot modify an admin-tier account.', 'לא ניתן לערוך חשבון בדרגת ניהול מערכת.') });
      }
      // Each delegate role is confined to its own faculty plus any extras
      // granted for that specific role (see delegateFacultyField) —
      // grad_school_head is no longer unconditionally cross-faculty.
      const field = delegateFacultyField(req.user);
      if (!field || typeof target?.facultyId !== 'string' || !facultyIdMatches(req.user!, target.facultyId, field)) {
        return res.status(403).json({ message: L(req, 'Cannot modify a user outside your faculty.', 'לא ניתן לערוך משתמש שאינו מהפקולטה שלך.') });
      }
    }

    await userRef.update({
      isActive,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    // Keep Firebase Auth in step: deactivated means no sign-in and no direct
    // Firestore access either (services/accountSignIn.ts). Reactivating
    // doesn't lift a login-security lockout — that stays system_admin's.
    if (isActive) {
      await allowSignInUnlessLocked(userId);
    } else {
      await blockSignIn(userId);
    }
    // Shows in the student's event log (studentTimelineController.ts).
    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      action: 'user_active_toggled',
      entityType: 'user',
      entityId: userId,
      newValue: { isActive },
    });

    return res.status(200).json({
      success: true,
      message: `User ${isActive ? 'activated' : 'deactivated'} successfully.`
    });
  } catch (error: any) {
    console.error('toggleUserActive error:', error);
    return res.status(500).json({ message: L(req, 'Failed to toggle user active status.', 'עדכון סטטוס הפעילות של המשתמש נכשל.') });
  }
};

/**
 * GET /api/admin/staff
 * Lets faculty_admin/program_head (own faculty) and grad_school_head
 * (cross-faculty) actually see the same "who can I manage" population this
 * feature's create/edit/toggle-active endpoints already enforce — until
 * now, program_head and grad_school_head had no user-listing endpoint of
 * any kind. Excludes admin-tier accounts (never delegate-manageable, see
 * ADMIN_TIER_ROLES) and students (this is a staff-management tool).
 */
export const listManagedStaff = async (req: AuthenticatedRequest, res: Response) => {
  const hasRole = (r: string) => req.user?.role === r || (req.user?.roles ?? []).includes(r);
  const isSystemAdmin = hasRole('system_admin');
  const isDelegateAdmin = DELEGATE_ADMIN_ROLES.some(hasRole);
  if (!isSystemAdmin && !isDelegateAdmin) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    let query: FirebaseFirestore.Query = db.collection('users');
    if (!isSystemAdmin) {
      // grad_school_head is no longer unconditionally cross-faculty — scoped
      // by its own effective faculty set like faculty_admin/program_head,
      // 'all' (explicitly set, or a legacy grandfathered account) still
      // means unrestricted.
      const field = delegateFacultyField(req.user);
      const eff = field ? effectiveFacultyIds(req.user!, field) : req.user!.facultyId;
      if (eff !== 'all') {
        query = query.where('facultyId', 'in', Array.isArray(eff) ? eff : [eff]);
      }
    }
    const snap = await query.get();
    const staff = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u: any) => u.role !== 'student' && !holdsAdminTierRole(u));
    return res.status(200).json({ success: true, staff });
  } catch (error: any) {
    console.error('listManagedStaff error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load staff list.', 'טעינת רשימת הסגל נכשלה.') });
  }
};