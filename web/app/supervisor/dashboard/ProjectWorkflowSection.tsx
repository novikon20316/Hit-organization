'use client';

// app/supervisor/dashboard/ProjectWorkflowSection.tsx
// Inline (always-visible) rendering of a supervisor's project workflow on
// its ProjectCard — the ordered milestone template and, per enrolled
// student, a submitted/not-submitted breakdown per milestone — plus, where
// configured (see workflowTemplates.ts), the staff-record action
// (research_proposal/progress_report) and the three-rubric final-grade
// workflow (defense): submit the supervisor's own evaluation, then once
// every evaluation is in, approve or override the computed grade.
// Data comes from GET /api/supervisor/projects/:id/detail — see
// server/src/controllers/supervisorController.ts's getSupervisorProjectDetail.

import { Select } from '@/components/ui/Select';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { semesterEndLabel, type SemesterEndSpec } from '@/lib/semesterEnd';
import { ImportedGradeEntry } from './ImportedGradeEntry';
import { SeminarOutcomeEntry } from './SeminarOutcomeEntry';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/apiClient';
import { examinerSignatureStyle } from '@/lib/examinerSignature';
import { roleLabel, type AppRole } from '@/lib/i18n';
import { StaffRecordModal } from './StaffRecordModal';
import { SupervisorEvaluationModal } from './SupervisorEvaluationModal';
import { FinalGradeDecisionModal } from './FinalGradeDecisionModal';
import { EvaluationFormModal } from '@/components/EvaluationFormModal';
import { ExaminerOpinionFormModal } from '@/components/ExaminerOpinionFormModal';
import { ProjectRemindersPanel, type ReminderMilestoneOption } from './ProjectRemindersPanel';
import { UpdateGradeModal } from './UpdateGradeModal';
import { FinalGradeCertificateModal } from './FinalGradeCertificateModal';
import { MilestoneFilePanel, FilePreviewFrame } from '@/components/MilestoneFilePanel';
import type { MyProject, SupervisorPendingMilestone, OpenMilestoneRequest } from './types';
import { isThesisExamStep } from './types';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { IsraeliDateInput } from '@/components/IsraeliDateTimeInputs';
import { milestoneFileUrl } from '@/lib/openMilestoneFile';
import { StaffMilestoneFilesButton } from '@/components/StaffMilestoneFilesButton';

interface ProjectWorkflowSectionProps {
  project: MyProject;
  // The dashboard-wide list of milestones awaiting a grade — matched here by
  // milestone id so the "Grade" action (formerly the standalone Grading tab)
  // can be triggered straight from this milestone row.
  pendingGrades: SupervisorPendingMilestone[];
  onGrade: (milestone: SupervisorPendingMilestone) => void;
  /** From a Quick Tasks click — opens this milestone's form once the detail
   *  has loaded, same choice of form as the milestone row's own button. */
  openRequest?: OpenMilestoneRequest | null;
}

interface TemplateMilestone {
  type: string;
  nameHe: string;
  nameEn: string;
  order: number;
  dateMode?: 'offset' | 'fixed' | 'semester_end';
  semesterEnd?: SemesterEndSpec;
  dueDaysFromStart: number;
  fixedDate?: string;
  /** The real computed due date for this project (from the actual milestone
   *  doc, set once at enrollment — see supervisorController.ts's
   *  getSupervisorProjectDetail) — null only if enrollment hasn't happened
   *  yet, in which case the day-offset below is the best available info. */
  dueDate?: string | null;
  requiresExaminers: boolean;
  percentOfFinalGrade?: number;
  staffFormFields?: Array<{
    key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table'; required: boolean;
    autoFill?: 'studentName' | 'studentIdNumber' | 'projectNameHe' | 'projectNameEn' | 'examinerNames' | 'supervisorName' | 'submissionDate';
    locked?: boolean;
  }>;
  finalGradeComponents?: {
    supervisorEvaluation: { components: Array<{ key: string; labelHe: string; labelEn: string; maxScore: number; weight: number }>; weight: number };
  };
}

export interface StudentMilestoneRow {
  id: string | null;
  type: string;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has. See lib/milestoneLabel.ts's
   *  milestoneDisplayName. */
  nameHe?: string | null;
  nameEn?: string | null;
  status: string;
  dueDate: string | null;
  submittedAt: string | null;
  /** The resolved defense date (only ever set on 'defense'-type milestones) —
   *  see server's defenseScheduling.ts. Used by the data_science final-grade
   *  certificate. */
  defenseDate: string | null;
  fileUrls: string[];
  submissionNote: string;
  staffRecordMode: 'none' | 'upload_or_form' | null;
  staffRecordSubmitted: boolean;
  hasFinalGradeComponents: boolean;
  /** Per-student evaluation form (finalGradeComponents.perStudent) — opens
   *  EvaluationFormModal instead of the single-score evaluation/decision
   *  modals. */
  perStudentEvaluation?: boolean;
  /** Thesis examiner opinion form — see components/ExaminerOpinionForm.tsx. */
  hasExaminerOpinionForm?: boolean;
  /** Approved by signing a form (e.g. 'ee_proposal_approval') — the card
   *  links to /proposal-approval-form instead of grading/approving here. */
  signedForm?: string | null;
  /** CS thesis exam milestone — in its exam_* steps the work happens on
   *  /thesis-exam, not in this card. */
  thesisExamFlow?: boolean;
  /** Finished before the student was imported into the system — closed as
   *  done; only its grade is left (see ImportedGradeEntry). */
  importedAsDone?: boolean;
  /** …and approve/reject only: no grade to enter. */
  importedApprovalOnly?: boolean;
  /** Seminar milestone — coordinator sets the date; see SeminarOutcomeEntry. */
  seminarScheduling?: boolean;
  seminarSchedule?: { date: string; time: string; location?: string } | null;
  opinionOutcome?: 'continue' | 'revise' | 'reject' | null;
  supervisorEvaluationSubmitted: boolean;
  autoCalculatedFinalGrade: number | null;
  finalGrade: number | null;
  /** The supervisor's own last-submitted score for this milestone (distinct
   *  from finalGrade, which may blend in examiner scores) — used to prefill
   *  the "Update grade" modal. */
  supervisorScore: number | null;
  /** File(s) the supervisor optionally attached alongside the grade (e.g. an
   *  annotated copy of the student's submission) — see
   *  GradeMilestoneModal.tsx's attach-file field. */
  supervisorGradeFileUrls: string[];
  gradeApproved: boolean;
  gradeOverrideStatus: 'pending' | 'approved' | 'rejected' | null;
  /** research_proposal's own online form — field spec + the student's
   *  submitted values (see addResearchProposalStudentForm.ts). */
  studentFormFields?: Array<{
    key: string; labelHe: string; labelEn: string;
    type: 'text' | 'textarea' | 'date' | 'number' | 'table';
    tableColumns?: Array<{ key: string; labelHe: string; labelEn: string }>;
    locked?: boolean;
  }> | null;
  studentFormData?: Record<string, unknown> | null;
  /** The milestone's own snapshotted approval chain — see
   *  server/src/services/workflowTemplates.ts's ChainStage. Lets this
   *  component render whichever stage's own formFields are currently active
   *  (e.g. the supervisor's research-proposal sign-off) and derive an
   *  accurate "awaiting X" label instead of guessing from the coarse status
   *  string, which collapses every 'approve' stage after the first into one
   *  indistinguishable value. */
  routing?: Array<{
    id: string; role: string; action: 'grade' | 'approve' | 'notify';
    formFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno'; required: boolean }>;
    requireAllAssignedSupervisors?: boolean;
  }> | null;
  currentStageIndex?: number;
  /** File(s) a chain stage's actor optionally attached alongside their
   *  approve/reject decision — keyed by stage id. See
   *  GradeMilestoneModal.tsx's attach-file field on an approve-stage. */
  stageAttachments?: Record<string, string[]> | null;
  /** Per-signer stamps for a requireAllAssignedSupervisors stage, keyed by
   *  uid — see server's getSupervisorProjectDetail. */
  supervisorApprovals?: Record<string, { signedAt: string | null; signedByName: string }> | null;
  /** Independent parallel signoffs gating this milestone's grade — see
   *  server/src/services/workflowTemplates.ts's preGradeSignoffs doc
   *  comment. Both required entries must be non-null before the "Grade"
   *  action below is allowed. */
  preGradeSignoffs?: { committee?: boolean; examinerOne?: boolean } | null;
  committeeChairDecision?: { decision: 'continue' | 'not_continue'; reason: string } | null;
  examinerOneSignoff?: { approvedBy: string } | null;
}

export interface StudentRow {
  studentId: string;
  studentName: string;
  /** Weighted across every milestone by the template's own
   *  percentOfFinalGrade per type — see gradeEngine.ts's
   *  computeProjectFinalGrade. null until every nonzero-weighted milestone
   *  is graded. */
  overallFinalGrade: number | null;
  milestones: StudentMilestoneRow[];
}

// Same status colors/labels as coordinator/home/InProgressTab.tsx, plus a
// 'not_created' case that view doesn't need (a coordinator's InProgress list
// only ever includes milestones that already exist).
function statusColor(status: string): string {
  if (status === 'coordinator_approved' || status === 'completed') return '#10B981';
  if (status === 'submitted' || status === 'supervisor_graded' || status === 'graded') return '#F59E0B';
  return '#8899BB';
}

function statusLabel(status: string, lang: 'he' | 'en'): string {
  if (status === 'coordinator_approved' || status === 'completed') return lang === 'he' ? 'אושר' : 'Approved';
  if (status === 'submitted' || status === 'supervisor_graded' || status === 'graded') return lang === 'he' ? 'הוגש' : 'Submitted';
  if (status === 'not_created') return lang === 'he' ? 'טרם נפתח' : 'Not started yet';
  return lang === 'he' ? 'טרם הוגש' : 'Not submitted yet';
}

function isCompletedStatus(status: string): boolean {
  return status === 'coordinator_approved' || status === 'completed';
}

// Fetches the file into a Blob and saves it via a throwaway object-URL
// anchor — a plain <a download> is ignored by the browser for a
// cross-origin href (Cloudinary is a different origin), so without this a
// "download" link just opens the file in a new tab instead of actually
// saving it. Falls back to that same open-in-new-tab behavior if the fetch
// itself fails (e.g. a CORS-restricted resource) — still better than a dead
// click.
async function downloadFile(url: string, fileName: string) {
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

// L8: a grade file uploaded since the private-files change is an
// authenticated Cloudinary URL that 401s on its own — the download goes
// through a signed link from the API. A tab is opened first, synchronously
// (popup blockers), and used only if the blob download fails; a legacy
// public URL keeps the plain downloadFile path above.
async function downloadGradeFile(milestoneId: string, storedUrl: string, fileName: string) {
  if (!storedUrl.includes('/authenticated/')) return downloadFile(storedUrl, fileName);
  const tab = window.open('about:blank', '_blank');
  let signed: string;
  try {
    signed = await milestoneFileUrl(milestoneId, storedUrl);
  } catch {
    tab?.close();
    return;
  }
  try {
    const res = await fetch(signed);
    if (!res.ok) throw new Error(String(res.status));
    const objectUrl = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
    tab?.close();
  } catch {
    if (tab) tab.location.replace(signed);
    else window.location.assign(signed);
  }
}

// Derives a human-readable file name from a Cloudinary/Storage URL for the
// "Submitted Files" chip list — same approach as components/MilestoneTimeline
// .tsx's fileNameFromUrl, ported here since this section has its own status
// row markup rather than reusing that shared component.
function fileNameFromUrl(url: string, index: number, lang: 'he' | 'en'): string {
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    const last = path.split('/').filter(Boolean).pop();
    if (last) return last;
  } catch {
    // fall through to generic label below
  }
  return lang === 'he' ? `קובץ ${index + 1}` : `File ${index + 1}`;
}

function formatShortDate(iso: string | null, lang: 'he' | 'en'): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ProjectWorkflowSection({ project, pendingGrades, onGrade, openRequest }: ProjectWorkflowSectionProps) {
  // The "Grade" button for an ordinary milestone opens GradeMilestoneModal at
  // the dashboard-page level (see page.tsx's gradingTarget), not inside this
  // component — after it submits, the page only refetches its own
  // dashboard-wide state (myProjects/pendingGrades), which never reaches this
  // component's own `students` state on its own. `pendingGrades` gets a new
  // array reference on every such page-level refetch (grading included), so
  // reusing it as a dependency below — instead of plumbing a dedicated
  // "refresh me" signal through ProjectCard.tsx — is what makes a just-
  // submitted grade actually appear here without navigating away and back.
  const isFirstLoadRef = useRef(true);
  const { lang } = useLanguage();
  const { userData, firebaseUser } = useAuth();
  const [templateMilestones, setTemplateMilestones] = useState<TemplateMilestone[]>([]);
  const [signingId, setSigningId] = useState<string | null>(null);
  // Only meaningful while signingId is set — the current stage's own form
  // answers (e.g. research_proposal's supervisor_sign stage: courses still
  // needed, agree-to-supervise). See ChainStage.formFields.
  const [stageFormValues, setStageFormValues] = useState<Record<string, string>>({});
  // Only meaningful while signingId is set on a research_proposal milestone
  // whose current stage is the supervisor's own — must be ticked before
  // "Confirm & sign" is enabled (see the server-side gate this satisfies,
  // approveChainMilestone's confirmedProposalRead check).
  const [confirmedProposalRead, setConfirmedProposalRead] = useState(false);
  // Scoped to the sign-off form itself, deliberately separate from the
  // page-level `error` below — that one REPLACES this whole section's
  // content when set (see the loading/error/content ternary in the return
  // below), which would hide every milestone just because one sign-off
  // click failed. This stays local to the open form instead.
  const [signBusy, setSignBusy] = useState(false);
  const [signError, setSignError] = useState('');
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [secondarySupervisorName, setSecondarySupervisorName] = useState<string | null>(null);
  // Needed alongside the names above to work out, from the CURRENT viewer's
  // own uid, which of the two is "me" and which is "the other supervisor" —
  // this dashboard is reachable by either one (see supervisor/dashboard/
  // page.tsx's secondarySupervisorId query), so it can't be assumed the
  // viewer is always the primary. See the dualSignRequired block below.
  const [supervisorId, setSupervisorId] = useState<string | null>(null);
  const [secondarySupervisorId, setSecondarySupervisorId] = useState<string | null>(null);
  const [primarySupervisorName, setPrimarySupervisorName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [staffRecordFor, setStaffRecordFor] = useState<{ milestoneId: string; fields: TemplateMilestone['staffFormFields'] } | null>(null);
  const [evaluationFormFor, setEvaluationFormFor] = useState<string | null>(null);
  const [opinionFormFor, setOpinionFormFor] = useState<string | null>(null);
  const [supervisorEvalFor, setSupervisorEvalFor] = useState<{ milestoneId: string; components: NonNullable<TemplateMilestone['finalGradeComponents']>['supervisorEvaluation']['components'] } | null>(null);
  const [finalGradeDecisionFor, setFinalGradeDecisionFor] = useState<{ milestoneId: string; autoGrade: number } | null>(null);
  const [previewFor, setPreviewFor] = useState<{ title: string; subtitle: string; submissionNote: string; fileUrls: string[] } | null>(null);
  const [updateGradeFor, setUpdateGradeFor] = useState<{ milestoneId: string; type: string; nameHe?: string | null; nameEn?: string | null; score: number | null } | null>(null);
  const [showCertificate, setShowCertificate] = useState(false);

  // Deadline-override control — a supervisor may push back their own
  // advisee's due date, same PUT /api/milestones/:id as the coordinator-
  // facing MilestoneTimeline.tsx, gated server-side to a documented reason +
  // program_head/faculty_admin sign-off (see milestoneController.ts's
  // EXCEPTIONAL_ACTION_GATED_ROLES). Keyed by milestone id since only one
  // row's inline form is ever open at a time.
  const [adjustingMilestoneId, setAdjustingMilestoneId] = useState<string | null>(null);
  const [adjustDateText, setAdjustDateText] = useState('');
  const [adjustReasonText, setAdjustReasonText] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState('');
  const [adjustPendingMilestoneId, setAdjustPendingMilestoneId] = useState<string | null>(null);

  // A grade can only be revised while the project is still in progress —
  // once every milestone is done there's nothing left to reopen. Mirrors
  // ProjectCard.tsx/QuickTasksPanel.tsx's own use of currentMilestone as the
  // "project finished" signal (null once nothing's left to do, but also
  // when no student is enrolled yet — excluded here since that can't have a
  // graded milestone in the first place).
  const projectFinished = project.enrolledStudentIds.length > 0 && project.currentMilestone == null;

  // Not-yet-submitted milestones with a due date — what a reminder can be
  // scheduled for (the server re-checks every one of these conditions).
  const reminderMilestones: ReminderMilestoneOption[] = [];
  for (const s of students) {
    for (const m of s.milestones) {
      if (!m.id || m.status !== 'pending' || !m.dueDate || reminderMilestones.some((r) => r.id === m.id)) continue;
      const spec = templateMilestones.find((t) => t.type === m.type);
      reminderMilestones.push({
        id: m.id,
        nameHe: m.nameHe ?? spec?.nameHe ?? m.type,
        nameEn: m.nameEn ?? spec?.nameEn ?? m.type,
        dueDate: m.dueDate,
      });
    }
  }

  // The final-grade certificate (digitizing Project_final_grade.docx) is
  // data_science-only — that faculty's masters students are always on the
  // project track (see server's studentTrack.ts, project_only policy), so no
  // separate thesis-vs-project check is needed. Offered once every enrolled
  // student's defense milestone has a coordinator-approved final grade —
  // before that the certificate would have missing/pending data.
  const certificateAvailable =
    project.facultyId === 'data_science' &&
    students.length > 0 &&
    students.every((s) => s.milestones.find((m) => m.type === 'defense')?.gradeApproved);

  // Click-vs-double-click disambiguation for the per-file chips below — a
  // single click opens the preview panel, a double click downloads that one
  // file instead. One component-level ref (not per-chip state/hooks, since
  // these chips are created inside nested .map()s) keyed by a per-file id.
  const fileClickState = useRef<Record<string, { count: number; timer: ReturnType<typeof setTimeout> | null }>>({});
  const handleFileClick = useCallback((key: string, onSingle: () => void, onDouble: () => void) => {
    const state = fileClickState.current[key] ?? (fileClickState.current[key] = { count: 0, timer: null });
    state.count += 1;
    if (state.count === 1) {
      state.timer = setTimeout(() => {
        if (state.count === 1) onSingle();
        state.count = 0;
      }, 250);
    } else {
      if (state.timer) clearTimeout(state.timer);
      state.count = 0;
      onDouble();
    }
  }, []);

  // `silent` skips the loading flag — used after a grade/evaluation submit
  // so the just-graded milestone updates on screen as soon as the response
  // comes back, instead of the whole section blanking out to "…" and back.
  // Only the very first load (mount) shows that loading state.
  const fetchDetail = useCallback((opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    return apiClient
      .getSupervisorProjectDetail(project.id)
      .then((res) => {
        setTemplateMilestones([...res.templateMilestones].sort((a, b) => a.order - b.order));
        setStudents(res.students);
        setSecondarySupervisorName(res.secondarySupervisorName ?? null);
        setSupervisorId(res.supervisorId ?? null);
        setSecondarySupervisorId(res.secondarySupervisorId ?? null);
        setPrimarySupervisorName(res.primarySupervisorName ?? null);
        setError('');
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : (lang === 'he' ? 'טעינת הנתונים נכשלה' : 'Failed to load'));
      })
      .finally(() => { if (!opts?.silent) setLoading(false); });
  }, [project.id, lang]);

  const refreshDetailSilently = useCallback(() => fetchDetail({ silent: true }), [fetchDetail]);

  // Quick Tasks → open the requested milestone's form, picking the same form
  // the row's own button below would (keep the two in sync). Matched by id,
  // or by type for a dashboard response that predates currentMilestone.id.
  // Handled once per request nonce, after the detail has loaded.
  // Whatever the action, the milestone's own row is scrolled to and ringed
  // for a few seconds — so even a milestone with nothing for the supervisor
  // to fill in right now (e.g. awaiting the coordinator) visibly lands
  // somewhere instead of looking like a dead click.
  const handledOpenNonceRef = useRef<number | null>(null);
  const router = useRouter();
  const [highlightMilestoneId, setHighlightMilestoneId] = useState<string | null>(null);
  useEffect(() => {
    if (!highlightMilestoneId) return;
    document.getElementById(`milestone-row-${highlightMilestoneId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setHighlightMilestoneId(null), 4000);
    return () => clearTimeout(t);
  }, [highlightMilestoneId]);
  useEffect(() => {
    if (!openRequest || loading || handledOpenNonceRef.current === openRequest.nonce) return;
    const all = students.flatMap((s) => s.milestones);
    const m =
      (openRequest.milestoneId ? all.find((x) => x.id === openRequest.milestoneId) : undefined) ??
      all.find((x) => x.type === openRequest.milestoneType && x.id && !isCompletedStatus(x.status));
    if (!m?.id) {
      // Detail failed to load (or doesn't list it) — a pending grade can
      // still be opened straight from the dashboard's own data.
      const pendingOnly = openRequest.milestoneId ? pendingGrades.find((pg) => pg.id === openRequest.milestoneId) : undefined;
      handledOpenNonceRef.current = openRequest.nonce;
      if (pendingOnly) onGrade(pendingOnly);
      return;
    }
    handledOpenNonceRef.current = openRequest.nonce;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot per Quick Tasks click (nonce-guarded), waits on the async detail load
    setHighlightMilestoneId(m.id);
    if (isThesisExamStep(m)) {
      router.push(`/thesis-exam?milestoneId=${encodeURIComponent(m.id)}`);
      return;
    }
    const spec = templateMilestones.find((t) => t.type === m.type);
    const pending = pendingGrades.find((pg) => pg.id === m.id);
    const stage = m.routing?.[m.currentStageIndex ?? 0];
    if (m.type === 'research_proposal') {
      // Same condition as the row's own "Sign the research proposal" button.
      const myUid = firebaseUser?.uid;
      const dualSignRequired = !!(stage?.role === 'supervisor' && stage.requireAllAssignedSupervisors && secondarySupervisorId);
      const iHaveSigned = !!(myUid && m.supervisorApprovals?.[myUid]);
      if (m.finalGrade == null && m.status === 'submitted' && !(dualSignRequired && iHaveSigned)) {
        setSigningId(m.id);
        setConfirmedProposalRead(false);
        setSignError('');
      }
      return;
    }
    if (m.hasFinalGradeComponents && m.perStudentEvaluation) {
      setEvaluationFormFor(m.id);
    } else if (m.hasFinalGradeComponents) {
      if (m.gradeApproved || m.gradeOverrideStatus === 'pending') return;
      if (m.autoCalculatedFinalGrade != null) setFinalGradeDecisionFor({ milestoneId: m.id, autoGrade: m.autoCalculatedFinalGrade });
      else if (!m.supervisorEvaluationSubmitted) setSupervisorEvalFor({ milestoneId: m.id, components: spec?.finalGradeComponents?.supervisorEvaluation.components ?? [] });
    } else if (m.hasExaminerOpinionForm) {
      setOpinionFormFor(m.id);
    } else if (m.staffRecordMode === 'upload_or_form') {
      setStaffRecordFor({ milestoneId: m.id, fields: spec?.staffFormFields ?? [] });
    } else if (pending && !(m.preGradeSignoffs?.committee && !m.committeeChairDecision) && !(m.preGradeSignoffs?.examinerOne && !m.examinerOneSignoff)) {
      // Same gate as the row's own "Grade" button (pre-grade sign-offs).
      onGrade(pending);
    }
  }, [openRequest, loading, students, templateMilestones, pendingGrades, onGrade, router, firebaseUser, secondarySupervisorId]);
  // Defense examiners / agreed date / logistics change outside this card —
  // see hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(refreshDetailSilently);

  const handleSaveAdjustedDueDate = async (milestoneId: string) => {
    if (!adjustDateText.trim()) return;
    const parsed = new Date(adjustDateText);
    if (isNaN(parsed.getTime())) {
      setAdjustError(lang === 'he' ? 'תאריך לא תקין' : 'Invalid date');
      return;
    }
    if (!adjustReasonText.trim()) {
      setAdjustError(lang === 'he' ? 'יש לציין סיבה' : 'A reason is required');
      return;
    }
    setAdjustSaving(true);
    setAdjustError('');
    try {
      const result = await apiClient.updateMilestoneDueDate(milestoneId, {
        dueDate: parsed.toISOString(),
        reason: adjustReasonText.trim(),
      });
      setAdjustingMilestoneId(null);
      setAdjustDateText('');
      setAdjustReasonText('');
      if (result.pendingApproval) {
        setAdjustPendingMilestoneId(milestoneId);
      } else {
        refreshDetailSilently();
      }
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : (lang === 'he' ? 'עדכון התאריך נכשל' : 'Failed to update the date'));
    } finally {
      setAdjustSaving(false);
    }
  };

  useEffect(() => {
    fetchDetail({ silent: !isFirstLoadRef.current });
    isFirstLoadRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchDetail, pendingGrades]);

  return (
    <div className="mt-3 border-t border-[#c5c5d3] pt-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[#1a1b21]">🧬 {lang === 'he' ? 'תהליך העבודה' : 'Workflow'}</p>
        {certificateAvailable && (
          <button
            type="button"
            onClick={() => setShowCertificate(true)}
            className="rounded-full bg-[#00236f] px-3 py-1 text-xs font-semibold text-white hover:bg-[#001a52]"
          >
            📜 {lang === 'he' ? 'תעודת ציון סופי' : 'Final Grade Certificate'}
          </button>
        )}
      </div>

      {loading ? (
        <p className="text-sm text-[#444651]">…</p>
      ) : error ? (
        <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>
      ) : (
        <>
          <div className="rounded-lg border border-[#c5c5d3] bg-[#eeedf4] p-3">
            <p className="mb-2 text-sm font-semibold text-[#1a1b21]">{lang === 'he' ? 'אבני הדרך של תבנית זו' : 'This template\'s milestones'}</p>
            <div className="grid gap-1.5">
              {templateMilestones.map((m, idx) => (
                <div key={m.type} className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EDE9FE] font-bold text-[#00236f]">{idx + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-medium text-[#1a1b21]">{lang === 'he' ? m.nameHe : m.nameEn}</span>
                  <span className="shrink-0 whitespace-nowrap text-[#444651]">
                    📅 {m.dateMode === 'fixed'
                      ? (lang === 'he' ? `תאריך קבוע: ${m.fixedDate ?? '—'}` : `Fixed: ${m.fixedDate ?? '—'}`)
                      : m.dueDate
                        ? (lang === 'he' ? `תאריך יעד: ${formatShortDate(m.dueDate, lang)}` : `Due: ${formatShortDate(m.dueDate, lang)}`)
                        : m.dateMode === 'semester_end'
                          ? semesterEndLabel(m.semesterEnd, lang)
                          : (lang === 'he' ? `יום ${m.dueDaysFromStart}` : `Day ${m.dueDaysFromStart}`)}
                    {m.requiresExaminers ? ` · 👥` : ''}
                  </span>
                </div>
              ))}
              {templateMilestones.length === 0 && (
                <p className="text-xs text-[#444651]">{lang === 'he' ? 'לא נמצאה תבנית עבור פרויקט זה' : 'No template found for this project'}</p>
              )}
            </div>
          </div>

          <div className="mt-4">
            <p className="mb-2 text-sm font-semibold text-[#1a1b21]">{lang === 'he' ? 'סטטוס הגשה לפי סטודנט' : 'Submission status per student'}</p>
            {students.length === 0 && (
              <p className="text-sm text-[#444651]">{lang === 'he' ? 'אין סטודנטים רשומים' : 'No enrolled students'}</p>
            )}
            <div className="grid gap-3">
              {students.map((s) => (
                <div key={s.studentId} className="rounded-lg border border-[#c5c5d3] bg-white p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-[#1a1b21]">👤 {s.studentName}</p>
                    {s.overallFinalGrade != null && (
                      <span className="rounded-full bg-[#EDE9FE] px-2.5 py-1 text-xs font-semibold text-[#00236f]">
                        🎓 {lang === 'he' ? `ציון סופי כולל: ${s.overallFinalGrade}` : `Overall final grade: ${s.overallFinalGrade}`}
                      </span>
                    )}
                  </div>
                  <div className="grid gap-2.5">
                    {(() => {
                      const firstIncompleteIdx = s.milestones.findIndex((m) => !isCompletedStatus(m.status));
                      // Only what the student has finished, plus the one
                      // they're currently on — not the rest of the roadmap,
                      // which they haven't reached yet and so has no real
                      // data to show. firstIncompleteIdx === -1 means every
                      // milestone is done (project finished), so nothing to
                      // trim. Slicing from the start keeps each row's
                      // original index intact, so isCurrent below still
                      // lines up correctly.
                      const visibleMilestones = firstIncompleteIdx === -1 ? s.milestones : s.milestones.slice(0, firstIncompleteIdx + 1);
                      return visibleMilestones.map((m, idx) => {
                      const spec = templateMilestones.find((t) => t.type === m.type);
                      const color = statusColor(m.status);
                      const isCompleted = isCompletedStatus(m.status);
                      const isCurrent = !isCompleted && idx === firstIncompleteIdx;
                      const isFuture = !isCompleted && !isCurrent;
                      const dueLabel = formatShortDate(m.dueDate, lang);
                      const submittedLabel = formatShortDate(m.submittedAt, lang);
                      return (
                        <div
                          key={m.type}
                          id={m.id ? `milestone-row-${m.id}` : undefined}
                          className={`role-rail relative rounded-lg border bg-white p-2.5 transition-opacity ${
                            isCurrent ? 'border-2' : 'border-[#c5c5d3]'
                          } ${isFuture ? 'opacity-75 hover:opacity-100' : ''} ${
                            m.id && m.id === highlightMilestoneId ? 'ring-2 ring-supervisor-primary ring-offset-2' : ''
                          }`}
                          style={{ '--rail-color': color, borderColor: isCurrent ? '#00236f' : undefined } as React.CSSProperties}
                        >
                          <div className="flex items-start justify-between gap-2 text-xs">
                            {m.fileUrls.length > 0 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewFor({
                                    title: spec ? (lang === 'he' ? spec.nameHe : spec.nameEn) : m.type,
                                    subtitle: s.studentName,
                                    submissionNote: m.submissionNote,
                                    fileUrls: m.fileUrls,
                                  })
                                }
                                className="min-w-0 truncate font-semibold text-[#00236f] hover:underline"
                              >
                                {spec ? (lang === 'he' ? spec.nameHe : spec.nameEn) : m.type}
                              </button>
                            ) : (
                              <span className="min-w-0 truncate font-semibold text-[#1a1b21]">{spec ? (lang === 'he' ? spec.nameHe : spec.nameEn) : m.type}</span>
                            )}
                            <span
                              className="shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                              style={{ backgroundColor: `${color}1A`, color }}
                            >
                              {statusLabel(m.status, lang)}
                            </span>
                          </div>

                          {/* Due / submitted stat row — icon-labeled, matching
                              components/MilestoneTimeline.tsx's card layout. */}
                          {(dueLabel || submittedLabel || m.id) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#c5c5d3]/60 pt-1.5 text-[11px] text-[#444651]">
                              {dueLabel && <span>📅 {lang === 'he' ? 'תאריך יעד:' : 'Due:'} {dueLabel}</span>}
                              {submittedLabel && <span>📤 {lang === 'he' ? 'הוגש:' : 'Submitted:'} {submittedLabel}</span>}
                              {m.id && (m.status === 'pending' || m.status === 'rejected') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdjustingMilestoneId((v) => (v === m.id ? null : m.id));
                                    setAdjustError('');
                                    setAdjustDateText('');
                                    setAdjustReasonText('');
                                  }}
                                  className="font-medium text-[#00236f] hover:underline"
                                >
                                  ✏️ {lang === 'he' ? 'דחה תאריך יעד' : 'Extend deadline'}
                                </button>
                              )}
                            </div>
                          )}

                          {m.id && adjustPendingMilestoneId === m.id && (
                            <p className="mt-1.5 rounded-md bg-[#FEF3C7] px-2 py-1 text-[11px] text-[#92400E]">
                              {lang === 'he'
                                ? 'הבקשה לדחיית תאריך היעד נשלחה לאישור ראש התוכנית/הפקולטה.'
                                : 'Your deadline-extension request was sent for program-head/faculty-admin approval.'}
                            </p>
                          )}

                          {m.id && adjustingMilestoneId === m.id && (
                            <div className="mt-1.5 grid gap-1.5 rounded-md border border-[#c5c5d3] bg-[#f4f3fa] p-2">
                              <IsraeliDateInput
                                value={adjustDateText}
                                onChange={(e) => setAdjustDateText(e.target.value)}
                                className="rounded-md border border-[#c5c5d3] bg-white px-2 py-1 text-xs text-[#1a1b21]"
                              />
                              <input
                                type="text"
                                value={adjustReasonText}
                                onChange={(e) => setAdjustReasonText(e.target.value)}
                                placeholder={lang === 'he' ? 'סיבה (נדרש)' : 'Reason (required)'}
                                className="rounded-md border border-[#c5c5d3] bg-white px-2 py-1 text-xs text-[#1a1b21]"
                              />
                              {adjustError && <p className="text-[11px] text-danger" role="alert">{adjustError}</p>}
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setAdjustingMilestoneId(null)}
                                  className="text-xs text-[#444651]"
                                >
                                  {lang === 'he' ? 'ביטול' : 'Cancel'}
                                </button>
                                <button
                                  type="button"
                                  disabled={adjustSaving}
                                  onClick={() => handleSaveAdjustedDueDate(m.id!)}
                                  className="rounded-md bg-[#00236f] px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                                >
                                  {adjustSaving ? '…' : (lang === 'he' ? 'שמור' : 'Save')}
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Submitted files — chip list. Single click opens
                              the same file-preview panel the title link
                              already opens; double click downloads that one
                              file straight to the supervisor's computer. */}
                          {m.fileUrls.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {m.fileUrls.map((url, i) => {
                                const fileName = fileNameFromUrl(url, i, lang);
                                return (
                                  <button
                                    key={i}
                                    type="button"
                                    title={lang === 'he' ? 'לחיצה: תצוגה מקדימה · לחיצה כפולה: הורדה' : 'Click: preview · Double-click: download'}
                                    onClick={() =>
                                      handleFileClick(
                                        `${s.studentId}-${m.type}-${i}`,
                                        () =>
                                          setPreviewFor({
                                            title: spec ? (lang === 'he' ? spec.nameHe : spec.nameEn) : m.type,
                                            subtitle: s.studentName,
                                            submissionNote: m.submissionNote,
                                            fileUrls: m.fileUrls,
                                          }),
                                        () => downloadFile(url, fileName)
                                      )
                                    }
                                    className="flex items-center gap-1 rounded-md border border-[#c5c5d3] bg-[#f4f3fa] px-2 py-1 text-[11px] text-[#1a1b21] hover:border-[#00236f] hover:text-[#00236f]"
                                  >
                                    📄 <span className="max-w-[10rem] truncate">{fileName}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Sign-off action for research_proposal — the supervisor's
                              stage on this milestone is 'approve' (a pure sign-off), not
                              'grade' (see addResearchProposalStudentForm.ts), so it's kept
                              out of the generic Grade branch below entirely: submitting a
                              score against an 'approve' stage would 400. */}
                          {/* Finished before the student joined the system:
                              only the grade is left — none of the normal
                              sign/grade/evaluate actions below apply. */}
                          {!m.importedAsDone && m.seminarScheduling && m.id && ['seminar_awaiting_date', 'seminar_scheduled'].includes(m.status) && (
                            <SeminarOutcomeEntry milestoneId={m.id} status={m.status} schedule={m.seminarSchedule ?? null} lang={lang} onSaved={refreshDetailSilently} />
                          )}
                          {m.importedAsDone && m.id && (
                            <ImportedGradeEntry milestoneId={m.id} finalGrade={m.finalGrade} approvalOnly={!!m.importedApprovalOnly} lang={lang} onSaved={refreshDetailSilently} />
                          )}

                          {!m.importedAsDone && m.type === 'research_proposal' && m.id && (() => {
                            const currentStage = m.routing?.[m.currentStageIndex ?? 0];
                            const dualSignRequired = !!(
                              currentStage?.role === 'supervisor' && currentStage.requireAllAssignedSupervisors && secondarySupervisorId
                            );
                            const myUid = firebaseUser?.uid;
                            const otherUid = myUid === secondarySupervisorId ? supervisorId : secondarySupervisorId;
                            const otherName = myUid === secondarySupervisorId ? primarySupervisorName : secondarySupervisorName;
                            const iHaveSigned = !!(myUid && m.supervisorApprovals?.[myUid]);
                            return (
                            m.finalGrade == null && m.status === 'submitted' ? (
                              dualSignRequired && iHaveSigned ? (
                                <p className="mt-1 text-xs text-accent">
                                  ✓ {lang === 'he'
                                    ? `חתמת — ממתין לחתימת ${otherName ?? 'המנחה הנוסף'}`
                                    : `You signed — awaiting ${otherName ?? "the other supervisor"}'s signature`}
                                </p>
                              ) : signingId === m.id ? (
                                <div className="mt-1 rounded-md border border-supervisor-outline-variant bg-supervisor-surface-container-low p-2">
                                  {/* Must be ticked before "Confirm & sign" is enabled — see
                                      approveChainMilestone's confirmedProposalRead gate in
                                      coordinatorController.ts, which this satisfies. */}
                                  <label className="mb-2 flex items-start gap-1.5 text-[11px] text-supervisor-on-surface">
                                    <input
                                      type="checkbox"
                                      checked={confirmedProposalRead}
                                      onChange={(e) => setConfirmedProposalRead(e.target.checked)}
                                      className="mt-0.5"
                                    />
                                    <span>
                                      {lang === 'he'
                                        ? 'אני מאשר/ת שקראתי את הצעת המחקר לעומק, ועומד/ת מאחורי ההחלטה שאני מגיש/ה.'
                                        : 'I confirm that I have read the proposal thoroughly, and I stand behind the decision I am submitting.'}
                                    </span>
                                  </label>
                                  {/* This stage's own fields (e.g. courses still needed,
                                      agree-to-supervise) — only meaningful when the
                                      CURRENT stage is the supervisor's own. */}
                                  {(() => {
                                    const stage = m.routing?.[m.currentStageIndex ?? 0];
                                    if (!stage || stage.role !== 'supervisor' || !stage.formFields?.length) return null;
                                    return (
                                      <div className="mb-2 grid gap-2">
                                        {stage.formFields.map((f) => (
                                          <div key={f.key}>
                                            <label className="mb-1 block text-[11px] font-medium text-supervisor-on-surface-variant">
                                              {lang === 'he' ? f.labelHe : f.labelEn}{f.required ? ' *' : ''}
                                            </label>
                                            {f.type === 'textarea' ? (
                                              <textarea
                                                value={stageFormValues[f.key] ?? ''}
                                                onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                                                rows={2}
                                                className="w-full rounded-md border border-supervisor-outline-variant bg-white px-2 py-1 text-xs text-supervisor-on-surface"
                                              />
                                            ) : f.type === 'yesno' ? (
                                              <Select
                                                value={stageFormValues[f.key] ?? ''}
                                                onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                                                className="w-full rounded-md border border-supervisor-outline-variant bg-white px-2 py-1 text-xs text-supervisor-on-surface"
                                              >
                                                <option value="">{lang === 'he' ? 'בחר' : 'Select'}</option>
                                                <option value="yes">{lang === 'he' ? 'כן' : 'Yes'}</option>
                                                <option value="no">{lang === 'he' ? 'לא' : 'No'}</option>
                                              </Select>
                                            ) : (
                                              <input
                                                value={stageFormValues[f.key] ?? ''}
                                                onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                                                className="w-full rounded-md border border-supervisor-outline-variant bg-white px-2 py-1 text-xs text-supervisor-on-surface"
                                              />
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    );
                                  })()}
                                  {/* Secondary-supervisor status — when this stage requires
                                      both to sign (see ChainStage.requireAllAssignedSupervisors)
                                      this reflects whether the OTHER one already has; otherwise
                                      it's the original read-only name-only display (a project
                                      whose stage doesn't opt into dual signing). */}
                                  {dualSignRequired ? (
                                    <p className="mb-2 text-[11px] text-supervisor-on-surface-variant">
                                      {lang === 'he'
                                        ? `${otherName ?? 'המנחה הנוסף'}: ${otherUid && m.supervisorApprovals?.[otherUid] ? 'חתם/ה ✓' : 'טרם חתם/ה — נדרשות שתי חתימות'}`
                                        : `${otherName ?? 'The other supervisor'}: ${otherUid && m.supervisorApprovals?.[otherUid] ? 'signed ✓' : "hasn't signed yet — both signatures are required"}`}
                                    </p>
                                  ) : secondarySupervisorName && (
                                    <p className="mb-2 text-[11px] text-supervisor-on-surface-variant">
                                      {lang === 'he' ? 'מנחה נוסף: ' : 'Secondary supervisor: '}
                                      {secondarySupervisorName}
                                    </p>
                                  )}
                                  {m.studentFormFields && m.studentFormFields.length > 0 && (
                                    <div className="mb-2 grid max-h-64 gap-1.5 overflow-y-auto">
                                      {m.studentFormFields.filter((f) => !f.locked).map((f) => {
                                        const v = m.studentFormData?.[f.key];
                                        return (
                                          <div key={f.key}>
                                            <p className="text-[11px] font-medium text-supervisor-on-surface-variant">{lang === 'he' ? f.labelHe : f.labelEn}</p>
                                            {f.type === 'table' ? (
                                              (Array.isArray(v) ? v : []).map((row: Record<string, unknown>, i: number) => (
                                                <p key={i} className="text-xs text-supervisor-on-surface">
                                                  {(f.tableColumns ?? []).map((c) => String(row[c.key] ?? '')).join(' · ')}
                                                </p>
                                              ))
                                            ) : (
                                              <p className="whitespace-pre-wrap text-xs text-supervisor-on-surface">{v != null && v !== '' ? String(v) : '—'}</p>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                {/* The actual uploaded document (distinct from the online
                                    form fields above, which some projects use instead of/
                                    alongside a file) — shown right here so signing never
                                    requires leaving to go find it first. */}
                                {m.fileUrls.length > 0 && (
                                  <div className="mb-2 grid gap-1.5">
                                    {m.fileUrls.map((url, i) => (
                                      <div key={i} className="overflow-hidden rounded-md border border-supervisor-outline-variant">
                                        <div className="flex items-center justify-between border-b border-supervisor-outline-variant bg-supervisor-surface-container-lowest px-2 py-1">
                                          <span className="min-w-0 truncate text-[11px] font-medium text-supervisor-on-surface">📄 {fileNameFromUrl(url, i, lang)}</span>
                                        </div>
                                        <FilePreviewFrame url={url} index={i} />
                                      </div>
                                    ))}
                                  </div>
                                )}
                                <div className="flex items-center gap-2">
                                  <span
                                    className="text-sm"
                                    style={
                                      userData
                                        ? examinerSignatureStyle(userData.displayName, userData.facultyId, 'supervisor', userData.major ?? null)
                                        : undefined
                                    }
                                  >
                                    {userData?.displayName}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={signBusy || !confirmedProposalRead}
                                    onClick={async () => {
                                      setSignBusy(true);
                                      setSignError('');
                                      try {
                                        await apiClient.coordinatorApproveMilestone(m.id!, undefined, undefined, stageFormValues, undefined, confirmedProposalRead);
                                        setSigningId(null);
                                        setStageFormValues({});
                                        setConfirmedProposalRead(false);
                                        fetchDetail();
                                      } catch (err) {
                                        setSignError(err instanceof Error ? err.message : (lang === 'he' ? 'החתימה נכשלה' : 'Signing failed'));
                                      } finally {
                                        setSignBusy(false);
                                      }
                                    }}
                                    className="rounded-md bg-supervisor-primary px-2 py-1 text-xs font-semibold text-supervisor-on-primary hover:opacity-90 disabled:opacity-60"
                                  >
                                    {signBusy ? '…' : (lang === 'he' ? 'אשר וחתום' : 'Confirm & sign')}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={signBusy}
                                    onClick={() => { setSigningId(null); setStageFormValues({}); setConfirmedProposalRead(false); setSignError(''); }}
                                    className="text-xs text-supervisor-on-surface-variant hover:text-supervisor-on-surface disabled:opacity-60"
                                  >
                                    {lang === 'he' ? 'ביטול' : 'Cancel'}
                                  </button>
                                </div>
                                {signError && <p className="mt-1.5 text-xs text-danger" role="alert">{signError}</p>}
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => { setSigningId(m.id!); setConfirmedProposalRead(false); setSignError(''); }}
                                  className="mt-1 text-xs font-medium text-[#00236f] hover:underline"
                                >
                                  ✍️ {lang === 'he' ? 'חתום על הצעת המחקר' : 'Sign the research proposal'}
                                </button>
                              )
                            ) : m.status === 'coordinator_approved' || m.status === 'completed' ? (
                              <p className="mt-1 text-xs font-semibold text-success">✓ {lang === 'he' ? 'נחתם ואושר סופית' : 'Signed and finalized'}</p>
                            ) : m.status === 'supervisor_graded' ? (
                              // The coarse legacy status collapses every 'approve' stage
                              // after the first into this one string — derive the actual
                              // "awaiting X" label from the chain's own current stage
                              // (routing[currentStageIndex].role) rather than always
                              // claiming "the coordinator", which is only true for the
                              // 2-stage supervisor→coordinator default chain.
                              (() => {
                                const awaitingRole = m.routing?.[m.currentStageIndex ?? 0]?.role;
                                const label = awaitingRole ? roleLabel(awaitingRole as AppRole, lang) : (lang === 'he' ? 'הרכז/ת' : 'the coordinator');
                                return (
                                  <p className="mt-1 text-xs text-accent">
                                    ✓ {lang === 'he' ? `נחתם — ממתין ל${label}` : `Signed — awaiting ${label}`}
                                  </p>
                                );
                              })()
                            ) : null
                            );
                          })()}

                          {/* Grade action/display for ordinary milestones — the
                              three-rubric defense workflow below handles its own,
                              and research_proposal is handled by the sign-off
                              block above. */}
                          {/* Signed-form milestone (research proposal approval form):
                              the supervisor signs on the form itself, which also
                              shows who else has signed. */}
                          {!m.importedAsDone && m.signedForm && m.id && m.status !== 'pending' && (
                            <a
                              href={`/proposal-approval-form?milestoneId=${encodeURIComponent(m.id)}`}
                              className="mt-1 inline-block text-xs font-medium text-[#00236f] hover:underline"
                            >
                              📝 {(m.status === 'submitted' || m.status === 'supervisor_graded') && m.routing?.[m.currentStageIndex ?? 0]?.role === 'supervisor'
                                ? (lang === 'he' ? 'מילוי וחתימה על טופס האישור' : 'Fill in and sign the approval form')
                                : (lang === 'he' ? 'צפייה בטופס האישור' : 'View the approval form')}
                            </a>
                          )}

                          {!m.importedAsDone && !m.signedForm && !m.hasFinalGradeComponents && m.type !== 'research_proposal' && m.id && (() => {
                            const pending = pendingGrades.find((pg) => pg.id === m.id);
                            if (m.finalGrade != null) {
                              return (
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <p className="text-xs font-semibold text-success">
                                    🎓 {lang === 'he' ? `ציון: ${m.finalGrade}` : `Grade: ${m.finalGrade}`}
                                  </p>
                                  {!m.gradeApproved && !projectFinished && (
                                    <button
                                      type="button"
                                      onClick={() => setUpdateGradeFor({ milestoneId: m.id!, type: m.type, nameHe: m.nameHe, nameEn: m.nameEn, score: m.supervisorScore })}
                                      className="text-xs font-medium text-[#00236f] hover:underline"
                                    >
                                      ✏️ {lang === 'he' ? 'עדכן ציון' : 'Update grade'}
                                    </button>
                                  )}
                                  {m.supervisorGradeFileUrls.length > 0 && (
                                    <div className="flex w-full flex-wrap gap-1.5">
                                      {m.supervisorGradeFileUrls.map((url, i) => {
                                        const fileName = fileNameFromUrl(url, i, lang);
                                        return (
                                          <button
                                            key={i}
                                            type="button"
                                            onClick={() => { if (m.id) void downloadGradeFile(m.id, url, fileName); }}
                                            title={lang === 'he' ? 'הורדת הקובץ שצורף לציון' : 'Download the file attached to the grade'}
                                            className="flex items-center gap-1 rounded-md border border-[#c5c5d3] bg-[#f4f3fa] px-2 py-1 text-[11px] text-[#1a1b21] hover:border-[#00236f] hover:text-[#00236f]"
                                          >
                                            📎 <span className="max-w-[10rem] truncate">{fileName}</span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            }
                            // Examiner-opinion milestones (thesis defense) take no
                            // supervisor grade — examiners submit opinions and the
                            // administrative coordinator enters the grade.
                            if (pending && !m.hasExaminerOpinionForm) {
                              // See workflowTemplates.ts's preGradeSignoffs —
                              // the committee chair's decision and/or examiner
                              // #1's sign-off must both be recorded before the
                              // supervisor may grade this milestone (matches
                              // the server-side gate in submitMilestoneGrade).
                              const missingSignoffs: string[] = [];
                              if (m.preGradeSignoffs?.committee && !m.committeeChairDecision) {
                                missingSignoffs.push(lang === 'he' ? 'החלטת יו"ר הוועדה' : "the committee chair's decision");
                              }
                              if (m.preGradeSignoffs?.examinerOne && !m.examinerOneSignoff) {
                                missingSignoffs.push(lang === 'he' ? 'חתימת הבוחן הראשי' : "examiner #1's sign-off");
                              }
                              if (missingSignoffs.length > 0) {
                                return (
                                  <p className="mt-1 text-xs text-supervisor-on-surface-variant">
                                    ⏳ {lang === 'he'
                                      ? `ממתין ל${missingSignoffs.join(' ול')} לפני מתן ציון`
                                      : `Awaiting ${missingSignoffs.join(' and ')} before this can be graded`}
                                  </p>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  onClick={() => onGrade(pending)}
                                  className="mt-1 text-xs font-medium text-[#00236f] hover:underline"
                                >
                                  ✏️ {lang === 'he' ? 'תן ציון' : 'Grade'}
                                </button>
                              );
                            }
                            return null;
                          })()}

                          {/* File(s) attached alongside a chain stage's approve/reject
                              decision (e.g. a signed sign-off doc) — see
                              GradeMilestoneModal.tsx's attach-file field on an
                              approve-stage. Shown regardless of milestone type/stage,
                              flattened across every stage id that has any. */}
                          {m.stageAttachments && Object.values(m.stageAttachments).some((urls) => urls.length > 0) && (
                            <div className="mt-1 flex w-full flex-wrap gap-1.5">
                              {Object.values(m.stageAttachments).flat().map((url, i) => {
                                const fileName = fileNameFromUrl(url, i, lang);
                                return (
                                  <button
                                    key={i}
                                    type="button"
                                    onClick={() => downloadFile(url, fileName)}
                                    title={lang === 'he' ? 'הורדת הקובץ שצורף לאישור' : 'Download the file attached to the sign-off'}
                                    className="flex items-center gap-1 rounded-md border border-[#c5c5d3] bg-[#f4f3fa] px-2 py-1 text-[11px] text-[#1a1b21] hover:border-[#00236f] hover:text-[#00236f]"
                                  >
                                    📎 <span className="max-w-[10rem] truncate">{fileName}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Files the student already handed in earlier (e.g. before a
                              roster import) — added to this milestone's submitted files. */}
                          {m.id && (
                            <StaffMilestoneFilesButton milestoneId={m.id} onUploaded={refreshDetailSilently} className="mt-1" />
                          )}

                          {/* Staff record action (research_proposal/progress_report only). */}
                          {!m.importedAsDone && m.staffRecordMode === 'upload_or_form' && m.id && (
                            <button
                              type="button"
                              onClick={() => setStaffRecordFor({ milestoneId: m.id!, fields: spec?.staffFormFields ?? [] })}
                              className="mt-1 text-xs font-medium text-[#00236f] hover:underline"
                            >
                              {m.staffRecordSubmitted
                                ? `✓ ${lang === 'he' ? 'רשומת מנחה הוגשה — עדכן' : 'Staff record submitted — update'}`
                                : `📎 ${lang === 'he' ? 'הגש רשומת מנחה' : 'Submit staff record'}`}
                            </button>
                          )}

                          {/* Thesis examiner opinions — the supervisor sees each one as
                              its examiner's confidentiality request allows. */}
                          {!m.importedAsDone && m.hasExaminerOpinionForm && m.id && (
                            <div className="mt-1 text-xs">
                              <button type="button" onClick={() => setOpinionFormFor(m.id!)} className="font-medium text-[#00236f] hover:underline">
                                {m.gradeApproved
                                  ? `🎓 ${lang === 'he' ? `ציון סופי: ${m.finalGrade} — חוות דעת הבוחנים` : `Final grade: ${m.finalGrade} — examiner opinions`}`
                                  : m.opinionOutcome === 'continue'
                                    ? `✅ ${lang === 'he' ? 'הבוחנים אישרו — ממתין לציון מהרכז/ת · צפייה' : 'Examiners approved — awaiting the grade from the coordinator · view'}`
                                    : m.opinionOutcome
                                      ? `⚠️ ${lang === 'he' ? 'בוחן/ת ביקש/ה שינויים — צפייה בחוות הדעת' : 'An examiner asked for changes — view the opinions'}`
                                      : `📝 ${lang === 'he' ? 'חוות דעת הבוחנים' : 'Examiner opinions'}`}
                              </button>
                            </div>
                          )}

                          {/* Per-student evaluation form (e.g. Electrical B.Sc.) —
                              one entry point for filling, signing and deciding. */}
                          {!m.importedAsDone && m.hasFinalGradeComponents && m.perStudentEvaluation && m.id && (
                            <div className="mt-1 text-xs">
                              <button
                                type="button"
                                onClick={() => setEvaluationFormFor(m.id!)}
                                className="font-medium text-[#00236f] hover:underline"
                              >
                                {m.gradeApproved
                                  ? `🎓 ${lang === 'he' ? `ציון סופי: ${m.finalGrade} — צפייה בטופס` : `Final grade: ${m.finalGrade} — view form`}`
                                  : m.gradeOverrideStatus === 'pending'
                                    ? `⏳ ${lang === 'he' ? 'ממתין לאישור הרכז/ת — צפייה בטופס' : "Awaiting the coordinator's approval — view form"}`
                                    : m.autoCalculatedFinalGrade != null
                                      ? `🎓 ${lang === 'he' ? `ציון מחושב: ${m.autoCalculatedFinalGrade} — לחץ לאישור` : `Computed grade: ${m.autoCalculatedFinalGrade} — click to confirm`}`
                                      : !m.supervisorEvaluationSubmitted
                                        ? `📝 ${lang === 'he' ? 'מלא/י טופס הערכה' : 'Fill in the evaluation form'}`
                                        : `✓ ${lang === 'he' ? 'הטופס נחתם — ממתין לבוחנים (צפייה/עדכון)' : 'Form signed — waiting on examiners (view/update)'}`}
                              </button>
                            </div>
                          )}

                          {/* Three-rubric final-grade workflow (defense only). */}
                          {!m.importedAsDone && m.hasFinalGradeComponents && !m.perStudentEvaluation && m.id && (
                            <div className="mt-1 text-xs">
                              {m.gradeApproved ? (
                                <span className="font-semibold text-success">
                                  🎓 {lang === 'he' ? `ציון סופי: ${m.finalGrade}` : `Final grade: ${m.finalGrade}`}
                                </span>
                              ) : m.gradeOverrideStatus === 'pending' ? (
                                <span className="text-accent">⏳ {lang === 'he' ? 'שינוי ציון ממתין לאישור הרכז/ת' : "Grade change pending the coordinator's review"}</span>
                              ) : m.autoCalculatedFinalGrade != null ? (
                                <button
                                  type="button"
                                  onClick={() => setFinalGradeDecisionFor({ milestoneId: m.id!, autoGrade: m.autoCalculatedFinalGrade! })}
                                  className="font-medium text-[#00236f] hover:underline"
                                >
                                  🎓 {lang === 'he' ? `ציון סופי מחושב: ${m.autoCalculatedFinalGrade} — לחץ להחלטה` : `Computed final grade: ${m.autoCalculatedFinalGrade} — click to decide`}
                                </button>
                              ) : !m.supervisorEvaluationSubmitted ? (
                                <button
                                  type="button"
                                  onClick={() => setSupervisorEvalFor({ milestoneId: m.id!, components: spec?.finalGradeComponents?.supervisorEvaluation.components ?? [] })}
                                  className="font-medium text-[#00236f] hover:underline"
                                >
                                  📝 {lang === 'he' ? 'הגש הערכת מנחה' : 'Submit supervisor evaluation'}
                                </button>
                              ) : (
                                <span className="text-[#444651]">{lang === 'he' ? 'ממתין להערכות בוחנים' : "Waiting on examiners' evaluations"}</span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    });
                    })()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      <ProjectRemindersPanel projectId={project.id} milestones={reminderMilestones} />

      {staffRecordFor && (
        <StaffRecordModal
          milestoneId={staffRecordFor.milestoneId}
          fields={staffRecordFor.fields ?? []}
          context={{
            studentNames: (project.enrolledStudents ?? []).map((s) => s.name),
            studentIdNumbers: (project.enrolledStudents ?? []).map((s) => s.studentIdNumber),
            projectNameHe: project.titleHe,
            projectNameEn: project.titleEn,
            // TODO: no examinerIds are surfaced on the supervisor project
            // detail endpoint yet — wire this once it's decided which
            // milestone's examiner panel a given staff-record form should
            // read names from (see getSupervisorProjectDetail).
            examinerNames: [],
            supervisorName: userData?.displayName,
            supervisorFacultyId: userData?.facultyId,
            supervisorMajor: userData?.major ?? null,
          }}
          onClose={() => setStaffRecordFor(null)}
          onSubmitted={refreshDetailSilently}
        />
      )}
      {supervisorEvalFor && (
        <SupervisorEvaluationModal
          milestoneId={supervisorEvalFor.milestoneId}
          components={supervisorEvalFor.components}
          onClose={() => setSupervisorEvalFor(null)}
          onSubmitted={refreshDetailSilently}
        />
      )}
      {opinionFormFor && (
        <ExaminerOpinionFormModal milestoneId={opinionFormFor} onClose={() => setOpinionFormFor(null)} onChanged={refreshDetailSilently} />
      )}
      {evaluationFormFor && (
        <EvaluationFormModal
          milestoneId={evaluationFormFor}
          onClose={() => setEvaluationFormFor(null)}
          onChanged={refreshDetailSilently}
        />
      )}
      {finalGradeDecisionFor && (
        <FinalGradeDecisionModal
          milestoneId={finalGradeDecisionFor.milestoneId}
          autoCalculatedFinalGrade={finalGradeDecisionFor.autoGrade}
          onClose={() => setFinalGradeDecisionFor(null)}
          onDecided={refreshDetailSilently}
        />
      )}
      {previewFor && (
        <MilestoneFilePanel
          title={previewFor.title}
          subtitle={previewFor.subtitle}
          submissionNote={previewFor.submissionNote}
          fileUrls={previewFor.fileUrls}
          onClose={() => setPreviewFor(null)}
        />
      )}
      {updateGradeFor && (
        <UpdateGradeModal
          milestoneId={updateGradeFor.milestoneId}
          projectId={project.id}
          milestoneType={updateGradeFor.type}
          milestoneNameHe={updateGradeFor.nameHe}
          milestoneNameEn={updateGradeFor.nameEn}
          currentScore={updateGradeFor.score}
          onClose={() => setUpdateGradeFor(null)}
          onUpdated={refreshDetailSilently}
        />
      )}
      {showCertificate && (
        <FinalGradeCertificateModal
          project={project}
          students={students}
          onClose={() => setShowCertificate(false)}
        />
      )}
    </div>
  );
}
