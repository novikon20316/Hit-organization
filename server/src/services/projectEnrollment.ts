// src/services/projectEnrollment.ts
//
// Canonical "add a student to a project" write. There are three surfaces
// that enroll a student (supervisor approving an application, admin manual
// assignment, faculty-admin manual assignment) — they must all leave the
// project/student/milestone documents in the same shape, or dashboards that
// read enrolledStudentIds/hasActiveProject/milestones drift out of sync
// depending on which flow was used.

import { assertMaySuperviseThesis } from './thesisSupervision.js';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import {
  deriveProcessType, getActiveMilestonesFor, getMilestonesForTemplateId, resolveMilestoneRouting, resolveMilestoneDue,
  type WorkflowMilestoneSpec, type MilestoneRoutingSpec, type WorkflowTemplateRef,
} from './workflowTemplates.js';
import { notifyUser } from './notify.js';
import { logProjectRecordEntry } from './projectRecords.js';
import { relativeDurationDays, addDaysAtDueTime } from './relativeDueDates.js';
import { closeOpenIdeasForStudent } from './studentIdeas.js';
import { onImportedSeminarWaiting, seminarHandoffFields } from './seminarScheduling.js';

// Students may now have several open applications at once — this closes out
// every OTHER one the instant any of the three enrollment surfaces below
// actually seats them in a project, so a second supervisor can't approve the
// same student into a different project later. Runs after the transaction,
// not inside it: the set of other applications is unbounded and unknown
// ahead of time, so it can't be part of the fixed read/write set a Firestore
// transaction needs — same "invariant transactional, side-effects
// best-effort" split as the notifications already fired around this call.
async function closeOtherPendingApplications(
  studentId: string,
  enrolledProjectId: string,
  enrolledProjectTitle: { he: string; en: string },
  studentName: string,
): Promise<void> {
  try {
    // Includes 'awaiting_student_confirmation' — the student may be sitting
    // on more than one approval waiting for their decision (see
    // applicationController.ts's confirmApplicationStart) when they confirm
    // this one; those other approvals need closing out too, not just
    // still-undecided 'applied'/'meeting_requested' applications.
    const otherPendingSnap = await db.collection('applications')
      .where('studentId', '==', studentId)
      .where('status', 'in', ['applied', 'meeting_requested', 'awaiting_student_confirmation'])
      .get();

    // The application for the project just enrolled into is itself still in
    // one of the statuses above at this point (its caller updates it to
    // 'approved' right after this call returns) — excluded here so it isn't
    // wrongly "auto-closed as accepted elsewhere" a moment before being set
    // to its real final status.
    const otherDocs = otherPendingSnap.docs.filter((doc) => doc.data().projectId !== enrolledProjectId);
    if (otherDocs.length === 0) return;

    const batch = db.batch();
    for (const doc of otherDocs) {
      batch.update(doc.ref, {
        status:           'rejected',
        reviewedAt:       new Date().toISOString(),
        // Distinct from supervisorNote (a supervisor's own words) — lets the
        // UI and handleApplicationDecision's race guard tell "the supervisor
        // rejected you" apart from "the system closed this automatically".
        autoClosedReason: 'accepted_elsewhere',
      });
    }
    await batch.commit();

    await Promise.all(otherDocs.map((doc) => {
      const data = doc.data();
      if (!data.supervisorId) return Promise.resolve();
      const closedProjectTitleHe = data.projectTitleHe ?? '';
      const closedProjectTitleEn = data.projectTitleEn ?? '';
      return notifyUser({
        recipientId: data.supervisorId,
        type:        'general',
        titleHe:     '🔒 מועמדות נסגרה אוטומטית',
        titleEn:     '🔒 Application auto-closed',
        bodyHe:      `${studentName} התקבל/ה לפרויקט אחר ("${enrolledProjectTitle.he}"), ומועמדותו/ה לפרויקט "${closedProjectTitleHe}" נסגרה אוטומטית.`,
        bodyEn:      `${studentName} was accepted into another project ("${enrolledProjectTitle.en}"), and their application to "${closedProjectTitleEn}" has been automatically closed.`,
        relatedProjectId: data.projectId ?? null,
        emailData: {
          message: `${studentName} was accepted into another project ("${enrolledProjectTitle.en}"), and their application to "${closedProjectTitleEn}" has been automatically closed.`,
        },
        taskKind: 'applications',
        // recipientId is the project's supervisor specifically — see
        // notify.ts's NotifyParams doc comment for why a multi-role
        // recipient needs this hint rather than their primary `role` field.
        taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
      }).catch((notifyError) => {
        console.error(`auto-close notification failed for supervisor ${data.supervisorId}:`, notifyError);
      });
    }));
  } catch (error) {
    console.error(`closeOtherPendingApplications failed for student ${studentId}:`, error);
  }
}

export interface EnrollmentTrack {
  degreeType: 'bachelors' | 'masters';
  projectType: 'project' | 'thesis';
}

/** Only for a student imported part-way through their project (see
 *  services/importedStudentPlacement.ts): the real start date drives
 *  projectStartDate and every milestone's due date, and the first
 *  `completedMilestones` milestones (template order) are created already
 *  done — closed with no grade yet (`importedAsDone`), for staff to enter
 *  the grade afterwards. Every other caller omits this. */
export interface ImportedProgress {
  startDate: Date;
  completedMilestones: number;
  /** Not signed up yet (placeholder record): milestone time doesn't run
   *  until they do — see relativeDueDates.ts's redatePausedMilestones. */
  pausedUntilSignup?: boolean;
}

/** Whether a milestone ends in a number at all, or is approve/reject only —
 *  the same signals the grading flows themselves key on: a 'grade' step in
 *  its approval chain, a final-grade evaluation form, an examiner opinion
 *  form (the coordinator enters the grade), a thesis exam (the exam form
 *  produces it), or a share of the final grade. */
export function milestoneTakesGrade(spec: WorkflowMilestoneSpec, routing: Array<{ action?: string }>): boolean {
  return routing.some((stage) => stage.action === 'grade')
    || !!spec.finalGradeComponents
    || !!spec.examinerOpinionForm
    || !!spec.thesisExamFlow
    || (spec.percentOfFinalGrade ?? 0) > 0;
}

export async function enrollStudentInProject(
  projectId: string,
  studentId: string,
  supervisorId: string,
  facultyId: string,
  track?: EnrollmentTrack,
  imported?: ImportedProgress,
): Promise<void> {
  const studentRef = db.collection('users').doc(studentId);
  const projectRef = db.collection('projects').doc(projectId);

  // Read outside the transaction below: degreeType/projectType/major/
  // workflowTemplateRefs are set once at project creation and never change
  // concurrently with enrollment, and the template itself isn't part of the
  // invariant that transaction protects (hasActiveProject), so it doesn't
  // need transactional consistency.
  const [projectSnapForTemplate, studentSnapForMajor] = await Promise.all([projectRef.get(), studentRef.get()]);
  const projectDataForTemplate = projectSnapForTemplate.data() ?? {};
  // The enrolling student's own track — explicitly chosen at apply time when
  // the project offers more than one — falling back to the project's own
  // primary (scalar) degreeType/projectType for manual-assignment callers
  // that didn't specify one, and for legacy projects with a single track.
  const resolvedDegreeType = track?.degreeType ?? projectDataForTemplate.degreeType;
  const resolvedProjectType = track?.projectType ?? projectDataForTemplate.projectType;
  // An imported thesis is already under way; its supervisor was checked when
  // the roster named them (studentRoster.ts, pendingSupervisorLink.ts).
  if (resolvedProjectType === 'thesis' && !imported) {
    await assertMaySuperviseThesis([supervisorId, projectDataForTemplate.secondarySupervisorId], [facultyId, projectDataForTemplate.facultyId]);
  }

  // Milestones come directly from the project's own explicit
  // workflowTemplateRefs (resolved once, at creation time — see
  // createAdminProject/createSupervisorProject) whenever the matching entry
  // for this student's track exists. Legacy projects created before this
  // field existed have no workflowTemplateRefs at all — for those, fall back
  // to the original implicit facultyId+processType+major lookup exactly as
  // before, so every already-in-flight project keeps working unchanged.
  const workflowTemplateRefs: WorkflowTemplateRef[] = projectDataForTemplate.workflowTemplateRefs ?? [];
  const matchingRef = workflowTemplateRefs.find(
    (r) => r.degreeType === resolvedDegreeType && r.projectType === resolvedProjectType
  );

  let milestoneTemplates: WorkflowMilestoneSpec[] | undefined;
  let templateDefaultRouting: MilestoneRoutingSpec | undefined;
  if (matchingRef) {
    const resolved = await getMilestonesForTemplateId(matchingRef.templateId);
    if (resolved) {
      milestoneTemplates = resolved.milestones;
      templateDefaultRouting = resolved.defaultRouting;
    }
  }
  if (!milestoneTemplates) {
    const processType = deriveProcessType(resolvedDegreeType, resolvedProjectType);
    // A project's major is optional (unset means "open to any major") — fall
    // back to the enrolling student's own major, same precedent as
    // reports.ts's gatherEngagements.
    const major = projectDataForTemplate.major ?? studentSnapForMajor.data()?.major ?? null;
    const resolved = await getActiveMilestonesFor(facultyId, processType, major);
    milestoneTemplates = resolved.milestones;
    templateDefaultRouting = resolved.defaultRouting;
  }

  // Wrapped in a transaction: the three callers (supervisor approving an
  // application, admin manual assignment, faculty-admin manual assignment)
  // each pre-check hasActiveProject with a plain read before calling this —
  // two concurrent approvals for the same student could both pass that
  // stale check and both reach here. The re-check + all writes below happen
  // atomically, so only the first to commit wins; the loser gets a thrown
  // error instead of silently double-enrolling the student.
  // An imported student whose current milestone is a seminar (see below).
  let importedSeminarId: string | null = null;
  await db.runTransaction(async (transaction) => {
    importedSeminarId = null;
    const studentSnap = await transaction.get(studentRef);
    const studentDataBefore = studentSnap.data();
    // Fresh read (not the pre-transaction projectSnapForTemplate above) so a
    // concurrent first-enrollment race is resolved by the transaction's own
    // retry-on-conflict, not by a stale pre-check — "תאריך תחילת פרויקט" must
    // be the FIRST student's enrollment moment, never overwritten by a
    // teammate joining later.
    const projectSnapInTx = await transaction.get(projectRef);
    const hasProjectStartDate = projectSnapInTx.data()?.projectStartDate != null;

    if (studentDataBefore?.hasActiveProject) {
      throw new Error('Student already has an active project.');
    }

    // Re-checked against the SAME fresh in-transaction read as
    // projectStartDate above, not the pre-transaction projectSnapForTemplate
    // — otherwise two teammates' applications being confirmed within
    // milliseconds of each other could both pass a stale capacity check (the
    // one applicationController.ts's applyApplication does at apply time,
    // long before this moment) and both enroll, leaving a team project with
    // more students than maxStudents allows. Same fallback precedent as
    // applicationController.ts's own capacity check.
    const projectDataInTx = projectSnapInTx.data() ?? {};
    const capacity = projectDataInTx.maxStudents ?? projectDataInTx.NumberOfStudents ?? 1;
    const enrolledSoFar: string[] = projectDataInTx.enrolledStudentIds ?? [];
    if (!enrolledSoFar.includes(studentId) && enrolledSoFar.length >= capacity) {
      throw new Error('This project has already reached its student capacity.');
    }

    // Read BEFORE any transaction.update() below — the Firestore SDK requires
    // every transaction.get() to happen before the first write, or it throws
    // "Firestore transactions require all reads to be executed before all
    // writes" (this used to run after the two updates below, which made every
    // single call to this function fail unconditionally).
    const existingMilestonesSnap = await transaction.get(
      db.collection('milestones').where('projectId', '==', projectId)
    );

    // 'in_progress', not 'active' — an enrolled project must drop out of the
    // open-for-applications browse query/rule (both key on status=='active').
    transaction.update(projectRef, {
      status:             'in_progress',
      enrolledStudentIds: admin.firestore.FieldValue.arrayUnion(studentId),
      studentId:          admin.firestore.FieldValue.delete(),
      studentIds:         admin.firestore.FieldValue.delete(),
      updatedAt:          admin.firestore.FieldValue.serverTimestamp(),
      // "תאריך תחילת פרויקט" (Project_examiner.docx) — the approval moment
      // that actually seats a student, i.e. right here, not project creation.
      // Set once, by whichever student is first to enroll; never touched again.
      ...(hasProjectStartDate ? {} : {
        projectStartDate: imported
          ? admin.firestore.Timestamp.fromDate(imported.startDate)
          : admin.firestore.FieldValue.serverTimestamp(),
      }),
    });

    transaction.update(studentRef, {
      hasActiveProject: true,
      // Kept alongside the new array below — every other consumer of this
      // student doc (available-students filters, "my students" rosters,
      // etc.) still reads this scalar as "the" active project/supervisor and
      // is unaffected by the temp bypass; only the student's own dashboard
      // additionally reads activeProjectIds to render both at once.
      activeProjectId:  projectId,
      activeProjectIds: admin.firestore.FieldValue.arrayUnion(projectId),
      supervisorId,
    });

    // CRITICAL FIX: milestone docs never carried secondarySupervisorId even
    // though firestore.rules' own milestones read rule already checks it
    // (resource.data.get('secondarySupervisorId','') == request.auth.uid) —
    // a co-supervisor's role isn't in that rule's broader role-list branch
    // by design (ownership-scoped, not a blanket grant), so without this
    // field a secondary_supervisor could never read their own co-supervised
    // project's milestones at all, direct-Firestore or otherwise. Sourced
    // from the project doc already fetched above, snapshotted the same way
    // supervisorId already is.
    const secondarySupervisorId: string | undefined = projectDataForTemplate.secondarySupervisorId;

    // Team projects (maxStudents/NumberOfStudents > 1 — see
    // config/studentTrack.ts-adjacent web/components/TeamSizeField.tsx) share
    // ONE milestone doc per type across the whole team instead of each
    // teammate getting their own separate set — `studentIds` on a milestone
    // doc has always been an array for exactly this reason (see
    // milestoneController.ts's submitMilestone ownership check). A student
    // enrolling into a project that already has milestone docs (i.e. a
    // teammate got there first) just joins those docs' `studentIds` instead
    // of creating a duplicate set; only the very first team member to enroll
    // takes the "create from the template" path below (existingMilestonesSnap
    // read earlier, above, before this transaction's first write).

    if (!existingMilestonesSnap.empty) {
      for (const doc of existingMilestonesSnap.docs) {
        transaction.update(doc.ref, { studentIds: admin.firestore.FieldValue.arrayUnion(studentId) });
      }
      return;
    }

    const baseDate = imported?.startDate ?? new Date();
    // Template order decides which milestones an imported student already
    // finished (the first `completedMilestones` of them).
    const orderedSpecs = [...milestoneTemplates].sort((a, b) => a.order - b.order);
    const doneTypes = new Set(
      imported && imported.completedMilestones > 0
        ? orderedSpecs.slice(0, imported.completedMilestones).map((t) => t.type)
        : []
    );
    // Imported students get sequential due dates (see relativeDueDates.ts):
    // the milestone they're on is due now + its own duration; each later one
    // waits for the previous to finish (provisional date chained meanwhile).
    // Finished milestones keep their historical start-based dates. A
    // fixed-date milestone keeps its fixed date either way, and a
    // semester-end one stays on a semester's end (the next one, when the one
    // counted from their start has already passed).
    const importedDates = new Map<string, { due: Date; relativeDueDays: number; waits: boolean }>();
    if (imported) {
      let prev: Date | null = null;
      orderedSpecs.forEach((t, i) => {
        if (i < imported.completedMilestones || (t.dateMode === 'fixed' && t.fixedDate) || (t.dateMode === 'semester_end' && t.semesterEnd)) return;
        const days = relativeDurationDays(orderedSpecs, i);
        const isCurrent = i === imported.completedMilestones;
        const due = addDaysAtDueTime(isCurrent || !prev ? new Date() : prev, days);
        importedDates.set(t.type, { due, relativeDueDays: days, waits: !isCurrent });
        prev = due;
      });
    }
    for (const t of milestoneTemplates) {
      const importedDate = importedDates.get(t.type);
      const resolvedDue = importedDate ? null
        : resolveMilestoneDue(t, baseDate, milestoneTemplates, imported && !doneTypes.has(t.type) ? new Date() : undefined);
      const dueDate = importedDate?.due ?? resolvedDue!.due;
      const milestoneRef = db.collection('milestones').doc();
      const routing = resolveMilestoneRouting(t, templateDefaultRouting);
      const importedDone = doneTypes.has(t.type);
      // Imported part-way and the seminar talk is where they are now: the
      // supervisor's part happened before the system, so it goes straight to
      // the administrative coordinator's calendar (seminarScheduling.ts) —
      // as 'pending' it would never be listed there.
      const importedSeminarWaiting = !!imported && imported.completedMilestones > 0
        && !!t.seminarScheduling && orderedSpecs[imported.completedMilestones]?.type === t.type;
      if (importedSeminarWaiting) importedSeminarId = milestoneRef.id;
      transaction.set(milestoneRef, {
        projectId, studentIds: [studentId], supervisorId, facultyId,
        ...(secondarySupervisorId ? { secondarySupervisorId } : {}),
        type: t.type, nameHe: t.nameHe, nameEn: t.nameEn, order: t.order,
        status:          'pending',
        dueDate:         admin.firestore.Timestamp.fromDate(dueDate),
        ...(resolvedDue?.semester ? { dueDateSemester: resolvedDue.semester } : {}),
        createdAt:       admin.firestore.FieldValue.serverTimestamp(),
        finalGrade:      null, fileUrls: [],
        supervisorScore: null,
        // Snapshot the template's per-milestone grading rubric (if any) —
        // independent of the examiner/routing branch below, a defense
        // milestone can have its own configured rubric same as any other.
        // Omitted means the grading endpoints fall back to the hardcoded
        // default rubric (see workflowTemplates.ts's GradingComponentSpec).
        ...(t.gradingComponents?.length ? { gradingComponents: t.gradingComponents } : {}),
        // Staff-record config (research_proposal/progress_report only) — same
        // snapshot-at-enrollment reasoning as gradingComponents above, so the
        // staff-record submission endpoint doesn't need a separate template
        // lookup. Omitted means no staff-side record for this milestone.
        ...(t.staffRecordMode === 'upload_or_form' ? { staffRecordMode: t.staffRecordMode, staffFormFields: t.staffFormFields ?? [] } : {}),
        // Student-facing form config (research_proposal only, today) — same
        // snapshot-at-enrollment reasoning as staffFormFields above. Omitted
        // means the student submits the generic file+note form instead (see
        // submitMilestone's isStructuredFormMilestone branch).
        ...(t.studentFormFields?.length ? { studentFormFields: t.studentFormFields } : {}),
        // Thesis examiner opinion form (see workflowTemplates.ts's
        // examinerOpinionForm) — snapshotted like the other form configs.
        // The opinions themselves live in the server-only examinerOpinions
        // collection, never on this (student-readable) doc.
        ...(t.examinerOpinionForm ? { examinerOpinionForm: t.examinerOpinionForm, examinerOpinionRound: 1 } : {}),
        // What the student must attach to submit this milestone (file/
        // comment/both/none) — see workflowTemplates.ts's
        // submissionRequirementMet. Omitted means no requirement recorded,
        // which submitMilestone/submitStudentMilestone treat as unrestricted.
        ...(t.submissionRequirement ? { submissionRequirement: t.submissionRequirement } : {}),
        // Which file types the student may attach — see workflowTemplates.ts's
        // fileMatchesAllowedTypes. Omitted (like submissionRequirement above)
        // means unrestricted, same reasoning.
        ...(t.allowedFileTypes?.length ? { allowedFileTypes: t.allowedFileTypes } : {}),
        // The blank form the student must fill and submit (see
        // studentFormCheck.ts) — snapshotted like allowedFileTypes.
        ...(t.studentFormTemplate ? { studentFormTemplate: t.studentFormTemplate } : {}),
        // Three-rubric final-grade config (defense milestones only) —
        // independent of the examiner/routing branch below, same reasoning
        // as gradingComponents. Omitted keeps today's single-rubric behavior.
        // The score-holder fields alongside it (explicitly null/{}, matching
        // finalGrade/supervisorScore's own null-initialization above) only
        // ever get populated by the new evaluation endpoints — see
        // projectController.ts's submitSupervisorEvaluation/submitExaminerEvaluation.
        ...(t.finalGradeComponents
          ? {
              finalGradeComponents: t.finalGradeComponents,
              supervisorEvaluation: null,
              examinerEvaluations: {},
              autoCalculatedFinalGrade: null,
              gradeOverride: null,
            }
          : {}),
        // Examiner/defense-panel fields only make sense on a milestone the
        // template marked as requiring examiners — writing them onto e.g.
        // research_proposal/progress_report otherwise just leaves permanent
        // dead clutter on those docs.
        ...(t.requiresExaminers
          ? {
              examinerIds: [], examinerScores: {}, examinerCount: t.examinerCount ?? 2,
              // No supervisor stage at all for this milestone — see
              // workflowTemplates.ts's examinerOnlyGrading and
              // milestoneRouting.ts's isIdentityKeyedExaminerOnly. Omitted
              // (the default) keeps every existing milestone's supervisor(+examiner)
              // grading behavior unchanged.
              ...(t.examinerOnlyGrading ? { examinerOnlyGrading: true } : {}),
              // Non-scored examiner Q&A config (e.g. the Industrial Engineering
              // & Management "Presentation 1" yes/no form) — same snapshot-at-
              // enrollment reasoning as gradingComponents/staffFormFields above.
              // examinerFormAnswers only initialized when the template actually
              // configures examinerFormFields, same as examinerEvaluations above
              // only appearing for finalGradeComponents milestones.
              ...(t.examinerFormFields?.length ? { examinerFormFields: t.examinerFormFields, examinerFormAnswers: {} } : {}),
            }
          : {}),
        // Every milestone (examiner-requiring or not) also snapshots the
        // configurable approval/rejection chain — a stage flagged
        // onlyIfRequiresExaminers (ChainStage's own doc comment) is already
        // filtered out by resolveMilestoneRouting when this milestone
        // doesn't require examiners, so a non-examiner milestone's routing
        // is unaffected either way. For a requiresExaminers milestone whose
        // routing has no 'examiner' stage (defense's shape today), this is
        // a pre-check-only chain: isChainDriven stops treating it as
        // chain-driven once chainPrecheckComplete is set, handing off to
        // the untouched examiner scheduling/grading engine — see
        // milestoneRouting.ts's isChainDriven.
        routing,
        currentStageIndex: 0,
        stageScores: {},
        stageEnteredAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(t.seminarScheduling ? { seminarScheduling: true } : {}),
        ...(t.signedForm ? { signedForm: t.signedForm } : {}),
        // See thesisExam.ts — opened when the previous milestone is approved.
        ...(t.thesisExamFlow ? { thesisExamFlow: true } : {}),
        // See defenseScheduling.ts — examiners + supervisor pick 3 dates each,
        // the administrative coordinator decides.
        ...(t.coordinatorPicksDefenseDate && t.type === 'defense' ? { coordinatorPicksDefenseDate: true } : {}),
        // Sequential due date for an imported student (relativeDueDates.ts).
        ...(importedDate ? {
          relativeDueDays: importedDate.relativeDueDays,
          dueDateWaitsForPrevious: importedDate.waits,
          ...(imported?.pausedUntilSignup ? { dueDatePausedUntilSignup: true } : {}),
        } : {}),
        // Kept on a semester's end while they haven't signed up (same file).
        ...(resolvedDue?.semester && imported?.pausedUntilSignup && !importedDone ? { dueDatePausedUntilSignup: true } : {}),
        // Finished before the student was brought into the system: closed
        // as approved, past every chain stage. A milestone that takes a grade
        // still needs one — staff enter it via POST
        // /api/milestones/:id/imported-grade; an approve-only one (no grade
        // step anywhere, see milestoneTakesGrade) is simply done.
        ...(importedSeminarWaiting ? { ...seminarHandoffFields(routing), importedSeminarHandoff: true } : {}),
        ...(importedDone ? {
          status: 'coordinator_approved',
          currentStageIndex: routing.length,
          coordinatorApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
          importedAsDone: true,
          ...(milestoneTakesGrade(t, routing) ? {} : { importedApprovalOnly: true }),
        } : {}),
      });
    }
  });

  // Marks the point a project's permanent record begins — the list
  // endpoints backing that feature (GET /api/project-records/my-projects
  // etc.) filter on enrolledStudentIds.length > 0, so simply logging every
  // enrollment (including a second/third teammate joining an already
  // non-empty project) is sufficient; no separate "first student" detection
  // is needed here.
  if (importedSeminarId) {
    const seminarSnap = await db.collection('milestones').doc(importedSeminarId).get();
    if (seminarSnap.exists) {
      await onImportedSeminarWaiting(importedSeminarId, seminarSnap.data()!)
        .catch((err) => console.error(`enrollStudentInProject: seminar staff notify failed for ${importedSeminarId}:`, err));
    }
  }

  await logProjectRecordEntry({
    projectId,
    type: 'student_joined_project',
    actorId: studentId,
    actorRole: 'student',
    actorDisplayName: studentSnapForMajor.data()?.displayName ?? undefined,
    data: { supervisorId },
  });

  await closeOtherPendingApplications(
    studentId,
    projectId,
    { he: projectDataForTemplate.titleHe ?? '', en: projectDataForTemplate.titleEn ?? '' },
    studentSnapForMajor.data()?.displayName ?? studentSnapForMajor.data()?.displayNameHe ?? '',
  );
  // Same for any of the student's own submitted ideas still awaiting a decision.
  await closeOpenIdeasForStudent(studentId);
}
