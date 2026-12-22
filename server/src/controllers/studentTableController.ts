// src/controllers/studentTableController.ts
//
// GET /api/project-coordinator/student-table?role=grad_school_head|administrative_secretary
//
// The student table on the landing page of the graduate school head and of the
// administrative coordinator. Same rows, same rules (services/studentTable.ts);
// `role` only decides the scope — it must be the role the caller is acting in,
// since one person can hold both and they cover different faculties:
//   grad_school_head          master's students in every faculty they head
//   administrative_secretary  every student in the degrees assigned to them
// Archived projects are left out for both.

import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { effectiveFacultyIds } from '../services/scopeAuthorization.js';
import { projectStudentRows, studentsWithoutProjectRows, type StudentTableRow } from '../services/studentTable.js';
import { resolveCoordinatorScopes, type DegreeScope } from './projectCoordinatorController.js';
import { L } from '../utils/localize.js';

const TABLE_ROLES = ['grad_school_head', 'administrative_secretary'];

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function loadStudentTable(scopes: DegreeScope[] | 'all', mastersOnly: boolean): Promise<StudentTableRow[]> {
  const projects = db.collection('projects');
  const projectSnaps = scopes === 'all'
    ? [await projects.get()]
    : await Promise.all(scopes.map((s) => {
      const q = projects.where('facultyId', '==', s.facultyId);
      return (s.major ? q.where('major', '==', s.major) : q).get();
    }));
  const projectsById = new Map<string, FirebaseFirestore.DocumentData>();
  projectSnaps.forEach((snap) => snap.docs.forEach((d) => {
    const p = d.data();
    if (p.isArchived) return;
    if (mastersOnly && !(p.degreeTypes ?? [p.degreeType]).includes('masters')) return;
    projectsById.set(d.id, p);
  }));

  const milestonesByProject = new Map<string, any[]>();
  const milestoneSnaps = await Promise.all(
    chunk([...projectsById.keys()], 30).map((ids) => db.collection('milestones').where('projectId', 'in', ids).get()),
  );
  milestoneSnaps.forEach((snap) => snap.docs.forEach((d) => {
    const m = { id: d.id, ...d.data() } as any;
    milestonesByProject.set(m.projectId, [...(milestonesByProject.get(m.projectId) ?? []), m]);
  }));

  const enrolledIds = new Set<string>();
  const userIds = new Set<string>();
  projectsById.forEach((p) => {
    if (p.supervisorId) userIds.add(p.supervisorId);
    (p.enrolledStudentIds ?? []).forEach((id: string) => { enrolledIds.add(id); userIds.add(id); });
  });
  const usersById = new Map<string, FirebaseFirestore.DocumentData>();
  for (const ids of chunk([...userIds], 300)) {
    const snaps = await db.getAll(...ids.map((id) => db.collection('users').doc(id)));
    snaps.forEach((s) => { if (s.exists) usersById.set(s.id, s.data()!); });
  }

  const rows = [...projectsById].flatMap(([projectId, project]) =>
    projectStudentRows({ projectId, project, milestones: milestonesByProject.get(projectId) ?? [], usersById }));
  return [...rows, ...await studentsWithoutProjectRows({ scopes, mastersOnly, enrolledIds })];
}

export const getStudentTable = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = typeof req.query.role === 'string' ? req.query.role : '';
  if (!TABLE_ROLES.includes(role)) return res.status(400).json({ message: L(req, 'Invalid role.', 'תפקיד לא תקין.') });
  if (!hasAnyRole(req.user, [role, 'system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    let scopes: DegreeScope[] | 'all';
    if (hasAnyRole(req.user, ['system_admin'])) {
      scopes = 'all';
    } else if (role === 'grad_school_head') {
      // Same faculties as getGradSchoolHeadDashboard, read from the user doc.
      const user = (await db.collection('users').doc(uid).get()).data();
      const facultyIds = user ? effectiveFacultyIds(user, 'gradSchoolHeadFacultyIds') : [];
      scopes = facultyIds === 'all' ? 'all' : [...new Set(facultyIds)].filter(Boolean).map((facultyId) => ({ facultyId }));
    } else {
      scopes = resolveCoordinatorScopes(req.user);
    }
    const students = await loadStudentTable(scopes, role === 'grad_school_head');
    return res.status(200).json({ students });
  } catch (error: any) {
    console.error('getStudentTable error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load students.', 'טעינת הסטודנטים נכשלה.') });
  }
};
