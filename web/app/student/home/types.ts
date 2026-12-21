// app/student/home/types.ts
import type { DefenseMode, DefenseZoomMeeting } from '@/lib/defenseDisplay';
import type { SeminarAttempt, SeminarSlot } from '@/lib/seminar';

export type StudentState = 'loading' | 'ineligible' | 'awaiting_grade' | 'no_project' | 'choose_supervisor' | 'active';
export type DegreeType = 'bachelors' | 'masters';
export type ProjectType = 'project' | 'thesis';
export type MilestoneType = 'research_proposal' | 'progress_report' | 'final_report' | 'defense' | 'poster';

export type MilestoneStatus =
  | 'pending'
  | 'submitted'
  | 'rejected'
  | 'supervisor_graded'
  | 'graded'
  | 'coordinator_approved'
  | 'examiners_assigned'
  | 'examiner_graded'
  | 'both_examiners_graded'
  | 'awaiting_defense_date'
  | 'date_conflict'
  | 'defense_date_coordinator'
  | 'defense_date_set'
  | 'scheduled'
  | 'seminar_awaiting_date'
  | 'seminar_scheduled'
  // CS thesis exam — see lib/thesisExam.ts.
  | 'exam_nomination'
  | 'exam_nomination_review'
  | 'exam_availability'
  | 'exam_date_coordinator'
  | 'exam_date_review'
  | 'exam_date_final_review'
  | 'exam_scheduled'
  | 'exam_committee_review'
  | 'exam_signatures'
  | 'exam_grades_pending'
  | 'exam_grade_review'
  | 'exam_grade_denied'
  | 'exam_returned_to_supervisor'
  | 'exam_supervisor_fix'
  | 'exam_fix_committee_review'
  | 'exam_coordinator_approval'
  | 'completed';

export interface ProjectProposal {
  id: string;
  titleHe: string;
  titleEn: string;
  descriptionHe: string;
  descriptionEn: string;
  supervisorId: string;
  supervisorName: string;
  facultyId: string;
  /** Primary/first value — kept for legacy display code. Prefer
   *  degreeTypes/projectTypes (the full multi-select set) for anything
   *  eligibility- or filter-related; `?? [degreeType]`/`?? [projectType]`
   *  covers pre-migration projects that only have the scalar field. */
  degreeType: DegreeType;
  projectType: ProjectType;
  /** Full multi-select set — a project can be open to more than one degree
   *  type and/or project type at once (see adminController.ts's
   *  createAdminProject). Absent on pre-migration projects. */
  degreeTypes?: DegreeType[];
  projectTypes?: ProjectType[];
  NumberOfStudents: number;
  requiredSkills: string[];
  /** Raw Firestore shape — legacy plain string[] (pre-minGrade) or the newer
   *  {subject, minGrade?}[]. Always read through lib/prerequisites.ts's
   *  normalizePrerequisites rather than directly. */
  prerequisites?: Array<string | { subject: string; minGrade?: number }>;
  status: string;
  academicYear: string;
  projectFileUrl: string | null;
  secondarySupervisorId?: string | null;
  /** fall / spring / summer — unset (null) until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];

  /** Optional single major within facultyId — set when the project's
   *  supervisor is restricted via assignedMajors (see
   *  server/src/controllers/supervisorController.ts's createSupervisorProject).
   *  Missing/empty means open to every major in the faculty. */
  major?: string;
}

export interface ActiveProject {
  id: string;
  titleHe: string;
  titleEn: string;
  descriptionHe: string;
  descriptionEn: string;
  supervisorId: string;
  supervisorName: string;
  academicYear: string;
  semesterStart: string | null;
  /** fall / spring / summer — unset (null) until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];

  status: string;
  degreeType?: string;
  projectType?: string;
  /** Already present on every getStudentProject response (a plain `...data`
   *  spread of the Firestore project doc — see studentController.ts) but not
   *  typed here until the progress_report/midterm form needed them for its
   *  per-student signature style (see lib/examinerSignature.ts). */
  facultyId?: string;
  major?: string;
  /** Weighted across every milestone by the project's workflow template's
   *  own percentOfFinalGrade per milestone type — see
   *  server/src/services/gradeEngine.ts's computeProjectFinalGrade. null
   *  until every nonzero-weighted milestone is graded. */
  overallFinalGrade?: number | null;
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
  /** The supervisor's review of this round as the student saw it — see
   *  server/src/services/milestoneRevisions.ts. */
  supervisorFeedback?: { decision: 'approve' | 'reject'; comment: string; fileUrls: string[] } | null;
}

/** The data_science three-rubric defense workflow's supervisor-side rubric
 *  (see server/src/services/workflowTemplates.ts's finalGradeComponents,
 *  server/src/controllers/projectController.ts's submitSupervisorEvaluation)
 *  — one of the "supervisor forms" the manager's requirement says the
 *  student should be able to see. Absent for any milestone/faculty that
 *  hasn't configured finalGradeComponents. */
export interface StudentVisibleSupervisorEvaluation {
  scores: Record<string, { score: number; maxScore: number; weight: number }>;
  total: number;
  comment?: string;
}

/** The proposal/midterm staff record the supervisor files alongside the
 *  student's own submission (staffRecordMode: 'upload_or_form' — see
 *  server/src/controllers/supervisorController.ts's submitStaffRecord).
 *  `formData` keys match the template's staffFormFields (see
 *  workflow-templates/types.ts's FormFieldSpec) so labels can be resolved. */
export interface StudentVisibleStaffRecord {
  mode: 'upload' | 'form';
  fileUrls?: string[];
  formData?: Record<string, unknown>;
}

export interface Milestone {
  id: string;
  type: MilestoneType;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom (`custom_xxxxx`-typed) milestone has; MILESTONE_LABEL
   *  below only covers the 5 legacy built-in types. See
   *  lib/milestoneLabel.ts's milestoneDisplayName, which every renderer of
   *  a milestone's name should go through instead of indexing
   *  MILESTONE_LABEL directly. */
  nameHe?: string | null;
  nameEn?: string | null;
  status: MilestoneStatus;
  /** Every student this milestone belongs to — length > 1 for a team
   *  project. Needed to render one auto-filled personal-info block per
   *  teammate on the research-proposal form (see
   *  ResearchProposalFormModal.tsx). */
  studentIds?: string[];
  /** Snapshotted from the workflow template's own milestone list at
   *  enrollment — see server/src/services/projectEnrollment.ts and
   *  workflowTemplates.ts's resolveMilestoneOrder. Absent on a milestone
   *  created before this field existed; sort/unlock logic falls back to a
   *  legacy type-name order in that case (see this file's own
   *  resolveMilestoneOrder). */
  order?: number;
  dueDate: string | null;
  submittedAt: string | null;
  fileUrls: string[];
  submissionNote?: string;
  /** S5 — which role this milestone is waiting on and since when (server-
   *  computed; role only, never names). null once done. See
   *  lib/milestoneWaiting.ts. */
  waiting?: { role: string; since: string | null } | null;
  finalGrade: number | null;
  supervisorScore?: number | null;
  /** See lib/seminar.ts — only on a seminar milestone. */
  seminarSchedule?: SeminarSlot | null;
  seminarAttempts?: SeminarAttempt[];
  /** CS thesis exam (server's services/thesisExam.ts) — no student
   *  submission; the steps run on /thesis-exam. */
  thesisExamFlow?: boolean;
  /** Set once both heads approved the exam date. */
  examSchedule?: { date: string; from: string; to: string } | null;
  defenseDate: string | null;
  defenseRoom: string | null;
  defenseBuilding?: string | null;
  defenseTime?: string | null;
  onlineDefenseLink?: string | null;
  defenseMode?: DefenseMode | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  examinerNames: string[];
  examinerIds: string[];
  rejectionReason?: string | null;
  coordinatorComment?: string | null;
  revisionHistory?: MilestoneRevision[];
  /** Three-rubric defense workflow — the supervisor's own evaluation
   *  (distinct from examinerEvaluations, which the student never receives —
   *  see server/src/services/milestoneVisibility.ts). */
  supervisorEvaluation?: StudentVisibleSupervisorEvaluation | null;
  /** The template's own rubric definition, needed to label each score in
   *  supervisorEvaluation.scores (component labels/maxScores/weights). */
  finalGradeComponents?: {
    supervisorEvaluation: { components: { key: string; labelHe: string; labelEn: string; maxScore: number; weight: number }[] };
  } | null;
  autoCalculatedFinalGrade?: number | null;
  /** The server sends the full object, but the student UI only ever reads
   *  `.status` — the supervisor's override reason isn't meant for display
   *  here, just whether a decision is still pending. */
  gradeOverride?: { status: 'pending' | 'approved' | 'rejected' } | null;
  staffRecord?: StudentVisibleStaffRecord | null;
  staffFormFields?: { key: string; labelHe: string; labelEn: string }[];
  /** The student's own online form for this milestone (currently only
   *  data_science's research_proposal — see
   *  server/src/scripts/addResearchProposalStudentForm.ts). Absent means
   *  this milestone still uses the generic file+note SubmitMilestoneModal.
   *  See ResearchProposalFormModal.tsx's local StudentFormField for the
   *  matching field-shape definition (this repo's own convention — a small
   *  per-component copy rather than a cross-package import from the server's
   *  FormFieldSpec). */
  studentFormFields?: Array<{
    key: string; labelHe: string; labelEn: string;
    type: 'text' | 'textarea' | 'date' | 'number' | 'table';
    required: boolean;
    tableColumns?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'number' | 'date' }>;
    autoFill?: 'studentName' | 'studentIdNumber' | 'studentPhone' | 'studentEmail'
      | 'studentPhoto' | 'accumulatedCredits' | 'supervisorName' | 'submissionDate'
      | 'projectNameHe' | 'projectNameEn';
    locked?: boolean;
  }>;
  /** The student's (or teammate's) submitted values, keyed by
   *  studentFormFields[].key — present once the form has been submitted at
   *  least once. */
  studentFormData?: Record<string, unknown> | null;
  /** Tri-state coordinator decision on a research_proposal milestone — see
   *  ProposalRecommendationModal.tsx. "פרויקט לא מאושר" isn't a value here at
   *  all; it goes through the ordinary rejectionReason/status:'rejected' path
   *  instead. Absent on any milestone whose coordinator stage didn't send one
   *  (every milestone type other than research_proposal, today). */
  coordinatorRecommendation?: 'approved' | 'approved_conditionally' | null;
  /** Deterministic signature stamps (see lib/examinerSignature.ts) — only the
   *  name+timestamp are ever persisted, never a drawn/uploaded image; the
   *  stylized color/font are recomputed client-side on every view. */
  supervisorSignedAt?: string | null;
  supervisorSignedByName?: string | null;
  coordinatorSignedAt?: string | null;
  coordinatorSignedByName?: string | null;
  /** What this milestone requires the student to attach — see
   *  server/src/services/workflowTemplates.ts's SubmissionRequirement.
   *  Absent means no requirement recorded (a milestone created before this
   *  feature existed) — SubmitMilestoneModal treats that the same as
   *  'none', showing both fields as optional. */
  submissionRequirement?: 'file' | 'comment' | 'both' | 'none';
  /** Which file types the student may attach, when submissionRequirement is
   *  'file'/'both' — see server/src/services/workflowTemplates.ts's
   *  MilestoneFileType. Absent means unrestricted. */
  allowedFileTypes?: ('pdf' | 'word' | 'powerpoint' | 'image' | 'zip')[];
  /** A blank form to download, fill in and submit here — see
   *  server/src/services/workflowTemplates.ts's studentFormTemplate. */
  studentFormTemplate?: { mode?: 'filled_form' | 'example' | 'cover_page'; fileUrl: string; fileName: string; instructionsHe?: string; instructionsEn?: string };
  /** Permanent record of every committee stage this milestone ever passed
   *  through (see server/src/controllers/committeeReviewController.ts) —
   *  every member's vote+comment plus the chairman's final decision, one
   *  entry per round. The "timeline of the review conversation" this
   *  feature exists for. */
  committeeReviewHistory?: CommitteeReviewHistoryEntry[];
  /** CS pilot — the supervisor's own approve/reject decision as the student
   *  sees it: their typed comment and/or Word/PDF comments file(s). Latest
   *  supervisor action only (see server coordinatorController.ts's
   *  supervisorReviewFeedbackEntry). */
  supervisorReviewFeedback?: SupervisorReviewFeedback | null;
}

export interface SupervisorReviewFeedback {
  decision: 'approve' | 'reject';
  comment: string;
  fileUrls: string[];
  decidedByName?: string;
}

export interface CommitteeReviewHistoryEntry {
  committeeId: string;
  stageId: string;
  memberVotes: Array<{ memberId: string; vote: 'approve' | 'reject'; comment: string; votedAt: string }>;
  chairmanId: string;
  chairmanDecision: 'approve' | 'reject';
  chairmanComment: string;
  decidedAt: string;
}

export interface PendingApplication {
  id: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  submittedAt: string;
  /** 'awaiting_student_confirmation' = a supervisor approved this application
   *  but the student hasn't yet decided whether to actually start the
   *  project (see server/src/controllers/applicationController.ts's
   *  confirmApplicationStart) — lets a student holding several approvals at
   *  once pick which one to take. */
  status: 'pending' | 'meeting_requested' | 'meeting_proposed' | 'meeting_confirmed' | 'awaiting_student_confirmation';
  /** Set when the supervisor requested a meeting — the date of that
   *  response, so the student can see when the supervisor answered. */
  reviewedAt?: string | null;
  /** Candidate meeting times the supervisor proposed (status
   *  'meeting_proposed') — the student picks one via confirmMeetingSlot. */
  meetingSlots?: string[];
  /** The confirmed meeting time, once status is 'meeting_confirmed'. */
  meetingDate?: string | null;
}

// Ported from the local MILESTONE_LABEL const duplicated in mobile's
// coordinator/home.tsx AND (tabs)/Activedashboard.tsx — same values both
// places, kept here as the one copy the web side needs.
//
// Record<string, ...> rather than Record<MilestoneType, ...> — faculty
// admins can add custom milestones via the Workflow Template Manager, which
// land here with a type like `custom_xxxxx` (see server/src/services/
// projectEnrollment.ts), a value MilestoneType's 4-literal union doesn't
// actually cover despite the `type: MilestoneType` field declaration below.
// Callers must use ?.[lang] with a fallback (see ActiveDashboard.tsx).
export const MILESTONE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
  poster: { he: 'פוסטר', en: 'Poster Session' },
};

// Legacy fallback — the milestone TYPE ordering every faculty used before a
// milestone doc carried its own `order` (see server/src/services/
// projectEnrollment.ts). Mirrors the server's own resolveMilestoneOrder
// (workflowTemplates.ts) — only ever consulted for a milestone doc that
// predates that field; a faculty's template can define its milestones in any
// order (including the custom_xxxxx types mentioned above), so an
// unrecognized type sorts LAST here, never first.
const LEGACY_MILESTONE_TYPE_ORDER: MilestoneType[] = ['research_proposal', 'progress_report', 'final_report', 'defense', 'poster'];

export function resolveMilestoneOrder(m: { type?: string; order?: number | null }): number {
  if (typeof m.order === 'number') return m.order;
  const idx = m.type ? LEGACY_MILESTONE_TYPE_ORDER.indexOf(m.type as MilestoneType) : -1;
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

// Ported from Activedashboard.tsx's STATUS_CONFIG, hex values swapped for
// this site's own muted palette rather than mobile's saturated colors —
// same idea as lib/facultyColors.ts.
export const STATUS_CONFIG: Record<MilestoneStatus, { color: string; bg: string; icon: string }> = {
  pending: { color: '#6B7280', bg: '#F1F0EC', icon: '🕐' },
  submitted: { color: '#B8862E', bg: '#FBF3E3', icon: '📤' },
  rejected: { color: '#A8433A', bg: 'var(--danger-bg)', icon: '❌' },
  supervisor_graded: { color: '#3E6C8C', bg: '#E9F0F5', icon: '👨‍🏫' },
  graded: { color: '#3E6C8C', bg: '#E9F0F5', icon: '👨‍🏫' },
  coordinator_approved: { color: '#6E5A99', bg: '#EFEBF6', icon: '✅' },
  examiners_assigned: { color: '#736B8C', bg: '#EDEBF2', icon: '👥' },
  examiner_graded: { color: '#3F6B4C', bg: 'var(--success-bg)', icon: '🎓' },
  both_examiners_graded: { color: '#3F6B4C', bg: 'var(--success-bg)', icon: '🎓' },
  awaiting_defense_date: { color: '#B8862E', bg: '#FBF3E3', icon: '📅' },
  date_conflict: { color: '#A8433A', bg: 'var(--danger-bg)', icon: '⚠️' },
  defense_date_coordinator: { color: '#B8862E', bg: '#FBF3E3', icon: '📅' },
  defense_date_set: { color: '#736B8C', bg: '#EDEBF2', icon: '📌' },
  scheduled: { color: '#3F6B4C', bg: 'var(--success-bg)', icon: '🎓' },
  seminar_awaiting_date: { color: '#7C3AED', bg: '#F1ECFD', icon: '📅' },
  seminar_scheduled: { color: '#7C3AED', bg: '#F1ECFD', icon: '🎤' },
  exam_nomination: { color: '#736B8C', bg: '#EDEBF2', icon: '👥' },
  exam_nomination_review: { color: '#736B8C', bg: '#EDEBF2', icon: '👥' },
  exam_availability: { color: '#B8862E', bg: '#FBF3E3', icon: '📅' },
  exam_date_coordinator: { color: '#B8862E', bg: '#FBF3E3', icon: '📅' },
  exam_date_review: { color: '#B8862E', bg: '#FBF3E3', icon: '⏳' },
  exam_date_final_review: { color: '#B8862E', bg: '#FBF3E3', icon: '⏳' },
  exam_scheduled: { color: '#3F6B4C', bg: 'var(--success-bg)', icon: '🎓' },
  exam_committee_review: { color: '#736B8C', bg: '#EDEBF2', icon: '🧮' },
  exam_signatures: { color: '#736B8C', bg: '#EDEBF2', icon: '✍️' },
  exam_grades_pending: { color: '#736B8C', bg: '#EDEBF2', icon: '🧮' },
  exam_grade_review: { color: '#B8862E', bg: '#FBF3E3', icon: '⏳' },
  exam_grade_denied: { color: '#B54141', bg: 'var(--danger-bg)', icon: '⚠️' },
  exam_returned_to_supervisor: { color: '#B54141', bg: 'var(--danger-bg)', icon: '↩️' },
  exam_supervisor_fix: { color: '#B54141', bg: 'var(--danger-bg)', icon: '✏️' },
  exam_fix_committee_review: { color: '#736B8C', bg: '#EDEBF2', icon: '🏛️' },
  exam_coordinator_approval: { color: '#B8862E', bg: '#FBF3E3', icon: '⏳' },
  completed: { color: '#3F6B4C', bg: 'var(--success-bg)', icon: '🏁' },
};

export const STATUS_LABEL: Record<MilestoneStatus, { he: string; en: string }> = {
  pending: { he: 'ממתין', en: 'Pending' },
  submitted: { he: 'הוגש', en: 'Submitted' },
  rejected: { he: 'הוחזר לתיקון', en: 'Returned for revision' },
  supervisor_graded: { he: 'נוקד ע"י מנחה', en: 'Supervisor Graded' },
  graded: { he: 'נוקד ע"י מנחה', en: 'Supervisor Graded' },
  examiners_assigned: { he: 'נבחרו בוחנים', en: 'Examiners Assigned' },
  examiner_graded: { he: 'נוקד ע"י בוחן', en: 'Examiner Graded' },
  both_examiners_graded: { he: 'שני בוחנים ניקדו', en: 'Both Examiners Graded' },
  awaiting_defense_date: { he: 'ממתין לתאריך הגנה', en: 'Awaiting Defense Date' },
  date_conflict: { he: 'לא נמצא תאריך משותף', en: 'No Common Date' },
  defense_date_coordinator: { he: 'ממתין לקביעת מועד ע״י הרכזת', en: 'Awaiting date from coordinator' },
  defense_date_set: { he: 'תאריך הגנה נקבע', en: 'Defense Date Set' },
  scheduled: { he: 'הגנה נקבעה', en: 'Defense Scheduled' },
  seminar_awaiting_date: { he: 'ממתין למועד סמינר', en: 'Awaiting Seminar Date' },
  seminar_scheduled: { he: 'מועד סמינר נקבע', en: 'Seminar Date Set' },
  exam_nomination: { he: 'ממתין למינוי בוחנים', en: 'Awaiting Examiner Nomination' },
  exam_nomination_review: { he: 'מינוי בוחנים בבדיקה', en: 'Nomination Under Review' },
  exam_availability: { he: 'בחירת תאריכים לבחינה', en: 'Picking Exam Dates' },
  exam_date_coordinator: { he: 'הרכזת קובעת מועד', en: 'Coordinator Setting the Time' },
  exam_date_review: { he: 'מועד ממתין לאישור', en: 'Date Awaiting Approval' },
  exam_date_final_review: { he: 'מועד ממתין לאישור', en: 'Date Awaiting Approval' },
  exam_scheduled: { he: 'מועד הבחינה נקבע', en: 'Exam Scheduled' },
  exam_committee_review: { he: 'ממתין לציון המחקר של המנחה', en: "Waiting for the Supervisor's Research Grade" },
  exam_signatures: { he: 'טופס הבחינה ממתין לחתימת הבוחנים', en: "Exam Form Awaiting the Examiners' Signatures" },
  exam_grades_pending: { he: 'הציון הסופי בהשלמה', en: 'Final Grade Being Completed' },
  exam_grade_review: { he: 'הציון ממתין לאישור ראש בית הספר', en: 'Grade Awaiting the Grad School Head' },
  exam_grade_denied: { he: 'הציון נדחה ע"י ראש בית הספר', en: 'Grade Denied by the Grad School Head' },
  exam_returned_to_supervisor: { he: 'הוחזר למנחה להמשך עבודה', en: 'Returned to the Supervisor' },
  exam_supervisor_fix: { he: 'המנחה מתקן את הציון', en: 'Supervisor Fixing the Grade' },
  exam_fix_committee_review: { he: 'הוועדה בודקת את תיקון הציון', en: 'Committee Reviewing the Grade Fix' },
  exam_coordinator_approval: { he: 'ממתין לאישור סופי של הרכזת', en: "Awaiting the Coordinator's Final Approval" },
  coordinator_approved: { he: 'אושר ע"י רכז', en: 'Coordinator Approved' },
  completed: { he: 'הושלם', en: 'Completed' },
};

// A defense milestone's `dueDate` is dual-purpose: it's set at creation to a
// plain target/deadline, and only gets overwritten with the real
// agreed-upon date once the examiner panel's candidate dates actually match
// (server's defenseScheduling.ts's finalizeMatchedDate). Any code treating
// dueDate as "the defense date" — including the server-side controllers that
// mirror it into a `defenseDate` field — must gate on the status below, or a
// milestone still awaiting/matching examiner dates shows a date (and a
// "date set" checkmark) that contradicts its own status badge.
const DEFENSE_DATE_CONFIRMED_STATUSES = new Set<MilestoneStatus>(['defense_date_set', 'scheduled', 'examiner_graded', 'both_examiners_graded', 'completed']);
export function isDefenseDateConfirmed(status: MilestoneStatus | string | null | undefined): boolean {
  return !!status && DEFENSE_DATE_CONFIRMED_STATUSES.has(status as MilestoneStatus);
}

export function toDate(val: unknown): Date | null {
  if (!val) return null;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: unknown }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate();
  }
  const d = new Date(val as string | number);
  return isNaN(d.getTime()) ? null : d;
}

export function daysUntil(val: unknown): number | null {
  const date = toDate(val);
  if (!date) return null;
  return Math.ceil((date.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
}

export function gradeColor(grade: number): string {
  if (grade >= 90) return '#3F6B4C';
  if (grade >= 80) return '#5C8A63';
  if (grade >= 70) return '#B8862E';
  if (grade >= 60) return '#C77B3E';
  return '#A8433A';
}
