// app/coordinator/home/types.ts
import type { SeminarSlot } from '@/lib/seminar';
import type { DefenseMode, DefenseZoomMeeting } from '@/lib/defenseDisplay';
import type { FacultyId } from '@/lib/i18n';
import type { ChainStage } from '@/app/workflow-templates/types';

// ── Defense tab (mobile parity) ─────────────────────────────────────────────
// See server/src/services/defenseScheduling.ts for how these get written.

export interface DefensePanelMember {
  type: 'internal' | 'external';
  ref: string; // uid for internal, examinerTokens doc id for external
  displayName: string;
  email?: string;
}

// A defense milestone embedded inside a Project's `milestones` array (as
// returned by getCoordinatorDashboard's `projects` and getActiveProjects).
// `dueDate` carries the confirmed defense date once matched — it can arrive
// as an ISO string, a client Timestamp, or an Admin-SDK `{_seconds}` object;
// see parseServerDate in DefenseTab.tsx.
export interface AssignedMilestone {
  id: string;
  type: string;
  status:
    | 'pending'
    | 'awaiting_defense_date'
    | 'date_conflict'
    | 'defense_date_coordinator'
    | 'defense_date_set'
    | 'scheduled'
    | 'completed'
    | string;
  studentNames: string[];
  /** Which enrolled student(s) this specific milestone doc belongs to — a
   *  shared team project can still have one doc per student for older
   *  enrollments (see projectEnrollment.ts's own comments), so this is
   *  needed to scope the order-based prerequisite check in DefenseTab.tsx
   *  to the right student instead of the whole project. */
  studentIds?: string[];
  dueDate?: string | { toDate?: () => Date; _seconds?: number } | null;
  /** Only on a seminar milestone — see lib/seminar.ts. */
  seminarSchedule?: SeminarSlot | null;
  defenseDate?: string | null;
  defenseRoom?: string | null;
  defenseTime?: string | null;
  defenseBuilding?: string | null;
  onlineDefenseLink?: string | null;
  defenseMode?: DefenseMode | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  defenseDurationMinutes?: number | null;
  defensePanel?: DefensePanelMember[];
  /** Electrical M.Sc. project combined defense — see lib/defenseDatePicks.ts. */
  coordinatorPicksDefenseDate?: boolean;
  dateMatching?: {
    mode?: 'coordinator_picks';
    requiredDates?: number;
    currentRound?: number;
    participantNames?: Record<string, string>;
    rounds?: Array<{ panel?: string[] }>;
    submissions?: Record<string, { roundIndex?: number; candidateDates?: string[] }>;
  } | null;
  examinerGrading?: Record<string, { gradedAt?: string | null }>;
  /** Position among this project's own milestones, snapshotted from the
   *  faculty's workflow template at enrollment (see projectEnrollment.ts) —
   *  the only reliable way to tell whether a 'defense' milestone sitting at
   *  'pending' is actually next up, since every milestone (including
   *  defense) starts at 'pending' the moment the project is created. */
  order?: number;
  /** Chain-driven routing (see services/milestoneRouting.ts) — now present
   *  on every milestone, examiner-requiring or not (a `requiresExaminers`
   *  milestone whose routing has no 'examiner' stage — e.g. defense — runs
   *  it as a pre-checks-only chain before its own examiner-panel flow). */
  routing?: ChainStage[] | null;
  /** Set once a requiresExaminers milestone's pre-check-only chain has
   *  finished (see server's isChainDriven) — the milestone isn't complete,
   *  just handed off to the examiner-panel flow. */
  chainPrecheckComplete?: boolean;
}

export interface Project {
  id: string;
  titleHe: string;
  titleEn: string;
  facultyId: FacultyId;
  supervisorId?: string;
  // Actually sent by getCoordinatorDashboard (coordinatorController.ts) even
  // though it was missing from this type until now — resolved server-side
  // from supervisorId via a usersById join.
  supervisorName?: string;
  enrolledStudentIds?: string[];
  examinerIds?: string[];
  milestones?: AssignedMilestone[];
}

// ── In Progress tab ──────────────────────────────────────────────────────────
export interface InProgressStudentMilestone {
  id?: string;
  /** How many submitted files the milestone holds. */
  fileCount?: number;
  type: string;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has. See lib/milestoneLabel.ts's
   *  milestoneDisplayName. */
  nameHe?: string | null;
  nameEn?: string | null;
  status: string;
  supervisorScore: number | null;
  /** This milestone type's share of the project's overall final grade (0-100)
   *  — see gradeEngine.ts's computeProjectFinalGrade. Defaults to 0 (100 for
   *  defense) when the faculty hasn't configured a workflow template yet. */
  percentOfFinalGrade?: number;
  dueDate?: string | null;
  submittedAt?: string | null;
}

export interface InProgressStudent {
  id: string;
  name: string;
  progress: number;
  milestones: InProgressStudentMilestone[];
}

export interface InProgressProject {
  id: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: FacultyId;
  supervisorId?: string;
  supervisorName: string;
  academicYear?: string | null;
  /** fall / spring / summer — null until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];
  status: string;
  createdAt?: string | null;
  // Editable-field snapshot — powers the coordinator's Edit Project control
  // (fixing a human-error typo in the title/student count/etc. on any
  // project in their faculty scope, not just their own).
  descriptionHe?: string;
  descriptionEn?: string;
  degreeType?: string;
  projectType?: string;
  requiredSkills?: string[];
  maxStudents?: number;
  /** Roster-import leftovers (server/src/services/placeholderTitle.ts). */
  importedFromRoster?: boolean;
  titleIsPlaceholder?: boolean;
  startDateMissing?: boolean;
  projectStartDate?: string | null;
  students: InProgressStudent[];
}

// ── Deadlines tab ────────────────────────────────────────────────────────────
// Shape is a raw milestone doc spread onto `{ id, deadline }` server-side
// (see staffController.ts getDeadLines) — every field but `id` is optional.
export interface CoordinatorDeadline {
  id: string;
  milestoneId?: string;
  studentId?: string;
  studentName?: string;
  degreeType?: string;
  yearOfStudy?: string;
  projectTitle?: string;
  milestoneName?: string;
  daysLeft?: number | null;
  dueDate?: string | null;
  class?: string;
}

export interface MilestoneRevision {
  version: number;
  fileUrls: string[];
  submissionNote: string;
  submittedAt: string | null;
  status: string;
  decision: 'approved' | 'rejected' | null;
  decisionReason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface CoordinatorPendingMilestone {
  id: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  type: string;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has. See lib/milestoneLabel.ts's
   *  milestoneDisplayName, which every renderer of a milestone's name
   *  should go through instead of indexing MILESTONE_LABEL directly. */
  nameHe?: string | null;
  nameEn?: string | null;
  status: string;
  /** Chain-driven routing (see services/milestoneRouting.ts) — null for
   *  legacy, non-chain-driven milestones. Used to tell "genuinely awaiting a
   *  coordinator approve decision right now" apart from a chain-driven
   *  milestone that just happens to share this array's coarse status filter
   *  while its current stage belongs to a different role/action. */
  routing?: ChainStage[] | null;
  /** Set once a requiresExaminers milestone's pre-check-only chain has
   *  finished (see server's isChainDriven) — the milestone isn't complete,
   *  just handed off to the examiner-panel flow, so this array's own
   *  "current stage" checks no longer apply to it. */
  chainPrecheckComplete?: boolean;
  currentStageIndex?: number;
  submittedAt?: string | null;
  studentNames: string[];
  studentIds: string[];
  supervisorId: string;
  supervisorName?: string;
  supervisorScore: number | null;
  supervisorComment?: string | null;
  submissionNote?: string | null;
  fileUrls?: string[];
  revisionHistory?: MilestoneRevision[];
  /** research_proposal's own online form — field spec + the student's
   *  submitted values (see addResearchProposalStudentForm.ts). */
  studentFormFields?: Array<{
    key: string; labelHe: string; labelEn: string;
    type: 'text' | 'textarea' | 'date' | 'number' | 'table';
    tableColumns?: Array<{ key: string; labelHe: string; labelEn: string }>;
    autoFill?: 'studentName' | 'studentIdNumber' | 'studentPhone' | 'studentEmail'
      | 'studentPhoto' | 'accumulatedCredits' | 'supervisorName' | 'submissionDate';
    locked?: boolean;
  }> | null;
  studentFormData?: Record<string, unknown> | null;
  supervisorSignedByName?: string | null;
  supervisorSignedAt?: string | null;
  facultyId: FacultyId;
  // ── Defense-tab "setup" bucket extras (final_report already graded /
  // coordinator_approved) — mostly empty until examiners get assigned, see
  // DefenseTab.tsx's defenseSetups bucket.
  examinerIds?: string[];
  defenseDate?: string | null;
  defenseRoom?: string | null;
  milestoneGrades?: Array<{ type: string; score: number | null }>;
  /** How many examiner slots this milestone's defense panel needs — see
   *  server/src/services/workflowTemplates.ts's examinerCount. Omitted
   *  means the legacy default of 2. */
  examinerCount?: number;
}

export interface ExaminerUser {
  id: string;
  displayName: string;
  email: string;
  facultyId: FacultyId;
}

export interface RecommendedExaminer {
  priority: number;
  type: 'internal' | 'external';
  name: string;
  email?: string;
  institution?: string;
  expertise?: string;
  internalUserId?: string;
}

export interface ExaminerRecommendation {
  id: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  supervisorName: string;
  recommendedExaminers: RecommendedExaminer[];
}

// Ported from the local MILESTONE_LABEL const in mobile/app/coordinator/home.tsx
export const MILESTONE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
  poster: { he: 'פוסטר', en: 'Poster Session' },
};
