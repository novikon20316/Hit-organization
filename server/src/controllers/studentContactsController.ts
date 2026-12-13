// src/controllers/studentContactsController.ts
//
// GET /api/milestones/:id/student-contacts — the students on one milestone,
// with the contact details the research-proposal / progress-report forms and
// the coordinator's recommendation form print for each teammate. Those forms
// used to read users/{uid} directly from Firestore; phone numbers now live
// server-only in users/{uid}/private/contact (services/privateContact.ts), so
// they come through here instead.
//
// Allowed: a student on that milestone (their own teammates), the project's
// supervisor/secondary supervisor, an examiner on one of the project's
// milestones, a coordinator whose scope covers the project, or system_admin.

import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { isValidDocId } from '../services/idValidation.js';
import { resolveMilestoneScope, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import { isStaffMember } from '../services/twoFactorEnforcement.js';
import { getPrivateContacts } from '../services/privateContact.js';
import { L } from '../utils/localize.js';

export const getMilestoneStudentContacts = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const milestoneId = String(req.params.id ?? '');
  if (!isValidDocId(milestoneId)) return res.status(400).json({ message: L(req, 'Invalid milestone.', 'אבן דרך לא תקינה.') });

  try {
    const mSnap = await db.collection('milestones').doc(milestoneId).get();
    const milestone = mSnap.data();
    if (!milestone) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const studentIds: string[] = (milestone.studentIds ?? []).filter((id: unknown) => typeof id === 'string' && isValidDocId(id));

    let allowed = studentIds.includes(uid);
    if (!allowed && isStaffMember(req.user.role, req.user.roles)) {
      const project = milestone.projectId
        ? (await db.collection('projects').doc(milestone.projectId).get()).data()
        : undefined;
      const examinerIds: string[] = Array.isArray(milestone.examinerIds) ? milestone.examinerIds : [];
      allowed = project?.supervisorId === uid
        || project?.secondarySupervisorId === uid
        || examinerIds.includes(uid)
        || hasAnyRole(req.user, ['system_admin']);
      // Coordinators only within their coordinatorScopes (major included).
      // Any same-faculty staff account, and any facultyId 'all' account,
      // used to get every student's phone number here.
      if (!allowed && hasAnyRole(req.user, ['coordinator', 'administrative_secretary'])) {
        const scope = await resolveMilestoneScope(milestoneId);
        allowed = !!scope && withinCoordinatorScope(req.user, scope);
      }
      // An examiner on another of this project's milestones (e.g. the
      // proposal's examiners reading the progress report's teammates).
      if (!allowed && milestone.projectId) {
        // Filtered in memory — a project has a handful of milestones, and
        // this avoids needing a composite index.
        const projectMilestones = await db.collection('milestones').where('projectId', '==', milestone.projectId).get();
        allowed = projectMilestones.docs.some((d) => {
          const ids = d.data().examinerIds;
          return Array.isArray(ids) && ids.includes(uid);
        });
      }
    }
    if (!allowed) return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });

    const profileSnaps = studentIds.length
      ? await db.getAll(...studentIds.map((id) => db.collection('users').doc(id)))
      : [];
    const profiles = new Map(profileSnaps.map((s) => [s.id, s.data()] as const));
    const contacts = await getPrivateContacts(studentIds, new Map(profiles));
    const students = studentIds.map((id) => {
      const u = profiles.get(id) ?? {};
      return {
        uid: id,
        displayName: (u.displayName ?? '') as string,
        studentId: (u.studentId ?? null) as string | null,
        phoneNumber: contacts.get(id)?.phoneNumber ?? null,
        email: (u.email ?? null) as string | null,
        accumulatedCredits: typeof u.accumulatedCredits === 'number' ? u.accumulatedCredits : null,
      };
    });
    return res.status(200).json({ students });
  } catch (error) {
    console.error('getMilestoneStudentContacts error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load student details.', 'טעינת פרטי הסטודנטים נכשלה.') });
  }
};
