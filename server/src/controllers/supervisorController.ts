import { assertMaySuperviseThesis, ThesisSupervisorError } from '../services/thesisSupervision.js';
import { Response } from 'express';
import admin from 'firebase-admin';
import { v2 as cloudinary } from 'cloudinary';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { isStaffMember } from '../services/twoFactorEnforcement.js';
import { getPrivateContact } from '../services/privateContact.js';
import { majorsForFaculty } from '../config/majors.js';
import { notifyUser } from '../services/notify.js';
import { resolveStaffForScope, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import { logAuditEvent } from '../services/auditLog.js';
import {
  resolveWorkflowTemplateRefs, DEGREE_TYPE_ORDER, PROJECT_TYPE_ORDER,
  getMilestonesForTemplateId, getActiveMilestonesFor, deriveProcessType,
  resolveFinalGradeSignoffRole, resolveMilestoneOrder, isDefenseDateConfirmed,
  type WorkflowMilestoneSpec, type FormFieldSpec,
} from '../services/workflowTemplates.js';
import { computeProjectFinalGrade, averageGrade } from '../services/gradeEngine.js';
import { signEvaluation } from '../services/evaluationSignature.js';
import { gradesAsSignedScores, signerFacultyFor } from './evaluationFormController.js';
import { normalizePrerequisites, normalizeMinAverageGrade, normalizeMinCreditPoints } from '../services/prerequisites.js';
import { resolveEffectiveTrack } from '../config/studentTrack.js';
import { assignProjectRecordNumber } from '../services/projectRecordNumber.js';
import {
  isCalendarConfigured, getCalendarAuthUrl, handleCalendarOAuthCallback,
  isCalendarConnected, disconnectCalendar, getFreeSlots, FreeSlotsUnavailableError,
} from '../services/googleCalendarService.js';
import { WEBSITE_URL } from '../config/links.js';
import { nextFormSignoffRole, notifyFormSignoffDue } from '../services/formSignoffs.js';
import { L } from '../utils/localize.js';
import { academicYearOf } from '../services/hebrewYear.js';
import { validateProjectSemester, projectCardFields } from '../services/projectCardInfo.js';
import { uploadPrivateMilestoneFile } from '../services/milestoneFiles.js';
import { THESIS_CLOSING_COLLECTION, isElectricalThesisProject } from '../services/thesisClosingForm.js';

const db = admin.firestore();

// ─── Push notification helper ─────────────────────────────────────────────────
async function sendPushNotification(token: string, title: string, body: string, data: any = {}) {
  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ to: token, title, body, data }),
    });
  } catch (err) {
    console.error('Push notification failed:', err);
  }
}

// ─── Firestore notification helper ───────────────────────────────────────────
async function createNotification({
  recipientId, type, titleHe, titleEn, bodyHe, bodyEn, relatedProjectId = null, relatedMilestoneId = null,
}: {
  recipientId: string; type: string;
  titleHe: string; titleEn: string;
  bodyHe: string;  bodyEn: string;
  relatedProjectId?:   string | null;
  relatedMilestoneId?: string | null;
}) {
  // Self-guarded like sendPushNotification above — a notification failure
  // must never mask a primary write (grade/update/delete/decision) that has
  // already committed by the time this is called.
  try {
    await db.collection('notifications').add({
      recipientId, type, titleHe, titleEn, bodyHe, bodyEn,
      relatedProjectId, relatedMilestoneId,
      isRead:    false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) {
    console.error('createNotification failed:', err);
  }
}

// ─── Get push token for a user ────────────────────────────────────────────────
async function getUserPushToken(uid: string): Promise<string | null> {
  return (await getPrivateContact(uid)).expoPushToken;
}

// Firestore's `in` operator caps at 30 values per query — chunk to stay
// under that for a supervisor with a large caseload.
function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Same "done" convention used elsewhere (e.g. projectCoordinatorController.ts)
// for resolving a project's current, still-open milestone — used below to
// fold the old standalone Deadlines tab's info directly into each project
// card instead. Ordering itself comes from resolveMilestoneOrder (each
// milestone doc's own `order`, from the template it was created under).
const DONE_MILESTONE_STATUSES = new Set(['coordinator_approved', 'completed']);
const DAY_MS = 24 * 60 * 60 * 1000;

// ─── GET /api/supervisor/dashboard ───────────────────────────────────────────
// CRITICAL FIX: every query here used to filter on `supervisorId` only, so a
// secondary_supervisor's dashboard was permanently empty — projects,
// applications, and pending grades all exist under the primary supervisor's
// uid, never a secondarySupervisorId field on applications/milestones (only
// the project doc itself carries that field). Projects are now fetched by
// EITHER field and merged; applications/milestones are then queried by the
// resulting project id list, since those two collections never had a
// secondarySupervisorId field to filter on directly.
export const getSupervisorDashboard = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized access.', 'גישה לא מורשית.') });

  try {
    const userSnap = await db.collection('users').doc(supervisorId).get();
    const userData = userSnap.data() ?? {};

    // The supervisor view shows only projects this person supervises; the
    // secondary-supervisor view only those they are secondary supervisor
    // on. The client says which view it is (?as=); without it (older app
    // builds), a person holding `supervisor` gets the supervisor view.
    const heldRoles = new Set<string>([userData.role, ...(Array.isArray(userData.roles) ? userData.roles : [])].filter(Boolean));
    const requestedView = req.query.as;
    const view: 'supervisor' | 'secondary_supervisor' =
      requestedView === 'secondary_supervisor' || requestedView === 'supervisor'
        ? requestedView
        : heldRoles.has('supervisor') ? 'supervisor' : 'secondary_supervisor';
    const field = view === 'supervisor' ? 'supervisorId' : 'secondarySupervisorId';
    const projectsSnap = await db.collection('projects').where(field, '==', supervisorId).get();
    const seenProjectIds = new Set<string>();
    const projectDocs = projectsSnap.docs.filter((doc) => {
      if (seenProjectIds.has(doc.id)) return false;
      if (doc.data().isArchived) return false; // archived — see services/projectErasure.ts
      seenProjectIds.add(doc.id);
      return true;
    });
    const myProjectIds = [...seenProjectIds];

    const applicationChunks = myProjectIds.length
      ? await Promise.all(chunk(myProjectIds, 30).map((ids) => db.collection('applications').where('projectId', 'in', ids).get()))
      : [];
    // Not filtered to a single status — the Applications tab's status
    // filter (Approved / Set-Meeting / Rejected / All) needs every
    // application for this supervisor's projects, not just open ones.
    const applications = applicationChunks
      .flatMap((snap) => snap.docs)
      .map((doc) => ({ id: doc.id, ...doc.data() }));

    // Unfiltered — shared below by pendingGrades (status === 'submitted') AND
    // each project's own currentMilestone due-date info (any status), so
    // both are derived from one Firestore read instead of two.
    const milestoneChunks = myProjectIds.length
      ? await Promise.all(chunk(myProjectIds, 30).map((ids) => db.collection('milestones').where('projectId', 'in', ids).get()))
      : [];
    const allMilestoneDocs = milestoneChunks.flatMap((snap) => snap.docs);
    const milestoneDocs = allMilestoneDocs.filter((doc) => doc.data().status === 'submitted');

    const milestonesByProjectId: Record<string, any[]> = {};
    allMilestoneDocs.forEach((doc) => {
      const data = doc.data();
      (milestonesByProjectId[data.projectId] ??= []).push({ id: doc.id, ...data });
    });

    // Resolve enrolled-student display info once for every project at once —
    // this is what used to live on the standalone Deadlines tab (student
    // name/degree/year), now folded directly into each project card instead.
    const enrolledStudentIds = [...new Set(projectDocs.flatMap((doc) => doc.data().enrolledStudentIds ?? []))];
    const studentSnaps = enrolledStudentIds.length
      ? await Promise.all(enrolledStudentIds.map((id) => db.collection('users').doc(id as string).get()))
      : [];
    const studentInfoById: Record<string, { name: string; degreeType: string | null; yearOfStudy: number | null; studentIdNumber: string | null }> = {};
    studentSnaps.forEach((snap) => {
      if (!snap.exists) return;
      const data = snap.data()!;
      studentInfoById[snap.id] = {
        name:        data.displayName ?? data.displayNameHe ?? '',
        degreeType:  data.degreeType  ?? null,
        yearOfStudy: data.yearOfStudy ?? null,
        // Teudat zehut, captured at signup (see (auth)/signup/page.tsx) — used
        // by the data_science final-grade certificate.
        studentIdNumber: data.studentId ?? null,
      };
    });

    const now = Date.now();

    // Electrical M.Sc. theses whose final grade got its final approval —
    // their card offers the thesis closing form (services/thesisClosingForm.ts).
    const closingEligibleIds = projectDocs
      .filter((doc) => isElectricalThesisProject(doc.data())
        && (milestonesByProjectId[doc.id] ?? []).some((m) => m.type === 'defense' && m.gradeApproved === true))
      .map((doc) => doc.id);
    const closingSubmitted = new Set(closingEligibleIds.length
      ? (await db.getAll(...closingEligibleIds.map((id) => db.collection(THESIS_CLOSING_COLLECTION).doc(id))))
        .filter((snap) => snap.exists).map((snap) => snap.id)
      : []);

    // Semester + supervisor names (main first) for each card.
    const cardFields = await projectCardFields(projectDocs.map((d) => d.data()));
    const myProjects = projectDocs.map((doc, docIndex) => {
      const data = doc.data();
      const projectMilestones = (milestonesByProjectId[doc.id] ?? [])
        .slice()
        .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));
      // The first not-yet-done milestone, in template order — mirrors
      // getProjectCoordinatorDashboard's own "current milestone" resolution.
      // Fully-done projects (or ones with no milestones yet, e.g. no student
      // enrolled) get no currentMilestone at all — there's no meaningful due
      // date left to color-code.
      const current = projectMilestones.find((m) => !DONE_MILESTONE_STATUSES.has(m.status)) ?? null;

      let currentMilestone: {
        id: string; nameHe: string; nameEn: string; type: string;
        dueDate: string | null; daysLeft: number | null;
        urgency: 'green' | 'orange' | 'red' | null;
        status: string; thesisExamFlow: boolean;
      } | null = null;

      if (current) {
        const dueDate = current.dueDate?.toDate?.() ?? null;
        // A date still waiting for the previous milestone, or for the student to
        // sign up, is provisional — never counted down or "late".
        const provisional = !!current.dueDateWaitsForPrevious || !!current.dueDatePausedUntilSignup;
        const daysLeft = dueDate && !provisional ? Math.ceil((dueDate.getTime() - now) / DAY_MS) : null;
        // green: more than a week left · orange: 1-7 days left · red: due
        // today or already past due — see the supervisor dashboard's project
        // card border color.
        const urgency: 'green' | 'orange' | 'red' | null =
          daysLeft === null ? null : daysLeft > 7 ? 'green' : daysLeft >= 1 ? 'orange' : 'red';
        currentMilestone = {
          // Lets the web Quick Tasks row open this exact milestone's form
          // (QuickTasksPanel → ProjectWorkflowSection's openRequest).
          id:     current.id,
          nameHe: current.nameHe ?? current.type,
          nameEn: current.nameEn ?? current.type,
          type:   current.type,
          dueDate: dueDate ? dueDate.toISOString() : null,
          daysLeft,
          urgency,
          // Lets Quick Tasks send a CS thesis exam milestone that's already
          // in its exam_* steps to /thesis-exam (where that work happens)
          // instead of the project card, which has no action for it.
          status: current.status ?? '',
          thesisExamFlow: !!current.thesisExamFlow,
        };
      }

      return {
        id:                 doc.id,
        titleHe:            data.titleHe            ?? '',
        titleEn:            data.titleEn            ?? '',
        descriptionHe:      data.descriptionHe      ?? '',
        descriptionEn:      data.descriptionEn      ?? '',
        facultyId:          data.facultyId          ?? '',
        status:             data.status             ?? '',
        degreeType:         data.degreeType         ?? '',
        projectType:        data.projectType        ?? '',
        degreeTypes:        data.degreeTypes        ?? (data.degreeType ? [data.degreeType] : []),
        projectTypes:       data.projectTypes       ?? (data.projectType ? [data.projectType] : []),
        academicYear:       data.academicYear       ?? '',
        ...cardFields[docIndex]!,
        // Set once at enrollment (see projectEnrollment.ts) — the date the
        // supervisor accepted the student's application and the project
        // actually started. Used by the data_science final-grade certificate.
        projectStartDate:   data.projectStartDate?.toDate?.()?.toISOString() ?? null,
        // Roster-import leftovers to fix (services/placeholderTitle.ts).
        importedFromRoster: data.importedFromRoster === true,
        titleIsPlaceholder: data.titleIsPlaceholder === true,
        startDateMissing:   data.startDateMissing === true,
        // Created from the roster before the student signed up
        // (importedStudentPlacement.ts ensureImportedProject).
        awaitingRosterStudent: data.awaitingRosterStudent === true,
        rosterStudentName:  data.rosterStudentName  ?? null,
        applicationIds:     data.applicationIds     ?? [],
        enrolledStudentIds: data.enrolledStudentIds ?? [],
        NumberOfStudents:   data.maxStudents        ?? data.NumberOfStudents ?? 1,
        requiredSkills:     data.requiredSkills     ?? [],
        // Lets the Edit Project form pre-fill these so a supervisor can fix a
        // mistake made at creation time.
        prerequisites:      normalizePrerequisites(data.prerequisites),
        minAverageGrade:    normalizeMinAverageGrade(data.minAverageGrade),
        minCreditPoints:    normalizeMinCreditPoints(data.minCreditPoints),
        projectFileUrl:     data.projectFileUrl     ?? null,
        enrolledStudents: (data.enrolledStudentIds ?? []).map((sid: string) => ({
          id: sid,
          name: studentInfoById[sid]?.name ?? '',
          degreeType: studentInfoById[sid]?.degreeType ?? null,
          yearOfStudy: studentInfoById[sid]?.yearOfStudy ?? null,
          studentIdNumber: studentInfoById[sid]?.studentIdNumber ?? null,
        })),
        currentMilestone,
        thesisClosingForm: closingEligibleIds.includes(doc.id)
          ? { status: closingSubmitted.has(doc.id) ? 'submitted' as const : 'open' as const }
          : null,
      };
    });

    const teamSizeByProjectId = new Map(projectDocs.map((doc) => {
      const p = doc.data();
      return [doc.id, p.maxStudents ?? p.NumberOfStudents ?? 1];
    }));

    // Milestone docs carry only uids/projectId — names and titles are never
    // denormalized onto them at enrollment, so resolve them from the
    // project/student data already loaded above.
    const projectTitleById = new Map(projectDocs.map((d) => [d.id, { he: d.data().titleHe ?? '', en: d.data().titleEn ?? '' }]));
    const pendingGrades = milestoneDocs.map(doc => {
      const data = doc.data();
      return {
        id:             doc.id,
        projectId:      data.projectId      ?? '',
        projectTitleHe: data.projectTitleHe || projectTitleById.get(data.projectId)?.he || '',
        projectTitleEn: data.projectTitleEn || projectTitleById.get(data.projectId)?.en || '',
        type:           data.type           ?? '',
        // Snapshotted from the workflow template at enrollment (see
        // services/projectEnrollment.ts) — the only real name a custom
        // milestone type has; the client's MILESTONE_LABEL map only covers
        // the 5 legacy built-in types.
        nameHe:         data.nameHe         ?? null,
        nameEn:         data.nameEn         ?? null,
        status:         data.status         ?? '',
        studentNames:   (data.studentNames?.length ? data.studentNames : (data.studentIds ?? []).map((sid: string) => studentInfoById[sid]?.name).filter(Boolean)) ?? [],
        // Needed so a caller can submit a per-student individual grade
        // component (POST /api/projects/milestones/:id/individual-grade,
        // see projectController.ts's submitIndividualGrade) — mobile gets
        // this today via its own direct Firestore listener instead of this
        // endpoint; added here so the web port has a real id to submit
        // against too, without duplicating that Firestore read client-side.
        studentIds:     data.studentIds     ?? [],
        // The project's "for a team of students" setting (TeamSizeField in
        // the New/Edit Project modals) — GradeMilestoneModal only offers the
        // per-student individual score on team projects, not merely because
        // a milestone happens to list more than one student.
        teamSize:       teamSizeByProjectId.get(data.projectId) ?? 1,
        fileUrls:       data.fileUrls       ?? [],
        submissionNote: data.submissionNote ?? '',
        facultyId:      data.facultyId      ?? '',
        // Per-milestone configured grading rubric (see workflowTemplates.ts's
        // GradingComponentSpec) — empty means GradeMilestoneModal falls back
        // to its hardcoded default rubric.
        gradingComponents: data.gradingComponents ?? [],
        dueDate:        data.dueDate?.toDate?.()?.toISOString()     ?? null,
        submittedAt:    data.submittedAt?.toDate?.()?.toISOString() ?? null,
        // The milestone's own snapshotted approval chain (see
        // workflowTemplates.ts's ChainStage) — lets the mobile dashboard
        // render research_proposal's supervisor_sign stage's own formFields
        // (e.g. courses still needed) alongside the sign button.
        routing: data.routing ?? null,
        currentStageIndex: data.currentStageIndex ?? 0,
        // Approved by signing a form (services/proposalApprovalForm.ts) —
        // the dashboards open the form instead of the grade/approve modal.
        signedForm: data.signedForm ?? null,
        // Independent parallel signoffs gating this milestone's grade — see
        // workflowTemplates.ts's preGradeSignoffs doc comment.
        preGradeSignoffs: data.preGradeSignoffs ?? null,
        committeeChairDecision: data.committeeChairDecision ?? null,
        examinerOneSignoff: data.examinerOneSignoff ?? null,
      };
    });

    return res.status(200).json({
      success: true,
      supervisorId,
      supervisorName: userData.displayNameHe ?? userData.displayNameEn ?? '',
      facultyId:      userData.facultyId ?? '',
      myProjects,
      applications,
      pendingGrades,
    });
  } catch (error: any) {
    console.error('getSupervisorDashboard error:', error);
    return res.status(500).json({ message: L(req, 'Failed to compile supervisor dashboard data.', 'טעינת נתוני לוח הבקרה של המנחה נכשלה.') });
  }
};

// ─── GET /api/supervisor/projects/:id/detail ─────────────────────────────────
// Powers the "view workflow" modal — the project's resolved template
// milestone list (names, due-date mode, examiner/rubric config) plus each
// enrolled student's own submission status per milestone type. Milestone
// docs are already 1:1 per student (see projectEnrollment.ts — nothing ever
// pushes a second student into an existing milestone doc's studentIds), so
// grouping by studentIds.includes(studentId) is exact, not an approximation.
export const getSupervisorProjectDetail = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  const { id: projectId } = req.params;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!projectId || typeof projectId !== 'string') return res.status(400).json({ message: L(req, 'Invalid projectId.', 'מזהה פרויקט לא תקין.') });

  try {
    const projectSnap = await db.collection('projects').doc(projectId).get();
    if (!projectSnap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    const project = projectSnap.data()!;
    if (project.supervisorId !== supervisorId && project.secondarySupervisorId !== supervisorId) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
    }

    // Resolve the template this project is running on — same fallback chain
    // as projectEnrollment.ts: an explicit workflowTemplateRefs entry for the
    // project's own track first, else the faculty's currently-active template
    // (covers legacy projects created before workflowTemplateRefs existed).
    const workflowTemplateRefs: { degreeType: string; projectType: string; templateId: string }[] = project.workflowTemplateRefs ?? [];
    const matchingRef = workflowTemplateRefs.find(
      (r) => r.degreeType === project.degreeType && r.projectType === project.projectType
    );
    let templateMilestones: WorkflowMilestoneSpec[] = [];
    if (matchingRef) {
      const resolved = await getMilestonesForTemplateId(matchingRef.templateId);
      if (resolved) templateMilestones = resolved.milestones;
    }
    if (templateMilestones.length === 0) {
      const processType = deriveProcessType(project.degreeType, project.projectType);
      const resolved = await getActiveMilestonesFor(project.facultyId, processType, project.major ?? null);
      templateMilestones = resolved.milestones;
    }

    // Per-student submission status.
    const enrolledStudentIds: string[] = project.enrolledStudentIds ?? [];
    const [milestonesSnap, studentSnaps] = await Promise.all([
      db.collection('milestones').where('projectId', '==', projectId).get(),
      Promise.all(enrolledStudentIds.map((sid) => db.collection('users').doc(sid).get())),
    ]);
    const allMilestones = milestonesSnap.docs.map((d) => ({ id: d.id, ...d.data() } as Record<string, any>));

    // A milestone's real due date is computed once at enrollment (see
    // projectEnrollment.ts's resolveMilestoneDueDate) from the actual
    // approval/enrollment date, not from the template's own dueDaysFromStart
    // — and since a team project now shares one milestone doc per type
    // across every teammate, there's exactly one real due date per type for
    // the whole project, not one per student. Attached to templateMilestones
    // below so the supervisor's "this template's milestones" overview can
    // show it instead of a relative day-offset (that overview is the only
    // place a supervisor sees the FULL roadmap — the per-student list below
    // it only ever renders up to the student's current milestone).
    const dueDateByType: Record<string, string | null> = {};
    allMilestones.forEach((m) => {
      if (m.type && !(m.type in dueDateByType)) {
        dueDateByType[m.type] = m.dueDate?.toDate?.()?.toISOString() ?? null;
      }
    });

    const studentNameById: Record<string, string> = {};
    studentSnaps.forEach((s) => { if (s.exists) studentNameById[s.id] = s.data()?.displayName ?? s.id; });

    const students = enrolledStudentIds.map((studentId) => {
      const studentMilestones = allMilestones.filter((m) => Array.isArray(m.studentIds) && m.studentIds.includes(studentId));
      const milestonesByType: Record<string, Record<string, any>> = {};
      studentMilestones.forEach((m) => { milestonesByType[m.type] = m; });
      // Weighted across every milestone by the template's own
      // percentOfFinalGrade — see gradeEngine.ts's computeProjectFinalGrade.
      // null until every nonzero-weighted milestone is graded.
      const overallFinalGrade = computeProjectFinalGrade(
        templateMilestones,
        studentMilestones.map((m) => ({ type: m.type, finalGrade: m.finalGradeByStudent?.[studentId] ?? m.finalGrade ?? null }))
      );
      return {
        studentId,
        studentName: studentNameById[studentId] ?? studentId,
        overallFinalGrade,
        // Every template milestone gets a row even if this student's doc
        // hasn't been created yet ('not_created' — distinct from 'pending',
        // which means the doc exists but nothing's been submitted).
        milestones: templateMilestones.map((spec) => {
          const m = milestonesByType[spec.type];
          return {
            id: m?.id ?? null,
            type: spec.type,
            // Straight from the template spec — always present, unlike the
            // milestone doc's own nameHe/nameEn (which only exists once a
            // doc has actually been created — see 'not_created' status
            // above). See lib/milestoneLabel.ts's milestoneDisplayName.
            nameHe: spec.nameHe,
            nameEn: spec.nameEn,
            status: (m?.status as string | undefined) ?? 'not_created',
            dueDate: m?.dueDate?.toDate?.()?.toISOString() ?? null,
            submittedAt: m?.submittedAt?.toDate?.()?.toISOString() ?? null,
            // The resolved defense date (see defenseScheduling.ts's
            // finalizeMatchedDate) is written to `dueDate`, the same field
            // every other milestone type's due date lives in — only expose
            // it once the status confirms that's actually what happened
            // (see isDefenseDateConfirmed), otherwise this shows a plain
            // target date as if it were an agreed one. Used by the
            // data_science final-grade certificate.
            defenseDate: isDefenseDateConfirmed(m?.status) ? m?.dueDate?.toDate?.()?.toISOString() ?? null : null,
            seminarScheduling: m?.seminarScheduling ?? false,
            // CS thesis exam (services/thesisExam.ts) — once in its exam_*
            // steps the work happens on /thesis-exam, not in this card.
            thesisExamFlow: !!m?.thesisExamFlow,
            // Finished before the student was imported into the system —
            // closed as done; the grade is entered via POST
            // /api/milestones/:id/imported-grade (importedGradeController.ts).
            importedAsDone: !!m?.importedAsDone,
            // …and approve/reject only — nothing left to enter.
            importedApprovalOnly: !!m?.importedApprovalOnly,
            // Sequential due date not set yet — starts counting when the
            // previous milestone finishes (services/relativeDueDates.ts).
            dueDateWaitsForPrevious: !!m?.dueDateWaitsForPrevious,
            seminarSchedule: m?.seminarSchedule ?? null,
            // The student's submitted files/note for this milestone — lets
            // the supervisor preview/download them straight from the
            // project card instead of a separate Grading tab.
            fileUrls: m?.fileUrls ?? [],
            submissionNote: m?.submissionNote ?? '',
            // Staff-record config (research_proposal/progress_report only —
            // see workflowTemplates.ts's staffRecordMode) and its current
            // submission, if any.
            staffRecordMode: m?.staffRecordMode ?? null,
            staffRecordSubmitted: !!m?.staffRecord,
            // The student's own research-proposal form field spec + their
            // submitted values (see addResearchProposalStudentForm.ts) — lets
            // the supervisor review what they're signing before confirming.
            studentFormFields: m?.studentFormFields ?? null,
            studentFormData: m?.studentFormData ?? null,
            // The milestone's own snapshotted approval chain (see
            // workflowTemplates.ts's ChainStage/MilestoneRoutingSpec) — lets
            // the client render whichever stage's own formFields are
            // currently active (e.g. the supervisor's research-proposal
            // sign-off stage) and derive an accurate "awaiting X" label from
            // routing[currentStageIndex].role instead of guessing from the
            // coarse legacy status string, which collapses every 'approve'
            // stage after the first into one indistinguishable value.
            routing: m?.routing ?? null,
            currentStageIndex: m?.currentStageIndex ?? 0,
            stageFormData: m?.stageFormData ?? null,
            // File(s) a chain stage's actor optionally attached alongside
            // their approve/reject decision (e.g. a signed sign-off doc) —
            // keyed by stage id, same shape as it's stored in Firestore, so
            // the client can look up routing[currentStageIndex].id (or any
            // earlier stage's id) directly. See coordinatorController.ts's
            // approveChainMilestone/rejectChainMilestone.
            stageAttachments: m?.stageAttachments ?? null,
            // Per-signer stamps for a stage with requireAllAssignedSupervisors
            // set (e.g. research_proposal's supervisor_sign) — keyed by uid,
            // distinct from the single flat supervisorSignedAt/ByName fields
            // (only set once BOTH required signers are in here). Lets the
            // client show "you signed" / "awaiting the other supervisor"
            // regardless of which of the two is viewing. See
            // coordinatorController.ts's approveChainMilestone.
            supervisorApprovals: m?.supervisorApprovals ?? null,
            // Three-rubric final-grade workflow state (defense only — see
            // workflowTemplates.ts's finalGradeComponents). Lets the UI
            // decide what to show (evaluation form vs. approve/override vs.
            // "awaiting coordinator") without a separate round trip.
            hasFinalGradeComponents: !!m?.finalGradeComponents,
            supervisorEvaluationSubmitted: !!m?.supervisorEvaluation,
            autoCalculatedFinalGrade: m?.autoCalculatedFinalGradeByStudent?.[studentId] ?? m?.autoCalculatedFinalGrade ?? null,
            finalGrade: m?.finalGradeByStudent?.[studentId] ?? m?.finalGrade ?? null,
            // Per-student evaluation form (finalGradeComponents.perStudent)
            // — the client opens EvaluationFormModal instead of the single-
            // score SupervisorEvaluationModal/FinalGradeDecisionModal.
            perStudentEvaluation: !!m?.finalGradeComponents?.perStudent,
            // Thesis examiner opinion form (see services/examinerOpinion.ts).
            hasExaminerOpinionForm: !!m?.examinerOpinionForm,
            // Approved by signing a form (services/proposalApprovalForm.ts)
            // — the card links to the form instead of a grade/approve button.
            signedForm: m?.signedForm ?? null,
            opinionOutcome: m?.opinionOutcome?.result ?? null,
            autoCalculatedFinalGradeByStudent: m?.autoCalculatedFinalGradeByStudent ?? null,
            // The supervisor's own last-submitted score — distinct from
            // finalGrade (which may blend in examiner scores) — so the
            // "Update grade" modal can prefill and PATCH the right value.
            supervisorScore: m?.supervisorScore ?? null,
            // File(s) the supervisor optionally attached alongside the grade
            // (e.g. an annotated copy of the student's submission) — see
            // projectController.ts's submitMilestoneGrade.
            supervisorGradeFileUrls: m?.supervisorGradeFileUrls ?? [],
            gradeApproved: !!m?.gradeApproved,
            gradeOverrideStatus: m?.gradeOverride?.status ?? null,
            // Independent parallel signoffs gating this milestone's grade —
            // see workflowTemplates.ts's preGradeSignoffs doc comment. Lets
            // the supervisor's own view show live status without a separate
            // round trip, and disable the "Grade" action until both are in.
            preGradeSignoffs: m?.preGradeSignoffs ?? null,
            committeeChairDecision: m?.committeeChairDecision ?? null,
            examinerOneSignoff: m?.examinerOneSignoff ?? null,
          };
        }),
      };
    });

    // Both names resolved regardless of which of the two is viewing this
    // endpoint (a secondary supervisor has their own "My Projects" view of
    // the exact same project — see supervisor/dashboard/page.tsx's
    // secondarySupervisorId query) — the client works out which one is
    // "the other supervisor" from its own uid (see
    // ProjectWorkflowSection.tsx). Used both for the read-only display on a
    // stage that doesn't require both to sign, and for the interactive
    // dual-signature UI on one that does (requireAllAssignedSupervisors).
    const [primarySupervisorName, secondarySupervisorName] = await Promise.all([
      project.supervisorId
        ? db.collection('users').doc(project.supervisorId).get().then((s) => s.data()?.displayName ?? null)
        : Promise.resolve(null),
      project.secondarySupervisorId
        ? db.collection('users').doc(project.secondarySupervisorId).get().then((s) => s.data()?.displayName ?? null)
        : Promise.resolve(null),
    ]);

    return res.status(200).json({
      templateMilestones: templateMilestones.map((spec) => ({ ...spec, dueDate: dueDateByType[spec.type] ?? null })),
      students,
      createdAt: project.createdAt?.toDate?.()?.toISOString() ?? null,
      supervisorId: project.supervisorId ?? null,
      secondarySupervisorId: project.secondarySupervisorId ?? null,
      primarySupervisorName,
      secondarySupervisorName,
    });
  } catch (error: any) {
    console.error('getSupervisorProjectDetail error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load project workflow detail.', 'טעינת פרטי תהליך העבודה של הפרויקט נכשלה.') });
  }
};

// ─── POST /api/supervisor/projects/upload-file ───────────────────────────────
// Authenticated replacement for CreateOwnProjectButton.tsx's/dashboard.tsx's
// old direct-to-Cloudinary client upload (unsigned `student_uploads` preset,
// callable by anyone who extracted the preset name from the client bundle —
// see AUDIT_CODE_QUALITY_BUTTONS_CLOUDINARY_2026_09_24.md finding #1). Reuses
// milestoneController.ts's uploadMiddleware (same shared multer config the
// staff-record/final-grade-decision routes below already use) — takes the
// first file from `files`.
export const uploadProjectFile = async (req: AuthenticatedRequest, res: Response) => {
  // Staff only — every caller is a project-creation screen for staff (see
  // mobile/components/CreateOwnProjectButton.tsx). Checked before the
  // Cloudinary upload so a student can't use this as free file storage.
  if (!isStaffMember(req.user?.role, req.user?.roles ?? [])) {
    return res.status(403).json({ message: L(req, 'Only staff can upload project files.', 'רק אנשי סגל יכולים להעלות קבצי פרויקט.') });
  }
  const files = ((req as any).files as Express.Multer.File[]) ?? [];
  const file = files[0];
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });

  try {
    const base64 = file.buffer.toString('base64');
    const dataUri = `data:${file.mimetype};base64,${base64}`;
    const result = await cloudinary.uploader.upload(dataUri, { resource_type: 'raw', folder: 'projects' });
    return res.status(200).json({ url: result.secure_url });
  } catch (uploadError) {
    console.error('uploadProjectFile error:', uploadError);
    return res.status(502).json({ message: L(req, 'File upload failed. Please try again in a few minutes.', 'העלאת הקובץ נכשלה. יש לנסות שוב בעוד מספר דקות.') });
  }
};

// ─── Notify eligible students the moment a new project/thesis goes up ────────
// Fires once, right after creation. "Eligible" mirrors the same
// (facultyId, degreeType, major, track) boundary applyApplication actually
// enforces at apply time (see that controller) — not prerequisites/grade
// thresholds, which nothing filters at listing/browse time either, so a
// student sees the same set of projects they'd be notified about. "Not
// already enrolled" is hasActiveProject === false, the one authoritative
// field projectEnrollment.ts's transaction maintains. Fetches by facultyId
// and filters the rest in-memory — same idiom facultyAdminController.ts's
// dashboard-summary endpoint already uses for "available students" — to
// avoid needing a new composite index for a query this narrow.
async function notifyEligibleStudentsOfNewProject(project: {
  projectId: string;
  facultyId: string;
  degreeTypes: string[];
  projectTypes: string[];
  major: string | null;
  titleHe: string;
  titleEn: string;
}): Promise<void> {
  const { projectId, facultyId, degreeTypes, projectTypes, major, titleHe, titleEn } = project;
  if (!facultyId) return;

  const usersSnap = await db.collection('users').where('facultyId', '==', facultyId).get();

  const eligibleStudentIds: string[] = [];
  usersSnap.forEach((doc) => {
    const u = doc.data();
    if (u.role !== 'student') return;
    if (u.hasActiveProject) return;
    if (!degreeTypes.includes(u.degreeType)) return;
    if (major && u.major !== major) return;
    if (!projectTypes.includes(resolveEffectiveTrack(u))) return;
    eligibleStudentIds.push(doc.id);
  });
  if (eligibleStudentIds.length === 0) return;

  const bodyHe = `פרויקט חדש "${titleHe}" פורסם ומחכה לבקשות. היכנס/י למערכת כדי לצפות בפרטים ולהגיש מועמדות.`;
  const bodyEn = `A new project "${titleEn}" has been published and is awaiting applications. Open the app to view the details and apply.`;

  await Promise.all(eligibleStudentIds.map((studentId) =>
    notifyUser({
      recipientId: studentId,
      type: 'project_published',
      titleHe: '📢 פרויקט חדש פורסם',
      titleEn: '📢 New Project Published',
      bodyHe,
      bodyEn,
      relatedProjectId: projectId,
      emailData: { projectTitle: { he: titleHe, en: titleEn } },
    }).catch((err) => console.error(`notifyEligibleStudentsOfNewProject: notify failed for student ${studentId} on ${projectId}:`, err))
  ));
}

// ─── POST /api/supervisor/projects ───────────────────────────────────────────
export const createSupervisorProject = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized access.', 'גישה לא מורשית.') });
  // Checking only req.user.role missed anyone holding 'supervisor' as an
  // ADDITIONAL role rather than their primary one (e.g. a coordinator or
  // program_head who also supervises — see adminController.ts's
  // getSupervisorsList/createAdminProject, which already check both). That
  // mismatch let such a user reach this dashboard (useRequireRole checks the
  // full role+roles set) only to be blocked here at the actual write.
  const supervisorRoles = ['supervisor', 'secondary_supervisor'];
  const isAuthorized = supervisorRoles.includes(req.user?.role ?? '') || (req.user?.roles ?? []).some((r) => supervisorRoles.includes(r));
  if (!isAuthorized) {
    return res.status(403).json({ message: L(req, 'Access denied: supervisors only.', 'הגישה נדחתה: מנחים בלבד.') });
  }

  try {
    const {
      titleHe, titleEn, descriptionHe, descriptionEn,
      degreeType, degreeTypes: degreeTypesInputRaw,
      projectType, projectTypes: projectTypesInputRaw,
      // CRITICAL FIX: this field used to be called `projectInfo` here, but
      // every student-facing read (mobile Browseprojects.tsx, web
      // BrowseProjects.tsx, both platforms' ProjectProposal type) has always
      // read `projectFileUrl` — a project's info PDF was silently invisible
      // to students even on the rare project doc that had a real value here,
      // since nothing ever read the field it was actually stored under.
      projectFileUrl,
      NumberOfStudents, requiredSkills, facultyId,
      prerequisites, // ← courses a student must have completed to be eligible
      minAverageGrade, // ← optional whole-transcript minimum average requirement
      minCreditPoints, // ← optional minimum accumulated credit-points requirement
      major, // ← optional; omitted means open to every major in the faculty
      semester, // ← optional; fall / spring / summer
    } = req.body;

    if (!titleHe?.trim() || !titleEn?.trim()) {
      return res.status(400).json({ message: L(req, 'Title in both languages is required.', 'יש להזין כותרת בשתי השפות.') });
    }
    const sem = validateProjectSemester(semester ?? null);
    if (!sem.ok) return res.status(400).json({ message: L(req, 'Semester must be fall, spring or summer.', 'הסמסטר חייב להיות סתיו, אביב או קיץ.') });

    // Backward-compatible input shape: accept either the new array fields or
    // the old scalar ones (wrapped into a single-item array).
    const degreeTypesInput: string[] = Array.isArray(degreeTypesInputRaw)
      ? degreeTypesInputRaw
      : degreeType ? [degreeType] : ['bachelors'];
    const projectTypesInput: string[] = Array.isArray(projectTypesInputRaw)
      ? projectTypesInputRaw
      : projectType ? [projectType] : ['project'];
    const degreeTypes = DEGREE_TYPE_ORDER.filter((d) => degreeTypesInput.includes(d));
    const projectTypes = PROJECT_TYPE_ORDER.filter((t) => projectTypesInput.includes(t));
    if (degreeTypes.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one degree type must be selected.', 'יש לבחור לפחות סוג תואר אחד.') });
    }
    if (projectTypes.length === 0) {
      return res.status(400).json({ message: L(req, 'At least one project type must be selected.', 'יש לבחור לפחות סוג פרויקט אחד.') });
    }

    const resolvedFacultyId = facultyId ?? req.user?.facultyId ?? '';
    if (projectTypes.includes('thesis')) await assertMaySuperviseThesis([supervisorId], [resolvedFacultyId]);

    // A supervisor restricted to specific majors (assignedMajors, set by
    // system_admin) can only post projects within that restriction; an
    // unrestricted supervisor (empty/no assignedMajors) can pick any major
    // of their own faculty, or omit it entirely to stay open to all majors.
    if (major) {
      const validForFaculty = majorsForFaculty(resolvedFacultyId);
      if (!validForFaculty.includes(major)) {
        return res.status(400).json({ message: L(req, `Invalid major "${major}" for faculty "${resolvedFacultyId}".`, `המגמה "${major}" אינה תקינה לפקולטה "${resolvedFacultyId}".`) });
      }
      const supervisorSnap = await db.collection('users').doc(supervisorId).get();
      const supervisorMajors: string[] = supervisorSnap.data()?.assignedMajors ?? [];
      if (supervisorMajors.length > 0 && !supervisorMajors.includes(major)) {
        return res.status(403).json({ message: L(req, `You're only assigned to post projects in: ${supervisorMajors.join(', ')}.`, `את/ה מורשה לפרסם פרויקטים רק במגמות הבאות: ${supervisorMajors.join(', ')}.`) });
      }
    }

    // Every new project must be explicitly based on the faculty's currently-
    // approved workflow template for each (degreeType, projectType)
    // combination it's open to — see createAdminProject for the same rule.
    const { refs: workflowTemplateRefs, missing } = await resolveWorkflowTemplateRefs(
      resolvedFacultyId, degreeTypes, projectTypes, major ?? null
    );
    if (missing.length > 0) {
      const messages = missing.map((m) => L(req, `No approved workflow template for ${m.degreeType}/${m.projectType} — approve one in Workflow Templates first.`, `לא קיימת תבנית תהליך עבודה מאושרת עבור ${m.degreeType}/${m.projectType} — יש לאשר תבנית במסך תבניות תהליך העבודה.`));
      return res.status(400).json({ message: messages.join(' ') });
    }

    const newProjectRef = db.collection('projects').doc();
    // Permanent per-faculty record number (see services/projectRecordNumber.ts)
    // — assigned once, here, never recomputed.
    const recordNumber = await assignProjectRecordNumber(resolvedFacultyId);

    await newProjectRef.set({
      titleHe,
      titleEn,
      descriptionHe:      descriptionHe      ?? '',
      descriptionEn:      descriptionEn      ?? '',
      degreeType:         degreeTypes[0]!,
      degreeTypes,
      projectType:        projectTypes[0]!,
      projectTypes,
      workflowTemplateRefs,
      projectFileUrl:     projectFileUrl     ?? null,
      NumberOfStudents:   NumberOfStudents   ?? 1,
      requiredSkills:     requiredSkills     ?? [],
      prerequisites:      normalizePrerequisites(prerequisites),
      recordNumber,
      minAverageGrade:    normalizeMinAverageGrade(minAverageGrade),
      minCreditPoints:    normalizeMinCreditPoints(minCreditPoints),
      facultyId:          resolvedFacultyId,
      ...(major ? { major } : {}),
      ...(sem.value ? { semester: sem.value } : {}),
      supervisorId,
      projectId:          newProjectRef.id,
      enrolledStudentIds: [],
      status:             'active',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // Best-effort — a notify failure must never undo/fail the project
    // creation that already succeeded above.
    await notifyEligibleStudentsOfNewProject({
      projectId: newProjectRef.id,
      facultyId: resolvedFacultyId,
      degreeTypes,
      projectTypes,
      major: major ?? null,
      titleHe,
      titleEn,
    }).catch((err) => console.error(`createSupervisorProject: eligible-student notify fan-out failed for ${newProjectRef.id}:`, err));

    return res.status(201).json({ success: true, projectId: newProjectRef.id });
  } catch (error: any) {
    if (error instanceof ThesisSupervisorError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
    console.error('createSupervisorProject Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to create new project.', 'יצירת הפרויקט החדש נכשלה.') });
  }
};

// ─── POST /api/supervisor/applications/decision ───────────────────────────────
export const handleApplicationDecision = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  const { applicationId, decision, notes } = req.body;

  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!applicationId || !decision) return res.status(400).json({ message: L(req, 'Missing decision parameters.', 'חסרים פרטי ההחלטה.') });

  try {
    const applicationRef = db.collection('applications').doc(applicationId);
    const appSnap = await applicationRef.get();

    if (!appSnap.exists) return res.status(404).json({ message: L(req, 'Application not found.', 'הבקשה לא נמצאה.') });
    // The application doc only ever denormalizes the project's PRIMARY
    // supervisorId at apply time (see applyApplication) — it never carries
    // secondarySupervisorId, so a co-supervisor (who can already see this
    // application via getSupervisorDashboard's own projectId-based query)
    // got a flat 403 here even on their own jointly-supervised project.
    // Falls back to the project doc's secondarySupervisorId when the direct
    // match fails, same ownership model as updateSupervisorProject.
    const appData = appSnap.data()!;
    if (appData.supervisorId !== supervisorId) {
      const projectSnap = appData.projectId ? await db.collection('projects').doc(appData.projectId).get() : null;
      if (projectSnap?.data()?.secondarySupervisorId !== supervisorId) {
        return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
      }
    }

    // A student can now have several open applications at once — the moment
    // the student actually confirms one of their approvals (see
    // applicationController.ts's confirmApplicationStart), enrollStudentInProject
    // auto-closes the rest (see projectEnrollment.ts's
    // closeOtherPendingApplications). This guard catches a second supervisor
    // still trying to act on one of those after the fact, whether they're
    // looking at stale UI or two requests raced.
    if (!['applied', 'meeting_requested', 'meeting_proposed', 'meeting_confirmed'].includes(appSnap.data()?.status)) {
      return res.status(409).json({
        message: appSnap.data()?.autoClosedReason === 'accepted_elsewhere'
          ? L(req, 'This student has already been accepted into another project.', 'הסטודנט/ית כבר התקבל/ה לפרויקט אחר.')
          : L(req, 'This application has already been decided.', 'כבר התקבלה החלטה בנוגע לבקשה זו.'),
      });
    }

    const projectId = appSnap.data()?.projectId;
    const studentId = appSnap.data()?.studentId;

    // Fetch project title + supervisor's display name in parallel — notifyUser
    // fetches the student's own doc (for email/push/sms) itself, so no
    // separate student fetch is needed here anymore.
    const [projectSnap, supervisorSnap] = await Promise.all([
      db.collection('projects').doc(projectId).get(),
      db.collection('users').doc(supervisorId).get(),
    ]);

    const projectTitleHe = projectSnap.data()?.titleHe ?? '';
    const projectTitleEn = projectSnap.data()?.titleEn ?? '';
    const supervisorName = supervisorSnap.data()?.displayNameHe ?? supervisorSnap.data()?.displayName ?? '';

    // Approval no longer enrolls the student immediately — it hands the
    // decision to the student instead (see applicationController.ts's
    // confirmApplicationStart, POST /api/applications/:id/confirm-start),
    // since they may be sitting on several other approvals/pending
    // applications at once and should get to pick which one to actually
    // start. enrollStudentInProject (and the auto-close of every other
    // pending application it triggers) only runs once the student confirms
    // 'yes' there — an outright 'no' just closes this one application,
    // leaving every other pending application untouched.
    await applicationRef.update({
      status:        decision === 'approved' ? 'awaiting_student_confirmation' : decision,
      supervisorNote: notes || null,
      reviewedAt:    new Date().toISOString(),
    });

    // Delivery status (email/push/sms) is persisted on the notification doc
    // by notifyUser — see services/notify.ts.
    if (decision === 'approved') {
      await notifyUser({
        recipientId:      studentId,
        type:             'application_approved',
        titleHe:          'בקשתך אושרה! 🎉 אשר/י שברצונך להתחיל',
        titleEn:          'Application Approved! 🎉 Confirm you want to start',
        bodyHe:           `המנחה ${supervisorName} אישר את בקשתך לפרויקט "${projectTitleHe}". יש לאשר שברצונך להתחיל בפרויקט זה.`,
        bodyEn:           `Supervisor ${supervisorName} approved your application for "${projectTitleEn}". Please confirm whether you want to start this project.`,
        relatedProjectId: projectId,
        emailData:        { projectTitle: { he: projectTitleHe, en: projectTitleEn } },
      });

    } else if (decision === 'rejected') {
      await notifyUser({
        recipientId:      studentId,
        type:             'application_rejected',
        titleHe:          'בקשתך נדחתה',
        titleEn:          'Application Rejected',
        bodyHe:           `לצערנו, בקשתך לפרויקט "${projectTitleHe}" נדחתה.${notes ? ` הערה: ${notes}` : ''}`,
        bodyEn:           `Unfortunately your application for "${projectTitleEn}" was rejected.${notes ? ` Note: ${notes}` : ''}`,
        relatedProjectId: projectId,
        emailData:        { projectTitle: { he: projectTitleHe, en: projectTitleEn } },
      });

    } else if (decision === 'meeting_requested') {
      await notifyUser({
        recipientId:      studentId,
        type:             'meeting_requested',
        titleHe:          'בקשת פגישה 📅',
        titleEn:          'Meeting Requested 📅',
        bodyHe:           `המנחה ${supervisorName} מבקש לקיים פגישה לפני קבלת ההחלטה על פרויקט "${projectTitleHe}".`,
        bodyEn:           `Supervisor ${supervisorName} requested a meeting before deciding on "${projectTitleEn}".`,
        relatedProjectId: projectId,
        emailData:        { projectTitle: { he: projectTitleHe, en: projectTitleEn } },
      });
    }

    return res.status(200).json({ success: true, message: `Application ${decision} successfully.` });
  } catch (error: any) {
    console.error('handleApplicationDecision Error:', error);
    if (error?.message === 'Student already has an active project.') {
      // Same wording as the pre-check guard above, for the narrower race this
      // catches: two supervisors both passed that guard (both applications
      // were still 'applied'/'meeting_requested') and both approvals reached
      // enrollStudentInProject's transaction before either's auto-close ran
      // — only the first commit wins, the second lands here instead.
      return res.status(409).json({ message: L(req, 'This student has already been accepted into another project.', 'הסטודנט/ית כבר התקבל/ה לפרויקט אחר.') });
    }
    return res.status(500).json({ message: L(req, 'Failed to process application decision.', 'עיבוד ההחלטה על הבקשה נכשל.') });
  }
};

// ─── POST /api/supervisor/applications/:id/propose-meeting ────────────────────
// Real meeting scheduling (replaces the old one-click 'meeting_requested'
// decision, kept above only for backward compatibility with historic data —
// no code path produces it anymore). The supervisor offers 1+ candidate
// date/time slots; the application stays pending throughout (see the
// 'meeting_proposed'/'meeting_confirmed' entries in the decision guard
// above) — scheduling a meeting is a detour, not a decision, so Approve/
// Reject stay available before, during, and after it, same as they always
// were for a plain 'applied' application.
const MAX_MEETING_SLOTS = 5;

export const proposeMeeting = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  const id = req.params.id as string;
  const { slots } = req.body;

  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!id) return res.status(400).json({ message: L(req, 'Missing application id.', 'חסר מזהה בקשה.') });
  if (!Array.isArray(slots) || slots.length === 0) {
    return res.status(400).json({ message: L(req, 'At least one candidate meeting time is required.', 'יש להזין לפחות מועד פגישה אפשרי אחד.') });
  }
  if (slots.length > MAX_MEETING_SLOTS) {
    return res.status(400).json({ message: L(req, `At most ${MAX_MEETING_SLOTS} candidate times.`, `ניתן להזין עד ${MAX_MEETING_SLOTS} מועדים אפשריים.`) });
  }
  const now = Date.now();
  const parsedSlots: string[] = [];
  for (const raw of slots) {
    const t = new Date(raw).getTime();
    if (typeof raw !== 'string' || Number.isNaN(t)) return res.status(400).json({ message: L(req, `Invalid date/time: ${raw}`, `תאריך/שעה לא תקינים: ${raw}`) });
    if (t <= now) return res.status(400).json({ message: L(req, 'Proposed times must be in the future.', 'המועדים המוצעים חייבים להיות בעתיד.') });
    parsedSlots.push(new Date(raw).toISOString());
  }

  try {
    const applicationRef = db.collection('applications').doc(id);
    const appSnap = await applicationRef.get();
    if (!appSnap.exists) return res.status(404).json({ message: L(req, 'Application not found.', 'הבקשה לא נמצאה.') });

    const appData = appSnap.data()!;
    // Same ownership model as handleApplicationDecision above (primary or
    // secondary supervisor on the project).
    if (appData.supervisorId !== supervisorId) {
      const projectSnap = appData.projectId ? await db.collection('projects').doc(appData.projectId).get() : null;
      if (projectSnap?.data()?.secondarySupervisorId !== supervisorId) {
        return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
      }
    }
    // Re-proposing is allowed from 'meeting_proposed' (e.g. the student
    // couldn't make any of the first round's slots — there's no separate
    // "decline all slots" action for the student today, so this is how a
    // supervisor recovers from that) AND from 'meeting_confirmed' (the
    // already-agreed time no longer works and needs rescheduling), not just
    // the initial 'applied'. A fresh proposal here always clears out
    // whatever was previously confirmed (meetingDate/meetingCalendarEventId
    // below) — the old Google Calendar event is deliberately left in place
    // rather than auto-cancelled, since removing it silently out from under
    // a supervisor who already saw it on their calendar is a bigger
    // surprise than one stale invite they can delete themselves.
    if (!['applied', 'meeting_proposed', 'meeting_confirmed'].includes(appData.status)) {
      return res.status(409).json({ message: L(req, 'A meeting can only be proposed while this application is still pending.', 'ניתן להציע פגישה רק כאשר הבקשה עדיין ממתינה להחלטה.') });
    }

    const projectId = appData.projectId;
    const studentId = appData.studentId;
    const [projectSnap, supervisorSnap] = await Promise.all([
      db.collection('projects').doc(projectId).get(),
      db.collection('users').doc(supervisorId).get(),
    ]);
    const projectTitleHe = projectSnap.data()?.titleHe ?? '';
    const projectTitleEn = projectSnap.data()?.titleEn ?? '';
    const supervisorName = supervisorSnap.data()?.displayNameHe ?? supervisorSnap.data()?.displayName ?? '';

    await applicationRef.update({
      status: 'meeting_proposed',
      meetingSlots: parsedSlots,
      meetingDate: null,
      meetingProposedAt: new Date().toISOString(),
      meetingReminderSent: false,
    });

    const slotsListHe = parsedSlots.map((s) => `• ${new Date(s).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}`).join('<br/>');
    const slotsListEn = parsedSlots.map((s) => `• ${new Date(s).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })}`).join('<br/>');

    await notifyUser({
      recipientId: studentId,
      type: 'meeting_proposed',
      titleHe: 'המנחה הציע/ה מועדים לפגישה 📅',
      titleEn: 'Your Supervisor Proposed Meeting Times 📅',
      bodyHe: `המנחה ${supervisorName} הציע/ה מועדים לפגישה לגבי הבקשה לפרויקט "${projectTitleHe}". יש לבחור מועד באפליקציה.`,
      bodyEn: `Supervisor ${supervisorName} proposed meeting times for your application to "${projectTitleEn}". Please pick a time in the app.`,
      relatedProjectId: projectId,
      emailData: {
        projectTitle: { he: projectTitleHe, en: projectTitleEn },
        slotsList: { he: slotsListHe, en: slotsListEn },
      },
    });

    return res.status(200).json({ success: true, meetingSlots: parsedSlots });
  } catch (error) {
    console.error('proposeMeeting error:', error);
    return res.status(500).json({ message: L(req, 'Failed to propose meeting times.', 'הצעת מועדי הפגישה נכשלה.') });
  }
};

// ─── Google Calendar connection (supervisor-only) ──────────────────────────────
// A supervisor's own opt-in grant of calendar write access — see
// services/googleCalendarService.ts's header comment for why this is a
// separate OAuth flow from Google sign-in, and why the resulting refresh
// token is never stored on the `users` doc.

export const getCalendarStatus = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  const connected = isCalendarConfigured() ? await isCalendarConnected(supervisorId) : false;
  return res.status(200).json({ configured: isCalendarConfigured(), connected });
};

// GET /api/supervisor/calendar/free-slots — up to MAX_MEETING_SLOTS free
// 1-hour windows on the caller's own calendar (free/busy only), to prefill
// Propose Meeting. 409 + reason when not connected or connected before the
// free/busy permission existed, so the client can explain what to do.
export const getCalendarFreeSlots = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!isCalendarConfigured()) {
    return res.status(503).json({ message: L(req, 'Google Calendar is not configured on this server yet.', 'יומן Google עדיין לא הוגדר בשרת זה.') });
  }
  try {
    return res.status(200).json({ slots: await getFreeSlots(supervisorId, MAX_MEETING_SLOTS) });
  } catch (err) {
    if (err instanceof FreeSlotsUnavailableError) {
      return res.status(409).json({
        error: err.reason,
        message: err.reason === 'not_connected'
          ? L(req, 'Connect your Google Calendar first.', 'יש לחבר קודם את יומן Google.')
          : L(req, 'Reconnect your Google Calendar once to allow reading free/busy times.', 'יש לחבר מחדש את יומן Google פעם אחת כדי לאפשר קריאת זמנים פנויים.'),
      });
    }
    console.error('getCalendarFreeSlots error:', err);
    return res.status(502).json({ message: L(req, 'Could not read your calendar right now.', 'לא ניתן לקרוא את היומן כרגע.') });
  }
};

export const getCalendarConnectUrl = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!isCalendarConfigured()) {
    return res.status(503).json({ message: L(req, 'Google Calendar is not configured on this server yet.', 'יומן Google עדיין לא הוגדר בשרת זה.') });
  }
  // ?platform=mobile from the app's own connect call — see mobile/app/
  // supervisor/dashboard.tsx's connectCalendar — so handleCalendarCallback
  // below knows to bounce back into the app instead of the web dashboard.
  // Anything else (including omitted) defaults to 'web'.
  const platform = req.query.platform === 'mobile' ? 'mobile' : 'web';
  try {
    return res.status(200).json({ url: getCalendarAuthUrl(supervisorId, platform) });
  } catch (error) {
    console.error('getCalendarConnectUrl error:', error);
    return res.status(500).json({ message: L(req, 'Failed to build the Google Calendar connect link.', 'יצירת קישור החיבור ליומן Google נכשלה.') });
  }
};

// GET, not verifyToken-protected — this is Google's OAuth redirect landing
// back on the server, not an authenticated API call from our own client. The
// supervisor's identity (and which client started the flow) comes from
// `state`, which we set to "<uid>:<platform>" when building the consent URL
// above (see getCalendarAuthUrl) and Google echoes back unmodified —
// nothing else authenticates this request, so a stolen/guessed `state`
// could bind someone else's Google account to that supervisor's
// calendarCredentials doc. Acceptable here because the uid half is
// unguessable and the worst outcome is a failed/foreign calendar connection
// the supervisor would immediately notice, not account takeover or data
// exposure — same trust level examinerAccess.ts's token links already
// operate at.
export const handleCalendarCallback = async (req: AuthenticatedRequest, res: Response) => {
  const { code, state, error: oauthError } = req.query as { code?: string; state?: string; error?: string };
  const [supervisorId, platform] = (state ?? '').split(':');
  // mobile/app.json's "scheme" — opens the app straight to this screen when
  // installed (same mobile:// deep-link convention services/
  // notificationLinks.ts already uses for push/email links), simply fails
  // silently if it isn't, no store-page fallback, matching that precedent.
  const redirectBase = platform === 'mobile' ? 'mobile://supervisor/dashboard' : `${WEBSITE_URL}/supervisor/dashboard`;
  if (oauthError || !code || !supervisorId) {
    return res.redirect(`${redirectBase}?calendar=error`);
  }
  try {
    await handleCalendarOAuthCallback(code, supervisorId);
    return res.redirect(`${redirectBase}?calendar=connected`);
  } catch (error) {
    console.error('handleCalendarCallback error:', error);
    return res.redirect(`${redirectBase}?calendar=error`);
  }
};

export const disconnectCalendarHandler = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  try {
    await disconnectCalendar(supervisorId);
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('disconnectCalendarHandler error:', error);
    return res.status(500).json({ message: L(req, 'Failed to disconnect Google Calendar.', 'ניתוק יומן Google נכשל.') });
  }
};

// Grading goes through POST /api/projects/milestones/:milestoneId/grade
// (submitMilestoneGrade) — this file previously had its own duplicate
// gradeMilestone endpoint with no live caller; removed to avoid two
// divergent code paths for the same action.

// ─── PUT /api/supervisor/projects/:id ────────────────────────────────────────
// Only fields the mobile "edit project" form actually sends — a blind
// `{...req.body}` spread previously let a supervisor overwrite anything on
// their own project doc, including facultyId/supervisorId/status/enrolledStudentIds.
// `maxStudents` also lets a coordinator (see PROJECT_EDIT_COORDINATOR_ROLES
// below) fix a human-error student-count typo from the Active Projects tab.
const EDITABLE_PROJECT_FIELDS = [
  'titleHe', 'titleEn', 'descriptionHe', 'descriptionEn',
  'degreeType', 'projectType', 'requiredSkills', 'projectFileUrl', 'maxStudents',
] as const;

// A coordinator overseeing a faculty needs to be able to fix another
// supervisor's human-error typo (wrong title, wrong student count) on this
// same endpoint — previously ownership-only, so a coordinator got a flat
// 403 here regardless of scope. Mirrors the role set already gated on
// elsewhere for coordinator-tier project actions (coordinatorController.ts's
// COORDINATOR_ROLES), not getActiveProjects's narrower list, since this is a
// write action several of those roles legitimately need.
const PROJECT_EDIT_COORDINATOR_ROLES = ['coordinator', 'faculty_admin', 'administrative_secretary', 'system_admin'];

// Heads above the coordinator may fix only what a roster import left
// temporary — the placeholder title and the start date of an imported
// project in their scope (services/placeholderTitle.ts) — not other fields.
const PROJECT_IMPORT_FIX_HEAD_ROLES = ['grad_school_head', 'program_head', 'school_head', 'division_head', 'dean'];
const IMPORT_FIX_FIELDS = new Set(['titleHe', 'titleEn', 'projectStartDate']);

/** A start-date value from the edit form: yyyy-mm-dd (or a full ISO string).
 *  Noon UTC so no timezone shift moves it to the neighbouring day. */
function parseProjectStartDate(value: unknown): Date | null {
  const m = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d, 12, 0, 0));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date;
}

export const updateSupervisorProject = async (req: AuthenticatedRequest, res: Response) => {
  const requesterId = req.user?.uid;
  const { id: projectId } = req.params;
  const updateData: Record<string, unknown> = {};
  for (const field of EDITABLE_PROJECT_FIELDS) {
    if (req.body?.[field] !== undefined) updateData[field] = req.body[field];
  }
  // Both field names coexist in real data with no migration (supervisor-
  // created projects write `NumberOfStudents`, admin-created ones write
  // `maxStudents` — every read site already falls back `maxStudents ??
  // NumberOfStudents`) — keeping both in sync here, rather than picking one,
  // avoids adding a THIRD divergent value instead of resolving the existing one.
  if (updateData.maxStudents !== undefined) updateData.NumberOfStudents = updateData.maxStudents;
  // Eligibility requirements — editable after creation to fix a mistake.
  // Same normalization as createSupervisorProject; null clears the
  // project-wide minimums.
  if (req.body?.prerequisites !== undefined) updateData.prerequisites = normalizePrerequisites(req.body.prerequisites);
  if (req.body?.minAverageGrade !== undefined) updateData.minAverageGrade = normalizeMinAverageGrade(req.body.minAverageGrade);
  if (req.body?.minCreditPoints !== undefined) updateData.minCreditPoints = normalizeMinCreditPoints(req.body.minCreditPoints);
  // Fall / spring / summer only; '' or null clears it.
  if (req.body?.semester !== undefined) {
    const sem = validateProjectSemester(req.body.semester);
    if (!sem.ok) return res.status(400).json({ message: L(req, 'Semester must be fall, spring or summer.', 'הסמסטר חייב להיות סתיו, אביב או קיץ.') });
    updateData.semester = sem.value ?? admin.firestore.FieldValue.delete();
  }

  if (!requesterId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!projectId || typeof projectId !== 'string')
    return res.status(400).json({ message: L(req, 'Invalid projectId.', 'מזהה פרויקט לא תקין.') });

  // createSupervisorProject refuses an empty title outright; this endpoint
  // had no equivalent guard, so submitting the edit form with a title field
  // blank (e.g. while only touching description/skills) silently wiped an
  // already-enrolled project's title — the exact "Project column shows
  // blank" report from the Students Report tab.
  if (updateData.titleHe !== undefined && !String(updateData.titleHe).trim())
    return res.status(400).json({ message: L(req, 'Project title (Hebrew) cannot be empty.', 'כותרת הפרויקט (בעברית) לא יכולה להיות ריקה.') });
  if (updateData.titleEn !== undefined && !String(updateData.titleEn).trim())
    return res.status(400).json({ message: L(req, 'Project title (English) cannot be empty.', 'כותרת הפרויקט (באנגלית) לא יכולה להיות ריקה.') });

  try {
    const projectRef  = db.collection('projects').doc(projectId);
    const projectSnap = await projectRef.get();

    if (!projectSnap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    const projectData = projectSnap.data() ?? {};
    // Co-supervisors were previously locked out of editing their own
    // jointly-owned project — this check only ever recognized supervisorId.
    const isOwner = projectData.supervisorId === requesterId || projectData.secondarySupervisorId === requesterId;
    const inCoordinatorScope = hasAnyRole(req.user, PROJECT_EDIT_COORDINATOR_ROLES) && withinCoordinatorScope(req.user, {
      facultyId: projectData.facultyId ?? '',
      major: projectData.major || undefined,
      degreeLevel: projectData.degreeType || undefined,
      processType: projectData.projectType || undefined,
    });
    const projectScope = {
      facultyId: projectData.facultyId ?? '',
      major: projectData.major || undefined,
      degreeLevel: projectData.degreeType || undefined,
      processType: projectData.projectType || undefined,
    };
    const isHeadFixingImport = !isOwner && !inCoordinatorScope && projectData.importedFromRoster === true
      && hasAnyRole(req.user, PROJECT_IMPORT_FIX_HEAD_ROLES) && withinCoordinatorScope(req.user, projectScope);
    if (!isOwner && !inCoordinatorScope && !isHeadFixingImport)
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
    if (isHeadFixingImport) {
      const sent = [...Object.keys(updateData), ...(req.body?.projectStartDate !== undefined ? ['projectStartDate'] : [])];
      if (sent.some((k) => !IMPORT_FIX_FIELDS.has(k)))
        return res.status(403).json({ message: L(req, 'You can change only the title and start date of this project.', 'ניתן לשנות רק את שם הפרויקט ואת תאריך ההתחלה.') });
    }

    // Start date: only on a roster-imported project (the import may have
    // left it defaulted or missing). Never in the future; milestone due
    // dates are not recomputed — they no longer depend on it.
    if (req.body?.projectStartDate !== undefined) {
      if (projectData.importedFromRoster !== true)
        return res.status(400).json({ message: L(req, "This project's start date can't be changed.", 'לא ניתן לשנות את תאריך ההתחלה של פרויקט זה.') });
      const start = parseProjectStartDate(req.body.projectStartDate);
      if (!start) return res.status(400).json({ message: L(req, 'Start date is not a valid date.', 'תאריך ההתחלה אינו תקין.') });
      if (start.getTime() > Date.now() + 24 * 60 * 60 * 1000)
        return res.status(400).json({ message: L(req, 'Start date cannot be in the future.', 'תאריך ההתחלה לא יכול להיות בעתיד.') });
      updateData.projectStartDate = admin.firestore.Timestamp.fromDate(start);
      updateData.academicYear = academicYearOf(start);
      updateData.startDateMissing = admin.firestore.FieldValue.delete();
    }

    if (updateData.projectType === 'thesis' && projectData.projectType !== 'thesis')
      await assertMaySuperviseThesis([projectData.supervisorId, projectData.secondarySupervisorId], [projectData.facultyId]);

    // A real rename of the import's placeholder title lifts the final-
    // approval block; re-saving the placeholder text unchanged does not.
    if (projectData.titleIsPlaceholder === true && updateData.titleHe !== undefined
        && String(updateData.titleHe).trim() !== String(projectData.titleHe ?? '').trim()) {
      updateData.titleIsPlaceholder = admin.firestore.FieldValue.delete();
      updateData.titleRenamedFromPlaceholderBy = requesterId;
      updateData.titleRenamedFromPlaceholderAt = admin.firestore.FieldValue.serverTimestamp();
    }

    await projectRef.update({ ...updateData, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

    // ✅ Notify enrolled students that the project was updated
    const enrolledStudentIds: string[] = projectData.enrolledStudentIds ?? [];
    const titleHe = projectData.titleHe ?? '';
    const titleEn = projectData.titleEn ?? '';
    // "by your supervisor" is only accurate for the ownership path — a
    // coordinator fixing another supervisor's typo isn't the student's own
    // supervisor, so the notification stays role-agnostic whenever the edit
    // came from coordinator scope instead of ownership.
    const actorHe = isOwner ? 'על ידי המנחה' : isHeadFixingImport ? 'על ידי הסגל' : 'על ידי הרכז/ת';
    const actorEn = isOwner ? 'by your supervisor' : isHeadFixingImport ? 'by the staff' : 'by the coordinator';

    await Promise.all(enrolledStudentIds.map(async (studentId) => {
      await createNotification({
        recipientId:      studentId,
        type:             'project_updated',
        titleHe:          'פרויקט עודכן 📝',
        titleEn:          'Project Updated 📝',
        bodyHe:           `הפרויקט "${titleHe}" עודכן ${actorHe}.`,
        bodyEn:           `Your project "${titleEn}" was updated ${actorEn}.`,
        relatedProjectId: projectId,
      });

      const token = await getUserPushToken(studentId);
      if (token) {
        await sendPushNotification(
          token,
          '📝 Project Updated',
          `"${titleEn}" has been updated ${actorEn}.`,
          { projectId },
        );
      }
    }));

    return res.status(200).json({ success: true, message: 'Project updated successfully.' });
  } catch (error: any) {
    if (error instanceof ThesisSupervisorError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
    console.error('updateSupervisorProject Error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update project.', 'עדכון הפרויקט נכשל.') });
  }
};

// ─── GET /api/supervisor/examiner-recommendations ────────────────────────────
export const getSupervisorExaminerRecommendations = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });

  try {
    const snap = await db.collection('examinerRecommendations')
      .where('supervisorId', '==', supervisorId)
      .get();

    const recommendations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return res.status(200).json({ recommendations });
  } catch (error: any) {
    console.error('getSupervisorExaminerRecommendations error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load examiner recommendations.', 'טעינת המלצות הבוחנים נכשלה.') });
  }
};

// ─── POST /api/supervisor/examiner-recommendations ───────────────────────────
// Body: { projectId, projectTitleHe, projectTitleEn, recommendedExaminers }
// recommendedExaminers: Array<{ type: 'internal'|'external', internalUserId?, name, email, institution, expertise, priority, notes }>
// See mobile/components/modals/RecommendedExaminerModal.tsx for the exact shape.
export const createExaminerRecommendation = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });

  const { projectId, projectTitleHe, projectTitleEn, recommendedExaminers } = req.body;

  if (!projectId || typeof projectId !== 'string') {
    return res.status(400).json({ message: L(req, 'Missing projectId.', 'חסר מזהה פרויקט.') });
  }
  if (!Array.isArray(recommendedExaminers) || recommendedExaminers.length === 0) {
    return res.status(400).json({ message: L(req, 'At least one recommended examiner is required.', 'יש להזין לפחות בוחן מומלץ אחד.') });
  }

  try {
    const [projectSnap, supervisorSnap] = await Promise.all([
      db.collection('projects').doc(projectId).get(),
      db.collection('users').doc(supervisorId).get(),
    ]);
    if (!projectSnap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    if (projectSnap.data()?.supervisorId !== supervisorId && projectSnap.data()?.secondarySupervisorId !== supervisorId) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
    }

    const facultyId     = projectSnap.data()?.facultyId ?? req.user?.facultyId ?? '';
    const supervisorName = supervisorSnap.data()?.displayNameHe ?? supervisorSnap.data()?.displayName ?? '';

    const recRef = db.collection('examinerRecommendations').doc();
    await recRef.set({
      projectId,
      projectTitleHe: projectTitleHe ?? projectSnap.data()?.titleHe ?? '',
      projectTitleEn: projectTitleEn ?? projectSnap.data()?.titleEn ?? '',
      facultyId,
      supervisorId,
      supervisorName,
      recommendedExaminers,
      status:    'pending',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return res.status(201).json({ success: true, id: recRef.id });
  } catch (error: any) {
    console.error('createExaminerRecommendation error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit examiner recommendation.', 'שליחת המלצת הבוחן נכשלה.') });
  }
};

// ─── POST /api/supervisor/milestones/:id/staff-record ────────────────────────
// Only meaningful on a milestone whose template configured
// staffRecordMode === 'upload_or_form' (any milestone type — see
// MilestoneRowModal.tsx's staff-record section) — an official record the
// supervisor attaches alongside the student's own submission
// (fileUrls/submissionNote), stored under a separate `staffRecord` field so
// neither submission ever clobbers the other.
// Either a file is uploaded (see uploadMiddleware, reused from
// milestoneController.ts's own submit-milestone multer config) or a JSON
// `formData` body is sent — never both, file takes priority if present.
export const submitStaffRecord = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  const { id: milestoneId } = req.params;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!milestoneId || typeof milestoneId !== 'string') return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן דרך לא תקין.') });

  try {
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const data = milestoneSnap.data()!;

    if (data.staffRecordMode !== 'upload_or_form') {
      return res.status(400).json({ message: L(req, 'This milestone does not have a staff record configured.', 'לאבן דרך זו לא הוגדר רישום סגל.') });
    }
    if (data.supervisorId !== supervisorId && data.secondarySupervisorId !== supervisorId) {
      return res.status(403).json({ message: L(req, "Only this project's supervisor may submit a staff record.", 'רק המנחה של פרויקט זה רשאי/ת להגיש רישום סגל.') });
    }

    const files = ((req as any).files as Express.Multer.File[]) ?? [];

    if (files.length > 0) {
      const fileUrls: string[] = [];
      for (const file of files) {
        // L8: private (authenticated), see services/milestoneFiles.ts.
        fileUrls.push(await uploadPrivateMilestoneFile(file, 'staffRecords'));
      }
      await milestoneRef.update({
        staffRecord: { mode: 'upload', fileUrls, submittedBy: supervisorId, submittedAt: admin.firestore.FieldValue.serverTimestamp() },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } else {
      let formData: Record<string, unknown>;
      try {
        formData = typeof req.body?.formData === 'string' ? JSON.parse(req.body.formData) : req.body?.formData;
      } catch {
        return res.status(400).json({ message: L(req, 'Invalid formData.', 'נתוני הטופס לא תקינים.') });
      }
      if (!formData || typeof formData !== 'object') {
        return res.status(400).json({ message: L(req, 'Either a file or formData is required.', 'יש לצרף קובץ או למלא את הטופס.') });
      }
      const fields: FormFieldSpec[] = data.staffFormFields ?? [];
      // Locked fields (autoFill) are never typed by the supervisor — only the
      // client-derived display value exists, and it's never sent back (see
      // StaffRecordModal.tsx's handleSubmit) — so skip them here the same way
      // milestoneController.ts's submitMilestone does for studentFormFields.
      const missing = fields.filter((f) => f.required && !f.locked && (formData[f.key] === undefined || formData[f.key] === null || formData[f.key] === ''));
      if (missing.length > 0) {
        return res.status(400).json({ message: L(req, `Missing required field(s): ${missing.map((f) => f.labelEn).join(', ')}`, `חסרים שדות חובה: ${missing.map((f) => f.labelEn).join(', ')}`) });
      }
      await milestoneRef.update({
        staffRecord: { mode: 'form', formData, submittedBy: supervisorId, submittedAt: admin.firestore.FieldValue.serverTimestamp() },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // The research-proposal form is where a project's real title first
      // becomes known — propagate it onto the project doc itself so anything
      // reading project.titleHe/titleEn (e.g. the final-grade certificate)
      // doesn't need to reach into this milestone's staffRecord separately.
      // Keyed off milestone type (stable across faculties), not the label
      // ("הצעת מחקר" varies by faculty).
      if (data.type === 'research_proposal' && data.projectId
        && typeof formData.projectNameHe === 'string' && typeof formData.projectNameEn === 'string') {
        await db.collection('projects').doc(data.projectId).update({
          titleHe: formData.projectNameHe,
          titleEn: formData.projectNameEn,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }

    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('submitStaffRecord error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit staff record.', 'שליחת רישום הסגל נכשלה.') });
  }
};

// ─── POST /api/supervisor/milestones/:id/final-grade-decision ────────────────
// Body: { decision: 'approve' } | { decision: 'override', grade, reason }
// Only meaningful on a defense milestone whose template configured
// finalGradeComponents (the three-rubric workflow) — 'approve' finalizes the
// already-computed autoCalculatedFinalGrade directly (no further sign-off
// needed, since nothing changed); 'override' requires a mandatory reason and
// routes the proposed grade to whichever role resolveFinalGradeSignoffRole
// resolves to (the coordinator, for data_science) via decideGradeOverride in
// gradSchoolHeadController.ts — it does NOT finalize anything itself.
export const decideFinalGrade = async (req: AuthenticatedRequest, res: Response) => {
  const supervisorId = req.user?.uid;
  const { id: milestoneId } = req.params;
  const { decision, grade, reason } = req.body;
  // Per-student milestones (finalGradeComponents.perStudent) send an
  // override as { grades: { [studentId]: number } } — JSON body, or a
  // JSON string field when multipart.
  const gradesInput = typeof req.body.grades === 'string' ? (() => { try { return JSON.parse(req.body.grades); } catch { return null; } })() : req.body.grades;
  if (!supervisorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  if (!milestoneId || typeof milestoneId !== 'string') return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן דרך לא תקין.') });
  if (decision !== 'approve' && decision !== 'override') {
    return res.status(400).json({ message: L(req, 'decision must be "approve" or "override".', 'על ההחלטה להיות "approve" או "override".') });
  }

  try {
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const data = milestoneSnap.data()!;

    // Per-student evaluation forms may sit on any milestone type (e.g. the
    // Electrical M.Sc. project book) — the legacy three-rubric flow is
    // defense-only.
    if (!data.finalGradeComponents || (data.type !== 'defense' && !data.finalGradeComponents.perStudent)) {
      return res.status(400).json({ message: L(req, 'This milestone does not use the three-rubric final-grade workflow.', 'אבן דרך זו אינה משתמשת בתהליך הציון הסופי התלת-מדדי.') });
    }
    if (data.supervisorId !== supervisorId) {
      return res.status(403).json({ message: L(req, "Only this project's supervisor may decide on this milestone's final grade.", 'רק המנחה של פרויקט זה רשאי/ת להכריע בציון הסופי של אבן דרך זו.') });
    }
    if (data.autoCalculatedFinalGrade == null) {
      return res.status(400).json({ message: L(req, 'The automatic grade has not been computed yet — every evaluation must be submitted first.', 'הציון האוטומטי עדיין לא חושב — יש להגיש קודם את כל ההערכות.') });
    }
    if (data.gradeApproved) {
      return res.status(409).json({ message: L(req, 'This grade has already been finalized.', 'ציון זה כבר סוכם סופית.') });
    }
    if (data.gradeOverride?.status === 'pending') {
      return res.status(409).json({ message: L(req, 'A grade override is already pending coordinator review.', 'שינוי ציון כבר ממתין לבדיקת הרכז/ת.') });
    }

    // Both branches below now land on the coordinator's queue rather than
    // one self-finalizing — the manager's requirement is "I approve after
    // the supervisor's approval" for every grade, not just contested ones.
    // 'auto_confirmed' is structurally identical to a real override except
    // proposedGrade already equals autoCalculatedFinalGrade and reason is
    // omitted, so decideGradeOverride (gradSchoolHeadController.ts) needs no
    // changes at all — approve_override/keep_auto both yield the same number.
    let proposedGrade: number;
    let proposedGrades: Record<string, number> | undefined;
    let reasonTrimmed: string | undefined;
    let kind: 'auto_confirmed' | 'override';

    const perStudent = !!data.finalGradeComponents.perStudent;
    if (perStudent && decision === 'approve') {
      proposedGrades = { ...(data.autoCalculatedFinalGradeByStudent ?? {}) };
      proposedGrade = data.autoCalculatedFinalGrade;
      kind = 'auto_confirmed';
    } else if (perStudent) {
      const studentIds: string[] = data.studentIds ?? [];
      const parsed: Record<string, number> = {};
      for (const studentId of studentIds) {
        const g = Number(gradesInput?.[studentId]);
        if (!Number.isFinite(g) || g < 0 || g > 100) {
          return res.status(400).json({ message: L(req, 'Every student needs a grade between 0 and 100.', 'יש להזין לכל סטודנט ציון בין 0 ל-100.') });
        }
        parsed[studentId] = Math.round(g);
      }
      if (typeof reason !== 'string' || !reason.trim()) {
        return res.status(400).json({ message: L(req, 'A reason is required when changing the automatically calculated grade.', 'יש לציין נימוק בעת שינוי הציון המחושב אוטומטית.') });
      }
      proposedGrades = parsed;
      proposedGrade = averageGrade(parsed);
      reasonTrimmed = reason.trim();
      kind = 'override';
    } else if (decision === 'approve') {
      proposedGrade = data.autoCalculatedFinalGrade;
      kind = 'auto_confirmed';
    } else {
      const parsedGrade = Number(grade);
      if (!Number.isFinite(parsedGrade) || parsedGrade < 0 || parsedGrade > 100) {
        return res.status(400).json({ message: L(req, 'grade must be a number between 0 and 100.', 'הציון חייב להיות מספר בין 0 ל-100.') });
      }
      if (typeof reason !== 'string' || !reason.trim()) {
        return res.status(400).json({ message: L(req, 'A reason is required when changing the automatically calculated grade.', 'יש לציין נימוק בעת שינוי הציון המחושב אוטומטית.') });
      }
      proposedGrade = parsedGrade;
      reasonTrimmed = reason.trim();
      kind = 'override';
    }

    // Per-student forms: the supervisor's approval is the form's
    // "חתימת המנחה" line — digitally signed over the grades proposed.
    let decisionSignature: Awaited<ReturnType<typeof signEvaluation>> | undefined;
    if (perStudent && proposedGrades) {
      const signerSnap = await db.collection('users').doc(supervisorId).get();
      const signer = signerSnap.data() ?? {};
      decisionSignature = await signEvaluation({
        milestoneId, signerUid: supervisorId, signerName: signer.displayName || signer.displayNameHe || supervisorId,
        role: 'supervisor', positionHe: 'מנחה — אישור הציון', positionEn: 'Supervisor — grade approval',
        facultyId: signerFacultyFor(signer, data.facultyId ?? ''), scores: gradesAsSignedScores(proposedGrades),
      });
    }

    // Optional file attached alongside the decision (e.g. the signed final-
    // grade paper form, for the record) — never required, the decision
    // itself is what finalizes the grade. See uploadMiddleware (shared with
    // submitStaffRecord).
    const files = ((req as any).files as Express.Multer.File[]) ?? [];
    const fileUrls: string[] = [];
    for (const file of files) {
      // L8: private (authenticated), see services/milestoneFiles.ts.
      fileUrls.push(await uploadPrivateMilestoneFile(file, 'evaluationRecords'));
    }

    // Transaction, not a plain get()-then-update(): a double-click or client
    // retry sending two requests in quick succession could otherwise both
    // pass the gradeApproved/gradeOverride checks above (read before the
    // Cloudinary upload even started) and both create a 'pending' override —
    // duplicating the coordinator's review queue entry and notification. A
    // wasted upload for the loser is harmless; only this Firestore write
    // needs to be atomic.
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        const freshData = freshSnap.data() ?? {};
        if (freshData.gradeApproved) throw new Error('ALREADY_APPROVED');
        if (freshData.gradeOverride?.status === 'pending') throw new Error('ALREADY_PENDING');
        transaction.update(milestoneRef, {
          gradeOverride: {
            kind,
            proposedGrade,
            ...(proposedGrades ? { proposedGrades } : {}),
            ...(decisionSignature ? { signature: decisionSignature } : {}),
            ...(reasonTrimmed ? { reason: reasonTrimmed } : {}),
            ...(fileUrls.length > 0 ? { fileUrls } : {}),
            proposedBy: supervisorId,
            proposedAt: admin.firestore.FieldValue.serverTimestamp(),
            status: 'pending',
          },
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
    } catch (err: any) {
      if (err?.message === 'ALREADY_APPROVED') {
        return res.status(409).json({ message: L(req, 'This grade has already been finalized.', 'ציון זה כבר סוכם סופית.') });
      }
      if (err?.message === 'ALREADY_PENDING') {
        return res.status(409).json({ message: L(req, 'A grade override is already pending coordinator review.', 'שינוי ציון כבר ממתין לבדיקת הרכז/ת.') });
      }
      throw err;
    }

    await logAuditEvent({
      userId: supervisorId,
      userRole: req.user?.role ?? 'supervisor',
      action: kind === 'override' ? 'final_grade_override_proposed' : 'final_grade_approved_by_supervisor',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { autoCalculatedFinalGrade: data.autoCalculatedFinalGrade },
      newValue: { proposedGrade, ...(proposedGrades ? { proposedGrades } : {}), ...(reasonTrimmed ? { reason: reasonTrimmed } : {}) },
    });

    // A form that staff still have to sign goes to them first — the final
    // approver hears about it after the last signature (see formSignoffs.ts).
    const firstSignoffRole = nextFormSignoffRole(data);
    if (firstSignoffRole) {
      try {
        const project = (await db.collection('projects').doc(data.projectId ?? '').get()).data() ?? {};
        await notifyFormSignoffDue(milestoneId, data, project, firstSignoffRole);
      } catch (notifyErr) {
        console.error('decideFinalGrade: failed to notify form signer:', notifyErr);
      }
      return res.status(200).json({ success: true, status: 'pending_form_signatures' });
    }

    // Notify whoever resolveFinalGradeSignoffRole resolves to (the
    // coordinator, for data_science) that a grade is awaiting sign-off —
    // for every decision now, not just overrides.
    try {
      const projectSnap = await db.collection('projects').doc(data.projectId ?? '').get();
      const project = projectSnap.exists ? projectSnap.data()! : {};
      const scope = { facultyId: project.facultyId ?? data.facultyId ?? '' };
      const processType = deriveProcessType(project.degreeType, project.projectType);
      const signoffRole = await resolveFinalGradeSignoffRole(scope.facultyId, processType, project.major ?? null);
      const projectSupervisorIds = [project.supervisorId].filter(Boolean);
      // includeSystemAdmin: false — this list is used to send notifications,
      // and system_admin only wants system-detected errors/bugs or
      // feedback-tab messages, not routine sign-off traffic. See
      // resolveStaffForScope's doc comment.
      const uids = await resolveStaffForScope(signoffRole, scope, projectSupervisorIds, [], false);
      // signoffRole can resolve to several different concrete roles at once
      // (coordinator + administrative_secretary, say), and
      // unlike the fixed-role fan-outs elsewhere in this codebase, those
      // don't all land on the same screen for a sign-off task — each
      // recipient's own role has to be looked up to pick their destination.
      // Prefer signoffRole itself when the recipient actually holds it
      // (primary `role` or in `roles[]`) over their bare primary role — a
      // multi-role staff member (e.g. primary role 'supervisor', also
      // holding 'coordinator') can be matched into this fan-out via
      // resolveStaffForScope(signoffRole, ...) while their primary role
      // resolves to a different (or no) destination, same class of bug as
      // notify.ts's taskRoleCandidates fixes elsewhere — which is exactly
      // what passing taskRoleCandidates: [signoffRole] does there.
      //
      // Through notifyUser (not a bare Firestore add) so the approver also
      // gets email + push: an in-app-only notice meant a staff member who
      // doesn't open the system never learned a grade was waiting on them.
      const bodyHe = kind === 'override'
        ? `המנחה הציע לשנות את הציון המחושב (${data.autoCalculatedFinalGrade}) ל-${proposedGrade}.`
        : `המנחה אישר את הציון המחושב (${proposedGrade}) — ממתין לאישורך הסופי.`;
      const bodyEn = kind === 'override'
        ? `The supervisor proposed changing the computed grade (${data.autoCalculatedFinalGrade}) to ${proposedGrade}.`
        : `The supervisor confirmed the computed grade (${proposedGrade}) — awaiting your final sign-off.`;
      await Promise.all(uids.map((recipientId) => notifyUser({
        recipientId,
        type: 'final_grade_approval_due',
        inAppType: 'grade_override_pending',
        titleHe: kind === 'override' ? '⚖️ שינוי ציון ממתין לאישור' : '✅ ציון סופי ממתין לאישור',
        titleEn: kind === 'override' ? '⚖️ Grade Override Pending Approval' : '✅ Final Grade Pending Approval',
        bodyHe,
        bodyEn,
        // No grade on the lock screen.
        pushBodyHe: 'ציון סופי ממתין לאישורך.',
        pushBodyEn: 'A final grade is awaiting your approval.',
        relatedProjectId: data.projectId ?? null,
        relatedMilestoneId: milestoneId,
        taskKind: 'signoff',
        taskRoleCandidates: [signoffRole],
        emailData: {
          detail: { he: bodyHe, en: bodyEn },
          projectTitle: { he: project.titleHe || project.titleEn || '', en: project.titleEn || project.titleHe || '' },
          milestoneTitle: { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' },
        },
      }).catch((err) => console.error(`decideFinalGrade: notify ${recipientId} failed:`, err))));
    } catch (notifyErr) {
      console.error('decideFinalGrade: failed to notify signoff role:', notifyErr);
    }

    return res.status(200).json({ success: true, status: 'pending_coordinator_review' });
  } catch (error: any) {
    console.error('decideFinalGrade error:', error);
    return res.status(500).json({ message: L(req, 'Failed to record final-grade decision.', 'שמירת ההחלטה על הציון הסופי נכשלה.') });
  }
};