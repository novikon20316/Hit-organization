// src/services/importedStudentPlacement.ts
//
// A student uploaded on the approved-students roster as already part-way
// through their project/thesis (the roster's InProgress columns — see
// studentRoster.ts's RosterInProgress) must not start from scratch. Right
// after their first signup claims that roster row, this:
//   1. creates their project, already bound to the named supervisor(s) and
//      to the faculty's workflow template for their track;
//   2. enrolls them with the real start date (projectStartDate + every
//      milestone's due date are computed from it);
//   3. closes the milestones the roster marked done (importedAsDone, no grade
//      yet), so they land on the first one not done;
//   4. tells the supervisor(s) which grades are still to be entered.
// Best-effort from the caller's side: a failure here never undoes the signup
// itself; it is audit-logged so staff can place the student by hand.
//
// The roster may name a supervisor who has no account yet (supervisorPending).
// Then placement waits: the roster entry is marked
// placementWaitingForSupervisor and services/pendingSupervisorLink.ts runs
// this again once that supervisor's account is created. A missing SECONDARY
// supervisor doesn't hold anything up — the project is created with the
// primary, and the secondary is added later (pendingSecondarySupervisorEmail).
//
// The project itself is created EARLIER than signup whenever it can be
// (ensureImportedProject): right at roster upload when the supervisor
// already has an account, or the moment their account is created
// (pendingSupervisorLink.ts). Until the student signs up it sits on the
// supervisor's dashboard with no student and no milestones, flagged
// awaitingRosterStudent; placement then enrolls the student into that same
// project instead of creating a new one.

import { findBarredSupervisor } from './thesisSupervision.js';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { findSupervisorByEmail, type RosterEntry } from './studentRoster.js';
import { resolveWorkflowTemplateRefs } from './workflowTemplates.js';
import { assignProjectRecordNumber } from './projectRecordNumber.js';
import { enrollStudentInProject } from './projectEnrollment.js';
import { maybeOpenThesisExamForProject } from './thesisExam.js';
import { notifyUser } from './notify.js';
import { logAuditEvent } from './auditLog.js';
import { academicYearOf } from './hebrewYear.js';
import { ensurePlaceholderStudent, createPlaceholderStaff } from './placeholderUsers.js';
import { linkPendingSupervisorAssignments } from './pendingSupervisorLink.js';
import { syncSecondarySupervisorRole } from './secondarySupervisorRole.js';

/** A supervisor named on the roster without an account may have one by now
 *  (created through a path that didn't run the link) — look again. */
async function resolvePendingSupervisors(entry: RosterEntry): Promise<void> {
  const ip = entry.inProgress!;
  const patch: Record<string, unknown> = {};
  // Someone whose rank bars them stays "pending": staff name another supervisor.
  const barred = async (uid: string) => ip.projectType === 'thesis' && !!(await findBarredSupervisor([uid], [entry.facultyId]));
  if (!ip.supervisorId && ip.supervisorEmail) {
    const found = await findSupervisorByEmail(ip.supervisorEmail);
    if ('uid' in found && !(await barred(found.uid))) {
      ip.supervisorId = found.uid; ip.supervisorPending = false;
      patch['inProgress.supervisorId'] = found.uid; patch['inProgress.supervisorPending'] = false;
    }
  }
  if (!ip.secondarySupervisorId && ip.secondarySupervisorEmail) {
    const found = await findSupervisorByEmail(ip.secondarySupervisorEmail);
    if ('uid' in found && found.uid !== ip.supervisorId && !(await barred(found.uid))) {
      ip.secondarySupervisorId = found.uid; ip.secondarySupervisorPending = false;
      patch['inProgress.secondarySupervisorId'] = found.uid; patch['inProgress.secondarySupervisorPending'] = false;
    }
  }
  if (Object.keys(patch).length) await db.collection('approvedStudents').doc(entry.id).update(patch);
}

/** The primary supervisor has no account yet: the student is registered but
 *  not placed. Their track is still locked (a masters student mustn't be
 *  sent to choose one), and they're told why their project isn't there. */
async function waitForSupervisor(uid: string, entry: RosterEntry): Promise<void> {
  const ip = entry.inProgress!;
  await db.collection('approvedStudents').doc(entry.id).update({
    placementWaitingForSupervisor: true,
    placementWaitingSince: new Date().toISOString(),
  });
  if (entry.degreeType === 'masters') {
    await db.collection('users').doc(uid).update({
      track: ip.projectType,
      trackLocked: true,
      trackLockedReason: 'imported_in_progress',
      trackLockedAt: admin.firestore.Timestamp.now(),
    });
  }
  const kindHe = ip.projectType === 'thesis' ? 'התזה' : 'הפרויקט';
  await notifyUser({
    recipientId: uid,
    type: 'general',
    titleHe: `${kindHe} שלך יופיע בקרוב`,
    titleEn: 'Your project will appear soon',
    bodyHe: `נרשמת בהצלחה. ${kindHe} שלך ("${ip.titleHe}") יופיע במערכת אוטומטית ברגע שחשבון המנחה שלך ייפתח — אין צורך לבחור פרויקט או להגיש בקשה.`,
    bodyEn: `You're registered. Your ${ip.projectType} ("${ip.titleEn}") will appear automatically as soon as your supervisor's account is set up in the system — no need to pick a project or apply.`,
  }).catch((err) => console.error(`placeImportedStudent: waiting notify ${uid} failed:`, err));
  await logAuditEvent({
    userId: uid,
    userRole: 'student',
    action: 'imported_student_waiting_for_supervisor',
    entityType: 'user',
    entityId: uid,
    newValue: { rosterEntryId: entry.id, supervisorEmail: ip.supervisorEmail },
    explanation: 'Imported in-progress student signed up before their supervisor has an account — placed automatically once it is created.',
  });
}

type ImportedProjectResult = { projectId: string; startDateMissing: boolean; created: boolean };

/** The fields of an imported project that come from its roster row — shared
 *  by creation and by a re-upload updating a project still awaiting its student. */
async function importedProjectFields(entry: RosterEntry, supervisorId: string) {
  const ip = entry.inProgress!;
  const degreeType = entry.degreeType;
  const projectType = degreeType === 'bachelors' ? 'project' : ip.projectType;
  const major = entry.major ?? null;
  const pendingSecondaryEmail = !ip.secondarySupervisorId && ip.secondarySupervisorEmail ? ip.secondarySupervisorEmail : null;
  // No approved template for this track → refs stay empty and enrollment
  // falls back to the same faculty/default template the import counted
  // milestones against (getActiveMilestonesFor).
  const { refs: workflowTemplateRefs } = await resolveWorkflowTemplateRefs(entry.facultyId, [degreeType], [projectType], major);
  return {
    degreeType, projectType, pendingSecondaryEmail,
    startDateMissing: !ip.startDate,
    fields: {
      titleHe: ip.titleHe,
      titleEn: ip.titleEn,
      degreeType,
      degreeTypes: [degreeType],
      projectType,
      projectTypes: [projectType],
      workflowTemplateRefs,
      facultyId: entry.facultyId,
      ...(major ? { major } : {}),
      supervisorId,
      // The project's start date is known from the file already — shown on
      // the card before the student signs up; enrollment keeps it.
      // academicYear is the year the project started, not the upload's.
      ...(ip.startDate ? {
        projectStartDate: admin.firestore.Timestamp.fromDate(new Date(ip.startDate)),
        academicYear: academicYearOf(new Date(ip.startDate)),
      } : {}),
    } as Record<string, unknown>,
  };
}

/** The imported project for this roster row: the one already created for it
 *  (still awaiting its student, or not), else a new one. Needs the primary
 *  supervisor's uid. Never enrolls anyone. */
export async function ensureImportedProject(entry: RosterEntry, supervisorId: string): Promise<ImportedProjectResult> {
  const ip = entry.inProgress!;
  if (entry.preCreatedProjectId) {
    const snap = await db.collection('projects').doc(entry.preCreatedProjectId).get();
    const p = snap.data();
    if (p && !p.isArchived) return { projectId: snap.id, startDateMissing: p.startDateMissing === true, created: false };
  }
  const { fields, pendingSecondaryEmail, startDateMissing } = await importedProjectFields(entry, supervisorId);
  const projectRef = db.collection('projects').doc();
  const recordNumber = await assignProjectRecordNumber(entry.facultyId);
  await projectRef.set({
    ...fields,
    descriptionHe: '',
    descriptionEn: '',
    projectFileUrl: null,
    NumberOfStudents: 1,
    requiredSkills: [],
    prerequisites: [],
    recordNumber,
    minAverageGrade: null,
    minCreditPoints: null,
    ...(ip.secondarySupervisorId ? { secondarySupervisorId: ip.secondarySupervisorId } : {}),
    // Named on the roster but no account yet — pendingSupervisorLink.ts
    // sets secondarySupervisorId when it is created.
    ...(pendingSecondaryEmail ? { pendingSecondarySupervisorEmail: pendingSecondaryEmail } : {}),
    projectId: projectRef.id,
    enrolledStudentIds: [],
    // Never 'active': this project is the student's own, not one offered
    // to others — it must not appear in anyone's browse list.
    status: 'in_progress',
    importedFromRoster: true,
    // On the supervisor's dashboard before the student signs up: whose it is,
    // and that milestones start at signup (cleared by placeImportedStudent).
    awaitingRosterStudent: true,
    rosterEntryId: entry.id,
    rosterStudentName: entry.fullName,
    // The file had no title: a "תזה של …" placeholder that blocks the
    // closing final approval until renamed (services/placeholderTitle.ts).
    ...(ip.titleDefaulted ? { titleIsPlaceholder: true } : {}),
    // The file had no start date and the academic calendar wasn't set —
    // the supervisors enter it (updateSupervisorProject clears this).
    ...(startDateMissing ? { startDateMissing: true } : {}),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await db.collection('approvedStudents').doc(entry.id).update({ preCreatedProjectId: projectRef.id });
  entry.preCreatedProjectId = projectRef.id;
  await syncSecondarySupervisorRole(ip.secondarySupervisorId);
  await logAuditEvent({
    userId: supervisorId,
    userRole: 'supervisor',
    action: 'imported_project_created',
    entityType: 'project',
    entityId: projectRef.id,
    newValue: { rosterEntryId: entry.id, studentName: entry.fullName, titleIsPlaceholder: !!ip.titleDefaulted, startDateMissing },
    explanation: 'Project/thesis of an in-progress student on the uploaded roster created before the student signed up.',
  });
  return { projectId: projectRef.id, startDateMissing, created: true };
}

/** After a roster upload: create (or bring up to date) the project of every
 *  in-progress row whose primary supervisor has an account. A row that no
 *  longer says in-progress loses a project still awaiting its student. */
export async function syncPreCreatedProjects(
  entryIds: string[],
): Promise<{ created: number; failed: number; studentsPlaced: number; placeholderStudents: number; placeholderStaff: number }> {
  let created = 0;
  let failed = 0;
  let studentsPlaced = 0;
  let placeholderStudents = 0;
  let placeholderStaff = 0;
  const perSupervisor = new Map<string, number>();

  // A supervisor email with no account gets a (not yet used) account now,
  // so the projects it supervises exist in full right away
  // (services/placeholderUsers.ts). linkPendingSupervisorAssignments then
  // links it wherever the email was waiting, as for any new account.
  const pendingEmails = new Map<string, string>(); // email → facultyId
  for (const id of entryIds) {
    const data = (await db.collection('approvedStudents').doc(id).get()).data();
    const ip = data?.inProgress;
    if (!ip || data?.placedProjectId) continue;
    if (!ip.supervisorId && ip.supervisorEmail) pendingEmails.set(String(ip.supervisorEmail).trim().toLowerCase(), data!.facultyId);
    if (!ip.secondarySupervisorId && ip.secondarySupervisorEmail) pendingEmails.set(String(ip.secondarySupervisorEmail).trim().toLowerCase(), data!.facultyId);
  }
  for (const [email, facultyId] of pendingEmails) {
    try {
      const uid = await createPlaceholderStaff(email, facultyId);
      if (uid) {
        placeholderStaff++;
        await linkPendingSupervisorAssignments(uid);
      }
    } catch (error) {
      console.error(`syncPreCreatedProjects: placeholder staff ${email} failed:`, error);
    }
  }

  for (const id of entryIds) {
    try {
      const snap = await db.collection('approvedStudents').doc(id).get();
      if (!snap.exists) continue;
      const entry = { id, ...(snap.data() as Omit<RosterEntry, 'id'>) } as RosterEntry;
      if (entry.placedProjectId) continue; // already in their project

      // Already registered (signed up before this upload said they're
      // mid-project, or before their supervisor's account existed): put them
      // in their project now, same as signup would have. placeImportedStudent
      // (deferred) never gives a student who already has a project a second one.
      if (entry.used && entry.usedByUid) {
        if (!entry.inProgress) continue;
        await resolvePendingSupervisors(entry);
        // Still no supervisor account and already told to wait: don't repeat it.
        if (!entry.inProgress.supervisorId && entry.placementWaitingForSupervisor) continue;
        const projectId = await placeImportedStudent(entry.usedByUid, entry, { deferred: true });
        if (projectId) studentsPlaced++;
        continue;
      }
      if (entry.used) continue;
      const existing = entry.preCreatedProjectId
        ? await db.collection('projects').doc(entry.preCreatedProjectId).get()
        : null;
      const awaiting = !!existing?.exists && existing.data()?.awaitingRosterStudent === true
        && !(existing.data()?.enrolledStudentIds ?? []).length;

      // Not signed up yet: their user record exists from now on
      // (services/placeholderUsers.ts) — taken over when they sign up.
      const hadPlaceholder = !!entry.placeholderUid;
      const placeholderUid = await ensurePlaceholderStudent(entry);
      if (placeholderUid && !hadPlaceholder) placeholderStudents++;

      if (!entry.inProgress) {
        if (awaiting) await existing!.ref.delete();
        if (entry.preCreatedProjectId) await snap.ref.update({ preCreatedProjectId: admin.firestore.FieldValue.delete() });
        continue;
      }
      await resolvePendingSupervisors(entry);
      const supervisorId = entry.inProgress.supervisorId;
      if (!supervisorId) {
        // Re-uploaded with a supervisor who has no account (yet): the old
        // project would show on the wrong dashboard — it is recreated when
        // that supervisor's account is created.
        if (awaiting) {
          await existing!.ref.delete();
          await snap.ref.update({ preCreatedProjectId: admin.firestore.FieldValue.delete() });
        }
        continue;
      }
      if (awaiting) {
        // Re-upload of a row whose project still has no student: follow the file.
        const ip = entry.inProgress;
        const { fields, pendingSecondaryEmail, startDateMissing } = await importedProjectFields(entry, supervisorId);
        await existing!.ref.update({
          ...fields,
          rosterStudentName: entry.fullName,
          secondarySupervisorId: ip.secondarySupervisorId ?? admin.firestore.FieldValue.delete(),
          pendingSecondarySupervisorEmail: pendingSecondaryEmail ?? admin.firestore.FieldValue.delete(),
          titleIsPlaceholder: ip.titleDefaulted ? true : admin.firestore.FieldValue.delete(),
          startDateMissing: startDateMissing ? true : admin.firestore.FieldValue.delete(),
          ...(ip.startDate ? {} : { projectStartDate: admin.firestore.FieldValue.delete(), academicYear: admin.firestore.FieldValue.delete() }),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        // The secondary supervisor may have changed with the file.
        const before = existing!.data()?.secondarySupervisorId;
        if (before !== ip.secondarySupervisorId) {
          await syncSecondarySupervisorRole(before);
          await syncSecondarySupervisorRole(ip.secondarySupervisorId);
        }
      }
      const result = await ensureImportedProject(entry, supervisorId);
      if (result.created) {
        created++;
        perSupervisor.set(supervisorId, (perSupervisor.get(supervisorId) ?? 0) + 1);
        const secondary = entry.inProgress.secondarySupervisorId;
        if (secondary) perSupervisor.set(secondary, (perSupervisor.get(secondary) ?? 0) + 1);
      }
      // The student's record goes into the project now, milestones and all.
      if (placeholderUid) {
        const projectId = await placeImportedStudent(placeholderUid, entry, { placeholder: true });
        if (projectId) studentsPlaced++;
      }
    } catch (error) {
      failed++;
      console.error(`syncPreCreatedProjects: roster entry ${id} failed:`, error);
    }
  }
  for (const [recipientId, count] of perSupervisor) {
    await notifyProjectsAdded(recipientId, count);
  }
  return { created, failed, studentsPlaced, placeholderStudents, placeholderStaff };
}

/** One heads-up per supervisor for the projects the roster put on their dashboard. */
export async function notifyProjectsAdded(recipientId: string, count: number): Promise<void> {
  await notifyUser({
    recipientId,
    type: 'general',
    titleHe: 'פרויקטים/תזות נוספו ללוח שלך',
    titleEn: 'Projects/theses added to your dashboard',
    bodyHe: `${count} פרויקטים/תזות של סטודנטים מרשימת הסטודנטים שהועלתה נוספו ללוח הבקרה שלך.`,
    bodyEn: `${count} project(s)/thesis(es) of students on the uploaded roster were added to your dashboard.`,
    targetScreen: 'supervisor_projects',
  }).catch((err) => console.error(`notifyProjectsAdded ${recipientId} failed:`, err));
}

export async function placeImportedStudent(
  uid: string,
  entry: RosterEntry,
  /** placeholder: `uid` is the record made for a student who hasn't signed
   *  up yet (services/placeholderUsers.ts) — wording says so. */
  opts: { deferred?: boolean; placeholder?: boolean } = {},
): Promise<string | null> {
  const ip = entry.inProgress;
  if (!ip) return null;

  try {
    await resolvePendingSupervisors(entry);
    if (!ip.supervisorId) {
      await waitForSupervisor(uid, entry);
      return null;
    }
    const supervisorId: string = ip.supervisorId;

    // Placed later than signup (the supervisor's account came afterwards):
    // in the meantime staff may have placed the student by hand, or they
    // joined some other project — never give them a second one.
    if (opts.deferred) {
      const student = (await db.collection('users').doc(uid).get()).data();
      const existing = await db.collection('projects').where('enrolledStudentIds', 'array-contains', uid).limit(1).get();
      if (!student || student.isActive === false || student.hasActiveProject || !existing.empty) {
        await db.collection('approvedStudents').doc(entry.id).update({ placementWaitingForSupervisor: false });
        await logAuditEvent({
          userId: uid,
          userRole: 'student',
          action: 'imported_student_placement_skipped',
          entityType: 'user',
          entityId: uid,
          newValue: { rosterEntryId: entry.id, reason: !student ? 'no_user' : student.isActive === false ? 'inactive' : 'already_has_project' },
          explanation: 'Supervisor account now exists, but the student already has a project (or no active account) — not placed again.',
        });
        return null;
      }
    }

    const degreeType = entry.degreeType;
    const projectType = degreeType === 'bachelors' ? 'project' : ip.projectType;
    const facultyId = entry.facultyId;

    // The project created at upload / supervisor sign-up (or a new one).
    const { projectId } = await ensureImportedProject(entry, supervisorId);
    const projectRef = db.collection('projects').doc(projectId);
    const projectData = (await projectRef.get()).data() ?? {};
    // The supervisor may have entered the start date on the card meanwhile.
    const projectStart: Date | null = projectData.projectStartDate?.toDate?.() ?? (ip.startDate ? new Date(ip.startDate) : null);
    // No start date at all (see RosterInProgress.startDate): enroll from the
    // signup date — it only dates the milestones already done — and flag it.
    const startDateMissing = !projectStart;
    const startDate = projectStart ?? new Date();
    const pendingSecondaryEmail: string | null = projectData.pendingSecondarySupervisorEmail ?? null;

    // Staff may have reassigned the project's supervisor before signup.
    const projectSupervisorId: string = projectData.supervisorId ?? supervisorId;
    await enrollStudentInProject(
      projectRef.id, uid, projectSupervisorId, facultyId,
      { degreeType, projectType },
      { startDate, completedMilestones: ip.completedMilestones, pausedUntilSignup: !!opts.placeholder },
    );
    await projectRef.update({
      awaitingRosterStudent: admin.firestore.FieldValue.delete(),
      rosterStudentName: admin.firestore.FieldValue.delete(),
    });

    // Their track is a fact, not a choice still to be made — lock it so a
    // masters student isn't sent to the choose-track screen.
    if (degreeType === 'masters') {
      await db.collection('users').doc(uid).update({
        track: projectType,
        trackLocked: true,
        trackLockedReason: 'imported_in_progress',
        trackLockedAt: admin.firestore.Timestamp.now(),
      });
    }

    await db.collection('approvedStudents').doc(entry.id).update({
      placedProjectId: projectRef.id,
      placedAt: new Date().toISOString(),
      placementWaitingForSupervisor: false,
    });

    // A thesis exam milestone that is now the current one opens as if its
    // predecessor had just been approved.
    await maybeOpenThesisExamForProject(projectRef.id).catch((err) =>
      console.error(`placeImportedStudent: thesis exam open check failed for ${projectRef.id}:`, err));

    // Only finished milestones that take a grade need anything from staff —
    // approve-only ones (importedApprovalOnly) are simply done.
    const gradesToEnter = ip.completedMilestones > 0
      ? (await db.collection('milestones').where('projectId', '==', projectRef.id).where('importedAsDone', '==', true).get())
          .docs.filter((d) => !d.data().importedApprovalOnly).length
      : 0;
    const supervisorIds = [projectSupervisorId, projectData.secondarySupervisorId ?? ip.secondarySupervisorId].filter((x): x is string => !!x);

    // Details the file left out, for the supervisors to fill in.
    const titleStillPlaceholder = projectData.titleIsPlaceholder === true;
    if (titleStillPlaceholder || startDateMissing) {
      const linesHe: string[] = [];
      const linesEn: string[] = [];
      if (titleStillPlaceholder) {
        linesHe.push(`לפרויקט ניתן שם זמני ("${ip.titleHe}") — יש לעדכן את השם בכרטיס הפרויקט. אין מועד אחרון, אך האישור הסופי לא יתאפשר עד לעדכון.`);
        linesEn.push(`The project was given a temporary name ("${ip.titleEn}") — rename it on the project card. No deadline, but the final approval is blocked until it's renamed.`);
      }
      if (startDateMissing) {
        linesHe.push('חסר תאריך התחלה לפרויקט — יש להזין אותו בעריכת הפרויקט.');
        linesEn.push("The project's start date is missing — please enter it in the project's edit form.");
      }
      for (const recipientId of supervisorIds) {
        await notifyUser({
          recipientId,
          type: 'general',
          titleHe: `${entry.fullName} — יש להשלים פרטי פרויקט`,
          titleEn: `${entry.fullName} — project details to complete`,
          bodyHe: linesHe.join(' '),
          bodyEn: linesEn.join(' '),
          relatedProjectId: projectRef.id,
          targetScreen: 'supervisor_projects',
        }).catch((err) => console.error(`placeImportedStudent: details notify ${recipientId} failed:`, err));
      }
    }

    if (gradesToEnter > 0) {
      const studentName = entry.fullName;
      for (const recipientId of supervisorIds) {
        await notifyUser({
          recipientId,
          type: 'general',
          titleHe: 'סטודנט/ית הצטרף/ה באמצע הפרויקט — יש להזין ציונים',
          titleEn: 'Student joined mid-project — grades to enter',
          bodyHe: `${studentName} ${opts.placeholder ? 'הוסף/ה מרשימת הסטודנטים (טרם נרשם/ה למערכת)' : 'נרשם/ה למערכת'} והוצב/ה בפרויקט "${ip.titleHe}" בנקודה שבה הוא/היא נמצא/ת. ${gradesToEnter} אבני דרך שכבר הושלמו ממתינות לציון — יש להזין אותו בכרטיס הפרויקט.`,
          bodyEn: `${studentName} ${opts.placeholder ? 'was added from the student roster (not signed up yet)' : 'signed up'} and was placed in "${ip.titleEn}" where they actually are. ${gradesToEnter} milestone(s) already finished still need a grade — please enter it on the project card.`,
          relatedProjectId: projectRef.id,
          targetScreen: 'supervisor_projects',
        }).catch((err) => console.error(`placeImportedStudent: notify ${recipientId} failed:`, err));
      }
    }

    await logAuditEvent({
      userId: uid,
      userRole: 'student',
      action: 'imported_student_placed',
      entityType: 'project',
      entityId: projectRef.id,
      newValue: {
        rosterEntryId: entry.id, supervisorId, secondarySupervisorId: ip.secondarySupervisorId,
        pendingSecondarySupervisorEmail: pendingSecondaryEmail, deferred: !!opts.deferred, placeholder: !!opts.placeholder,
        startDate: ip.startDate, startDateSource: ip.startDateSource ?? 'file', startDateMissing,
        titleIsPlaceholder: !!ip.titleDefaulted,
        completedMilestones: ip.completedMilestones, degreeType, projectType,
      },
      explanation: 'Student imported part-way through their project: enrolled in its project and milestones fast-forwarded at first signup.',
    });
    return projectRef.id;
  } catch (error: any) {
    console.error(`placeImportedStudent failed for ${uid}:`, error);
    await logAuditEvent({
      userId: uid,
      userRole: 'student',
      action: 'imported_student_placement_failed',
      entityType: 'user',
      entityId: uid,
      newValue: { rosterEntryId: entry.id, error: error?.message ?? String(error) },
      explanation: 'Could not place an imported in-progress student into their project at signup — place them manually.',
    });
    return null;
  }
}
