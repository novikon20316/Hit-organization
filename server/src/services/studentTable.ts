// src/services/studentTable.ts
//
// The student table on the landing page of both the graduate school head and
// the administrative coordinator: one row per student with their project and
// where it stands, plus students in scope who have no project yet. Built once
// here so the two roles always read the same student the same way — only the
// scope (which faculties/degrees) differs between them.

import { db } from '../config/firebase.js';
import { computeProjectProgress, type MilestoneDoc } from './studentProgress.js';
import { resolveEnrolledTrack } from './studentTrack.js';
import { resolveTrackPolicy } from '../config/studentTrack.js';
import { resolveMilestoneOrder } from './workflowTemplates.js';

export type StudentTableStatus = 'active' | 'stuck' | 'overdue' | 'completed' | 'no_project' | 'applied' | 'left';

export interface StudentTableRow {
  /** Null only for a project with no student enrolled. */
  studentId: string | null;
  studentName: string;
  email: string;
  projectId: string | null;
  projectTitleHe: string | null;
  projectTitleEn: string | null;
  facultyId: string;
  degreeType: string | null;
  track: 'thesis' | 'project' | null;
  supervisorId: string | null;
  supervisorName: string | null;
  milestoneHe: string | null;
  milestoneEn: string | null;
  /** Position of the current milestone in the process, for sorting. */
  milestoneOrder: number | null;
  daysInStage: number | null;
  daysInProject: number | null;
  /** Everything that applies: a project can be active, stuck and overdue. */
  status: StudentTableStatus[];
}

/** A milestone of the project still waits for the student past its due date
 *  (never while the project's clock is paused). */
export function hasOverdueMilestone(milestones: any[], isActivelyPaused: boolean): boolean {
  const now = Date.now();
  return !isActivelyPaused && milestones.some(
    (m) => m.status === 'pending' && !!m.dueDate?.toDate && m.dueDate.toDate().getTime() < now,
  );
}

/** The defense got its final approval, or the project was closed. */
export function isProjectCompleted(milestones: any[], project: FirebaseFirestore.DocumentData): boolean {
  return project.status === 'completed'
    || milestones.find((m) => m.type === 'defense')?.status === 'coordinator_approved';
}

export function projectStudentRows(input: {
  projectId: string;
  project: FirebaseFirestore.DocumentData;
  milestones: MilestoneDoc[];
  usersById: Map<string, FirebaseFirestore.DocumentData>;
}): StudentTableRow[] {
  const { projectId, project, milestones, usersById } = input;
  const progress = computeProjectProgress(milestones, project);
  const completed = isProjectCompleted(milestones, project);

  const status: StudentTableStatus[] = [];
  if (project.status === 'active' || project.status === 'in_progress') status.push('active');
  if (progress.isStuck && !completed) status.push('stuck');
  if (!completed && hasOverdueMilestone(milestones, progress.isActivelyPaused)) status.push('overdue');
  if (completed) status.push('completed');

  const current = progress.current;
  const order = current ? resolveMilestoneOrder(current) : null;
  const base = {
    projectId,
    projectTitleHe: project.titleHe || project.titleEn || null,
    projectTitleEn: project.titleEn || project.titleHe || null,
    facultyId: project.facultyId ?? '',
    degreeType: project.degreeType ?? null,
    supervisorId: project.supervisorId ?? null,
    supervisorName: project.supervisorId ? (usersById.get(project.supervisorId)?.displayName ?? null) : null,
    milestoneHe: current?.nameHe ?? current?.nameEn ?? current?.type ?? null,
    milestoneEn: current?.nameEn ?? current?.type ?? null,
    milestoneOrder: order === Number.MAX_SAFE_INTEGER ? null : order,
    daysInStage: current ? progress.daysInStage : null,
    daysInProject: progress.daysInProject,
    status,
  };

  const studentIds: string[] = project.enrolledStudentIds ?? [];
  if (studentIds.length === 0) {
    return [{ ...base, studentId: null, studentName: '', email: '', track: project.projectType === 'thesis' ? 'thesis' : 'project' }];
  }
  return studentIds.map((sid) => {
    const student = usersById.get(sid);
    return {
      ...base,
      studentId: sid,
      studentName: student?.displayName ?? '',
      email: student?.email ?? '',
      track: resolveEnrolledTrack(project, student ?? {}),
      // Withdrew / stopped studies (studentWithdrawalController.ts).
      status: student?.studentWithdrawal ? [...status.filter((x) => x === 'completed'), 'left'] : status,
    };
  });
}

/** Students in scope who are on no project. `enrolledIds` are the students
 *  already listed through a project. */
export async function studentsWithoutProjectRows(input: {
  scopes: Array<{ facultyId: string; major?: string }> | 'all';
  mastersOnly: boolean;
  enrolledIds: Set<string>;
}): Promise<StudentTableRow[]> {
  const students = db.collection('users').where('role', '==', 'student');
  const snaps = input.scopes === 'all'
    ? [await students.get()]
    : await Promise.all(input.scopes.map((s) => {
      const q = students.where('facultyId', '==', s.facultyId);
      return (s.major ? q.where('major', '==', s.major) : q).get();
    }));

  const byId = new Map<string, FirebaseFirestore.DocumentData>();
  snaps.forEach((snap) => snap.docs.forEach((d) => {
    const u = d.data();
    if (input.enrolledIds.has(d.id)) return;
    // On a project outside this table (another faculty or degree).
    if (u.hasActiveProject && u.activeProjectId) return;
    if (input.mastersOnly && u.degreeType !== 'masters') return;
    byId.set(d.id, u);
  }));
  if (byId.size === 0) return [];

  const ids = [...byId.keys()];
  const applied = new Set<string>();
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  // Status is checked here rather than in the query: it needs no index.
  const applicationSnaps = await Promise.all(
    chunks.map((c) => db.collection('applications').where('studentId', 'in', c).get()),
  );
  applicationSnaps.forEach((snap) => snap.docs.forEach((d) => {
    const a = d.data();
    if (a.status === 'applied' || a.status === 'meeting_requested') applied.add(a.studentId);
  }));

  return ids.map((id): StudentTableRow => {
    const u = byId.get(id)!;
    return {
      studentId: id,
      studentName: u.displayName ?? '',
      email: u.email ?? '',
      projectId: null,
      projectTitleHe: null,
      projectTitleEn: null,
      facultyId: u.facultyId ?? '',
      degreeType: u.degreeType ?? null,
      // Null = still open: the student may yet do either.
      track: resolveTrackPolicy(u.degreeType, u.major) === 'project_only'
        ? 'project'
        : u.track === 'thesis' || u.track === 'project' ? u.track : null,
      supervisorId: null,
      supervisorName: null,
      milestoneHe: null,
      milestoneEn: null,
      milestoneOrder: null,
      daysInStage: null,
      daysInProject: null,
      status: u.studentWithdrawal ? ['no_project', 'left'] : applied.has(id) ? ['no_project', 'applied'] : ['no_project'],
    };
  });
}
