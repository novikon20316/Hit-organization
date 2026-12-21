// src/controllers/studentsListController.ts
//
// GET /api/admin/students-list — a read-only student roster for
// faculty_admin (every student under their faculty, any major/degree),
// grad_school_head (masters students only, narrowed to whichever majors
// their coordinatorScopes name — see majorAllowed below — or the whole
// faculty's masters students if none are set), and administrative_secretary
// (whatever their own coordinatorScopes name, same scope the thesis-average
// write endpoints already use). system_admin sees everyone.
//
// Scoped the same way listManagedStaff (facultyAdminController.ts) scopes
// the staff roster — via each role's own *FacultyIds delegate field — with
// grad_school_head additionally narrowed by degreeType and, optionally, by
// major through the generic coordinatorScopes mechanism, and
// administrative_secretary (no *FacultyIds field of its own) scoped directly
// via that same mechanism (scopeAuthorization.ts's withinCoordinatorScope).

import { Response } from 'express';
import admin from 'firebase-admin';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { isStudentWithinStaffScope } from '../services/scopeAuthorization.js';
import { L } from '../utils/localize.js';
import { studentStart } from '../services/reports.js';
import { yearOfStudyFrom } from '../services/hebrewYear.js';

const db = admin.firestore();

function hasRole(user: AuthenticatedRequest['user'], r: string): boolean {
  return user?.role === r || (user?.roles ?? []).includes(r);
}

// The scope predicate itself now lives in scopeAuthorization.ts
// (isStudentWithinStaffScope), shared with adminController.ts's Add/Delete
// Student endpoints so a coordinator can never create or delete a student
// outside what this roster would even show them.
function inScope(user: AuthenticatedRequest['user'], student: { facultyId: string; major?: string | null; degreeType?: string | null }): boolean {
  return isStudentWithinStaffScope(user, student);
}

export const listStudentsForScope = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  const isAllowed = hasRole(user, 'system_admin') || hasRole(user, 'faculty_admin') || hasRole(user, 'grad_school_head') || hasRole(user, 'administrative_secretary');
  if (!user || !isAllowed) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    const snap = await db.collection('users').where('role', '==', 'student').get();
    const inScopeDocs = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u: any) => inScope(user, { facultyId: u.facultyId ?? '', major: u.major ?? null, degreeType: u.degreeType ?? null }));

    // Start date, as the reports compute it (reports.ts's studentStart): the
    // earlier of the student's own start and an imported project's start.
    const projectIds = [...new Set(inScopeDocs.map((u: any) => u.hasActiveProject ? u.activeProjectId : null).filter((id: any): id is string => typeof id === 'string' && id.length > 0))];
    const projectsById: Record<string, FirebaseFirestore.DocumentData> = {};
    for (let i = 0; i < projectIds.length; i += 300) {
      const refs = projectIds.slice(i, i + 300).map((id) => db.collection('projects').doc(id));
      const docs = refs.length ? await db.getAll(...refs) : [];
      for (const doc of docs) if (doc.exists) projectsById[doc.id] = doc.data()!;
    }

    const students = inScopeDocs
      .map((u: any) => ({
        ...(() => {
          const start = studentStart(u, (u.hasActiveProject && projectsById[u.activeProjectId]) || {}).date;
          return {
            startDate: start?.toISOString() ?? null,
            // Roster students who never signed up have no stored year.
            derivedYearOfStudy: start ? yearOfStudyFrom(start) : null,
          };
        })(),
        id: u.id,
        displayName: u.displayName ?? '',
        email: u.email ?? '',
        studentId: u.studentId ?? '',
        facultyId: u.facultyId ?? '',
        degreeType: u.degreeType ?? null,
        major: u.major ?? null,
        yearOfStudy: u.yearOfStudy ?? null,
        isEligibleForProcess: !!u.isEligibleForProcess,
        track: u.track ?? null,
        trackPolicy: u.trackPolicy ?? null,
        trackLocked: !!u.trackLocked,
        thesisEligibility: u.thesisEligibility ?? null,
        hasActiveProject: !!u.hasActiveProject,
        supervisorId: u.supervisorId ?? null,
        isActive: u.isActive !== false,
      }));

    return res.status(200).json({ success: true, students });
  } catch (error: any) {
    console.error('listStudentsForScope error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load students list.', 'טעינת רשימת הסטודנטים נכשלה.') });
  }
};
