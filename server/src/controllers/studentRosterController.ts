// src/controllers/studentRosterController.ts
//
// System Admin / Coordinator: upload the pre-registration student roster
// (see services/studentRoster.ts) that self-registration checks against
// before a new student account can be created.

import { Response } from 'express';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import {
  importApprovedStudentsFromBuffer,
  listApprovedStudents,
  updateApprovedStudentEntry,
  deleteApprovedStudentEntry,
  createApprovedStudentEntry,
  type RosterDegreeType,
  type RosterEntry,
} from '../services/studentRoster.js';
import { L } from '../utils/localize.js';
import { db } from '../config/firebase.js';
import { clientMessage } from '../utils/clientError.js';
import { resolveRosterTemplateScope, buildRosterTemplate } from '../services/rosterTemplate.js';

// ─── GET /api/admin/student-roster/template?facultyId=… ───────────────────────
// ─── GET /api/coordinator/student-roster/template ─────────────────────────────
// The roster import template, built live from the current workflow
// templates and scoped to the downloader (services/rosterTemplate.ts): a
// system_admin picks the faculty; a coordinator always gets their own
// faculty, narrowed to the programs their coordinatorScopes cover — so a CS
// coordinator downloads the CS file and a design coordinator the design one.
async function sendRosterTemplate(req: AuthenticatedRequest, res: Response, asAdmin: boolean) {
  try {
    const scope = resolveRosterTemplateScope(req.user!, typeof req.query.facultyId === 'string' ? req.query.facultyId : undefined, asAdmin);
    const { buffer, filename } = await buildRosterTemplate(scope);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(buffer);
  } catch (error: any) {
    if (error?.message === 'Choose a faculty.') {
      return res.status(400).json({ message: L(req, 'Choose a faculty for the template.', 'יש לבחור פקולטה עבור התבנית.') });
    }
    if (error?.message === 'Your account has no faculty assigned.') {
      return res.status(400).json({ message: L(req, 'Your account has no faculty assigned.', 'לחשבון שלך לא הוקצתה פקולטה.') });
    }
    console.error('sendRosterTemplate error:', error);
    return res.status(500).json({ message: L(req, 'Failed to build the template.', 'יצירת התבנית נכשלה.') });
  }
}

export const downloadRosterTemplateAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  return sendRosterTemplate(req, res, true);
};

export const downloadRosterTemplateCoordinator = async (req: AuthenticatedRequest, res: Response) => {
  // Same gate as importStudentRosterCoordinator below (roles[] included).
  const isCoordinator = req.user?.role === 'coordinator' || req.user?.roles?.includes('coordinator');
  if (!isCoordinator) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז פקולטה בלבד.') });
  }
  return sendRosterTemplate(req, res, false);
};

// ─── POST /api/admin/student-roster/import ────────────────────────────────────
export const importStudentRosterAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }

  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });

  try {
    const summary = await importApprovedStudentsFromBuffer(file.buffer, { uploadedBy: req.user.uid });
    return res.status(200).json({ success: true, summary });
  } catch (error: any) {
    console.error('importStudentRosterAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to import student roster.', 'ייבוא רשימת הסטודנטים נכשל.') });
  }
};

const PASSED_MILESTONE_STATUSES = new Set(['coordinator_approved', 'completed']);

/** The admin roster label of each entry:
 *   in_project — in the middle of a project/thesis with at least one
 *                milestone passed: uploaded that way (InProgress with
 *                Milestone1 done, not yet placed), or signed up and has an
 *                active project with a passed milestone;
 *   free       — signed up (used) and not in a project like that;
 *   uploaded   — on the roster, never signed up. */
async function rosterStatesFor(entries: RosterEntry[]): Promise<Map<string, 'uploaded' | 'free' | 'in_project'>> {
  const out = new Map<string, 'uploaded' | 'free' | 'in_project'>();
  const signedUp = entries.filter((e) => e.used && e.usedByUid);
  const users = new Map<string, FirebaseFirestore.DocumentData>();
  for (let i = 0; i < signedUp.length; i += 100) {
    const snaps = await db.getAll(...signedUp.slice(i, i + 100).map((e) => db.collection('users').doc(e.usedByUid!)));
    snaps.forEach((s) => { if (s.exists) users.set(s.id, s.data()!); });
  }
  const projectHasPassed = new Map<string, Promise<Set<string>>>();
  // Students (uids) with a passed milestone in this project.
  const passedIn = (projectId: string) => {
    if (!projectHasPassed.has(projectId)) {
      projectHasPassed.set(projectId, db.collection('milestones').where('projectId', '==', projectId).get().then((snap) => {
        const ids = new Set<string>();
        snap.docs.forEach((d) => {
          const m = d.data();
          if (!PASSED_MILESTONE_STATUSES.has(m.status)) return;
          (Array.isArray(m.studentIds) ? m.studentIds : [m.studentId]).filter(Boolean).forEach((id: string) => ids.add(id));
        });
        return ids;
      }));
    }
    return projectHasPassed.get(projectId)!;
  };
  await Promise.all(entries.map(async (e) => {
    const uploadedMidway = !!e.inProgress && (e.inProgress.completedMilestones ?? 0) >= 1 && !e.placedProjectId;
    if (!e.used || !e.usedByUid) {
      out.set(e.id, uploadedMidway ? 'in_project' : 'uploaded');
      return;
    }
    const u = users.get(e.usedByUid);
    const projectIds: string[] = u
      ? (Array.isArray(u.activeProjectIds) && u.activeProjectIds.length ? u.activeProjectIds : u.activeProjectId ? [u.activeProjectId] : [])
      : [];
    if (e.placedProjectId && !projectIds.includes(e.placedProjectId)) projectIds.push(e.placedProjectId);
    for (const pid of projectIds) {
      if ((await passedIn(pid)).has(e.usedByUid)) { out.set(e.id, 'in_project'); return; }
    }
    out.set(e.id, uploadedMidway ? 'in_project' : 'free');
  }));
  return out;
}

// ─── GET /api/admin/student-roster ─────────────────────────────────────────────
// Lists the pre-registration allowlist (see services/studentRoster.ts) so
// system_admin can actually see what's been uploaded, instead of it only
// ever being written to (import) and read internally at signup time.
export const listStudentRosterAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  try {
    const { facultyId, degreeType, used, q } = req.query as Record<string, string | undefined>;
    const filter: { facultyId?: string; degreeType?: RosterDegreeType; used?: boolean } = {};
    if (facultyId) filter.facultyId = facultyId;
    if (degreeType === 'bachelors' || degreeType === 'masters') filter.degreeType = degreeType;
    if (used === 'true' || used === 'false') filter.used = used === 'true';
    const entries = await listApprovedStudents(filter);
    const query = (q || '').trim().toLowerCase();
    const filtered = query
      ? entries.filter((e) => e.studentId.includes(query) || (e.fullName ?? '').toLowerCase().includes(query))
      : entries;
    // In-progress rows: the name of each linked supervisor, so the admin can
    // see who each student is attached to (and which are still waiting for
    // an account — supervisorId null; see services/pendingSupervisorLink.ts).
    const supervisorIds = [...new Set(filtered.flatMap((e) => [e.inProgress?.supervisorId, e.inProgress?.secondarySupervisorId]).filter((x): x is string => !!x))];
    const names = new Map<string, string>();
    for (let i = 0; i < supervisorIds.length; i += 100) {
      const snaps = await db.getAll(...supervisorIds.slice(i, i + 100).map((id) => db.collection('users').doc(id)));
      snaps.forEach((s) => {
        const u = s.data();
        if (u) names.set(s.id, u.displayNameHe || u.displayName || u.email || s.id);
      });
    }
    const withNames = filtered.map((e) => (e.inProgress ? {
      ...e,
      inProgress: {
        ...e.inProgress,
        supervisorName: e.inProgress.supervisorId ? names.get(e.inProgress.supervisorId) ?? null : null,
        secondarySupervisorName: e.inProgress.secondarySupervisorId ? names.get(e.inProgress.secondarySupervisorId) ?? null : null,
      },
    } : e));
    const states = await rosterStatesFor(filtered);
    return res.status(200).json({
      success: true,
      entries: withNames.map((e) => ({ ...e, rosterState: states.get(e.id) ?? 'uploaded' })),
    });
  } catch (error: any) {
    console.error('listStudentRosterAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the student roster.', 'טעינת רשימת הסטודנטים נכשלה.') });
  }
};

// ─── GET /api/admin/student-roster/stats ───────────────────────────────────────
// The admin overview's "uploaded users" card: how many students are on the
// uploaded roster, and how many of them have actually signed up (used).
export const getStudentRosterStatsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  try {
    const col = db.collection('approvedStudents');
    const [all, registered] = await Promise.all([col.count().get(), col.where('used', '==', true).count().get()]);
    return res.status(200).json({ success: true, uploaded: all.data().count, registered: registered.data().count });
  } catch (error: any) {
    console.error('getStudentRosterStatsAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load roster stats.', 'טעינת נתוני הרשימה נכשלה.') });
  }
};

// ─── POST /api/admin/student-roster ────────────────────────────────────────────
// Manual single-entry add — the "+" button counterpart to the bulk Excel
// import above, for adding one approved student without building a file.
export const createStudentRosterAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const { studentId, facultyId, degreeType, fullName, major } = req.body ?? {};
  try {
    const entry = await createApprovedStudentEntry({ studentId, facultyId, degreeType, fullName, major }, req.user.uid);
    return res.status(201).json({ success: true, entry });
  } catch (error: any) {
    console.error('createStudentRosterAdmin error:', error);
    return res.status(400).json({ success: false, message: clientMessage(error, L(req, 'Failed to add the roster entry.', 'הוספת הרשומה לרשימה נכשלה.')) });
  }
};

// ─── PATCH /api/admin/student-roster/:docId ────────────────────────────────────
export const updateStudentRosterAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const { docId } = req.params;
  if (!docId || typeof docId !== 'string') {
    return res.status(400).json({ message: L(req, 'Missing docId.', 'חסר מזהה רשומה.') });
  }
  try {
    await updateApprovedStudentEntry(docId, req.body ?? {});
    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('updateStudentRosterAdmin error:', error);
    return res.status(400).json({ success: false, message: clientMessage(error, L(req, 'Failed to update the roster entry.', 'עדכון הרשומה ברשימה נכשל.')) });
  }
};

// ─── DELETE /api/admin/student-roster/:docId ───────────────────────────────────
export const deleteStudentRosterAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const { docId } = req.params;
  if (!docId || typeof docId !== 'string') {
    return res.status(400).json({ message: L(req, 'Missing docId.', 'חסר מזהה רשומה.') });
  }
  try {
    await deleteApprovedStudentEntry(docId);
    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('deleteStudentRosterAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to delete the roster entry.', 'מחיקת הרשומה מהרשימה נכשלה.') });
  }
};

// ─── POST /api/coordinator/student-roster/import ──────────────────────────────
// Rows outside the coordinator's own faculty are skipped (not failed) and
// reported individually — same convention as the users/staff imports.
export const importStudentRosterCoordinator = async (req: AuthenticatedRequest, res: Response) => {
  const isCoordinator = req.user?.role === 'coordinator' || req.user?.roles?.includes('coordinator');
  if (!isCoordinator) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז פקולטה בלבד.') });
  }

  const facultyId = req.user?.facultyId;
  if (!facultyId) return res.status(400).json({ message: L(req, 'Coordinator has no facultyId assigned.', 'לרכז הפקולטה לא הוקצתה פקולטה.') });

  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });

  try {
    const summary = await importApprovedStudentsFromBuffer(file.buffer, {
      restrictFacultyId: facultyId,
      uploadedBy: req.user!.uid,
    });
    return res.status(200).json({ success: true, summary });
  } catch (error: any) {
    console.error('importStudentRosterCoordinator error:', error);
    return res.status(500).json({ message: L(req, 'Failed to import student roster.', 'ייבוא רשימת הסטודנטים נכשל.') });
  }
};
