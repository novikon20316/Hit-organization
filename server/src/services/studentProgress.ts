// src/services/studentProgress.ts
//
// Shared "how far along is this project" logic for the grad_school_head and
// program_head dashboards (gradSchoolHeadController.ts / programHeadController.ts).
// Centralized here (rather than duplicated per-controller, which is this
// codebase's usual convention for small constants) because both controllers
// are new in the same change — copy-paste drift here would be immediate, not
// hypothetical.

import { resolveMilestoneOrder } from './workflowTemplates.js';

// No confirmed college policy on what counts as "stuck" yet — provisional
// threshold, flag to the user before relying on it for real decisions.
export const STUCK_THRESHOLD_DAYS = 30;

export interface MilestoneDoc {
  id: string;
  type: string;
  status: string;
  dueDate?: FirebaseFirestore.Timestamp | null;
  createdAt?: FirebaseFirestore.Timestamp | null;
  submittedAt?: FirebaseFirestore.Timestamp | null;
  gradedAt?: FirebaseFirestore.Timestamp | null;
  /** Generic "entered this chain stage" timestamp, written on every
   *  grade/approve/reject transition for chain-driven (configurable-routing)
   *  milestones — see milestoneRouting.ts. Checked first below since it's
   *  the only field that stays accurate for chains longer than the old fixed
   *  2-stage supervisor→coordinator path. */
  stageEnteredAt?: FirebaseFirestore.Timestamp | null;
  coordinatorApprovedAt?: FirebaseFirestore.Timestamp | null;
  approvedAt?: FirebaseFirestore.Timestamp | null;
  examinerIds?: string[];
  /** Identity-keyed defense milestones (post-generalization) carry this
   *  instead of the legacy positional pair below — see gradeEngine.ts's
   *  examinerScoreFor / milestoneRouting.ts's isIdentityKeyedDefense. */
  examinerScores?: Record<string, { score: number; comments: string }>;
  examiner1Score?: number | null;
  examiner2Score?: number | null;
  finalGrade?: number | null;
  gradeApproved?: boolean;
  gradeApprovedAt?: FirebaseFirestore.Timestamp | null;
  michlolTransferStatus?: string | null;
  nameHe?: string;
  nameEn?: string;
  [key: string]: unknown;
}

export interface MilestoneProgress {
  current: MilestoneDoc | null;
  daysInStage: number;
  isOverdue: boolean;
  isStuck: boolean;
  isActivelyPaused: boolean;
  /** Days since the project/thesis started (projectStartDate), clock pauses
   *  excluded; null when the start is unknown. */
  daysInProject: number | null;
  /** What daysInStage is counted from, so a screen can explain the number:
   *  the previous milestone's completion, the project's start (imported
   *  milestones carry no real completion date), or the stage itself. */
  stageSince: Date | null;
  stageSinceFrom: 'previous_milestone' | 'project_start' | 'stage';
}

const DONE_STATUSES = new Set(['coordinator_approved', 'completed']);

// ─── Deadline-clock pause (leave / reserve duty / maternity / illness) ────────
// See services/clockPause.ts for the read/write side (stored on the project
// doc as activeClockPause + clockPauseHistory). Passed in here as a plain
// array so this function stays a pure calculation with no Firestore reads of
// its own — same reasoning as the rest of this file.
// withdrew / stopped_studies: the project frozen because its student left
// (controllers/studentWithdrawalController.ts) — never set by the pause UI.
export type ClockPauseReason = 'reserve_duty' | 'illness' | 'maternity_paternity' | 'other' | 'withdrew' | 'stopped_studies';

export interface ClockPause {
  id: string;
  reason: ClockPauseReason;
  note?: string | null;
  pausedBy: string;
  pausedAt: FirebaseFirestore.Timestamp;
  resumedBy?: string | null;
  resumedAt?: FirebaseFirestore.Timestamp | null;
}

/** Sum of each pause's overlap with [windowStartMs, windowEndMs] — an
 *  unresumed pause's open end is clamped to windowEndMs (i.e. "now"). */
export function totalPausedMs(pauses: ClockPause[], windowStartMs: number, windowEndMs: number): number {
  return pauses.reduce((sum, p) => {
    const pauseStart = p.pausedAt.toDate().getTime();
    const pauseEnd = p.resumedAt?.toDate?.().getTime() ?? windowEndMs;
    const overlapStart = Math.max(pauseStart, windowStartMs);
    const overlapEnd = Math.min(pauseEnd, windowEndMs);
    return sum + Math.max(0, overlapEnd - overlapStart);
  }, 0);
}

/**
 * `daysInStage`'s reference point is the most specific "entered this state"
 * timestamp available. `updatedAt` is NOT reliable — most milestone-mutating
 * controllers (submitMilestone, coordinatorApproveMilestone, gradeMilestone,
 * coordinatorRejectMilestone) never set it, only their own specific *_At field.
 */
export function stageEnteredAt(milestone: MilestoneDoc): FirebaseFirestore.Timestamp | null {
  return (
    milestone.stageEnteredAt ??
    milestone.gradedAt ??
    milestone.submittedAt ??
    milestone.coordinatorApprovedAt ??
    milestone.approvedAt ??
    milestone.createdAt ??
    null
  );
}

/** When a done milestone was really finished — null for one imported as
 *  already done (its timestamps are the upload day, not the real date). One
 *  staff marked completed by hand counts from that moment. */
function completedAt(m: MilestoneDoc): FirebaseFirestore.Timestamp | null {
  if (m.importedAsDone === true && !m.adminStatusOverride) return null;
  return m.coordinatorApprovedAt ?? m.gradeApprovedAt ?? m.approvedAt ?? m.gradedAt ?? m.stageEnteredAt ?? null;
}

const DAY_MS = 1000 * 60 * 60 * 24;

/** computeMilestoneProgress with the project's own clock pauses and start. */
export function computeProjectProgress(milestones: MilestoneDoc[], project: FirebaseFirestore.DocumentData): MilestoneProgress {
  const clockPauses: ClockPause[] = [
    ...(project.activeClockPause ? [project.activeClockPause] : []),
    ...(Array.isArray(project.clockPauseHistory) ? project.clockPauseHistory : []),
  ];
  return computeMilestoneProgress(milestones, clockPauses, asTimestamp(project.projectStartDate) ?? asTimestamp(project.createdAt));
}

/** A Firestore Timestamp, or an ISO string some older paths stored. */
function asTimestamp(v: unknown): FirebaseFirestore.Timestamp | null {
  if (v && typeof (v as any).toDate === 'function') return v as FirebaseFirestore.Timestamp;
  if (typeof v === 'string') {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return { toDate: () => d } as unknown as FirebaseFirestore.Timestamp;
  }
  return null;
}

/** The student still has to submit this milestone and its due date passed.
 *  A date still waiting for the previous milestone, or paused until the
 *  student signs up (relativeDueDates.ts), is provisional: never late — the
 *  same rule the deadline reminders use. */
export function isPastDue(m: { status?: string; dueDate?: any; [key: string]: unknown }, now = Date.now()): boolean {
  return m.status === 'pending' && !m.dueDateWaitsForPrevious && !m.dueDatePausedUntilSignup
    && typeof m.dueDate?.toDate === 'function' && m.dueDate.toDate().getTime() < now;
}

export function computeMilestoneProgress(
  milestones: MilestoneDoc[],
  clockPauses: ClockPause[] = [],
  projectStart: FirebaseFirestore.Timestamp | null = null,
): MilestoneProgress {
  const ordered = milestones
    .slice()
    .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));

  const current =
    ordered.find((m) => !DONE_STATUSES.has(m.status)) ?? ordered[ordered.length - 1] ?? null;

  const now = Date.now();
  const projectStartMs = typeof projectStart?.toDate === 'function' ? projectStart.toDate().getTime() : null;
  const daysInProject = projectStartMs !== null
    ? Math.max(0, Math.floor((now - projectStartMs - totalPausedMs(clockPauses, projectStartMs, now)) / DAY_MS))
    : null;

  if (!current) {
    return { current: null, daysInStage: 0, isOverdue: false, isStuck: false, isActivelyPaused: false, daysInProject, stageSince: null, stageSinceFrom: 'stage' };
  }

  // A milestone not yet submitted has been "current" since the previous one
  // was finished (or, with none, since the project started) — not since its
  // document was created: every milestone is created up front at enrollment
  // or roster import, so its own stageEnteredAt/createdAt is that day.
  let enteredAt = stageEnteredAt(current);
  let stageSinceFrom: MilestoneProgress['stageSinceFrom'] = 'stage';
  if (current.status === 'pending') {
    const previousDone = ordered
      .slice(0, ordered.indexOf(current))
      .map(completedAt)
      .filter((t): t is FirebaseFirestore.Timestamp => typeof t?.toDate === 'function')
      .sort((a, b) => b.toDate().getTime() - a.toDate().getTime())[0];
    enteredAt = previousDone ?? projectStart ?? enteredAt;
    stageSinceFrom = previousDone ? 'previous_milestone' : projectStart ? 'project_start' : 'stage';
  }
  if (enteredAt && typeof enteredAt.toDate !== 'function') enteredAt = asTimestamp(enteredAt);
  const enteredAtMs = enteredAt ? enteredAt.toDate().getTime() : now;
  const pausedMs = totalPausedMs(clockPauses, enteredAtMs, now);
  const daysInStage = enteredAt
    ? Math.max(0, Math.floor((now - enteredAtMs - pausedMs) / DAY_MS))
    : 0;

  // An unresumed pause freezes the clock outright, regardless of how the
  // subtracted-time math above works out — no escalation while on leave.
  const isActivelyPaused = clockPauses.some((p) => !p.resumedAt);

  const isOverdue = !isActivelyPaused && isPastDue(current, now);

  const isStuck = !isActivelyPaused && daysInStage > STUCK_THRESHOLD_DAYS && !DONE_STATUSES.has(current.status);

  return {
    current, daysInStage, isOverdue, isStuck, isActivelyPaused, daysInProject,
    stageSince: enteredAt ? enteredAt.toDate() : null, stageSinceFrom,
  };
}

/**
 * Server-side mirror of FACULTY_LABELS (mobile/components/i18n.ts) — the
 * server has no equivalent today, and ProcessSummary.facultyNameHe/En needs one.
 * Keep in sync with mobile/components/i18n.ts's FACULTY_LABELS.
 */
export const FACULTY_NAMES: Record<string, { he: string; en: string }> = {
  sciences: { he: 'הפקולטה למדעים', en: 'Faculty of Sciences' },
  electrical: { he: 'הפקולטה להנדסת חשמל ואלקטרוניקה', en: 'Faculty of Electrical and Electronics Engineering' },
  industrial: { he: 'הפקולטה להנדסת תעשייה וניהול טכנולוגיה', en: 'Faculty of Industrial Engineering and Technology Management' },
  learning_tech: { he: 'הפקולטה לטכנולוגיות למידה', en: 'Faculty of Instructional Technologies' },
  medical_tech: { he: 'הפקולטה לטכנולוגיות רפואיות', en: 'Faculty of Medical Technologies' },
  design: { he: 'הפקולטה לעיצוב', en: 'Faculty of Design' },
  data_science: { he: 'המחלקה למדעי הנתונים', en: 'Department of Data Science' },
};

export function facultyName(facultyId: string): { he: string; en: string } {
  return FACULTY_NAMES[facultyId] ?? { he: facultyId, en: facultyId };
}

/**
 * No urgency/priority field exists on examinerRecommendations or facultyTemplates
 * docs — synthesized from age since creation. Provisional heuristic, not a
 * confirmed business rule.
 */
export function urgencyFromAge(createdAt?: FirebaseFirestore.Timestamp | null): 'low' | 'medium' | 'high' {
  if (!createdAt) return 'low';
  const days = (Date.now() - createdAt.toDate().getTime()) / (1000 * 60 * 60 * 24);
  if (days > 14) return 'high';
  if (days > 5) return 'medium';
  return 'low';
}

/** project.projectType is 'thesis' | 'project' — anything else defaults to masters_project. */
export function trackTypeOf(projectType: string | undefined): 'thesis' | 'masters_project' {
  return projectType === 'thesis' ? 'thesis' : 'masters_project';
}
