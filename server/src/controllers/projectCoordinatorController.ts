import { Response } from 'express';
import * as XLSX from 'xlsx';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { canAccessStudentRecord, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import {
  gatherScopedEngagements,
  milestoneDistributionStats,
  milestoneCompletionStats,
  finalGradesStats,
  applicationsByFacultyStats,
  onTimeCompletionStats,
  yearOfStudyDistributionStats,
  supervisorCreditPointsStats,
  getSupervisorPaymentRates,
  setSupervisorPaymentRates,
  type SupervisorPaymentRates,
} from '../services/coordinatorStatistics.js';
import { FACULTY_NAMES, STUCK_THRESHOLD_DAYS, computeProjectProgress, isPastDue } from '../services/studentProgress.js';
import { resolveMilestoneOrder, isDefenseDateConfirmed } from '../services/workflowTemplates.js';
import { computeAverageGrade, computeMedianGrade } from '../services/gradeEngine.js';
import { countMilestoneRejections } from '../services/milestoneRevisions.js';
import { resolveTrackPolicy, resolveEffectiveTrack, type StudentTrack } from '../config/studentTrack.js';
import { resolveEnrolledTrack } from '../services/studentTrack.js';
import { specializationsForStudent } from '../config/specialization.js';
import { normalizeCompletedCourses, normalizePrerequisites } from '../services/prerequisites.js';
import { effectiveName } from '../services/profileFields.js';
import { isValidDocId } from '../services/idValidation.js';
import { L } from '../utils/localize.js';
import { projectCardFields, projectSemesterOf, startSemesterOf } from '../services/projectCardInfo.js';
import { academicYearOf, yearOfStudyFrom } from '../services/hebrewYear.js';
import { studentStart } from '../services/reports.js';
import { notifyUser } from '../services/notify.js';
import { hasFinalReportLinks } from '../services/finalReport.js';
import { completionBlock, canUndoCompletion } from '../services/manualCompletion.js';
import { resolveProjectTemplateMilestones } from '../services/workflowTemplates.js';
import { milestoneTakesGrade } from '../services/projectEnrollment.js';
import { formSignoffsComplete } from '../services/formSignoffs.js';
import { getPrivateContact, getPrivateContacts } from '../services/privateContact.js';
import admin from 'firebase-admin';

const PROJECT_COORDINATOR_DASHBOARD_ROLES = ['administrative_secretary', 'system_admin'];

// Broader than PROJECT_COORDINATOR_DASHBOARD_ROLES above — the statistics
// feature is also surfaced on the plain `coordinator` role's own dashboard
// (app/coordinator/home), which is otherwise backed by a completely separate
// controller (coordinatorController.ts). Kept as its own constant rather than
// widening PROJECT_COORDINATOR_DASHBOARD_ROLES itself, so `coordinator`
// doesn't also gain access to this file's OTHER endpoints (the groups
// dashboard/students-report/grade-overrides), which were never part of this request.
const COORDINATOR_STATISTICS_ROLES = ['administrative_secretary', 'coordinator', 'system_admin'];

// Same "own scoped constant instead of widening PROJECT_COORDINATOR_DASHBOARD_ROLES"
// precedent as COORDINATOR_STATISTICS_ROLES above — getStudentDetail is also
// where the student thesis/project track (config/studentTrack.ts) is shown
// and, for a computer_science masters student, where the plain `coordinator`
// role (who the business rule actually names) grants thesis eligibility.
// grad_school_head added so a CS grad-school head can actually open the page
// their own dashboard's Thesis Eligibility Lookup search links to — that
// search box and the page's own THESIS_AVERAGE_ROLES already allowed
// grad_school_head, but this endpoint backing the page's data load didn't,
// so every grad_school_head account 403'd immediately on click-through.
// faculty_admin added for the same reason — already in studentTrackController.ts's
// THESIS_ELIGIBILITY_ROLES (can call the write endpoints) but missing here.
const STUDENT_DETAIL_ROLES = ['administrative_secretary', 'coordinator', 'program_head', 'grad_school_head', 'faculty_admin', 'system_admin'];
// Keep in sync with finalReportController.ts's FINAL_REPORT_REVOKE_ROLES.
const FINAL_REPORT_REVOKE_ROLES = ['administrative_secretary', 'system_admin'];

// Same "own scoped constant instead of widening PROJECT_COORDINATOR_DASHBOARD_ROLES"
// precedent as COORDINATOR_STATISTICS_ROLES/STUDENT_DETAIL_ROLES above — the
// plain `coordinator` role now gets the Students Report tab on their own
// dashboard (app/coordinator/home), reusing this same endpoint and
// StudentsReportTab component. Kept separate so `coordinator` doesn't also
// gain access to this file's OTHER administrative_secretary-only endpoints
// (the groups dashboard/grade-overrides), which were never part of this request.
const STUDENTS_REPORT_ROLES = ['administrative_secretary', 'coordinator', 'system_admin'];

export interface DegreeScope { facultyId: string; major?: string }

/** Resolves a non-system_admin caller's scope from coordinatorScopes, falling
 *  back to their own facultyId when coordinatorScopes is empty — same
 *  contract as scopeAuthorization.ts's withinCoordinatorScope and
 *  reportsController.ts's resolveFacultyScope. administrative_secretary is
 *  usually provisioned with facultyId 'all' (a non-value, guarded against
 *  below) with her real scope living only in coordinatorScopes — but a
 *  single-major faculty like data_science (one major, literally named
 *  after the faculty) has nothing left to narrow with a coordinatorScopes
 *  entry, so she's commonly provisioned with a real facultyId there instead
 *  and an empty coordinatorScopes array. Without this fallback that account
 *  looks scope-less everywhere in this file, even though the Users tab
 *  (studentsListController.ts, via withinCoordinatorScope) already resolves
 *  her correctly. */
export function resolveCoordinatorScopes(user: AuthenticatedRequest['user']): DegreeScope[] {
  const explicit: DegreeScope[] = (user?.coordinatorScopes ?? []).map((s) =>
    (s.major ? { facultyId: s.facultyId, major: s.major } : { facultyId: s.facultyId })
  );
  if (explicit.length > 0) return explicit;
  return user?.facultyId && user.facultyId !== 'all' ? [{ facultyId: user.facultyId }] : [];
}

/**
 * GET /api/project-coordinator/:uid/dashboard
 * Same faculty-scoped data and permissions as the `coordinator` role's own
 * dashboard (see getCoordinatorDashboard in coordinatorController.ts) — the
 * `administrative_secretary` role is the department coordinator, who manages the
 * same bachelor's/master's project groups within their faculty. Reshaped
 * into "groups" to match administrative_coordinator_dashboard.tsx.
 *
 * administrative_secretary accounts are provisioned with facultyId 'all'
 * (see CROSS_FACULTY_ROLES in userController.ts) — one coordinator can be
 * responsible for a specific degree (e.g. data science) rather than a whole
 * faculty. Her real scope lives in req.user.coordinatorScopes (the same
 * {facultyId, major?} tuples the 'coordinator' role uses — see
 * CoordinatorScopesModal), assigned per-degree by a system_admin. This used
 * to query on req.user.facultyId directly, which is always the literal
 * string 'all' for her — so it silently matched zero real projects. Now
 * resolved from her actual assigned degree(s), and a coordinator responsible
 * for more than one degree sees all of them at once.
 */
/** A coordinator-picks defense (services/defenseScheduling.ts) still waiting
 *  for its date: each participant's picks in the current round (null = not
 *  picked yet). Null for any other defense. */
function pickStateOf(defense: any): { status: string; participants: Array<{ key: string; name: string; role: 'supervisor' | 'examiner'; dates: string[] | null }> } | null {
  if (!defense) return null;
  const dm = defense.dateMatching;
  const pickMode = defense.coordinatorPicksDefenseDate === true || dm?.mode === 'coordinator_picks';
  if (!pickMode || !dm || (defense.status !== 'awaiting_defense_date' && defense.status !== 'defense_date_coordinator')) return null;
  const round = dm.currentRound ?? 0;
  const keys: string[] = dm.rounds?.[round]?.panel ?? [];
  const panel: Array<{ type: string; ref: string; displayName: string }> = defense.defensePanel ?? [];
  return {
    status: defense.status,
    participants: keys.map((key) => {
      const sub = dm.submissions?.[key];
      return {
        key,
        name: dm.participantNames?.[key] || panel.find((p) => `${p.type}:${p.ref}` === key)?.displayName || '—',
        role: key.startsWith('supervisor:') ? 'supervisor' as const : 'examiner' as const,
        dates: sub && sub.roundIndex === round ? sub.candidateDates ?? [] : null,
      };
    }),
  };
}

export const getProjectCoordinatorDashboard = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, PROJECT_COORDINATOR_DASHBOARD_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view this dashboard.', 'אין לך הרשאה לצפות בלוח הבקרה הזה.') });
  }

  try {
    const userSnap = await db.collection('users').doc(uid).get();
    if (!userSnap.exists) return res.status(404).json({ message: L(req, 'User record not found.', 'רשומת המשתמש לא נמצאה.') });
    const userData = userSnap.data()!;

    // system_admin has no "own" degree — sees everything, unfiltered.
    // administrative_secretary is scoped to her assigned degree(s); with
    // none assigned yet, she has nothing to see (not "the whole
    // institution", which the old facultyId==='all' behavior risked once
    // fixed naively — see withinCoordinatorScope's fallback for the write side).
    const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
    const scopes: DegreeScope[] = isSystemAdmin ? [] : resolveCoordinatorScopes(req.user);

    if (!isSystemAdmin && scopes.length === 0) {
      return res.status(200).json({
        coordinatorName: userData.displayName ?? '',
        facultyId: null,
        scopes: [],
        groups: [],
        stats: { totalGroups: 0, activeGroups: 0, scheduledDefenses: 0, overdueGroups: 0, stuckGroups: 0 },
        noScopeAssigned: true,
      });
    }

    const projectDocsById = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    if (isSystemAdmin) {
      const allSnap = await db.collection('projects').get();
      allSnap.docs.forEach((d) => projectDocsById.set(d.id, d));
    } else {
      await Promise.all(scopes.map(async (scope) => {
        let q: FirebaseFirestore.Query = db.collection('projects').where('facultyId', '==', scope.facultyId);
        if (scope.major) q = q.where('major', '==', scope.major);
        const snap = await q.get();
        snap.docs.forEach((d) => projectDocsById.set(d.id, d));
      }));
    }
    // Archived — see services/projectErasure.ts — excluded in-memory since
    // older project docs predate isArchived (a missing field never matches
    // an equality filter, so this can't be pushed into the queries above).
    const projectDocs = [...projectDocsById.values()].filter((d) => !d.data().isArchived);

    // Queried by projectId (like getStudentsReport below), not by the
    // milestone's own denormalized facultyId — that field is written once at
    // milestone-creation time (projectEnrollment.ts) and never re-synced if
    // the project's facultyId is corrected afterward, which used to make
    // this dashboard silently miss milestones that the Students Report
    // (already projectId-scoped) still showed correctly.
    const projectIds = projectDocs.map((d) => d.id);
    const milestoneSnaps = projectIds.length > 0
      ? await Promise.all(chunk(projectIds, 30).map((ids) => db.collection('milestones').where('projectId', 'in', ids).get()))
      : [];

    const milestonesByProject: Record<string, any[]> = {};
    milestoneSnaps.forEach((snap) => snap.docs.forEach((doc) => {
      const data = doc.data();
      const pid = data.projectId;
      if (!milestonesByProject[pid]) milestonesByProject[pid] = [];
      milestonesByProject[pid].push({ id: doc.id, ...data });
    }));

    const userIdsToFetch = new Set<string>();
    projectDocs.forEach((doc) => {
      const data = doc.data();
      if (data.supervisorId) userIdsToFetch.add(data.supervisorId);
      (data.enrolledStudentIds ?? []).forEach((id: string) => userIdsToFetch.add(id));
    });
    const userSnaps = await Promise.all(
      [...userIdsToFetch].map((id) => db.collection('users').doc(id).get()),
    );
    const usersById: Record<string, string> = {};
    // Lets her click a student's name in a project card and get a way to
    // actually reach them — email/phoneNumber are already collected at
    // signup (see userImportExport.ts), just never surfaced here before.
    const contactById: Record<string, { email: string; phoneNumber: string | null }> = {};
    // Phones live in users/{uid}/private/contact (services/privateContact.ts).
    const profilesById = new Map(userSnaps.filter((s) => s.exists).map((s) => [s.id, s.data()] as const));
    const privateContacts = await getPrivateContacts([...profilesById.keys()], new Map(profilesById));
    userSnaps.forEach((snap) => {
      if (!snap.exists) return;
      const data = snap.data();
      usersById[snap.id] = data?.displayName ?? 'Unknown';
      contactById[snap.id] = { email: data?.email ?? '', phoneNumber: privateContacts.get(snap.id)?.phoneNumber ?? null };
    });

    const now = Date.now();
    let activeGroups = 0;
    let scheduledDefenses = 0;
    let overdueGroups = 0;
    let stuckGroups = 0;

    // Semester + supervisor names (main first, then secondary) for the cards.
    const cardFields = await projectCardFields(projectDocs.map((d) => d.data()), usersById);
    const groups = projectDocs.map((doc, docIndex) => {
      const data = doc.data();
      const projectMilestones = (milestonesByProject[doc.id] ?? [])
        .slice()
        .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));

      const current = projectMilestones.find(
        (m) => m.status !== 'coordinator_approved' && m.status !== 'completed',
      ) ?? projectMilestones[projectMilestones.length - 1];

      const submissionsCount = projectMilestones.filter(
        (m) => m.status === 'submitted' || m.status === 'supervisor_graded' || m.status === 'graded',
      ).length;

      const progress = computeProjectProgress(projectMilestones, data);
      // Nothing is late while the project's clock is paused.
      const overdueMilestones = progress.isActivelyPaused ? [] : projectMilestones.filter((m) => isPastDue(m, now));
      const isOverdue = overdueMilestones.length > 0;
      if (isOverdue) overdueGroups++;
      // "Stuck" = too long in the current stage, whatever its due date — the
      // same measure the school/grad school head dashboards count.
      if (progress.isStuck) stuckGroups++;
      if (data.status === 'active' || data.status === 'in_progress') activeGroups++;
      if (data.defenseDate) scheduledDefenses++;

      // Per-student grade breakdown — mirrors getActiveProjects'
      // formattedMilestones in projectController.ts, so the coordinator can
      // see (not just track status of) each student's grades for her degree.
      const members = (data.enrolledStudentIds ?? []).map((sid: string) => {
        const studentMilestones = projectMilestones
          .filter((m) => Array.isArray(m.studentIds) && m.studentIds.includes(sid))
          .map((m) => ({
            // Lets staff act on this milestone (e.g. add earlier submitted files).
            id: m.id,
            type: m.type,
            // Snapshotted from the workflow template at enrollment — the
            // only real name a custom milestone type has (see
            // lib/milestoneLabel.ts's milestoneDisplayName).
            nameHe: m.nameHe ?? null,
            nameEn: m.nameEn ?? null,
            status: m.status,
            finalGrade: m.finalGradeByStudent?.[sid] ?? m.finalGrade ?? null,
            gradeApproved: m.gradeApproved ?? false,
            fileUrls: m.fileUrls ?? [],
            submissionNote: m.submissionNote ?? '',
            // Was missing entirely — this dashboard had no way to show that
            // examiners were already assigned to a defense/examiner-graded
            // milestone, unlike the Students Report drill-down (getStudentDetail
            // below), which already reads these same fields off the milestone.
            examinerIds: m.examinerIds ?? [],
            examinerNames: m.examinerNames ?? [],
          }));
        return {
          uid: sid,
          name: usersById[sid] ?? 'Unknown',
          email: contactById[sid]?.email ?? '',
          phoneNumber: contactById[sid]?.phoneNumber ?? null,
          milestones: studentMilestones,
        };
      });

      return {
        id: doc.id,
        projectTitle: data.titleHe || data.titleEn || '',
        // Exposed alongside the resolved name so the dashboard can group
        // projects by supervisor reliably (two supervisors can share a
        // display name) instead of grouping on the name string itself.
        supervisorId: data.supervisorId ?? null,
        supervisorName: data.supervisorId ? (usersById[data.supervisorId] ?? 'Unknown') : 'Unassigned',
        academicYear: data.academicYear ?? null,
        ...cardFields[docIndex]!,
        facultyId: data.facultyId,
        major: data.major ?? null,
        trackType: data.degreeType === 'masters' ? 'masters_project' : 'bachelor_project',
        members,
        currentMilestone: current ? (current.nameEn ?? current.type) : '',
        currentMilestoneHe: current ? (current.nameHe ?? current.nameEn ?? current.type) : '',
        // The real milestone doc id (as opposed to the display label above)
        // — needed by SendExaminerModal so an external-examiner invite gets
        // attached to the actual milestone, not a human-readable string.
        currentMilestoneId: current ? current.id : null,
        // Already-assigned internal examiners — SendExaminerModal must
        // include these back in its assign-examiners call (which replaces
        // the whole panel) so inviting one more external examiner doesn't
        // wipe out an existing internal one.
        existingExaminerIds: data.examinerIds ?? [],
        primaryStatus: data.status,
        defenseDate: data.defenseDate?.toDate?.()?.toISOString?.() ?? null,
        defenseRoom: data.defenseRoom ?? null,
        // Rest of the logistics, so the Schedule Defense modal can prefill
        // itself as an edit form (see DefenseLogisticsModal.tsx).
        defenseBuilding: data.defenseBuilding ?? null,
        defenseTime: data.defenseTime ?? null,
        defenseMode: data.defenseMode ?? null,
        onlineDefenseLink: data.onlineDefenseLink ?? null,
        zoomMeeting: data.zoomMeeting ?? null,
        defenseDurationMinutes: data.defenseDurationMinutes ?? null,
        // Coordinator-picks defense whose date isn't decided yet: who picked
        // which dates, so her Schedule Defense form can set the date too.
        defenseDatePick: pickStateOf(projectMilestones.find((m) => m.type === 'defense')),
        submissionsCount,
        overdueCount: overdueMilestones.length,
        // Which ones are late — the list behind the "Overdue" card.
        overdueMilestones: overdueMilestones.map((m) => ({
          nameHe: m.nameHe ?? m.nameEn ?? m.type,
          nameEn: m.nameEn ?? m.type,
          dueDate: m.dueDate?.toDate?.()?.toISOString?.() ?? null,
        })),
        isOverdue,
        isStuck: progress.isStuck,
        daysInStage: progress.daysInStage,
        // For the dashboard's newest-first ordering (supervisors by their
        // most recent project, projects within a supervisor). Timestamp on
        // every current creation path, but tolerate a legacy ISO string too
        // (same defensive read as resolveSignupDate below).
        createdAt: data.createdAt?.toDate?.()?.toISOString?.()
          ?? (typeof data.createdAt === 'string' ? data.createdAt : null),
      };
    });

    return res.status(200).json({
      coordinatorName: userData.displayName ?? '',
      facultyId: scopes.length === 1 ? scopes[0]!.facultyId : null,
      scopes,
      groups,
      stats: {
        totalGroups: groups.length,
        activeGroups,
        scheduledDefenses,
        overdueGroups,
        stuckGroups,
      },
    });
  } catch (error: any) {
    console.error('getProjectCoordinatorDashboard error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load project coordinator dashboard.', 'טעינת לוח הבקרה של רכז הפרויקטים נכשלה.') });
  }
};

const DONE_MILESTONE_STATUSES = new Set(['coordinator_approved', 'completed']);
const PENDING_APPLICATION_STATUSES = ['applied', 'meeting_requested'];
const DAY_MS = 24 * 60 * 60 * 1000;

// Firestore 'in' caps at 30 values.
function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// programStartDate (a real Timestamp, set at signup specifically for
// students — see projectEnrollment.ts's header comment and userController.ts's
// syncData) is the reliable anchor for "days since signup." createdAt is a
// fallback for accounts that predate that field or were admin/bulk-created —
// it may be a Timestamp OR a plain ISO string depending on which code path
// created the doc, so both shapes are handled defensively (see reports.ts's
// identical fallback for the same reason).
function resolveSignupDate(data: FirebaseFirestore.DocumentData): Date | null {
  const started = data.programStartDate?.toDate?.();
  if (started) return started;
  const created = data.createdAt;
  if (created?.toDate) return created.toDate();
  if (typeof created === 'string') {
    const parsed = new Date(created);
    if (!isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

export type StudentReportStatus = 'not_in_project' | 'applied' | 'in_project' | 'awaiting_defense' | 'finished';

/**
 * GET /api/project-coordinator/students-report
 * A full roster of every student in the coordinator's assigned degree(s)
 * (or, for system_admin, every student) — unlike getProjectCoordinatorDashboard
 * above, this is rooted at the `users` collection so a student who hasn't
 * enrolled in a project yet still appears (with a null project/supervisor/
 * milestone and a "searching for a project" day count instead). Same
 * coordinatorScopes-based scope resolution as getProjectCoordinatorDashboard.
 */
export const getStudentsReport = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, STUDENTS_REPORT_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view this report.', 'אין לך הרשאה לצפות בדוח הזה.') });
  }

  try {
    const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
    const scopes: DegreeScope[] = isSystemAdmin ? [] : resolveCoordinatorScopes(req.user);

    if (!isSystemAdmin && scopes.length === 0) {
      return res.status(200).json({ students: [], noScopeAssigned: true });
    }

    // 1. Every student in scope.
    const studentDocsById = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    if (isSystemAdmin) {
      const snap = await db.collection('users').where('role', '==', 'student').get();
      snap.docs.forEach((d) => studentDocsById.set(d.id, d));
    } else {
      await Promise.all(scopes.map(async (scope) => {
        let q: FirebaseFirestore.Query = db.collection('users').where('role', '==', 'student').where('facultyId', '==', scope.facultyId);
        if (scope.major) q = q.where('major', '==', scope.major);
        const snap = await q.get();
        snap.docs.forEach((d) => studentDocsById.set(d.id, d));
      }));
    }
    const students = [...studentDocsById.values()].map((d) => ({ id: d.id, ...d.data() }));

    // 2. Projects for every enrolled student (batched, deduped).
    const projectIds = [...new Set(students.map((s: any) => s.activeProjectId).filter(Boolean))];
    const projectSnaps = await Promise.all(projectIds.map((id) => db.collection('projects').doc(id as string).get()));
    const projectsById: Record<string, any> = {};
    projectSnaps.forEach((snap) => { if (snap.exists) projectsById[snap.id] = { id: snap.id, ...snap.data() }; });

    // 3. Milestones for those same projects, chunked (Firestore 'in' cap).
    const milestonesByProject: Record<string, any[]> = {};
    if (projectIds.length > 0) {
      const milestoneSnaps = await Promise.all(
        chunk(projectIds as string[], 30).map((ids) => db.collection('milestones').where('projectId', 'in', ids).get())
      );
      milestoneSnaps.forEach((snap) => snap.docs.forEach((doc) => {
        const data = doc.data();
        (milestonesByProject[data.projectId] ??= []).push({ id: doc.id, ...data });
      }));
    }

    // 4. Supervisor display names for those projects.
    const supervisorIds = [...new Set(Object.values(projectsById).map((p: any) => p.supervisorId).filter(Boolean))];
    const supervisorSnaps = await Promise.all(supervisorIds.map((id) => db.collection('users').doc(id as string).get()));
    const supervisorNameById: Record<string, string> = {};
    supervisorSnaps.forEach((snap) => { if (snap.exists) supervisorNameById[snap.id] = snap.data()?.displayName ?? ''; });

    // 5. Pending applications (not yet decided) for students still searching
    // — applications denormalize facultyId, so scope the same way as students
    // above. Doesn't carry `major`, so (like milestoneController.ts's own
    // administrative_secretary branch) this scopes to faculty only.
    const applicationDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
    if (isSystemAdmin) {
      const snap = await db.collection('applications').where('status', 'in', PENDING_APPLICATION_STATUSES).get();
      applicationDocs.push(...snap.docs);
    } else {
      const facultyIds = [...new Set(scopes.map((s) => s.facultyId))];
      const snaps = await Promise.all(
        facultyIds.map((fid) => db.collection('applications').where('facultyId', '==', fid).where('status', 'in', PENDING_APPLICATION_STATUSES).get())
      );
      snaps.forEach((snap) => applicationDocs.push(...snap.docs));
    }
    const applicationsByStudent: Record<string, any[]> = {};
    applicationDocs.forEach((doc) => {
      const data = doc.data();
      (applicationsByStudent[data.studentId] ??= []).push(data);
    });

    const now = Date.now();
    const contacts = await getPrivateContacts(students.map((s: any) => s.id), new Map(students.map((s: any) => [s.id, s])));

    const rows = students.map((s: any) => {
      const enrolled = !!s.hasActiveProject && !!s.activeProjectId && !!projectsById[s.activeProjectId];
      const project = enrolled ? projectsById[s.activeProjectId] : null;

      let status: StudentReportStatus;
      let projectTitleHe: string | null = null;
      let projectTitleEn: string | null = null;
      let supervisorName: string | null = null;
      let milestoneNameHe: string | null = null;
      let milestoneNameEn: string | null = null;
      let days: number | null = null;
      let appliedProjects: Array<{ titleHe: string; titleEn: string; projectType: StudentTrack }> = [];
      let projectType: StudentTrack | null = null;
      // Median of whatever milestones are already graded in the student's
      // CURRENT project — not computeProjectFinalGrade's all-or-nothing
      // final grade, which stays null until every milestone is done. null
      // here just means "nothing graded yet," shown as '-' on the report.
      let medianGrade: number | null = null;
      // When the administrative coordinator's final approval closed the
      // project (see projectCompletion.ts).
      let completedAt: string | null = null;
      // How many times each milestone of the current project was returned
      // to the student (staff-only — the student's own Grades tab doesn't
      // show the count). Only milestones rejected at least once are listed.
      let rejections: Array<{ milestoneNameHe: string; milestoneNameEn: string; count: number }> = [];

      if (enrolled && project) {
        projectTitleHe = project.titleHe || project.titleEn || '';
        projectTitleEn = project.titleEn || project.titleHe || '';
        supervisorName = project.supervisorId ? (supervisorNameById[project.supervisorId] ?? null) : null;
        projectType = resolveEnrolledTrack(project, s);

        const studentMilestones = (milestonesByProject[project.id] ?? [])
          .filter((m) => Array.isArray(m.studentIds) && m.studentIds.includes(s.id))
          .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));
        const current = studentMilestones.find((m) => !DONE_MILESTONE_STATUSES.has(m.status)) ?? studentMilestones[studentMilestones.length - 1];
        medianGrade = computeMedianGrade(studentMilestones.map((m) => m.finalGradeByStudent?.[s.id] ?? m.finalGrade));
        rejections = studentMilestones
          .map((m) => ({ milestoneNameHe: m.nameHe ?? m.type ?? '', milestoneNameEn: m.nameEn ?? m.type ?? '', count: countMilestoneRejections(m) }))
          .filter((r) => r.count > 0);

        if (current) {
          milestoneNameHe = current.nameHe ?? current.type;
          milestoneNameEn = current.nameEn ?? current.type;
          const dueDate = current.dueDate?.toDate?.() ?? null;
          const daysUntilDue = dueDate ? Math.ceil((dueDate.getTime() - now) / DAY_MS) : null;
          const isDefense = current.type === 'defense';
          const isDone = DONE_MILESTONE_STATUSES.has(current.status);

          if (isDefense && isDone) {
            status = 'finished';
            days = null; // nothing left to submit
          } else if (isDefense) {
            status = 'awaiting_defense';
            days = daysUntilDue;
          } else {
            status = 'in_project';
            days = daysUntilDue;
          }
        } else {
          // Enrolled but no milestone docs yet (shouldn't normally happen —
          // enrollment always creates them — but don't crash on stale data).
          status = 'in_project';
        }
        if (project.status === 'completed') {
          status = 'finished';
          days = null;
          completedAt = project.completedAt?.toDate?.()?.toISOString?.() ?? null;
        }
      } else {
        const pending = applicationsByStudent[s.id] ?? [];
        if (pending.length > 0) {
          status = 'applied';
          appliedProjects = pending.map((a) => ({
            titleHe: a.projectTitleHe || a.projectTitleEn || '',
            titleEn: a.projectTitleEn || a.projectTitleHe || '',
            // The track the application was submitted under — older
            // applications may lack it, so fall back to the student's own.
            projectType: a.selectedProjectType === 'thesis' || a.selectedProjectType === 'project'
              ? a.selectedProjectType
              : resolveEffectiveTrack(s),
          }));
        } else {
          status = 'not_in_project';
        }
        const signupDate = resolveSignupDate(s);
        days = signupDate ? Math.floor((now - signupDate.getTime()) / DAY_MS) : null;
      }

      return {
        id: s.id,
        name: s.displayName ?? '',
        facultyId: s.facultyId ?? null,
        major: s.major ?? null,
        degreeType: s.degreeType ?? null,
        specialization: s.specialization ?? null,
        // Personal details live in this list, not on the student's own page
        // (getStudentDetail's personalDetailsInList).
        studentIdNumber: typeof s.studentId === 'string' ? s.studentId : '',
        gender: s.gender ?? null,
        email: s.email ?? '',
        phoneNumber: contacts.get(s.id)?.phoneNumber ?? null,
        // The track they are on, or null = not decided yet.
        track: projectType ?? (resolveTrackPolicy(s.degreeType, s.major) === 'project_only'
          ? 'project'
          : s.track === 'thesis' || s.track === 'project' ? s.track : null),
        status,
        appliedProjects,
        projectType,
        projectTitleHe,
        projectTitleEn,
        supervisorName,
        milestoneNameHe,
        milestoneNameEn,
        days,
        medianGrade,
        rejections,
        completedAt,
        // Written by server/src/controllers/userController.ts's
        // logLogin/logout handlers — ISO strings, null if never recorded.
        lastLoginAt: s.lastLoginAt ?? null,
        lastLoginPlatform: s.lastLoginPlatform ?? null,
        lastLogoutAt: s.lastLogoutAt ?? null,
        lastLogoutPlatform: s.lastLogoutPlatform ?? null,
      };
    });

    return res.status(200).json({ students: rows });
  } catch (error: any) {
    console.error('getStudentsReport error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load students report.', 'טעינת דוח הסטודנטים נכשלה.') });
  }
};

// Only the administrative coordinator's own Students Report offers the
// "pick students → send a message" flow — the plain `coordinator` role shares
// the report itself (STUDENTS_REPORT_ROLES) but was never given this.
const STUDENTS_MESSAGE_ROLES = ['administrative_secretary', 'system_admin'];
const STUDENTS_MESSAGE_MAX_RECIPIENTS = 500;
const STUDENTS_MESSAGE_MAX_TITLE = 150;
const STUDENTS_MESSAGE_MAX_BODY = 2000;
// notifyUser makes up to four outbound calls per recipient (email/push/SMS/
// WhatsApp) — sent in small waves so a 300-student send doesn't open ~1200
// sockets to Brevo/Twilio/Expo at once.
const STUDENTS_MESSAGE_CONCURRENCY = 10;

/**
 * POST /api/project-coordinator/students/message   { studentIds, title, message }
 * Sends one free-text message to the students the administrative coordinator
 * hand-picked on the Students Report, over every channel at once (in-app +
 * email + push + SMS + WhatsApp — see notify.ts's notifyUser). Every
 * recipient is re-checked server-side: must be a real student account inside
 * the caller's coordinator scope, same resolution getStudentsReport uses to
 * build the list she picked them from — a hand-crafted request can't reach
 * anyone that report wouldn't have shown her.
 */
export const sendStudentsMessage = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, STUDENTS_MESSAGE_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to message students.', 'אין לך הרשאה לשלוח הודעות לסטודנטים.') });
  }

  const { studentIds, title, message } = req.body ?? {};
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  if (!cleanTitle || !cleanMessage) {
    return res.status(400).json({ message: L(req, 'Title and message are required.', 'יש להזין כותרת ותוכן הודעה.') });
  }
  if (cleanTitle.length > STUDENTS_MESSAGE_MAX_TITLE || cleanMessage.length > STUDENTS_MESSAGE_MAX_BODY) {
    return res.status(400).json({
      message: L(
        req,
        `Title is limited to ${STUDENTS_MESSAGE_MAX_TITLE} characters and the message to ${STUDENTS_MESSAGE_MAX_BODY}.`,
        `הכותרת מוגבלת ל־${STUDENTS_MESSAGE_MAX_TITLE} תווים וההודעה ל־${STUDENTS_MESSAGE_MAX_BODY}.`,
      ),
    });
  }
  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    return res.status(400).json({ message: L(req, 'Pick at least one student.', 'יש לבחור לפחות סטודנט/ית אחד/ת.') });
  }
  const ids = [...new Set(studentIds)];
  if (ids.length > STUDENTS_MESSAGE_MAX_RECIPIENTS || !ids.every((id) => typeof id === 'string' && isValidDocId(id))) {
    return res.status(400).json({ message: L(req, 'Invalid recipient list.', 'רשימת הנמענים אינה תקינה.') });
  }

  try {
    const snaps = await Promise.all(ids.map((id) => db.collection('users').doc(id as string).get()));
    const allowed: string[] = [];
    // Students who blocked her — still notified (it's an official message),
    // but no chat thread is written, same as sendDirectMessage refusing.
    const blockedSender = new Set<string>();
    for (const snap of snaps) {
      const data = snap.data();
      if (!snap.exists || !data) continue;
      const roles = new Set<string>([data.role, ...(Array.isArray(data.roles) ? data.roles : [])].filter(Boolean));
      if (!roles.has('student')) continue;
      if (!data.facultyId || !withinCoordinatorScope(req.user, { facultyId: data.facultyId, ...(data.major ? { major: data.major } : {}) })) continue;
      allowed.push(snap.id);
      if (Array.isArray(data.blockedUserIds) && data.blockedUserIds.includes(uid)) blockedSender.add(snap.id);
    }
    // All-or-nothing: if anything she picked isn't hers to message, refuse
    // the whole send rather than quietly dropping names off her list.
    if (allowed.length !== ids.length) {
      return res.status(403).json({ message: L(req, 'Some of the selected students are outside your scope.', 'חלק מהסטודנטים שנבחרו אינם בתחום האחריות שלך.') });
    }

    const meSnap = await db.collection('users').doc(uid).get();
    const senderName: string = meSnap.data()?.displayName ?? '';
    const myBlocked: string[] = meSnap.data()?.blockedUserIds ?? [];

    // Her existing 1:1 threads, so the message lands in the same
    // conversation she already has with a student instead of a duplicate —
    // same participants.length === 2 rule as chatController.ts's
    // findOrCreateDirectChat.
    const myChatsSnap = await db.collection('chats').where('participants', 'array-contains', uid).get();
    const chatIdByStudent = new Map<string, string>();
    myChatsSnap.docs.forEach((d) => {
      const participants: string[] = d.data().participants ?? [];
      if (participants.length !== 2) return;
      const other = participants.find((p) => p !== uid);
      if (other) chatIdByStudent.set(other, d.id);
    });
    const chatText = `${cleanTitle}\n\n${cleanMessage}`;

    // Mirrors the message into her Messages tab (and the student's): one
    // direct chat per student, like a WhatsApp broadcast list — each
    // student can reply to her privately, never to the whole group.
    const writeChatMessage = async (studentId: string): Promise<string | null> => {
      if (blockedSender.has(studentId) || myBlocked.includes(studentId)) return null;
      const now = admin.firestore.FieldValue.serverTimestamp();
      let chatRef: FirebaseFirestore.DocumentReference;
      const existingId = chatIdByStudent.get(studentId);
      const batch = db.batch();
      if (existingId) {
        chatRef = db.collection('chats').doc(existingId);
      } else {
        chatRef = db.collection('chats').doc();
        batch.set(chatRef, { participants: [uid, studentId], type: 'direct', createdAt: now, updatedAt: now, lastMessage: '' });
      }
      batch.set(chatRef.collection('messages').doc(), { type: 'text', text: chatText, senderId: uid, createdAt: now });
      batch.set(chatRef, {
        lastMessage: chatText,
        lastMessageSenderId: uid,
        lastMessageAt: now,
        updatedAt: now,
      }, { merge: true });
      await batch.commit();
      return chatRef.id;
    };

    let sent = 0;
    let failed = 0;
    for (const wave of chunk(allowed, STUDENTS_MESSAGE_CONCURRENCY)) {
      const results = await Promise.allSettled(wave.map(async (recipientId) => notifyUser({
        recipientId,
        // A failed chat write shouldn't stop the message itself going out.
        chatId: await writeChatMessage(recipientId).catch((err) => {
          console.error(`sendStudentsMessage: chat write failed for ${recipientId}:`, err);
          return null;
        }),
        type: 'coordinator_message',
        titleHe: cleanTitle,
        titleEn: cleanTitle,
        bodyHe: cleanMessage,
        bodyEn: cleanMessage,
        emailData: { title: cleanTitle, message: cleanMessage, senderName },
        channels: { inApp: true, email: true, push: true, sms: true, whatsapp: true },
      })));
      results.forEach((r: PromiseSettledResult<void>, i: number) => {
        if (r.status === 'fulfilled') sent++;
        else {
          failed++;
          console.error(`sendStudentsMessage: notifyUser failed for ${wave[i]}:`, r.reason);
        }
      });
    }

    return res.status(200).json({ success: true, sent, failed });
  } catch (error: any) {
    console.error('sendStudentsMessage error:', error);
    return res.status(500).json({ message: L(req, 'Failed to send the message.', 'שליחת ההודעה נכשלה.') });
  }
};

/**
 * GET /api/project-coordinator/students/:studentId/detail
 * Single-student drill-down, reached by clicking a row in the Students
 * Report tab above — the student's profile, their active project (if any),
 * and the full milestone list (with grades) for that project. Access is
 * scoped the same way as getStudentsReport, but checked against the
 * student's own facultyId/major (not the project's — a student can be in
 * scope even before enrolling in a project).
 */
export const getStudentDetail = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, STUDENT_DETAIL_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view this student.', 'אין לך הרשאה לצפות בסטודנט הזה.') });
  }

  const { studentId } = req.params;
  if (!isValidDocId(studentId)) {
    return res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') });
  }

  try {
    const studentSnap = await db.collection('users').doc(studentId).get();
    if (!studentSnap.exists || studentSnap.data()?.role !== 'student') {
      return res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    }
    const studentData = studentSnap.data()!;

    if (!(await canAccessStudentRecord(req.user, studentData))) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });
    }

    const activeProjectId: string | null = studentData.hasActiveProject ? (studentData.activeProjectId ?? null) : null;
    let project: { id: string; titleHe: string; titleEn: string; supervisorName: string | null; supervisorNames: string[]; semester: string | null; academicYear: string | null; projectStartDate: string | null; kind: 'thesis' | 'project'; prerequisites: ReturnType<typeof normalizePrerequisites> } | null = null;
    let projectDataForStart: FirebaseFirestore.DocumentData = {};
    let milestoneRows: any[] = [];
    let currentMilestone: { id: string; type: string; nameHe: string; nameEn: string; status: string; dueDate: string | null } | null = null;

    if (activeProjectId) {
      const projectSnap = await db.collection('projects').doc(activeProjectId).get();
      if (projectSnap.exists) {
        const projectData = projectSnap.data()!;
        let supervisorName: string | null = null;
        if (projectData.supervisorId) {
          const supSnap = await db.collection('users').doc(projectData.supervisorId).get();
          supervisorName = supSnap.data()?.displayName ?? null;
        }
        project = {
          id: projectSnap.id,
          titleHe: projectData.titleHe || projectData.titleEn || '',
          titleEn: projectData.titleEn || projectData.titleHe || '',
          supervisorName,
          // Semester + supervisor names (main first, then secondary).
          ...(await projectCardFields([projectData]))[0]!,
          // The academic year the project/enrollment started — "study year"
          // as opposed to the student's own yearOfStudy below.
          // Most creation paths don't set it — then from the start date.
          academicYear: projectData.academicYear
            || (projectData.projectStartDate?.toDate ? academicYearOf(projectData.projectStartDate.toDate()) : null),
          projectStartDate: projectData.projectStartDate?.toDate?.()?.toISOString() ?? null,
          // Thesis or project — shown at the top of the student page.
          kind: projectData.projectType === 'thesis' ? 'thesis' : 'project',
          // The courses this project required of its applicants.
          prerequisites: normalizePrerequisites(projectData.prerequisites),
        };

        projectDataForStart = projectData;
        const milestonesSnap = await db.collection('milestones')
          .where('projectId', '==', activeProjectId)
          .where('studentIds', 'array-contains', studentId)
          .get();

        milestoneRows = milestonesSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a: any, b: any) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));

        const current = milestoneRows.find((m) => !DONE_MILESTONE_STATUSES.has(m.status)) ?? milestoneRows[milestoneRows.length - 1];
        if (current) {
          currentMilestone = {
            id: current.id,
            type: current.type,
            nameHe: current.nameHe ?? current.type,
            nameEn: current.nameEn ?? current.type,
            status: current.status,
            dueDate: current.dueDate?.toDate?.()?.toISOString?.() ?? null,
          };
        }
      }
    }

    // Distinct prerequisite course names used by projects in the student's
    // faculty — offered as suggestions in the completed-courses editor, since
    // meetsPrerequisite matches on the exact subject string.
    const prerequisiteSubjects = new Set<string>();
    if (studentData.facultyId) {
      const facultyProjects = await db.collection('projects').where('facultyId', '==', studentData.facultyId).select('prerequisites').get();
      for (const p of facultyProjects.docs) {
        for (const pr of normalizePrerequisites(p.data().prerequisites)) prerequisiteSubjects.add(pr.subject);
      }
    }

    // Staff "revoke report link" action — shown only when the student has a
    // final report link, and only to the roles allowed to revoke it
    // (finalReportController.ts's revokeStudentFinalReportLinks).
    const studentContact = await getPrivateContact(studentSnap.id, studentData);
    const finalReport = {
      hasLink: await hasFinalReportLinks(studentSnap.id),
      canRevoke: hasAnyRole(req.user, FINAL_REPORT_REVOKE_ROLES),
    };

    const startDate = studentStart(studentData, projectDataForStart).date;
    // Why the student counts as stuck / overdue on the head and coordinator
    // dashboards — same calculation, spelled out on the student's own page.
    const stage = project ? computeProjectProgress(milestoneRows, projectDataForStart) : null;
    // Marking a milestone completed by hand from this page — the endpoint
    // (adminMilestoneOverrideController.ts) checks the same rules again.
    const canCompleteManually = !!project && hasAnyRole(req.user, ['administrative_secretary', 'system_admin'])
      && withinCoordinatorScope(req.user, {
        facultyId: projectDataForStart.facultyId ?? '',
        major: projectDataForStart.major || undefined,
        degreeLevel: projectDataForStart.degreeType || undefined,
        processType: projectDataForStart.projectType || undefined,
      });
    const templateSpecs = canCompleteManually ? await resolveProjectTemplateMilestones(projectDataForStart) : [];
    const derivedYear = startDate ? yearOfStudyFrom(startDate) : null;

    const grades: number[] = milestoneRows
      .map((m) => m.finalGradeByStudent?.[studentId] ?? m.finalGrade)
      .filter((g) => typeof g === 'number' && Number.isFinite(g));

    return res.status(200).json({
      finalReport,
      // Staff who have the Students Report see and edit the personal details
      // there, so the page leaves them out; the other roles have no such list.
      personalDetailsInList: hasAnyRole(req.user, STUDENTS_REPORT_ROLES),
      // Withdrew / stopped studies (studentWithdrawalController.ts) — shown
      // at the top of the page; canSetWithdrawal = may mark it or undo it.
      withdrawal: studentData.studentWithdrawal
        ? {
            kind: studentData.studentWithdrawal.kind,
            reason: studentData.studentWithdrawal.reason ?? null,
            at: studentData.studentWithdrawal.at?.toDate?.()?.toISOString?.() ?? null,
            byName: studentData.studentWithdrawal.byName ?? null,
            projectFrozen: studentData.studentWithdrawal.projectFrozen === true,
          }
        : null,
      canSetWithdrawal: hasAnyRole(req.user, ['administrative_secretary', 'grad_school_head', 'program_head', 'faculty_admin', 'system_admin']),
      // Average of the current project's milestones graded so far.
      averageGrade: computeAverageGrade(grades),
      gradedCount: grades.length,
      student: {
        id: studentSnap.id,
        name: studentData.displayName ?? '',
        // The editable personal details (profileFieldsController.ts's
        // updateStudentDetailsByStaff — open to everyone who can open this page).
        displayNameHe: effectiveName(studentData, 'he'),
        displayNameEn: effectiveName(studentData, 'en'),
        studentIdNumber: typeof studentData.studentId === 'string' ? studentData.studentId : '',
        facultyId: studentData.facultyId ?? null,
        major: studentData.major ?? null,
        degreeType: studentData.degreeType ?? null,
        specialization: studentData.specialization ?? null,
        gender: studentData.gender ?? null,
        /** fall / spring / summer — the semester the studies started. */
        startSemester: startSemesterOf(studentData),
        // Nobody recorded one, so the default (fall) is shown.
        startSemesterIsDefault: !projectSemesterOf(studentData.startSemester),
        // The academic year the studies started, shown with the semester.
        studiesStartYear: startDate ? academicYearOf(startDate) : null,
        // Options staff may pick from on the student detail page (empty =
        // program has no specializations, so no editor is shown).
        specializationOptions: specializationsForStudent(studentData),
        // Checked against project prerequisites when the student browses/
        // applies — editable on the detail page (see studentTrackController.ts's
        // setStudentCompletedCourses).
        completedCourses: normalizeCompletedCourses(studentData.completedCourses),
        prerequisiteSubjects: [...prerequisiteSubjects].sort((a, b) => a.localeCompare(b)),
        email: studentData.email ?? '',
        phoneNumber: studentContact.phoneNumber,
        // Stored for students who signed up; for roster students who haven't,
        // counted from their start (yearOfStudyDerived tells which).
        yearOfStudy: studentData.yearOfStudy ?? derivedYear,
        yearOfStudyDerived: studentData.yearOfStudy == null && derivedYear != null,
        // Thesis/project track — see config/studentTrack.ts. trackPolicy is
        // re-resolved live (not read off the student's own snapshotted copy)
        // so this always reflects the current config even for a student doc
        // written before this feature existed.
        trackPolicy: resolveTrackPolicy(studentData.degreeType, studentData.major),
        track: studentData.track ?? null,
        trackLocked: studentData.trackLocked ?? false,
        thesisEligibility: studentData.thesisEligibility ?? null,
      },
      project,
      currentMilestone,
      stageProgress: stage?.current
        ? {
            isStuck: stage.isStuck,
            isOverdue: stage.isOverdue,
            daysInStage: stage.daysInStage,
            stuckAfterDays: STUCK_THRESHOLD_DAYS,
            since: stage.stageSince?.toISOString() ?? null,
            sinceFrom: stage.stageSinceFrom,
          }
        : null,
      // Already-submitted milestones (anything past 'pending') — the
      // student's history of what she handed in and what she got for it.
      milestones: milestoneRows
        .filter((m) => m.status !== 'pending')
        .map((m) => ({
          id: m.id,
          type: m.type,
          nameHe: m.nameHe ?? m.type,
          nameEn: m.nameEn ?? m.type,
          status: m.status,
          dueDate: m.dueDate?.toDate?.()?.toISOString?.() ?? null,
          submittedAt: m.submittedAt?.toDate?.()?.toISOString?.() ?? null,
          finalGrade: m.finalGradeByStudent?.[studentId] ?? m.finalGrade ?? null,
          gradeApproved: m.gradeApproved ?? false,
        })),
      // Every milestone on the track, pending ones included — powers the
      // coordinator's visual progress roadmap (components/MilestoneTimeline)
      // so she can see the whole path, not just what's been submitted so far.
      milestoneRoadmap: milestoneRows.map((m: any) => ({
        id: m.id,
        type: m.type,
        // Snapshotted from the workflow template at enrollment — the only
        // real name a custom milestone type has (see
        // lib/milestoneLabel.ts's milestoneDisplayName).
        nameHe: m.nameHe ?? null,
        nameEn: m.nameEn ?? null,
        order: typeof m.order === 'number' ? m.order : undefined,
        status: m.status,
        dueDate: m.dueDate?.toDate?.()?.toISOString?.() ?? null,
        submittedAt: m.submittedAt?.toDate?.()?.toISOString?.() ?? null,
        fileUrls: m.fileUrls ?? [],
        submissionNote: m.submissionNote ?? '',
        finalGrade: m.finalGradeByStudent?.[studentId] ?? m.finalGrade ?? null,
        supervisorScore: m.supervisorScore ?? null,
        // The resolved defense date (see defenseScheduling.ts's
        // finalizeMatchedDate) is written to `dueDate`, the same field every
        // other milestone type's due date lives in — but only expose it here
        // once the status confirms that's actually what happened; see
        // isDefenseDateConfirmed's own comment.
        defenseDate: isDefenseDateConfirmed(m.status) ? m.dueDate?.toDate?.()?.toISOString?.() ?? null : null,
        seminarScheduling: m.seminarScheduling ?? false,
        seminarSchedule: m.seminarSchedule ?? null,
        defenseRoom: m.defenseRoom ?? null,
        defenseBuilding: m.defenseBuilding ?? null,
        defenseTime: m.defenseTime ?? null,
        onlineDefenseLink: m.onlineDefenseLink ?? null,
        defenseMode: m.defenseMode ?? null,
        zoomMeeting: m.zoomMeeting ?? null,
        defenseDurationMinutes: m.defenseDurationMinutes ?? null,
        examinerNames: m.examinerNames ?? [],
        examinerIds: m.examinerIds ?? [],
        // The milestone's real approval chain (snapshotted from its
        // workflow template) — without these the roadmap could only show a
        // generic supervisor→coordinator chain for every milestone.
        routing: Array.isArray(m.routing) ? m.routing.map((s: any) => ({ id: s.id, role: s.role, action: s.action })) : undefined,
        currentStageIndex: typeof m.currentStageIndex === 'number' ? m.currentStageIndex : undefined,
        // CS "בחינה" milestone — its real chain is thesisExam.ts's own flow,
        // not `routing` (see MilestoneTimeline's buildThesisExamChain).
        thesisExamFlow: m.thesisExamFlow === true,
        examSchedule: m.examSchedule ?? null,
        // Electrical M.Sc. project combined defense (defenseScheduling.ts's
        // coordinator-picks mode) — its timeline adds the grades and the
        // admin coordinator's final approval as their own steps.
        coordinatorPicksDefenseDate: m.coordinatorPicksDefenseDate === true,
        gradeApproved: !!m.gradeApproved,
        gradeOverride: m.gradeOverride ? { status: m.gradeOverride.status ?? null } : null,
        // Finished outside the system: its grade is entered by hand.
        importedAsDone: m.importedAsDone === true,
        importedApprovalOnly: m.importedApprovalOnly === true,
        manualCompletion: canCompleteManually
          ? {
              canComplete: completionBlock(m, milestoneRows) === null,
              canUndo: canUndoCompletion(m, milestoneRows),
              takesGrade: milestoneTakesGrade((templateSpecs.find((t) => t.type === m.type) ?? m) as any, m.routing ?? []),
            }
          : null,
      })),
    });
  } catch (error: any) {
    console.error('getStudentDetail error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load student detail.', 'טעינת פרטי הסטודנט נכשלה.') });
  }
};

/**
 * GET /api/project-coordinator/grade-overrides
 * Every defense milestone with a pending grade override (see
 * supervisorController.ts's decideFinalGrade) in the coordinator's assigned
 * degree(s) — the auto-calculated grade, the supervisor's proposed grade and
 * reason, so she can approve the change or keep the automatic one (see
 * gradSchoolHeadController.ts's decideGradeOverride, which this queue's
 * actions call into). Same coordinatorScopes-based scope resolution as
 * getProjectCoordinatorDashboard/getStudentsReport above.
 */
export const getPendingGradeOverrides = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, PROJECT_COORDINATOR_DASHBOARD_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view this queue.', 'אין לך הרשאה לצפות בתור הזה.') });
  }

  try {
    const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
    const scopes: DegreeScope[] = isSystemAdmin ? [] : resolveCoordinatorScopes(req.user);

    if (!isSystemAdmin && scopes.length === 0) {
      return res.status(200).json({ overrides: [] });
    }

    // Milestones don't carry `major` — same faculty-only scoping limitation
    // as milestoneController.ts's administrative_secretary branch.
    const milestoneDocsById = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    if (isSystemAdmin) {
      const snap = await db.collection('milestones').where('gradeOverride.status', '==', 'pending').get();
      snap.docs.forEach((d) => milestoneDocsById.set(d.id, d));
    } else {
      const facultyIds = [...new Set(scopes.map((s) => s.facultyId))];
      await Promise.all(facultyIds.map(async (facultyId) => {
        const snap = await db.collection('milestones')
          .where('facultyId', '==', facultyId)
          .where('gradeOverride.status', '==', 'pending')
          .get();
        snap.docs.forEach((d) => milestoneDocsById.set(d.id, d));
      }));
    }
    // A form still waiting on staff signatures isn't hers yet (formSignoffs.ts).
    const milestones = [...milestoneDocsById.values()]
      .map((d) => ({ id: d.id, ...d.data() } as Record<string, any>))
      .filter((m) => formSignoffsComplete(m));

    const projectIds = [...new Set(milestones.map((m) => m.projectId).filter(Boolean))];
    const projectSnaps = await Promise.all(projectIds.map((id) => db.collection('projects').doc(id).get()));
    const projectsById: Record<string, any> = {};
    projectSnaps.forEach((snap) => { if (snap.exists) projectsById[snap.id] = snap.data(); });

    const studentIds = [...new Set(milestones.flatMap((m) => m.studentIds ?? []))];
    const studentSnaps = await Promise.all(studentIds.map((id) => db.collection('users').doc(id).get()));
    const studentNameById: Record<string, string> = {};
    studentSnaps.forEach((snap) => { if (snap.exists) studentNameById[snap.id] = snap.data()?.displayName ?? snap.id; });

    const overrides = milestones.map((m) => {
      const project = projectsById[m.projectId] ?? {};
      // What actually drove autoCalculatedFinalGrade (see
      // projectController.ts's maybeFinalizeAutoCalculatedGrade) — the
      // coordinator sees only the two aggregate numbers otherwise, with no
      // way to tell whether a disputed grade came from the supervisor's
      // evaluation or an examiner's before deciding on an override.
      const examinerIds: string[] = m.examinerIds ?? [];
      const examinerEvals: Record<string, { project?: { total: number; fileUrls?: string[] }; defense?: { total: number; fileUrls?: string[] } }> = m.examinerEvaluations ?? {};
      const examinerProjectAvg = examinerIds.length > 0
        ? Math.round(examinerIds.reduce((sum, id) => sum + (examinerEvals[id]?.project?.total ?? 0), 0) / examinerIds.length)
        : null;
      const examinerDefenseAvg = examinerIds.length > 0
        ? Math.round(examinerIds.reduce((sum, id) => sum + (examinerEvals[id]?.defense?.total ?? 0), 0) / examinerIds.length)
        : null;
      // Any file attached alongside a rubric/decision (optional — see
      // projectController.ts's submitSupervisorEvaluation/submitExaminerEvaluation
      // and supervisorController.ts's decideFinalGrade) so the coordinator
      // can open the actual paper-form record behind a disputed grade, not
      // just the numbers.
      const supervisorEvaluationFileUrls: string[] = m.supervisorEvaluation?.fileUrls ?? [];
      const examinerProjectFileUrls: string[] = Object.values(examinerEvals).flatMap((e) => e.project?.fileUrls ?? []);
      const examinerDefenseFileUrls: string[] = Object.values(examinerEvals).flatMap((e) => e.defense?.fileUrls ?? []);
      const gradeOverrideFileUrls: string[] = m.gradeOverride?.fileUrls ?? [];

      return {
        milestoneId: m.id,
        projectId: m.projectId ?? null,
        projectTitleHe: project.titleHe ?? '',
        projectTitleEn: project.titleEn ?? '',
        studentNames: (m.studentIds ?? []).map((sid: string) => studentNameById[sid] ?? sid),
        // 'auto_confirmed' means the supervisor accepted the computed grade
        // as-is (no dispute) — still routed here so the coordinator signs
        // off on every final grade, not just contested ones. Legacy docs
        // written before this field existed default to 'override' so older
        // pending rows keep rendering with the two-way compare UI.
        kind: m.gradeOverride?.kind ?? 'override',
        autoCalculatedFinalGrade: m.autoCalculatedFinalGrade ?? null,
        proposedGrade: m.gradeOverride?.proposedGrade ?? null,
        reason: m.gradeOverride?.reason ?? '',
        proposedAt: m.gradeOverride?.proposedAt?.toDate?.()?.toISOString?.() ?? null,
        supervisorEvaluationTotal: m.supervisorEvaluation?.total ?? null,
        examinerProjectAvg,
        examinerDefenseAvg,
        supervisorEvaluationFileUrls,
        examinerProjectFileUrls,
        examinerDefenseFileUrls,
        gradeOverrideFileUrls,
        // Per-student evaluation form (finalGradeComponents.perStudent) —
        // one computed and one proposed grade per student; the client shows
        // these per student and links to the full signed form.
        perStudent: !!m.finalGradeComponents?.perStudent,
        // A form split across milestones (M.Sc. project: book +
        // presentation) puts several rows per project in this queue.
        milestoneNameHe: m.nameHe ?? '',
        milestoneNameEn: m.nameEn ?? '',
        students: (m.studentIds ?? []).map((sid: string) => ({
          id: sid,
          name: studentNameById[sid] ?? sid,
          autoCalculatedFinalGrade: m.autoCalculatedFinalGradeByStudent?.[sid] ?? null,
          proposedGrade: m.gradeOverride?.proposedGrades?.[sid] ?? null,
        })),
      };
    });

    return res.status(200).json({ overrides });
  } catch (error: any) {
    console.error('getPendingGradeOverrides error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load pending grade overrides.', 'טעינת רשימת שינויי הציונים הממתינים נכשלה.') });
  }
};

/** Resolves the caller's scope plus the optional `?facultyId=` query filter —
 *  one faculty within scope, or omitted for the aggregate view across every
 *  faculty the caller can see. Shared by getCoordinatorStatistics and
 *  exportCoordinatorStatistics so both stay in sync.
 *
 *  Scope differs per role, since this endpoint now serves two different
 *  dashboards:
 *  - system_admin: unrestricted (every faculty).
 *  - administrative_secretary: usually provisioned with a useless 'all'
 *    facultyId sentinel (see CROSS_FACULTY_ROLES) with her real scope living
 *    only in coordinatorScopes — but a single-major faculty like data_science
 *    (one major, named after the faculty itself) has nothing left to narrow
 *    with a coordinatorScopes entry, so that account is commonly provisioned
 *    with a real facultyId instead and an empty coordinatorScopes array (see
 *    resolveCoordinatorScopes above). Falls back to that facultyId the same
 *    way `coordinator` below does; no coordinatorScopes AND no real facultyId
 *    means nothing to see (noScopeAssigned), not "everything."
 *  - coordinator: a real single facultyId (coordinatorController.ts's
 *    getCoordinatorDashboard reads it directly, no coordinatorScopes
 *    involved there) — falls back to that facultyId whenever coordinatorScopes
 *    is empty, which is the common case for this role. coordinatorScopes is a
 *    shared, non-exclusive field (see CoordinatorScopesModal) that CAN also be
 *    set on a `coordinator` account to narrow/replace that default — when
 *    present, it wins, same as it does for administrative_secretary. */
function resolveStatisticsScope(req: AuthenticatedRequest): {
  error?: { status: number; message: string };
  isSystemAdmin: boolean;
  scopes: DegreeScope[];
  allowedFacultyIds: string[];
  requestedFacultyId?: string;
} {
  const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
  const scopes: DegreeScope[] = isSystemAdmin ? [] : resolveCoordinatorScopes(req.user);
  // system_admin has no coordinatorScopes/facultyId of its own to derive this
  // from (unrestricted by design) — without this, its faculty filter dropdown
  // would have no options to narrow by at all. Every other role's dropdown is
  // still built from their real scopes above, never this full list.
  const allowedFacultyIds = isSystemAdmin
    ? Object.keys(FACULTY_NAMES)
    : [...new Set(scopes.map((s) => s.facultyId))];

  const requestedFacultyId = (req.query.facultyId as string | undefined) || undefined;
  if (requestedFacultyId && !isSystemAdmin && !allowedFacultyIds.includes(requestedFacultyId)) {
    return {
      error: { status: 403, message: L(req, 'You may only view statistics for your own assigned faculties.', 'ניתן לצפות בסטטיסטיקות רק של הפקולטות שהוקצו לך.') },
      isSystemAdmin, scopes, allowedFacultyIds,
    };
  }

  const result: ReturnType<typeof resolveStatisticsScope> = { isSystemAdmin, scopes, allowedFacultyIds };
  if (requestedFacultyId) result.requestedFacultyId = requestedFacultyId;
  return result;
}

/**
 * GET /api/project-coordinator/statistics
 * The six job-relevant statistics an administrative coordinator asked for:
 * milestone distribution, milestone completion rates, final grades, applications
 * per faculty, on-time completion, and year-of-study distribution — each
 * computable both across every faculty in the caller's scope (no `facultyId`
 * query param) and narrowed to one (see coordinatorStatistics.ts for the
 * actual aggregation logic). Same coordinatorScopes-based scope resolution as
 * getProjectCoordinatorDashboard/getStudentsReport above — NOT
 * reportsController.ts's facultyId model, which administrative_secretary
 * can't use (her real scope lives in coordinatorScopes, not req.user.facultyId).
 */
export const getCoordinatorStatistics = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_STATISTICS_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view these statistics.', 'אין לך הרשאה לצפות בסטטיסטיקות אלה.') });
  }

  try {
    const scope = resolveStatisticsScope(req);
    if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });
    const { isSystemAdmin, scopes, allowedFacultyIds, requestedFacultyId } = scope;

    if (!isSystemAdmin && scopes.length === 0) {
      return res.status(200).json({ noScopeAssigned: true, allowedFacultyIds: [] });
    }

    const records = await gatherScopedEngagements(scopes, isSystemAdmin, requestedFacultyId);
    const applicationScope: string[] | 'all' = requestedFacultyId
      ? [requestedFacultyId]
      : (isSystemAdmin ? 'all' : allowedFacultyIds);

    const [finalGrades, applicationsByFaculty, onTimeCompletion, supervisorPaymentRates] = await Promise.all([
      finalGradesStats(records),
      applicationsByFacultyStats(applicationScope),
      onTimeCompletionStats(records),
      getSupervisorPaymentRates(),
    ]);

    return res.status(200).json({
      allowedFacultyIds,
      milestoneDistribution: milestoneDistributionStats(records),
      milestoneCompletion: milestoneCompletionStats(records),
      finalGrades,
      applicationsByFaculty,
      onTimeCompletion,
      yearOfStudyDistribution: yearOfStudyDistributionStats(records),
      supervisorPaymentRates,
      supervisorCreditPoints: supervisorCreditPointsStats(records, supervisorPaymentRates),
    });
  } catch (error: any) {
    console.error('getCoordinatorStatistics error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load statistics.', 'טעינת הסטטיסטיקות נכשלה.') });
  }
};

/**
 * PUT /api/project-coordinator/supervisor-payment-rates
 * Lets an administrative coordinator (or coordinator/system_admin) fill in
 * the per-faculty×category credit-point rate she uses to approve supervisor
 * payments (see supervisorCreditPointsStats above) — the values themselves
 * aren't fixed yet, so this exists to let her set/adjust them over time
 * rather than have them hardcoded. Body: { rates: { [facultyId]: {
 * msc_thesis, msc_project, bsc_project } } } — same scope rules as the
 * statistics endpoint (resolveStatisticsScope): system_admin may edit any
 * faculty, everyone else only their own allowedFacultyIds.
 */
export const updateSupervisorPaymentRates = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_STATISTICS_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to edit these rates.', 'אין לך הרשאה לערוך את התעריפים האלה.') });
  }

  try {
    const scope = resolveStatisticsScope(req);
    if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });
    const { isSystemAdmin, allowedFacultyIds } = scope;

    const body = (req.body?.rates ?? {}) as SupervisorPaymentRates;
    if (typeof body !== 'object' || body === null) {
      return res.status(400).json({ message: L(req, 'Invalid rates payload.', 'מבנה נתוני התעריפים אינו תקין.') });
    }

    const updates: SupervisorPaymentRates = {};
    for (const [facultyId, row] of Object.entries(body)) {
      if (!isSystemAdmin && !allowedFacultyIds.includes(facultyId)) {
        return res.status(403).json({ message: L(req, `You may only edit rates for your own assigned faculties (not ${facultyId}).`, `ניתן לערוך תעריפים רק עבור הפקולטות שהוקצו לך (לא ${facultyId}).`) });
      }
      const clean = { msc_thesis: null as number | null, msc_project: null as number | null, bsc_project: null as number | null };
      for (const cat of ['msc_thesis', 'msc_project', 'bsc_project'] as const) {
        const v = (row as any)?.[cat];
        if (v === null || v === undefined || v === '') continue;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) {
          return res.status(400).json({ message: L(req, `Invalid rate for ${facultyId}/${cat}.`, `תעריף לא תקין עבור ${facultyId}/${cat}.`) });
        }
        clean[cat] = n;
      }
      updates[facultyId] = clean;
    }

    const rates = await setSupervisorPaymentRates(updates);
    return res.status(200).json({ rates });
  } catch (error: any) {
    console.error('updateSupervisorPaymentRates error:', error);
    return res.status(500).json({ message: L(req, 'Failed to save rates.', 'שמירת התעריפים נכשלה.') });
  }
};

function addStatsSheet(workbook: XLSX.WorkBook, name: string, rows: Record<string, any>[]) {
  const worksheet = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Info: 'No data' }]);
  if (rows.length > 0) {
    const headers = Object.keys(rows[0]!);
    worksheet['!cols'] = headers.map((h) => ({ wch: Math.max(h.length + 2, 14) }));
  }
  XLSX.utils.book_append_sheet(workbook, worksheet, name.slice(0, 31));
}

/**
 * GET /api/project-coordinator/statistics/export
 * Same data as getCoordinatorStatistics, as a multi-sheet .xlsx — one sheet
 * per section — reusing reportsController.ts's exact
 * json_to_sheet/book_new/book_append_sheet/write buffer-streaming pattern
 * (not that controller's access control, for the same reason as above).
 */
export const exportCoordinatorStatistics = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_STATISTICS_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to export these statistics.', 'אין לך הרשאה לייצא את הסטטיסטיקות האלה.') });
  }

  try {
    const scope = resolveStatisticsScope(req);
    if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });
    const { isSystemAdmin, scopes, allowedFacultyIds, requestedFacultyId } = scope;

    if (!isSystemAdmin && scopes.length === 0) {
      return res.status(400).json({ message: L(req, 'No degree assigned — nothing to export.', 'לא הוקצתה תוכנית לימודים — אין מה לייצא.') });
    }

    const records = await gatherScopedEngagements(scopes, isSystemAdmin, requestedFacultyId);
    const applicationScope: string[] | 'all' = requestedFacultyId
      ? [requestedFacultyId]
      : (isSystemAdmin ? 'all' : allowedFacultyIds);

    const [finalGrades, applicationsByFaculty, onTimeCompletion, supervisorPaymentRates] = await Promise.all([
      finalGradesStats(records),
      applicationsByFacultyStats(applicationScope),
      onTimeCompletionStats(records),
      getSupervisorPaymentRates(),
    ]);
    const milestoneDistribution = milestoneDistributionStats(records);
    const milestoneCompletion = milestoneCompletionStats(records);
    const yearOfStudyDistribution = yearOfStudyDistributionStats(records);
    const supervisorCreditPoints = supervisorCreditPointsStats(records, supervisorPaymentRates);

    const workbook = XLSX.utils.book_new();
    addStatsSheet(workbook, 'MilestoneDistribution', milestoneDistribution.map((r) => ({
      Type: r.nameEn || r.type, Count: r.count, Percent: r.percent,
    })));
    addStatsSheet(workbook, 'MilestoneCompletion', milestoneCompletion.map((r) => ({
      Type: r.nameEn || r.type, TotalReached: r.totalReached, Completed: r.completed, Percent: r.percent,
    })));
    addStatsSheet(workbook, 'FinalGrades', finalGrades.byStudent.map((r) => ({
      Student: r.studentName, Faculty: r.facultyId, Project: r.projectTitleEn || r.projectTitleHe,
      FinalGrade: r.finalGrade ?? '', Unconfigured: r.unconfigured ? 'Yes' : 'No',
    })));
    addStatsSheet(workbook, 'ApplicationsByFaculty', applicationsByFaculty.map((r) => ({
      Faculty: r.facultyId, Count: r.count, Percent: r.percent,
    })));
    addStatsSheet(workbook, 'OnTimeCompletion', onTimeCompletion.map((r) => ({
      Faculty: r.facultyId, OnTime: r.onTime, Late: r.late, Total: r.total, PercentOnTime: r.percentOnTime,
    })));
    addStatsSheet(workbook, 'YearOfStudy', yearOfStudyDistribution.map((r) => ({
      Year: r.yearOfStudy, Count: r.count, AvgProgressPercent: r.averageProgressPercent,
    })));
    addStatsSheet(workbook, 'SupervisorCreditPoints', supervisorCreditPoints.map((r) => ({
      Faculty: r.facultyId, Supervisor: r.supervisorName,
      ThesisCount: r.counts.msc_thesis, MastersProjectCount: r.counts.msc_project, BachelorsProjectCount: r.counts.bsc_project,
      TotalProjects: r.totalProjects, TotalPoints: r.totalPoints, RatesIncomplete: r.incompleteRates ? 'Yes' : 'No',
    })));

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="coordinator-statistics.xlsx"');
    return res.status(200).send(buffer);
  } catch (error: any) {
    console.error('exportCoordinatorStatistics error:', error);
    return res.status(500).json({ message: L(req, 'Failed to export statistics.', 'ייצוא הסטטיסטיקות נכשל.') });
  }
};
