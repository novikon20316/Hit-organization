// src/services/reportDetails.ts
//
// The extra values behind the Reports screen's optional columns
// (reportColumns.ts), worked out for one student on one project. A pure
// calculation over documents gatherEngagements has already loaded.
//
// In a group project every student has their own set of milestone documents
// (see projectEnrollment.ts), so everything here reads only that student's —
// never simply the project's first milestone of a type, which may be a
// teammate's. Phone numbers are deliberately absent: they're kept
// server-only (privateContact.ts) and a report is a file that gets passed on.

import { computeMedianGrade } from './gradeEngine.js';
import { countMilestoneRejections } from './milestoneRevisions.js';
import type { MilestoneDoc } from './studentProgress.js';
import { isDefenseDateConfirmed, resolveMilestoneOrder } from './workflowTemplates.js';

/** Milestone types common enough to have columns of their own. Any other
 *  type (templates can define custom ones) appears in the all-milestones and
 *  all-grades columns. The defense has its own columns. */
export const DETAILED_MILESTONE_TYPES = ['research_proposal', 'progress_report', 'final_report', 'poster'] as const;

const DONE_STATUSES = new Set(['coordinator_approved', 'completed']);

/** A milestone grade cell's value when the milestone was approved without a
 *  number (approve/reject only). */
export const APPROVED_WITHOUT_GRADE = 'approved';

type Doc = FirebaseFirestore.DocumentData;
export type ReportDetails = Record<string, string | number | boolean | string[] | null>;

/** A timestamp as an ISO string — some are Firestore Timestamps, some are
 *  already ISO strings. */
export function toIso(v: unknown): string | null {
  if (!v) return null;
  const d = (v as { toDate?: () => Date }).toDate?.() ?? new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** One student's milestones, in order. A milestone with no student list
 *  predates per-student milestones and counts for everyone. */
export function milestonesOf(milestones: MilestoneDoc[], studentId: string | null): MilestoneDoc[] {
  return milestones
    .filter((m) => {
      const ids = m.studentIds as string[] | undefined;
      return !studentId || !ids?.length || ids.includes(studentId);
    })
    .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));
}

/** The student's own grade on a milestone; `finalGrade` alone can be the
 *  group's average. */
export function studentGrade(m: MilestoneDoc | undefined, studentId: string | null): number | null {
  const own = studentId ? (m?.finalGradeByStudent as Record<string, number> | undefined)?.[studentId] : undefined;
  return own ?? m?.finalGrade ?? null;
}

export function reportDetails(input: {
  project: Doc;
  studentId: string | null;
  student: Doc | undefined;
  advisor: Doc | undefined;
  secondaryAdvisor: Doc | undefined;
  usersById: Record<string, Doc>;
  milestones: MilestoneDoc[];
  currentType: string | null;
}): ReportDetails {
  const { project, studentId, student, usersById, currentType } = input;
  const own = milestonesOf(input.milestones, studentId);
  // Milestones go in order — one opens only once every earlier one is done
  // (the student dashboard's isUnlocked). Later ones say nothing yet, so the
  // milestone columns leave them out.
  const reached = own.filter((m) => own.every((prev) =>
    resolveMilestoneOrder(prev) >= resolveMilestoneOrder(m) || DONE_STATUSES.has(prev.status)));
  // The milestone the report names as current, in this student's own copy.
  const current = own.find((m) => m.type === currentType);
  const defense = own.find((m) => m.type === 'defense');
  const done = own.filter((m) => DONE_STATUSES.has(m.status)).length;
  const submissions = own.map((m) => toIso(m.submittedAt)).filter((d): d is string => d !== null).sort();
  const due = toIso(current?.dueDate);
  const teamIds: string[] = project.enrolledStudentIds ?? [];
  const confirmed = isDefenseDateConfirmed(defense?.status);
  const examinerIds = defense?.examinerIds ?? [];
  const name = (id: string) => (usersById[id]?.displayName as string | undefined) ?? '';

  const named = (lang: 'he' | 'en', value: (m: MilestoneDoc) => string | null) =>
    reached.flatMap((m) => {
      const v = value(m);
      const title = (lang === 'he' ? m.nameHe || m.nameEn : m.nameEn || m.nameHe) || m.type;
      return v === null ? [] : [`${title}: ${v}`];
    });
  const doneText = (lang: 'he' | 'en') => (m: MilestoneDoc) =>
    DONE_STATUSES.has(m.status) ? (lang === 'he' ? 'הושלם' : 'Done') : (lang === 'he' ? 'פתוח' : 'Open');
  const gradeText = (m: MilestoneDoc) => {
    const grade = studentGrade(m, studentId);
    return grade === null ? null : String(grade);
  };

  const details: ReportDetails = {
    studentEmail: student?.email ?? null,
    specialization: student?.specialization ?? null,
    accumulatedCredits: typeof student?.accumulatedCredits === 'number' ? student.accumulatedCredits : null,
    advisorEmail: input.advisor?.email ?? null,
    secondaryAdvisorEmail: input.secondaryAdvisor?.email ?? null,

    recordNumber: project.recordNumber ?? null,
    projectStartDate: toIso(project.projectStartDate),
    projectCompletedAt: toIso(project.completedAt),
    teamSize: teamIds.length,
    teammates: teamIds.filter((id) => id !== studentId).map(name).filter(Boolean),

    currentStatus: current?.status ?? null,
    currentDueDate: due,
    // Nothing is due once the milestone has been handed in or approved.
    daysUntilDue: due && (current?.status === 'pending' || current?.status === 'rejected')
      ? Math.ceil((new Date(due).getTime() - Date.now()) / 86_400_000)
      : null,
    milestonesDone: done,
    milestonesTotal: own.length,
    progressPercent: own.length > 0 ? Math.round((done / own.length) * 100) : null,
    lastSubmittedAt: submissions[submissions.length - 1] ?? null,
    timesReturned: own.reduce((sum, m) => sum + countMilestoneRejections(m), 0),
    allMilestonesHe: named('he', doneText('he')),
    allMilestonesEn: named('en', doneText('en')),

    defenseStatus: defense?.status ?? null,
    // Before it's agreed, the defense's dueDate is only a target.
    defenseDate: confirmed ? toIso(defense?.dueDate) : null,
    defenseTime: confirmed ? ((defense?.defenseTime as string | undefined) ?? null) : null,
    defenseBuilding: (defense?.defenseBuilding as string | undefined) ?? null,
    defenseRoom: (defense?.defenseRoom as string | undefined) ?? null,
    defenseMode: (defense?.defenseMode as string | undefined) ?? null,
    examinerNames: examinerIds.length > 0
      ? examinerIds.map(name).filter(Boolean)
      : ((defense?.examinerNames as string[] | undefined) ?? []),

    gradeApproved: defense?.gradeApproved === true,
    gradeApprovedAt: toIso(defense?.gradeApprovedAt),
    medianGrade: computeMedianGrade(own.map((m) => studentGrade(m, studentId))),
    allGradesHe: named('he', gradeText),
    allGradesEn: named('en', gradeText),
  };

  for (const type of DETAILED_MILESTONE_TYPES) {
    const m = reached.find((x) => x.type === type);
    details[`${type}_status`] = m?.status ?? null;
    details[`${type}_due`] = toIso(m?.dueDate);
    details[`${type}_submitted`] = toIso(m?.submittedAt);
    details[`${type}_approved`] = toIso(m?.coordinatorApprovedAt);
    // An approve/reject-only milestone never gets a number; once approved,
    // say so rather than leave the cell blank (labelled in reportColumns.ts).
    details[`${type}_grade`] = studentGrade(m, studentId) ?? (m && DONE_STATUSES.has(m.status) ? APPROVED_WITHOUT_GRADE : null);
  }
  return details;
}
