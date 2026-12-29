// src/services/pendingSupervisorLink.ts
//
// The student roster (services/studentRoster.ts) may name a supervisor by an
// email that has no account yet — the import accepts it and records the
// email (inProgress.supervisorPending / secondarySupervisorPending). When a
// supervisor account with that email comes into being — created by
// system_admin, created by a staff import, or an existing account given the
// supervisor role, or an extra email added to an account
// (services/userEmails.ts) — this links it everywhere any of the user's
// emails was waiting:
//   1. roster entries naming it as primary supervisor get its uid, and any
//      student who already signed up and is waiting for it
//      (placementWaitingForSupervisor) is placed in their project now;
//   2. roster entries naming it as secondary supervisor get its uid;
//   3. projects already created with it as a pending secondary supervisor
//      (pendingSecondarySupervisorEmail) get it as secondarySupervisorId,
//      cascaded onto their still-open milestones like projectReassignment.ts.
// Best-effort: never throws, so it can't fail the account operation that
// triggered it. Safe to run more than once — only still-pending items match.

import { barredFromThesis } from '../config/staffRank.js';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import type { RosterEntry } from './studentRoster.js';
import { placeImportedStudent, ensureImportedProject, notifyProjectsAdded } from './importedStudentPlacement.js';
import { notifyUser } from './notify.js';
import { ensurePlaceholderStudent } from './placeholderUsers.js';
import { logAuditEvent } from './auditLog.js';
import { allEmailsOf } from './userEmails.js';
import { syncSecondarySupervisorRole } from './secondarySupervisorRole.js';

const TERMINAL_MILESTONE_STATUSES = ['coordinator_approved', 'completed'];

export async function linkPendingSupervisorAssignments(uid: string): Promise<void> {
  try {
    const user = (await db.collection('users').doc(uid).get()).data();
    if (!user || user.isActive === false) return;
    const roles: string[] = [user.role, ...(Array.isArray(user.roles) ? user.roles : [])].filter(Boolean);
    if (!roles.includes('supervisor') && !roles.includes('secondary_supervisor')) return;
    const emails = allEmailsOf(user);
    if (!emails.length) return;

    const linkedStudents: string[] = [];
    const placedProjects: string[] = [];
    const createdProjects: string[] = [];
    const linkedProjects: string[] = [];

    // 1. Primary supervisor on roster entries.
    // `in` takes up to 30 values; a user has at most 1 + MAX_EXTRA_EMAILS.
    const primarySnap = await db.collection('approvedStudents').where('inProgress.supervisorEmail', 'in', emails).get();
    for (const doc of primarySnap.docs) {
      const data = doc.data();
      if (!data.inProgress || data.inProgress.supervisorId) continue;
      if (data.inProgress.secondarySupervisorId === uid) continue; // same person in both columns
      // Stays pending; the reviewer was warned (signupRequests.ts staffFlagsFor).
      if (data.inProgress.projectType === 'thesis' && barredFromThesis(user, data.facultyId)) continue;
      await doc.ref.update({ 'inProgress.supervisorId': uid, 'inProgress.supervisorPending': false });
      linkedStudents.push(data.fullName ?? data.studentId);
      if (data.used && data.usedByUid && data.placementWaitingForSupervisor && !data.placedProjectId) {
        const entry = { id: doc.id, ...data, inProgress: { ...data.inProgress, supervisorId: uid, supervisorPending: false } } as RosterEntry;
        const projectId = await placeImportedStudent(data.usedByUid, entry, { deferred: true });
        if (projectId) placedProjects.push(projectId);
      } else if (!data.used) {
        // Not signed up yet: their project goes on this dashboard now.
        try {
          const entry = { id: doc.id, ...data, inProgress: { ...data.inProgress, supervisorId: uid, supervisorPending: false } } as RosterEntry;
          const result = await ensureImportedProject(entry, uid);
          if (result.created) createdProjects.push(result.projectId);
          // The student's own (not yet used) record goes into it now
          // (services/placeholderUsers.ts); their signup takes it over.
          if (!data.placedProjectId) {
            const placeholderUid = await ensurePlaceholderStudent(entry);
            if (placeholderUid) await placeImportedStudent(placeholderUid, entry, { placeholder: true });
          }
        } catch (err) {
          console.error(`linkPendingSupervisorAssignments: project for roster ${doc.id} failed:`, err);
        }
      }
    }

    // 2. Secondary supervisor on roster entries not placed yet (a placed
    //    one is handled through its project, step 3).
    const secondarySnap = await db.collection('approvedStudents').where('inProgress.secondarySupervisorEmail', 'in', emails).get();
    for (const doc of secondarySnap.docs) {
      const data = doc.data();
      if (!data.inProgress || data.inProgress.secondarySupervisorId || data.inProgress.supervisorId === uid) continue;
      if (data.inProgress.projectType === 'thesis' && barredFromThesis(user, data.facultyId)) continue;
      await doc.ref.update({ 'inProgress.secondarySupervisorId': uid, 'inProgress.secondarySupervisorPending': false });
      if (!data.placedProjectId) linkedStudents.push(data.fullName ?? data.studentId);
    }

    // 3. Projects created while the secondary supervisor had no account.
    const projectSnap = await db.collection('projects').where('pendingSecondarySupervisorEmail', 'in', emails).get();
    for (const doc of projectSnap.docs) {
      const project = doc.data();
      if (project.secondarySupervisorId || project.supervisorId === uid || project.isArchived) {
        await doc.ref.update({ pendingSecondarySupervisorEmail: admin.firestore.FieldValue.delete() });
        continue;
      }
      if (project.projectType === 'thesis' && barredFromThesis(user, project.facultyId)) continue;
      await doc.ref.update({ secondarySupervisorId: uid, pendingSecondarySupervisorEmail: admin.firestore.FieldValue.delete() });
      await syncSecondarySupervisorRole(uid);
      const milestones = await db.collection('milestones').where('projectId', '==', doc.id).get();
      const open = milestones.docs.filter((m) => !TERMINAL_MILESTONE_STATUSES.includes(m.data().status) && !m.data().secondarySupervisorId);
      if (open.length) {
        const batch = db.batch();
        open.forEach((m) => batch.update(m.ref, { secondarySupervisorId: uid }));
        await batch.commit();
      }
      linkedProjects.push(doc.id);
      await notifyUser({
        recipientId: uid,
        type: 'general',
        titleHe: 'שויכת כמנחה משני/ה לפרויקט',
        titleEn: 'Added as secondary supervisor',
        bodyHe: `שויכת אוטומטית כמנחה משני/ה ל"${project.titleHe ?? ''}", לפי רשימת הסטודנטים שהועלתה.`,
        bodyEn: `You were added automatically as secondary supervisor of "${project.titleEn ?? ''}", as listed on the uploaded student roster.`,
        relatedProjectId: doc.id,
        targetScreen: 'supervisor_projects',
      }).catch((err) => console.error(`linkPendingSupervisorAssignments: notify ${uid} failed:`, err));
    }

    // Projects put on the dashboard for students not signed up yet: one
    // heads-up. (Placed students' projects send their own notifications.)
    if (createdProjects.length > 0) await notifyProjectsAdded(uid, createdProjects.length);

    if (linkedStudents.length || linkedProjects.length) {
      await logAuditEvent({
        userId: uid,
        userRole: 'supervisor',
        action: 'pending_supervisor_linked',
        entityType: 'user',
        entityId: uid,
        newValue: { emails, rosterEntries: linkedStudents.length, placedProjects, createdProjects, secondaryOnProjects: linkedProjects },
        explanation: 'Supervisor account created for an email named on the student roster — linked to its roster entries and projects.',
      });
    }
  } catch (error) {
    console.error(`linkPendingSupervisorAssignments failed for ${uid}:`, error);
  }
}
