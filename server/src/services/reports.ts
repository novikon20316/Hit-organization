// src/services/reports.ts
//
// The reports suite from the requirements doc (section 12) — 9 named reports,
// all built on one shared "gather every non-closed engagement" pass so each
// report is a cheap shaping/filtering step rather than its own Firestore
// round-trip. Unlike the grad-school-head/program-head dashboards (which are
// masters-only), these cover every degree/process type — bachelor's included.

import { db } from '../config/firebase.js';
import { DEGREE_LENGTHS } from '../config/degreeLengths.js';
import { computeGraduationEligibleDate, programLengthYearsFor } from './accountDeletion.js';
import { examinerScoreFor } from './gradeEngine.js';
import { academicYearOf, academicYearToHebrew } from './hebrewYear.js';
import { milestonesOf, reportDetails, studentGrade, toIso, type ReportDetails } from './reportDetails.js';
import {
  computeMilestoneProgress,
  computeProjectProgress,
  facultyName,
  MilestoneDoc,
  STUCK_THRESHOLD_DAYS,
  isPastDue,
} from './studentProgress.js';
import { resolveMilestoneOrder } from './workflowTemplates.js';

const MILESTONE_DONE = new Set(['coordinator_approved', 'completed']);

/** Which step of their own process the student is on: 1 = the first
 *  milestone. Sorts the "Current Milestone" column by stage, not by name.
 *  Every milestone done → just past the last one, so finished students sort
 *  after those still at the last step. */
function currentMilestonePosition(milestones: MilestoneDoc[], currentType: string | null): number | null {
  if (!currentType) return null;
  const types: string[] = [];
  for (const m of milestones.slice().sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b))) {
    if (!types.includes(m.type)) types.push(m.type);
  }
  const idx = types.indexOf(currentType);
  if (idx < 0) return null;
  const allDone = milestones.length > 0 && milestones.every((m) => MILESTONE_DONE.has(m.status));
  return idx + 1 + (allDone ? 0.5 : 0);
}

export interface ReportFilters {
  facultyId?: string | undefined;
  /** Several faculties at once — a grad_school_head granted more than one
   *  faculty (see reportsController.ts's resolveFacultyScope). Takes
   *  precedence over `facultyId` when set. */
  facultyIds?: string[] | undefined;
  startYear?: number | undefined;
  degreeType?: string | undefined;   // 'bachelors' | 'masters'
  projectType?: string | undefined;  // 'project' | 'thesis'
  processStatus?: string | undefined; // project.status
  advisorId?: string | undefined;
  examinerId?: string | undefined;
  milestoneType?: string | undefined;
  overdueOnly?: boolean | undefined;
  /** Narrows to exactly one project — the administrative coordinator's
   *  project-first Reports flow (web/app/reports/AdminCoordinatorReportsFlow.tsx)
   *  picks a specific project before picking a report type, rather than
   *  filtering across her whole scope. */
  projectId?: string | undefined;
  /** Narrows to a hand-picked set of projects — system_admin's own
   *  project-first flow (web/app/reports/SystemAdminReportsFlow.tsx) lets her
   *  check off several projects/theses before running a report, rather than
   *  the single-project picker above. Takes precedence over `projectId` when
   *  both are somehow present. */
  projectIds?: string[] | undefined;
  /** Caller-scope check on each raw project doc — set for coordinator-tier
   *  callers (reportsController.ts's resolveFacultyScope), whose
   *  coordinatorScopes can narrow by major/degree, which the facultyId
   *  query filters above can't express. */
  projectFilter?: ((project: FirebaseFirestore.DocumentData) => boolean) | undefined;
}

/** When the student started their studies, as far as the system knows. A
 *  student imported mid-project (roster upload) has programStartDate = the
 *  day their record was made, so the project's real start date from the file
 *  is used when it is earlier. programStartDate itself stays as it is: the
 *  automatic account deletion (accountDeletion.ts) counts from it. */
export function studentStart(
  student: FirebaseFirestore.DocumentData | undefined,
  project: FirebaseFirestore.DocumentData,
): { date: Date | null; fromProject: boolean } {
  const own: Date | null = student?.programStartDate?.toDate?.() ?? student?.createdAt?.toDate?.() ?? null;
  const projectStart: Date | null = student && project.importedFromRoster === true
    ? project.projectStartDate?.toDate?.() ?? null : null;
  return projectStart && (!own || projectStart < own) ? { date: projectStart, fromProject: true } : { date: own, fromProject: false };
}

export interface EngagementRecord {
  studentId: string;
  studentName: string;
  studentIdNumber: string | null;
  facultyId: string;
  facultyNameHe: string;
  facultyNameEn: string;
  degreeType: string;
  projectType: string;
  major: string;
  yearOfStudy: number | null;
  startYear: number | null;
  startYearHebrew: string | null;
  /** When the student started (see studentStart) — ISO. */
  studentStartDate: string | null;
  advisorId: string;
  advisorName: string;
  secondaryAdvisorId: string | null;
  secondaryAdvisorName: string | null;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  projectStatus: string;
  milestones: MilestoneDoc[];
  currentMilestoneType: string | null;
  currentMilestoneNameHe: string;
  currentMilestoneNameEn: string;
  /** 1-based step of the current milestone in the student's process (see currentMilestonePosition). */
  currentMilestoneOrder: number | null;
  enteredStageAt: string | null;
  daysInStage: number;
  /** Days since the project/thesis started (clock pauses excluded). */
  daysInProject: number | null;
  /** Why the project is frozen, if it is: 'withdrew' | 'stopped_studies'
   *  (the student left — studentWithdrawalController.ts). */
  projectFrozen: string | null;
  isOverdue: boolean;
  isStuck: boolean;
  isClosed: boolean;
  /** The deadline clock is paused right now (leave, reserve duty…). */
  clockPaused: boolean;
  finalGrade: number | null;
}

const CLOSED_STATUSES = new Set(['completed', 'withdrawn', 'admin_closed']);

/**
 * The shared base pass — every project not yet formally closed, joined with
 * its students, advisor(s), and milestones. Persistence requirement (section
 * 2 of the requirements doc): a case file must not disappear from reports
 * due to a year-rollover/registration-status mechanism — this queries the
 * `projects` collection directly and never touches academic-year state.
 *
 * `details` adds the values behind the reports' optional columns (see
 * reportDetails.ts) and loads the defense examiners' names for them — off by
 * default, since the project picker re-runs this on every filter change.
 */
export async function gatherEngagements(
  filters: ReportFilters = {}, options: { details?: boolean } = {},
): Promise<(EngagementRecord & { [detail: string]: unknown })[]> {
  let projectsQuery: FirebaseFirestore.Query = db.collection('projects');
  if (filters.facultyIds) projectsQuery = projectsQuery.where('facultyId', 'in', filters.facultyIds);
  else if (filters.facultyId) projectsQuery = projectsQuery.where('facultyId', '==', filters.facultyId);
  if (filters.advisorId) projectsQuery = projectsQuery.where('supervisorId', '==', filters.advisorId);
  if (filters.processStatus) projectsQuery = projectsQuery.where('status', '==', filters.processStatus);

  const projectsSnap = await projectsQuery.get();
  let projects = projectsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as any));
  if (filters.projectFilter) projects = projects.filter(filters.projectFilter);

  // degreeType/projectType filtering happens in-memory, not via Firestore
  // .where() — a project can now be open to more than one of each
  // (degreeTypes/projectTypes arrays), and Firestore only allows one
  // array-contains clause per query, which facultyId/advisorId/processStatus
  // above may already be competing for. `?? [scalar]` keeps this correct
  // against pre-migration projects that only ever had the single scalar
  // field.
  if (filters.degreeType) {
    const wanted = filters.degreeType;
    projects = projects.filter((p) => (p.degreeTypes ?? (p.degreeType ? [p.degreeType] : [])).includes(wanted));
  }
  if (filters.projectType) {
    const wanted = filters.projectType;
    projects = projects.filter((p) => (p.projectTypes ?? (p.projectType ? [p.projectType] : [])).includes(wanted));
  }
  if (filters.projectIds && filters.projectIds.length > 0) {
    const idSet = new Set(filters.projectIds);
    projects = projects.filter((p) => idSet.has(p.id));
  } else if (filters.projectId) {
    projects = projects.filter((p) => p.id === filters.projectId);
  }

  if (projects.length === 0) return [];

  const projectIds = projects.map((p) => p.id);

  // Firestore 'in' queries cap at 30 values — chunk if this ever grows past that.
  const milestonesByProject: Record<string, MilestoneDoc[]> = {};
  for (let i = 0; i < projectIds.length; i += 30) {
    const chunk = projectIds.slice(i, i + 30);
    const milestonesSnap = await db.collection('milestones').where('projectId', 'in', chunk).get();
    milestonesSnap.docs.forEach((doc) => {
      const data = doc.data();
      const pid = data.projectId;
      if (!milestonesByProject[pid]) milestonesByProject[pid] = [];
      milestonesByProject[pid].push({ id: doc.id, ...data } as MilestoneDoc);
    });
  }

  // Batch-fetch every identity (students + advisors) referenced.
  const userIds = new Set<string>();
  projects.forEach((p) => {
    if (p.supervisorId) userIds.add(p.supervisorId);
    if (p.secondarySupervisorId) userIds.add(p.secondarySupervisorId);
    (p.enrolledStudentIds ?? []).forEach((id: string) => userIds.add(id));
    if (options.details) {
      (milestonesByProject[p.id] ?? []).forEach((m) => {
        if (m.type === 'defense') (m.examinerIds ?? []).forEach((id) => userIds.add(id));
      });
    }
  });
  const userSnaps = await Promise.all([...userIds].map((id) => db.collection('users').doc(id).get()));
  const usersById: Record<string, FirebaseFirestore.DocumentData> = {};
  userSnaps.forEach((snap) => { if (snap.exists) usersById[snap.id] = snap.data()!; });

  const records: (EngagementRecord & { [detail: string]: unknown })[] = [];

  for (const project of projects) {
    const isClosed = CLOSED_STATUSES.has(project.status);
    const projectMilestones = milestonesByProject[project.id] ?? [];
    const progress = computeProjectProgress(projectMilestones, project);
    const fname = facultyName(project.facultyId ?? '');
    const advisor = project.supervisorId ? usersById[project.supervisorId] : undefined;
    const secondaryAdvisor = project.secondarySupervisorId ? usersById[project.secondarySupervisorId] : undefined;

    if (filters.examinerId) {
      const defenseMs = projectMilestones.find((m) => m.type === 'defense');
      if (!defenseMs || !(defenseMs.examinerIds ?? []).includes(filters.examinerId)) continue;
    }
    if (filters.milestoneType && progress.current?.type !== filters.milestoneType) continue;
    if (filters.overdueOnly && !progress.isOverdue) continue;

    const studentIds: string[] = project.enrolledStudentIds ?? [];
    const studentEntries = studentIds.length > 0 ? studentIds : [null]; // initiation-stage projects may have no student yet

    for (const studentId of studentEntries) {
      const student = studentId ? usersById[studentId] : undefined;
      const start = studentStart(student, project);
      const startYear = start.date?.getFullYear() ?? null;
      if (filters.startYear && startYear !== filters.startYear) continue;

      // Each student in a group has their own milestones and grade.
      const finalGrade = studentGrade(milestonesOf(projectMilestones, studentId).find((m) => m.type === 'defense'), studentId);
      const details: ReportDetails = options.details
        ? reportDetails({
            project, studentId, student, advisor, secondaryAdvisor, usersById,
            milestones: projectMilestones, currentType: progress.current?.type ?? null,
          })
        : {};

      records.push({
        ...details,
        studentId: studentId ?? '',
        studentName: student?.displayName ?? (studentId ? 'Unknown' : ''),
        studentIdNumber: student?.studentId ?? null,
        facultyId: project.facultyId ?? '',
        facultyNameHe: fname.he,
        facultyNameEn: fname.en,
        degreeType: project.degreeType ?? '',
        projectType: project.projectType ?? '',
        major: student?.major ?? '',
        yearOfStudy: student?.yearOfStudy ?? null,
        startYear,
        // A project date can fall in February: that is still the academic
        // year that began the autumn before.
        startYearHebrew: start.date ? academicYearToHebrew(start.fromProject ? academicYearOf(start.date) : String(startYear)) : null,
        studentStartDate: start.date?.toISOString() ?? null,
        advisorId: project.supervisorId ?? '',
        advisorName: advisor?.displayName ?? (project.supervisorId ? 'Unknown' : 'Unassigned'),
        secondaryAdvisorId: project.secondarySupervisorId ?? null,
        secondaryAdvisorName: secondaryAdvisor?.displayName ?? null,
        projectId: project.id,
        projectTitleHe: project.titleHe ?? '',
        projectTitleEn: project.titleEn ?? '',
        projectStatus: project.status ?? '',
        milestones: projectMilestones,
        currentMilestoneType: progress.current?.type ?? null,
        currentMilestoneNameHe: progress.current?.nameHe ?? '',
        currentMilestoneNameEn: progress.current?.nameEn ?? '',
        currentMilestoneOrder: currentMilestonePosition(
          studentId ? milestonesOf(projectMilestones, studentId) : projectMilestones,
          progress.current?.type ?? null,
        ),
        enteredStageAt: null,
        daysInStage: progress.daysInStage,
        daysInProject: progress.daysInProject,
        projectFrozen: typeof project.frozenReason === 'string' ? project.frozenReason : null,
        isOverdue: progress.isOverdue,
        isStuck: progress.isStuck,
        isClosed,
        clockPaused: progress.isActivelyPaused,
        finalGrade,
      });
    }
  }

  return records;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Full status report
// ─────────────────────────────────────────────────────────────────────────────
// Every student in scope, active or not: closed projects stay in (their
// students show as completed/inactive), and students who haven't picked a
// supervisor/project or thesis yet get a row of their own. `studentStatus`
// says which (reportColumns.ts's STUDENT_STATUS_COLUMN).
const INACTIVE_PROJECT_STATUSES = new Set(['withdrawn', 'admin_closed']);

export async function fullStatusReport(filters: ReportFilters) {
  const records = await gatherEngagements(filters, { details: true });
  const accountActive = await accountActiveById(records.map((r) => r.studentId).filter(Boolean));
  const rows: Record<string, unknown>[] = records.map((r) => ({
    ...r,
    // Withdrew / stopped studies first: those accounts are also inactive.
    studentStatus: r.studentId && accountActive[`w:${r.studentId}`] ? accountActive[`w:${r.studentId}`]
      : r.studentId && accountActive[r.studentId] === false ? 'inactive'
      : r.projectStatus === 'completed' ? 'completed'
      : INACTIVE_PROJECT_STATUSES.has(r.projectStatus) ? 'inactive'
      : 'active',
  }));
  return [...rows, ...(await studentsWithoutProject(filters))];
}

/** id → account active; `w:${id}` → 'withdrew' | 'stopped_studies' when the
 *  student left (studentWithdrawalController.ts). */
async function accountActiveById(ids: string[]): Promise<Record<string, any>> {
  const unique = [...new Set(ids)];
  const snaps = unique.length > 0 ? await db.getAll(...unique.map((id) => db.collection('users').doc(id))) : [];
  const out: Record<string, any> = {};
  for (const s of snaps) {
    if (!s.exists) continue;
    out[s.id] = s.data()!.isActive !== false;
    const kind = s.data()!.studentWithdrawal?.kind;
    if (kind) out[`w:${s.id}`] = kind;
  }
  return out;
}

/** Students in the caller's scope who are on no project at all (any status). */
async function studentsWithoutProject(filters: ReportFilters): Promise<Record<string, unknown>[]> {
  // These filters describe a project the student doesn't have.
  if (filters.advisorId || filters.examinerId || filters.milestoneType || filters.processStatus || filters.overdueOnly || filters.projectType) {
    return [];
  }
  const [studentsSnap, projectsSnap] = await Promise.all([
    db.collection('users').where('role', '==', 'student').get(),
    db.collection('projects').select('enrolledStudentIds').get(),
  ]);
  const enrolled = new Set<string>();
  projectsSnap.docs.forEach((d) => ((d.data().enrolledStudentIds ?? []) as string[]).forEach((id) => enrolled.add(id)));

  const rows: Record<string, unknown>[] = [];
  for (const doc of studentsSnap.docs) {
    if (enrolled.has(doc.id)) continue;
    const u = doc.data();
    const facultyId: string = u.facultyId ?? '';
    if (filters.facultyIds ? !filters.facultyIds.includes(facultyId) : filters.facultyId && facultyId !== filters.facultyId) continue;
    if (filters.degreeType && u.degreeType !== filters.degreeType) continue;
    if (filters.projectFilter && !filters.projectFilter({ facultyId, major: u.major, degreeType: u.degreeType })) continue;
    const startYear: number | null = u.programStartDate?.toDate?.()?.getFullYear?.() ?? u.createdAt?.toDate?.()?.getFullYear?.() ?? null;
    if (filters.startYear && startYear !== filters.startYear) continue;
    const fname = facultyName(facultyId);
    rows.push({
      studentId: doc.id,
      studentName: u.displayName ?? '',
      studentIdNumber: u.studentId ?? null,
      studentEmail: u.email ?? null,
      studentStatus: u.studentWithdrawal?.kind ?? (u.isActive === false ? 'inactive' : 'no_project'),
      facultyId,
      facultyNameHe: fname.he,
      facultyNameEn: fname.en,
      degreeType: u.degreeType ?? '',
      projectType: u.track ?? '',
      major: u.major ?? '',
      specialization: u.specialization ?? null,
      yearOfStudy: u.yearOfStudy ?? null,
      accumulatedCredits: typeof u.accumulatedCredits === 'number' ? u.accumulatedCredits : null,
      startYear,
      startYearHebrew: startYear != null ? academicYearToHebrew(String(startYear)) : null,
      advisorId: '',
      advisorName: '',
      projectId: '',
      projectTitleHe: '',
      projectTitleEn: '',
      projectStatus: '',
      isOverdue: false,
      isStuck: false,
      isClosed: false,
      finalGrade: null,
    });
  }
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. No advisor / topic report — stuck in initiation
// ─────────────────────────────────────────────────────────────────────────────
export async function noAdvisorReport(filters: ReportFilters) {
  const records = await gatherEngagements(filters, { details: true });
  return records.filter((r) => !r.isClosed && (!r.advisorId || !r.projectTitleHe) && r.daysInStage > STUCK_THRESHOLD_DAYS);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Proposal / project delay report
// ─────────────────────────────────────────────────────────────────────────────
export async function proposalDelayReport(filters: ReportFilters) {
  const records = await gatherEngagements(filters, { details: true });
  return records.filter((r) =>
    !r.isClosed &&
    r.currentMilestoneType === 'research_proposal' &&
    (r.isOverdue || r.daysInStage > STUCK_THRESHOLD_DAYS)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Examiner tracking report
// ─────────────────────────────────────────────────────────────────────────────
export interface ExaminerTrackingRow {
  examinerName: string;
  examinerType: 'internal' | 'external';
  studentName: string;
  projectTitle: string;
  invitedAt: string | null;
  acceptedAt: string | null;
  submittedAt: string | null;
  daysElapsed: number | null;
  opinionStatus: 'pending' | 'accepted' | 'declined' | 'submitted';
  exceptionLevel: 'none' | 'warning' | 'overdue';
  /** The student's and project's own columns, when they're known. */
  [detail: string]: unknown;
}

export async function examinerTrackingReport(filters: ReportFilters): Promise<ExaminerTrackingRow[]> {
  const rows: ExaminerTrackingRow[] = [];
  const now = Date.now();
  const engagements = await gatherEngagements(filters, { details: true });

  // External examiners — examinerTokens carries the full timeline.
  const tokensSnap = await db.collection('examinerTokens').get();

  // Batch-fetch every referenced project up front (Promise.all) instead of
  // one sequential await per token inside the loop below — the previous
  // per-token round-trip meant a facultyId-filtered report with N tokens
  // took N sequential round-trips instead of one parallel batch.
  const projectFacultyById: Record<string, string | undefined> = {};
  const projectDegreesById: Record<string, string[]> = {};
  const projectInScopeById: Record<string, boolean> = {};
  if (filters.facultyId || filters.facultyIds || filters.degreeType || filters.projectFilter) {
    const projectIds = new Set<string>();
    tokensSnap.docs.forEach((doc) => {
      const pid = doc.data().projectId;
      if (pid) projectIds.add(pid);
    });
    const projectSnaps = await Promise.all([...projectIds].map((id) => db.collection('projects').doc(id).get()));
    projectSnaps.forEach((snap) => {
      if (!snap.exists) return;
      const p = snap.data()!;
      projectFacultyById[snap.id] = p.facultyId;
      projectDegreesById[snap.id] = p.degreeTypes ?? (p.degreeType ? [p.degreeType] : []);
      projectInScopeById[snap.id] = filters.projectFilter ? filters.projectFilter(p) : true;
    });
  }

  const tokenProjectIdFilter = filters.projectIds && filters.projectIds.length > 0
    ? new Set(filters.projectIds)
    : filters.projectId ? new Set([filters.projectId]) : null;

  for (const doc of tokensSnap.docs) {
    const t = doc.data();
    if (filters.facultyIds) {
      if (!filters.facultyIds.includes(projectFacultyById[t.projectId] ?? '')) continue;
    } else if (filters.facultyId && projectFacultyById[t.projectId] !== filters.facultyId) continue;
    if (filters.degreeType && !(projectDegreesById[t.projectId] ?? []).includes(filters.degreeType)) continue;
    if (tokenProjectIdFilter && !tokenProjectIdFilter.has(t.projectId)) continue;
    if (filters.projectFilter && !projectInScopeById[t.projectId]) continue;
    const invitedAt = t.createdAt ? new Date(t.createdAt) : null;
    const daysElapsed = invitedAt ? Math.floor((now - invitedAt.getTime()) / 86_400_000) : null;
    const expiresAt = t.expiresAt ? new Date(t.expiresAt) : null;
    const exceptionLevel: ExaminerTrackingRow['exceptionLevel'] =
      t.status === 'submitted' ? 'none' :
      expiresAt && now > expiresAt.getTime() ? 'overdue' :
      expiresAt && (expiresAt.getTime() - now) < 7 * 86_400_000 ? 'warning' : 'none';

    // An invitation only names its student, so it takes that student's
    // columns on an exact name match within the project, never a teammate's.
    const engagement = engagements.find((r) => r.projectId === t.projectId && !!t.studentName && r.studentName === t.studentName);
    rows.push({
      ...engagement,
      examinerName: t.examinerName ?? 'Unknown',
      examinerType: 'external',
      studentName: t.studentName ?? '',
      projectTitle: t.thesisTitle ?? '',
      invitedAt: t.createdAt ?? null,
      acceptedAt: t.acceptedAt ?? null,
      submittedAt: t.submittedAt ?? null,
      daysElapsed,
      opinionStatus: t.status ?? 'pending',
      exceptionLevel,
    });
  }

  // Internal examiners — no invite/accept timeline exists (direct assignment),
  // shown with what's actually available: assignment + grading state.
  const userIds = new Set<string>();
  engagements.forEach((r) => {
    r.milestones.forEach((m) => (m.examinerIds ?? []).forEach((id) => userIds.add(id)));
  });
  const userSnaps = await Promise.all([...userIds].map((id) => db.collection('users').doc(id).get()));
  const usersById: Record<string, string> = {};
  userSnaps.forEach((s) => { if (s.exists) usersById[s.id] = s.data()?.displayName ?? 'Unknown'; });

  for (const r of engagements) {
    const defenseMs = r.milestones.find((m) => m.type === 'defense');
    if (!defenseMs) continue;
    (defenseMs.examinerIds ?? []).forEach((eid, idx) => {
      if (filters.examinerId && eid !== filters.examinerId) return;
      const score = examinerScoreFor(defenseMs, eid, idx);
      rows.push({
        ...r,
        examinerName: usersById[eid] ?? 'Unknown',
        examinerType: 'internal',
        studentName: r.studentName,
        projectTitle: r.projectTitleHe || r.projectTitleEn,
        invitedAt: null,
        acceptedAt: null,
        submittedAt: score != null ? toIso(defenseMs.gradedAt) : null,
        daysElapsed: r.daysInStage,
        opinionStatus: score != null ? 'submitted' : 'pending',
        exceptionLevel: score == null && r.isOverdue ? 'overdue' : 'none',
      });
    });
  }

  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Missing items for degree closure report
// ─────────────────────────────────────────────────────────────────────────────
export interface ClosureGapRow extends EngagementRecord {
  missing: string[];
}

export async function missingForClosureReport(filters: ReportFilters): Promise<ClosureGapRow[]> {
  const records = await gatherEngagements(filters, { details: true });
  const rows: ClosureGapRow[] = [];

  for (const r of records) {
    if (r.isClosed) continue;
    const defenseMs = r.milestones.find((m) => m.type === 'defense');
    if (!defenseMs) continue;
    const graded = defenseMs.status === 'graded' || defenseMs.status === 'coordinator_approved';
    if (!graded) continue; // hasn't reached judging/defense completion yet — not this report's concern

    const missing: string[] = [];
    if ((defenseMs as any).finalGrade == null) missing.push('final_grade');
    if (!(defenseMs as any).gradeApproved) missing.push('grade_approval');
    if ((defenseMs as any).michlolTransferStatus !== 'transferred') missing.push('michlol_transfer');
    if (defenseMs.status !== 'coordinator_approved') missing.push('coordinator_closure');

    if (missing.length > 0) rows.push({ ...r, missing });
  }
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Stuck students report
// ─────────────────────────────────────────────────────────────────────────────
export interface StuckSummaryRow {
  milestoneType: string;
  total: number;
  exceededThreshold: number;
}

export async function stuckStudentsReport(filters: ReportFilters): Promise<{ threshold: number; byMilestone: StuckSummaryRow[]; students: EngagementRecord[] }> {
  const records = (await gatherEngagements(filters, { details: true })).filter((r) => !r.isClosed);
  const byMilestoneMap: Record<string, StuckSummaryRow> = {};

  for (const r of records) {
    const type = r.currentMilestoneType ?? 'unknown';
    if (!byMilestoneMap[type]) byMilestoneMap[type] = { milestoneType: type, total: 0, exceededThreshold: 0 };
    byMilestoneMap[type].total++;
    if (r.isStuck) byMilestoneMap[type].exceededThreshold++;
  }

  return {
    threshold: STUCK_THRESHOLD_DAYS,
    byMilestone: Object.values(byMilestoneMap),
    students: records.filter((r) => r.isStuck),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Statute-year exceedance report
// ─────────────────────────────────────────────────────────────────────────────
export interface StatuteRow extends EngagementRecord {
  programStartDate: string | null;
  expectedCompletionDate: string;
  yearsOverdue: number;
}

export async function statuteYearExceedanceReport(filters: ReportFilters): Promise<StatuteRow[]> {
  const records = (await gatherEngagements(filters, { details: true })).filter((r) => !r.isClosed && r.studentId);
  const now = new Date();

  const rows: StatuteRow[] = [];
  for (const r of records) {
    if (!r.studentStartDate) continue;
    const programStartDate = new Date(r.studentStartDate);
    const years = programLengthYearsFor(r.degreeType || null, r.major || null);
    // Statute limit here is the plain expected duration — deliberately NOT the
    // conservative +1-year buffer accountDeletion.ts uses for auto-deletion
    // safety; this report should surface exceedance as soon as it's real.
    const expectedCompletion = new Date(programStartDate);
    expectedCompletion.setFullYear(expectedCompletion.getFullYear() + years);
    if (now <= expectedCompletion) continue;

    const yearsOverdue = (now.getTime() - expectedCompletion.getTime()) / (365.25 * 86_400_000);
    rows.push({
      ...r,
      programStartDate: programStartDate.toISOString(),
      expectedCompletionDate: expectedCompletion.toISOString(),
      yearsOverdue: Math.round(yearsOverdue * 10) / 10,
    });
  }
  return rows.sort((a, b) => b.yearsOverdue - a.yearsOverdue);
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Advising / examining load report
// ─────────────────────────────────────────────────────────────────────────────
export interface LoadRow {
  personId: string;
  personName: string;
  role: 'advisor' | 'examiner';
  activeCount: number;
  pendingReviewCount: number;
  email: string | null;
  studentCount: number;
  projectCount: number;
  bachelorsCount: number;
  mastersCount: number;
  thesisCount: number;
  finalProjectCount: number;
  overdueCount: number;
  stuckCount: number;
}

/** How one person's students and projects break down. */
function loadBreakdown(records: EngagementRecord[]) {
  const count = (test: (r: EngagementRecord) => boolean) => records.filter(test).length;
  return {
    studentCount: new Set(records.map((r) => r.studentId).filter(Boolean)).size,
    projectCount: new Set(records.map((r) => r.projectId)).size,
    bachelorsCount: count((r) => r.degreeType === 'bachelors'),
    mastersCount: count((r) => r.degreeType === 'masters'),
    thesisCount: count((r) => r.projectType === 'thesis'),
    finalProjectCount: count((r) => r.projectType === 'project'),
    overdueCount: count((r) => r.isOverdue),
    stuckCount: count((r) => r.isStuck),
  };
}

export async function loadReport(filters: ReportFilters): Promise<LoadRow[]> {
  const records = (await gatherEngagements(filters)).filter((r) => !r.isClosed);
  const byAdvisor: Record<string, { name: string; count: number }> = {};
  const byExaminer: Record<string, { name: string; active: number; pending: number }> = {};
  const recordsByAdvisor: Record<string, EngagementRecord[]> = {};
  const recordsByExaminer: Record<string, EngagementRecord[]> = {};

  const userIds = new Set<string>();
  records.forEach((r) => r.milestones.forEach((m) => (m.examinerIds ?? []).forEach((id) => userIds.add(id))));
  records.forEach((r) => { if (r.advisorId) userIds.add(r.advisorId); });
  const userSnaps = await Promise.all([...userIds].map((id) => db.collection('users').doc(id).get()));
  const usersById: Record<string, string> = {};
  const emailsById: Record<string, string | null> = {};
  userSnaps.forEach((s) => {
    if (!s.exists) return;
    usersById[s.id] = s.data()?.displayName ?? 'Unknown';
    emailsById[s.id] = s.data()?.email ?? null;
  });

  for (const r of records) {
    if (r.advisorId) {
      if (!byAdvisor[r.advisorId]) byAdvisor[r.advisorId] = { name: r.advisorName, count: 0 };
      byAdvisor[r.advisorId]!.count++;
      (recordsByAdvisor[r.advisorId] ??= []).push(r);
    }
    const defenseMs = r.milestones.find((m) => m.type === 'defense');
    if (defenseMs) {
      (defenseMs.examinerIds ?? []).forEach((eid, idx) => {
        const score = examinerScoreFor(defenseMs, eid, idx);
        if (!byExaminer[eid]) byExaminer[eid] = { name: usersById[eid] ?? 'Unknown', active: 0, pending: 0 };
        if (score != null) byExaminer[eid]!.active++;
        else byExaminer[eid]!.pending++;
        (recordsByExaminer[eid] ??= []).push(r);
      });
    }
  }

  const rows: LoadRow[] = [];
  Object.entries(byAdvisor).forEach(([id, v]) => rows.push({ personId: id, personName: v.name, role: 'advisor', activeCount: v.count, pendingReviewCount: 0, email: emailsById[id] ?? null, ...loadBreakdown(recordsByAdvisor[id] ?? []) }));
  Object.entries(byExaminer).forEach(([id, v]) => rows.push({ personId: id, personName: v.name, role: 'examiner', activeCount: v.active, pendingReviewCount: v.pending, email: emailsById[id] ?? null, ...loadBreakdown(recordsByExaminer[id] ?? []) }));
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. Repository report — completed/graduated works
// ─────────────────────────────────────────────────────────────────────────────
export interface RepositoryRow extends EngagementRecord {
  completedAt: string | null;
}

export async function repositoryReport(filters: ReportFilters): Promise<RepositoryRow[]> {
  const records = await gatherEngagements(filters, { details: true });
  return records
    .filter((r) => r.isClosed || r.milestones.some((m) => m.type === 'defense' && m.status === 'coordinator_approved'))
    .map((r) => ({
      ...r,
      completedAt: toIso(milestonesOf(r.milestones, r.studentId).find((m) => m.type === 'defense')?.coordinatorApprovedAt),
    }));
}

// ─────────────────────────────────────────────────────────────────────────────
// 10. Grade export report — PLACEHOLDER: name/description not yet supplied by
// the user (see the project-excel-import-export-scope memory / the "Maklol
// grade export" note). Fields are finalized per the user's spec: Full Name,
// ID, Project/Thesis name, Supervisor's Name, Year (Hebrew calendar only —
// startYear is a plain Gregorian year, converted via academicYearToHebrew,
// same offset trick it uses for academicYear strings), Status, Grade.
// ─────────────────────────────────────────────────────────────────────────────
export async function gradeExportReport(filters: ReportFilters): Promise<EngagementRecord[]> {
  return (await gatherEngagements(filters, { details: true })).filter((r) => r.studentId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Project picker — feeds the administrative coordinator's project-first
// Reports flow (web/app/reports/AdminCoordinatorReportsFlow.tsx): she picks
// one of her projects first, then which of the 10 reports to run for it.
// One row per PROJECT, not per enrolled student — gatherEngagements already
// expands to one row per student, so this just dedupes back down by
// projectId (first student's record stands in for the project's own
// scope-relevant fields, which don't vary by student).
// ─────────────────────────────────────────────────────────────────────────────
export interface ProjectListRow {
  id: string;
  projectTitleHe: string;
  projectTitleEn: string;
  advisorName: string;
  startYearHebrew: string | null;
  /** For the Reports screen's project table. */
  studentNames: string[];
  projectType: string;
  projectStatus: string;
}

export async function projectListReport(filters: ReportFilters): Promise<ProjectListRow[]> {
  const records = await gatherEngagements(filters);
  const byProject = new Map<string, ProjectListRow>();
  for (const r of records) {
    const known = byProject.get(r.projectId);
    if (known) {
      if (r.studentName) known.studentNames.push(r.studentName);
      continue;
    }
    byProject.set(r.projectId, {
      id: r.projectId,
      projectTitleHe: r.projectTitleHe,
      projectTitleEn: r.projectTitleEn,
      advisorName: r.advisorName,
      startYearHebrew: r.startYearHebrew,
      studentNames: r.studentName ? [r.studentName] : [],
      projectType: r.projectType,
      projectStatus: r.projectStatus,
    });
  }
  return [...byProject.values()];
}

// ─────────────────────────────────────────────────────────────────────────────
// 11. Milestone tracking — who is due to submit, who is late, who was late
// ─────────────────────────────────────────────────────────────────────────────
// One row per student per milestone that needs attention:
//   due      — the student's current milestone, not submitted, deadline ahead
//              (or no deadline set);
//   overdue  — not submitted and the deadline has passed (any milestone);
//   late     — submitted, but the first submission came after the deadline.
// Milestones submitted on time are left out. Deadlines are the milestone's
// own dueDate, which comes from the faculty's template (workflowTemplates.ts's
// resolveMilestoneDue), so fixing a template's dates fixes this report.

export type MilestoneTrackingStatus = 'due' | 'overdue' | 'late';

const TRACKING_ORDER: Record<MilestoneTrackingStatus, number> = { overdue: 0, due: 1, late: 2 };

const MILESTONE_FALLBACK_NAME: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
};

function dateOf(v: unknown): Date | null {
  if (!v) return null;
  if (typeof (v as { toDate?: unknown }).toDate === 'function') return (v as { toDate: () => Date }).toDate();
  if (typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** The first time the milestone was ever submitted: a resubmission
 *  overwrites submittedAt, but each earlier round is kept in revisionHistory
 *  (milestoneRevisions.ts). */
export function firstSubmittedAt(m: MilestoneDoc): Date | null {
  const times = [
    dateOf(m.submittedAt),
    ...((Array.isArray(m.revisionHistory) ? m.revisionHistory : []) as { submittedAt?: unknown }[]).map((h) => dateOf(h?.submittedAt)),
  ].filter((d): d is Date => !!d);
  return times.length > 0 ? new Date(Math.min(...times.map((d) => d.getTime()))) : null;
}

export async function milestoneTrackingReport(filters: ReportFilters): Promise<Record<string, unknown>[]> {
  const records = (await gatherEngagements(filters, { details: true }))
    // A student who left (frozen project) has nothing left to submit.
    .filter((r) => !r.isClosed && !r.projectFrozen && r.studentId);
  const now = Date.now();
  const rows: Record<string, unknown>[] = [];

  for (const r of records) {
    const own = milestonesOf(r.milestones, r.studentId);
    const current = own.find((m) => !MILESTONE_DONE.has(m.status)) ?? null;
    for (const m of own) {
      // Imported as already done: its timestamps are the upload day.
      if (m.importedAsDone === true) continue;
      const due = dateOf(m.dueDate);
      const submitted = firstSubmittedAt(m);
      let status: MilestoneTrackingStatus | null = null;
      let daysLate: number | null = null;
      if (submitted) {
        if (due && submitted.getTime() > due.getTime()) {
          status = 'late';
          daysLate = Math.ceil((submitted.getTime() - due.getTime()) / 86_400_000);
        }
      } else if (m.status === 'pending') {
        if (due && isPastDue(m, now) && !r.clockPaused) {
          status = 'overdue';
          daysLate = Math.ceil((now - due.getTime()) / 86_400_000);
        } else if (m === current) {
          status = 'due';
        }
      }
      if (!status) continue;
      const fallback = MILESTONE_FALLBACK_NAME[m.type] ?? { he: m.type, en: m.type };
      rows.push({
        ...r,
        trackedMilestoneHe: m.nameHe || m.nameEn || fallback.he,
        trackedMilestoneEn: m.nameEn || m.nameHe || fallback.en,
        trackedMilestoneOrder: resolveMilestoneOrder(m),
        trackingStatus: status,
        trackedDueDate: due?.toISOString() ?? null,
        trackedSubmittedAt: submitted?.toISOString() ?? null,
        daysLate,
        daysUntilTrackedDue: status === 'due' && due ? Math.ceil((due.getTime() - now) / 86_400_000) : null,
      });
    }
  }

  return rows.sort((a, b) =>
    TRACKING_ORDER[a.trackingStatus as MilestoneTrackingStatus] - TRACKING_ORDER[b.trackingStatus as MilestoneTrackingStatus]
    || ((b.daysLate as number | null) ?? 0) - ((a.daysLate as number | null) ?? 0));
}

// ─────────────────────────────────────────────────────────────────────────────
// 12. Supervision count — how many projects/theses each staff member supervises
// ─────────────────────────────────────────────────────────────────────────────
// Counted per project, not per student (a pair on one project is one
// project). A project with a main and a secondary supervisor counts 0.5 for
// each; a project with one supervisor counts 1. "Active" = not closed and
// not frozen because the student left. Every supervisor in scope gets a row,
// those with nothing right now included.

export interface SupervisionCountRow {
  personId: string;
  personName: string;
  email: string | null;
  mscThesisCount: number;
  mscProjectCount: number;
  mscTotal: number;
  bscProjectCount: number;
  activeTotal: number;
  asPrimaryCount: number;
  asSecondaryCount: number;
  completedTotal: number;
  activeStudents: string[];
  [key: string]: unknown;
}

export async function supervisionCountReport(filters: ReportFilters): Promise<SupervisionCountRow[]> {
  const records = await gatherEngagements(filters);
  const byProject = new Map<string, { r: EngagementRecord; students: string[] }>();
  for (const r of records) {
    if (!r.studentId) continue; // a proposed project nobody has taken yet
    const known = byProject.get(r.projectId);
    if (known) known.students.push(r.studentName);
    else byProject.set(r.projectId, { r, students: [r.studentName] });
  }

  const rowsById = new Map<string, SupervisionCountRow>();
  const rowFor = (id: string, name: string): SupervisionCountRow => {
    let row = rowsById.get(id);
    if (!row) {
      row = {
        personId: id, personName: name, email: null,
        mscThesisCount: 0, mscProjectCount: 0, mscTotal: 0, bscProjectCount: 0, activeTotal: 0,
        asPrimaryCount: 0, asSecondaryCount: 0, completedTotal: 0, activeStudents: [],
      };
      rowsById.set(id, row);
    }
    return row;
  };

  for (const { r, students } of byProject.values()) {
    const supervisors = [
      ...(r.advisorId ? [{ id: r.advisorId, name: r.advisorName, primary: true }] : []),
      ...(r.secondaryAdvisorId && r.secondaryAdvisorId !== r.advisorId
        ? [{ id: r.secondaryAdvisorId, name: r.secondaryAdvisorName ?? '', primary: false }] : []),
    ];
    if (supervisors.length === 0) continue;
    const share = 1 / supervisors.length;
    const completed = r.projectStatus === 'completed';
    const active = !r.isClosed && !r.projectFrozen;
    for (const s of supervisors) {
      const row = rowFor(s.id, s.name);
      if (completed) row.completedTotal += share;
      if (!active) continue;
      if (s.primary) row.asPrimaryCount++; else row.asSecondaryCount++;
      row.activeTotal += share;
      if (r.degreeType === 'masters') {
        row.mscTotal += share;
        if (r.projectType === 'thesis') row.mscThesisCount += share; else row.mscProjectCount += share;
      } else if (r.degreeType === 'bachelors') {
        row.bscProjectCount += share;
      }
      row.activeStudents.push(...students.filter(Boolean));
    }
  }

  // Supervisors in scope with nothing to supervise right now still get a row.
  // Only with no hand-picked projects: then the report is about those projects.
  if (!filters.projectIds?.length && !filters.projectId && !filters.advisorId) {
    const [byRole, byRoles] = await Promise.all([
      db.collection('users').where('role', '==', 'supervisor').get(),
      db.collection('users').where('roles', 'array-contains', 'supervisor').get(),
    ]);
    for (const doc of [...byRole.docs, ...byRoles.docs]) {
      if (rowsById.has(doc.id)) continue;
      const u = doc.data();
      if (u.isActive === false) continue;
      const facultyId: string = u.facultyId ?? '';
      if (filters.facultyIds ? !filters.facultyIds.includes(facultyId) : filters.facultyId && facultyId !== filters.facultyId) continue;
      rowFor(doc.id, u.displayName ?? '');
    }
  }

  // Names and emails as they are now.
  const ids = [...rowsById.keys()];
  const snaps = ids.length > 0 ? await db.getAll(...ids.map((id) => db.collection('users').doc(id))) : [];
  for (const s of snaps) {
    const row = rowsById.get(s.id);
    if (!row || !s.exists) continue;
    row.personName = s.data()!.displayName ?? row.personName;
    row.email = s.data()!.email ?? null;
  }

  return [...rowsById.values()].sort((a, b) => b.mscTotal - a.mscTotal || b.activeTotal - a.activeTotal || a.personName.localeCompare(b.personName, 'he'));
}
