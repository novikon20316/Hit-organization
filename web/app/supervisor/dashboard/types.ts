// app/supervisor/dashboard/types.ts
import type { FacultyId } from '@/lib/i18n';

export interface MyProjectMilestoneInfo {
  /** Absent from responses served before the server started sending it. */
  id?: string;
  nameHe: string;
  nameEn: string;
  type: string;
  dueDate: string | null;
  daysLeft: number | null;
  urgency: 'green' | 'orange' | 'red' | null;
  /** Absent from responses served before the server started sending them. */
  status?: string;
  /** CS thesis exam milestone — once its status is exam_*, the work happens
   *  on /thesis-exam rather than in the project card. */
  thesisExamFlow?: boolean;
}

/** A Quick Tasks click asking a project card to expand and open the form for
 *  one of its milestones. `nonce` changes on every click, so clicking the
 *  same task again (after closing the form) re-opens it. */
export interface OpenMilestoneRequest {
  projectId: string;
  milestoneId: string | null;
  milestoneType: string;
  nonce: number;
}

/** What a Quick Tasks row asks the page to open in a project card — the
 *  page adds the nonce. */
export type OpenMilestoneTarget = Omit<OpenMilestoneRequest, 'nonce'>;

/** A Quick Tasks "New Applicant" click: switch to the Applications tab,
 *  clear its status filter, then scroll to and highlight this application. */
export interface FocusApplicationRequest {
  applicationId: string;
  nonce: number;
}

/** CS thesis exam milestones in their exam_* steps are worked on at
 *  /thesis-exam (nominations, dates, the exam form), not in the project card. */
export function isThesisExamStep(m: { thesisExamFlow?: boolean; status?: string } | null | undefined): boolean {
  return !!m?.thesisExamFlow && !!m.status?.startsWith('exam_');
}

/** Past its date, only a milestone the student still has to submit is
 *  "late"; one already submitted (or a defense already held) is not. */
export function waitsForStudent(m: { status?: string }): boolean {
  return !m.status || m.status === 'pending' || m.status === 'rejected';
}

export interface MyProjectEnrolledStudent {
  id: string;
  name: string;
  degreeType: string | null;
  yearOfStudy: number | null;
  /** Teudat zehut, captured at signup — used by the data_science final-grade
   *  certificate. */
  studentIdNumber: string | null;
}

export interface MyProject {
  id: string;
  titleHe: string;
  titleEn: string;
  descriptionHe: string;
  descriptionEn: string;
  facultyId: FacultyId;
  status: string;
  /** Primary/first value — prefer degreeTypes/projectTypes (the full
   *  multi-select set) for anything eligibility- or filter-related. */
  degreeType: string;
  projectType: string;
  degreeTypes?: string[];
  projectTypes?: string[];
  academicYear: string;
  /** fall / spring / summer — null until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];
  /** Set once at enrollment — when the supervisor accepted the student's
   *  application and the project actually started. Used by the data_science
   *  final-grade certificate. */
  projectStartDate: string | null;
  /** Roster-import leftovers (server/src/services/placeholderTitle.ts): the
   *  file had no title / no start date. Absent on older payloads. */
  importedFromRoster?: boolean;
  titleIsPlaceholder?: boolean;
  startDateMissing?: boolean;
  /** Created from the uploaded roster; the student hasn't signed up yet, so
   *  no milestones exist. rosterStudentName is who it is for. */
  awaitingRosterStudent?: boolean;
  rosterStudentName?: string | null;
  enrolledStudentIds: string[];
  applicationIds: string[];
  NumberOfStudents: number;
  /** Eligibility requirements — editable in EditProjectModal. Absent on
   *  older payloads. */
  prerequisites?: { subject: string; minGrade?: number }[];
  minAverageGrade?: number | null;
  minCreditPoints?: number | null;
  /** Resolved enrolled-student display info — what the old standalone
   *  Deadlines tab used to show (name/degree/year), now folded directly
   *  into each project card instead. */
  enrolledStudents?: MyProjectEnrolledStudent[];
  /** The project's first not-yet-done milestone, in template order — null
   *  once every milestone is done (or none exist yet, e.g. no student
   *  enrolled). Drives the project card's due-date border color. */
  currentMilestone?: MyProjectMilestoneInfo | null;
  /** Electrical M.Sc. thesis whose final grade got its final approval —
   *  the card offers the thesis closing form (/thesis-closing-form).
   *  Null/absent otherwise. */
  thesisClosingForm?: { status: 'open' | 'submitted' } | null;
}

export interface Application {
  id: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  transcriptUrl: string;
  cvUrl: string;
  coverNote: string;
  status: string;
  submittedAt: string | { seconds: number } | null;
  degreeType: string;
  /** Set alongside status on every supervisor decision (approve/reject/
   *  meeting_requested) — see server/src/controllers/supervisorController.ts's
   *  handleApplicationDecision. Lets the supervisor see when they answered. */
  reviewedAt?: string | { seconds: number } | null;
  /** Set instead of a real rejection when this application was auto-closed
   *  because the student got accepted into a different project — see
   *  server/src/services/projectEnrollment.ts's closeOtherPendingApplications.
   *  supervisorNote stays untouched (null) for these, since no supervisor
   *  actually reviewed/rejected it. */
  autoClosedReason?: 'accepted_elsewhere';
  /** Candidate meeting times the supervisor proposed (status
   *  'meeting_proposed') — see server/src/controllers/supervisorController.ts's
   *  proposeMeeting. ISO datetime strings. */
  meetingSlots?: string[];
  /** The slot the student picked, once status is 'meeting_confirmed' — see
   *  server/src/controllers/applicationController.ts's confirmMeetingSlot. */
  meetingDate?: string | null;
  aiScreening?: {
    verdict: 'strong_fit' | 'partial_fit' | 'weak_fit' | 'unable_to_assess';
    reasoning: string;
    generatedAt: string;
  };
  /** A separate AI pass — independent pass/fail checks (today: grades vs.
   *  prerequisites off the transcript) rolled into one recommendation. See
   *  server/src/services/applicationReviewService.ts. */
  aiReview?: {
    checks: Array<{
      id: string;
      labelHe: string;
      labelEn: string;
      passed: boolean | null;
      reasoning: string;
    }>;
    recommendation: 'approve' | 'meeting' | 'reject';
    generatedAt: string;
  };
}

// Mirrors GradingComponentSpec in server/src/services/workflowTemplates.ts.
export interface GradingComponentSpec {
  key: string;
  labelHe: string;
  labelEn: string;
  maxScore: number;
  weight: number;
  hasComment: boolean;
  visibleToStudent: boolean;
}

// Shape returned by GET /api/supervisor/dashboard's pendingGrades.
export interface SupervisorPendingMilestone {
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
  studentNames: string[];
  // Parallel to studentNames (same index = same student) — needed to submit
  // the per-student "individual grade" component on group projects (see
  // GradeMilestoneModal.tsx's individual-score fields).
  studentIds: string[];
  // The project's maxStudents — > 1 only when it was created as a team
  // project; gates GradeMilestoneModal's individual-score section.
  teamSize?: number;
  fileUrls: string[];
  submissionNote: string;
  facultyId: FacultyId;
  dueDate: string | null;
  submittedAt: string | null;
  // Per-milestone configured grading rubric (see workflowTemplates.ts) —
  // empty means GradeMilestoneModal falls back to the hardcoded
  // GRADING_CRITERIA below.
  gradingComponents?: GradingComponentSpec[];
  /** The milestone's own snapshotted approval chain (see
   *  workflowTemplates.ts's ChainStage) — lets GradeMilestoneModal tell
   *  whether the supervisor's current turn is a numeric grade or a plain
   *  approve/reject sign-off, instead of always rendering the grading form.
   *  null/undefined (a legacy, non-chain-driven milestone) always means
   *  "grade", matching today's only behavior. */
  routing?: Array<{ id: string; role: string; action: 'grade' | 'approve' | 'notify' }> | null;
  currentStageIndex?: number;
  /** Approved by signing a form (proposalApprovalForm.ts) — "grading" it
   *  opens /proposal-approval-form instead of GradeMilestoneModal. */
  signedForm?: string | null;
}

export const MILESTONE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
  poster: { he: 'פוסטר', en: 'Poster Session' },
};

// Same raw-milestone-doc shape as coordinator's CoordinatorDeadline (see
// staffController.ts getDeadLines) — duplicated rather than shared since
// this codebase colocates types per route folder (see coordinator/home/types.ts).
export interface SupervisorDeadline {
  id: string;
  milestoneId?: string;
  studentId?: string;
  studentName?: string;
  degreeType?: string;
  yearOfStudy?: string;
  projectTitle?: string;
  milestoneName?: string;
  daysLeft?: number | null;
  class?: string;
}

export const GRADING_CRITERIA = [
  { key: 'clarity', max: 20, he: 'בהירות המחקר', en: 'Research Clarity' },
  { key: 'methodology', max: 25, he: 'מתודולוגיה', en: 'Methodology' },
  { key: 'feasibility', max: 20, he: 'ישימות', en: 'Feasibility' },
  { key: 'innovation', max: 15, he: 'חדשנות', en: 'Innovation' },
  { key: 'writing', max: 20, he: 'כתיבה', en: 'Writing Quality' },
] as const;

export type GradingCriterionKey = (typeof GRADING_CRITERIA)[number]['key'];
