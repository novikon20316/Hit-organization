'use client';

// components/MilestoneTimeline.tsx
// Shared timeline component — ported from mobile/app/(tabs)/Milestonetimeline.tsx,
// which is itself a shared (non-route) component used by student/supervisor/
// coordinator/examiner/admin screens, gated by role-specific action props
// rather than by role checks baked into the component itself.
//
// Milestone names go through milestoneDisplayName (lib/milestoneLabel.ts),
// which prefers the milestone's own nameHe/nameEn (set from the workflow
// template at enrollment — see server/src/services/projectEnrollment.ts)
// and only falls back to MILESTONE_LABEL's hardcoded map for legacy
// milestones that predate that field. Same reasoning applies to the
// approval-chain detail: mobile's MilestoneData carries approvalChainHe/En
// arrays, but nothing on the server ever actually writes those fields (see
// server/src/controllers/milestoneController.ts and
// server/src/services/studentProgress.ts — neither sets them), so reading
// them here would just be `undefined.map()` waiting to crash. Instead the
// chain steps below come from the milestone's own `routing` (snapshotted
// from its workflow template), falling back to a generic status-derived
// chain only for legacy milestones that have no routing.

import { useState, type ReactNode } from 'react';
import { defenseModeIcon, defenseModeLabel, resolveDefenseMode, showsDefenseLink, showsDefensePlace } from '@/lib/defenseDisplay';
import { formatSeminarDay, type SeminarSlot } from '@/lib/seminar';
import type { DefenseMode, DefenseZoomMeeting } from '@/lib/defenseDisplay';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError, SoftError } from '@/lib/apiClient';
import { RevisionDecisionPanel } from '@/components/RevisionDecisionPanel';
import { ThesisExamOverviewPanel } from '@/components/thesisExam/ThesisExamOverviewPanel';
import { MilestoneFilePanel } from '@/components/MilestoneFilePanel';
import { downloadFile, fileNameFromUrl } from '@/lib/fileClickPreview';
import { milestoneDisplayName } from '@/lib/milestoneLabel';
import { roleLabel } from '@/lib/i18n';
import type { AppRole } from '@/lib/roles';
import {
  MILESTONE_LABEL,
  STATUS_LABEL,
  STATUS_CONFIG,
  toDate,
  daysUntil,
  type MilestoneType,
  type MilestoneStatus,
} from '@/app/student/home/types';
import { underADayLeftLabel } from '@/lib/timeLeft';
import { IsraeliDateInput } from '@/components/IsraeliDateTimeInputs';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface MilestoneData {
  id: string;
  type: MilestoneType;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has. See this file's own header comment
   *  and lib/milestoneLabel.ts's milestoneDisplayName. */
  nameHe?: string | null;
  nameEn?: string | null;
  /** Snapshotted from the workflow template's own milestone list at
   *  enrollment (see server/src/services/projectEnrollment.ts). Absent on a
   *  milestone created before this field existed. */
  order?: number;
  status: MilestoneStatus;
  dueDate: string | null;
  submittedAt: string | null;
  fileUrls?: string[];
  submissionNote?: string;
  finalGrade: number | null;
  supervisorScore?: number | null;
  defenseDate: string | null;
  /** Only on a seminar milestone — see lib/seminar.ts. */
  seminarScheduling?: boolean;
  seminarSchedule?: SeminarSlot | null;
  defenseRoom: string | null;
  defenseBuilding?: string | null;
  defenseTime?: string | null;
  onlineDefenseLink?: string | null;
  defenseMode?: DefenseMode | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  examinerNames?: string[];
  examinerIds?: string[];
  /** The milestone's approval chain, snapshotted from its workflow template
   *  at enrollment, and the index of the stage currently awaiting action.
   *  Absent on legacy milestones — those fall back to the generic
   *  status-derived chain in buildApprovalChain. */
  routing?: RoutingStage[];
  currentStageIndex?: number;
  /** CS M.Sc. "בחינה" milestone — runs server/src/services/thesisExam.ts's
   *  own flow instead of its routing; see buildThesisExamChain. */
  thesisExamFlow?: boolean;
  /** Mirrored onto the milestone once both heads approved the exam time. */
  examSchedule?: { date: string; from: string; to: string } | null;
  /** Electrical M.Sc. project combined defense — examiners + supervisor pick
   *  3 dates each, the administrative coordinator decides; see
   *  coordinatorPicksTail. */
  coordinatorPicksDefenseDate?: boolean;
  gradeApproved?: boolean;
  gradeOverride?: { status?: string | null } | null;
}

export interface RoutingStage {
  id: string;
  role: string;
  action: 'grade' | 'approve' | 'notify';
}

/** Loosely typed on purpose — callers pass whatever role string their own
 *  AppRole/UserDoc carries; unmatched roles simply see no action buttons. */
export type ViewerRole = string;

interface MilestoneTimelineProps {
  milestones: MilestoneData[];
  viewerRole: ViewerRole;
  projectId: string;
  onStudentSubmit?: (milestone: MilestoneData) => void;
  onSupervisorGrade?: (milestone: MilestoneData) => void;
  onCoordinatorApprove?: (milestone: MilestoneData) => void;
  onExaminerGrade?: (milestone: MilestoneData) => void;
  onScheduleDefense?: (milestone: MilestoneData) => void;
  /** Fired after the due date has already been saved server-side (this
   *  component owns the PUT /api/milestones/:id call itself) — use this to
   *  refetch/refresh the parent's own milestone list. */
  onAdjustDate?: (milestone: MilestoneData, newDate: Date) => void;
  /** Opt-in: file chips become click-to-preview (inline panel)/double-click-
   *  to-download instead of a plain new-tab link — the same interaction
   *  already shipped on the supervisor dashboard (see
   *  app/supervisor/dashboard/ProjectWorkflowSection.tsx). Off by default so
   *  every existing caller of this shared component (student/supervisor/
   *  examiner/admin screens) keeps its current behavior unchanged. */
  enableFilePreview?: boolean;
  /** Extra controls a page puts inside a milestone's own card (above the
   *  approval process toggle) — e.g. the student page's due-date and
   *  seminar date/outcome actions. */
  renderExtra?: (milestone: MilestoneData) => ReactNode;
}

const COORDINATOR_ADJUST_ROLES = ['coordinator', 'faculty_admin', 'administrative_secretary', 'system_admin'];
const COORDINATOR_APPROVE_ROLES = ['coordinator', 'faculty_admin', 'administrative_secretary', 'system_admin'];
const EXAMINER_ROLES = ['examiner', 'internal_examiner'];

// Exported so admin/panel/ProjectsTab.tsx's per-card progress bar counts
// exactly what this component's "Project Progress" bar counts.
export function isCompletedStatus(status: MilestoneStatus): boolean {
  return status === 'coordinator_approved' || status === 'completed';
}

/** Due date can be changed only while the milestone waits on the student
 *  (not yet submitted, or sent back). Mirrors the server's guard in
 *  milestoneController.updateMilestoneByCoordinator. */
export function isDueDateAdjustable(status: MilestoneStatus | string): boolean {
  return status === 'pending' || status === 'rejected';
}

// ─── Approval-chain detail (expanded card content) ─────────────────────────

// Labels for a workflow-template routing stage's role — ChainRole
// (server/src/services/workflowTemplates.ts) has a few values that aren't
// AppRoles ('examiner', 'committee'), so this can't just be roleLabel().
const CHAIN_ROLE_LABEL: Record<string, { he: string; en: string }> = {
  examiner:  { he: 'בוחנים', en: 'Examiners' },
  committee: { he: 'ועדה', en: 'Committee' },
};

function chainStageLabel(stage: RoutingStage, lang: 'he' | 'en'): string {
  const role = CHAIN_ROLE_LABEL[stage.role]?.[lang] ?? roleLabel(stage.role as AppRole, lang);
  if (lang === 'he') {
    if (stage.action === 'grade') return `ציון ${role}`;
    if (stage.action === 'notify') return `עדכון ל${role}`;
    return `אישור ${role}`;
  }
  if (stage.action === 'grade') return `${role} grading`;
  if (stage.action === 'notify') return `${role} notified`;
  return `${role} approval`;
}

type ChainStep = { label: string; done: boolean; current?: boolean };

/** The milestone's REAL chain, from the `routing` snapshotted off its
 *  workflow template at enrollment — currentStageIndex is the stage
 *  currently awaiting action (see server/src/controllers/projectController.ts
 *  and coordinatorController.ts's approveChainMilestone), so every stage
 *  before it is done. A 'graded' status parked ON a grade stage means that
 *  final grade stage itself already finished. A 'rejected' milestone is
 *  back with the student — currentStageIndex still reads 0 until they
 *  resubmit, so the first reviewer mustn't show as "waiting now". */
function buildRoutingChain(m: MilestoneData, routing: RoutingStage[], lang: 'he' | 'en'): ChainStep[] {
  const returned = m.status === 'rejected';
  const submitted = m.status !== 'pending' && !returned;
  const allDone = isCompletedStatus(m.status);
  const idx = m.currentStageIndex ?? 0;
  const currentFinished = m.status === 'graded' && routing[idx]?.action === 'grade';

  const steps: ChainStep[] = [{
    label: returned ? (lang === 'he' ? 'הגשה מתוקנת (הוחזר לסטודנט/ית)' : 'Corrected resubmission (returned to student)') : (lang === 'he' ? 'הגשה' : 'Submission'),
    done: submitted,
    current: returned,
  }];
  routing.forEach((stage, i) => {
    const done = allDone || (submitted && (i < idx || (i === idx && currentFinished)));
    steps.push({ label: chainStageLabel(stage, lang), done, current: submitted && !done && i === idx });
  });
  return steps;
}

// The CS M.Sc. "בחינה" milestone (thesisExamFlow) never goes through its
// template routing — server/src/services/thesisExam.ts runs its own status
// machine instead, so the generic routing chain would show steps (submission,
// supervisor approval…) that never happen. Order matches that file's header.
const EXAM_STATUS_ORDER = [
  'exam_nomination', 'exam_nomination_review', 'exam_availability', 'exam_date_coordinator',
  'exam_date_review', 'exam_date_final_review', 'exam_scheduled', 'exam_signatures', 'exam_grades_pending',
  'exam_grade_review', 'exam_coordinator_approval',
] as const;
// Statuses drawn at another step's place (retired / parked ones).
const EXAM_STATUS_AS: Record<string, (typeof EXAM_STATUS_ORDER)[number]> = {
  exam_committee_review: 'exam_grades_pending',
  exam_grade_denied: 'exam_grade_review',
  exam_returned_to_supervisor: 'exam_grade_review',
  exam_supervisor_fix: 'exam_grade_review',
  exam_fix_committee_review: 'exam_grade_review',
};

function isThesisExamMilestone(m: MilestoneData): boolean {
  return !!m.thesisExamFlow || (EXAM_STATUS_ORDER as readonly string[]).includes(m.status) || m.status in EXAM_STATUS_AS;
}

function buildThesisExamChain(m: MilestoneData, lang: 'he' | 'en'): ChainStep[] {
  const he = lang === 'he';
  const allDone = isCompletedStatus(m.status);
  const status = EXAM_STATUS_AS[m.status] ?? m.status;
  const pos = (EXAM_STATUS_ORDER as readonly string[]).indexOf(status);
  const step = (s: (typeof EXAM_STATUS_ORDER)[number], label: string): ChainStep => {
    const at = EXAM_STATUS_ORDER.indexOf(s);
    return { label, done: allDone || (pos >= 0 && pos > at), current: status === s };
  };
  const sched = m.examSchedule;
  const examLabel = he ? 'הבחינה ומילוי טופס מבחן תיזה ע״י יו״ר הבחינה (המנחה)' : "Exam held + the exam's chairman (the supervisor) fills the thesis exam form";
  const steps: ChainStep[] = [
    step('exam_nomination', he ? 'מינוי 2 בוחנים ע״י המנחה' : 'Supervisor nominates 2 examiners'),
    step('exam_nomination_review', he ? 'אישור המינוי ע״י ראש בית הספר ללימודים מתקדמים' : 'Grad school head approves the nomination'),
    step('exam_availability', he ? 'בחירת 5 מועדים ע״י כל המשתתפים' : 'Every participant picks 5 dates'),
  ];
  // Always: after a match she sets the exam hours inside the common window;
  // with no common time she sets the date and hours herself.
  steps.push(step('exam_date_coordinator', he ? 'קביעת שעות הבחינה ע״י הרכזת האדמיניסטרטיבית' : 'Admin coordinator sets the exam hours'));
  steps.push(
    step('exam_date_review', he ? 'אישור המועד ע״י ראש התוכנית' : 'Program head approves the date'),
    step('exam_date_final_review', he ? 'אישור המועד ע״י ראש בית הספר ללימודים מתקדמים' : 'Grad school head approves the date'),
    step('exam_scheduled', sched ? `${examLabel} · ${formatDate(sched.date, lang, { day: 'numeric', month: 'short', year: 'numeric' })} ${sched.from}–${sched.to}` : examLabel),
    // The only thing this step waits for is the supervisor's research grade
    // (or another weighted milestone's grade); the final grade itself is
    // computed automatically the moment the grades are in.
    step('exam_signatures', he ? 'חתימת הבוחנים על טופס הבחינה' : "The examiners sign the exam form"),
    step('exam_grades_pending', status === 'exam_grades_pending'
      ? (he ? 'השלמת הציון — הציון הסופי יחושב אוטומטית' : 'Completing the grade — the final grade is computed automatically')
      : (he ? 'הציון הסופי חושב אוטומטית לפי משקלות אבני הדרך' : 'Final grade computed automatically by the milestone weights')),
    step('exam_grade_review', m.status === 'exam_grade_denied'
      ? (he ? 'ראש בית הספר ללימודים מתקדמים דחה את הציון' : 'The grad school head denied the grade')
      : m.status === 'exam_returned_to_supervisor'
        ? (he ? 'הוחזר למנחה להמשך עבודה' : 'Returned to the supervisor for more work')
        : m.status === 'exam_supervisor_fix'
          ? (he ? 'הציון נדחה — המנחה מתקן את ציון המחקר (התיקון יעבור לוועדה ואז שוב לראש בית הספר)' : 'Grade denied — the supervisor fixes the research grade (then the committee, then the grad school head again)')
          : m.status === 'exam_fix_committee_review'
            ? (he ? 'הוועדה בודקת את תיקון הציון (ואז שוב לראש בית הספר)' : 'The committee reviews the grade fix (then the grad school head again)')
        : (he ? 'אישור הציון ע״י ראש בית הספר ללימודים מתקדמים' : 'Grad school head approves the grade')),
    step('exam_coordinator_approval', he ? 'אישור סופי ע״י הרכזת האדמיניסטרטיבית והעברה למכלול' : 'Admin coordinator final approval + Michlol'),
  );
  return steps;
}

/** Electrical M.Sc. project "סמינר, מצגת הפרויקט וההגנה": examiners assigned →
 *  examiners + supervisor pick 3 dates, the administrative coordinator sets
 *  date and time → grades → the administrative coordinator's final approval. */
function coordinatorPicksTail(m: MilestoneData, lang: 'he' | 'en'): ChainStep[] {
  const he = lang === 'he';
  const examinersAssigned = !!(m.examinerIds && m.examinerIds.length > 0);
  const dateSet = !!m.defenseDate;
  const approved = !!m.gradeApproved || isCompletedStatus(m.status);
  const gradesIn = approved || !!m.gradeOverride
    || (['examiner_graded', 'both_examiners_graded'] as MilestoneStatus[]).includes(m.status);
  const dateLabel = m.status === 'defense_date_coordinator'
    ? (he ? 'קביעת מועד ההגנה — הרכזת האדמיניסטרטיבית קובעת תאריך ושעה' : 'Defense date — the administrative coordinator sets the date and time')
    : (he ? 'קביעת מועד ההגנה — הבוחנים והמנחה בוחרים 3 מועדים' : 'Defense date — examiners and supervisor pick 3 dates');
  return [
    { label: he ? 'שיבוץ בוחנים' : 'Examiners assigned', done: examinersAssigned, current: !examinersAssigned && m.status !== 'pending' },
    { label: dateLabel, done: dateSet, current: examinersAssigned && !dateSet },
    { label: he ? 'הגשת הציונים' : 'Grades submitted', done: gradesIn, current: dateSet && !gradesIn },
    { label: he ? 'אישור רכזת אדמיניסטרטיבית' : 'Administrative coordinator approval', done: approved, current: gradesIn && !approved },
  ];
}

function buildApprovalChain(m: MilestoneData, lang: 'he' | 'en'): ChainStep[] {
  if (isThesisExamMilestone(m)) return buildThesisExamChain(m, lang);
  if (m.type === 'defense' && m.coordinatorPicksDefenseDate) {
    const pre = (m.routing ?? []).filter((s) => s && typeof s.role === 'string');
    return [...(pre.length > 0 ? buildRoutingChain(m, pre, lang) : []), ...coordinatorPicksTail(m, lang)];
  }
  const isDefense = m.type === 'defense';
  const routing = (m.routing ?? []).filter((s) => s && typeof s.role === 'string');
  if (routing.length > 0) {
    const steps = buildRoutingChain(m, routing, lang);
    if (m.seminarScheduling) {
      // The chain only covers the supervisor — the booked date and the
      // talk itself are what actually finish a seminar.
      const finished = isCompletedStatus(m.status);
      const dateSet = finished || m.status === 'seminar_scheduled';
      return [
        ...steps,
        { label: lang === 'he' ? 'קביעת מועד סמינר' : 'Seminar date set', done: dateSet, current: m.status === 'seminar_awaiting_date' },
        { label: lang === 'he' ? 'ביצוע הסמינר' : 'Seminar performed', done: finished, current: m.status === 'seminar_scheduled' },
      ];
    }
    if (!isDefense) return steps;
    // A defense's routing is only its pre-check chain — the examiner
    // scheduling/grading engine takes over after it, same tail as below.
    const graded = (['examiner_graded', 'both_examiners_graded', 'completed'] as MilestoneStatus[]).includes(m.status);
    return [
      ...steps,
      { label: lang === 'he' ? 'שיבוץ בוחנים' : 'Examiners assigned', done: !!(m.examinerIds && m.examinerIds.length > 0) },
      { label: lang === 'he' ? 'קביעת מועד הגנה' : 'Defense date set', done: !!m.defenseDate },
      { label: lang === 'he' ? 'הגשת הציונים' : 'Grades submitted', done: graded },
    ];
  }

  const submittedOrLater = m.status !== 'pending';
  const supervisorGraded = (['supervisor_graded', 'graded', 'coordinator_approved', 'examiners_assigned', 'examiner_graded', 'both_examiners_graded', 'awaiting_defense_date', 'date_conflict', 'defense_date_set', 'scheduled', 'completed'] as MilestoneStatus[]).includes(m.status);
  const coordinatorApproved = isCompletedStatus(m.status) || (['examiners_assigned', 'examiner_graded', 'both_examiners_graded', 'awaiting_defense_date', 'date_conflict', 'defense_date_set', 'scheduled'] as MilestoneStatus[]).includes(m.status);

  if (!isDefense) {
    return [
      { label: lang === 'he' ? 'הגשה' : 'Submission', done: submittedOrLater },
      { label: lang === 'he' ? 'בדיקת מנחה' : 'Supervisor review', done: supervisorGraded },
      { label: lang === 'he' ? 'אישור רכז' : 'Coordinator approval', done: coordinatorApproved },
    ];
  }

  const examinersAssigned = !!(m.examinerIds && m.examinerIds.length > 0);
  const defenseDateSet = !!m.defenseDate;
  const graded = (['examiner_graded', 'both_examiners_graded', 'completed'] as MilestoneStatus[]).includes(m.status);

  // An explicit empty routing means the template opted this defense out of
  // any pre-check (e.g. Electrical M.Sc.) — the admin coordinator starts it
  // straight from the Defenses tab, so there's no "approved for defense" step.
  // A missing routing is a legacy (pre-chain) milestone, which still had one.
  const noPrecheck = Array.isArray(m.routing) && m.routing.length === 0;
  return [
    ...(noPrecheck ? [] : [{ label: lang === 'he' ? 'אושר להגנה' : 'Approved for defense', done: coordinatorApproved }]),
    { label: lang === 'he' ? 'שיבוץ בוחנים' : 'Examiners assigned', done: examinersAssigned },
    { label: lang === 'he' ? 'קביעת מועד הגנה' : 'Defense date set', done: defenseDateSet },
    { label: lang === 'he' ? 'הגשת הציונים' : 'Grades submitted', done: graded },
  ];
}

function formatDate(val: string | null, lang: 'he' | 'en', opts: Intl.DateTimeFormatOptions): string {
  const d = toDate(val);
  return d ? d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', opts) : '—';
}

// ─── Single milestone card ──────────────────────────────────────────────────

function MilestoneCard({
  milestone,
  index,
  isCurrent,
  viewerRole,
  onStudentSubmit,
  onSupervisorGrade,
  onCoordinatorApprove,
  onExaminerGrade,
  onScheduleDefense,
  onAdjustDate,
  enableFilePreview,
  renderExtra,
}: {
  milestone: MilestoneData;
  index: number;
  isCurrent: boolean;
} & Omit<MilestoneTimelineProps, 'milestones' | 'projectId'>) {
  const { lang, t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const [showAdjust, setShowAdjust] = useState(false);
  const [newDateText, setNewDateText] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [savingDate, setSavingDate] = useState(false);
  const [filePreview, setFilePreview] = useState(false);
  const [adjustError, setAdjustError] = useState('');
  const [pendingApprovalNotice, setPendingApprovalNotice] = useState(false);

  const isCompleted = isCompletedStatus(milestone.status);
  const cfg = STATUS_CONFIG[milestone.status] ?? STATUS_CONFIG.pending;
  const days = daysUntil(milestone.dueDate);
  const isDefense = milestone.type === 'defense';
  const label = milestoneDisplayName(milestone, lang, MILESTONE_LABEL);
  const statusLabel = STATUS_LABEL[milestone.status]?.[lang] ?? milestone.status;

  // The due date only means something while the student still owes a
  // submission — once they submitted (or a staff-run flow like the thesis
  // exam took over), there's nothing left to move.
  const canAdjustDate = COORDINATOR_ADJUST_ROLES.includes(viewerRole) && isDueDateAdjustable(milestone.status);
  // A chain milestone parked on a 'committee' stage is decided only through
  // the committee vote flow — the server's generic approve endpoint refuses
  // it for every role, system_admin included (see milestoneRouting.ts's
  // authorizeStageActor), so offering "Approve Grade" there only produced a
  // misleading "outside your assigned scope" error.
  const awaitingCommittee = !isThesisExamMilestone(milestone) && !!milestone.routing?.length && milestone.routing[milestone.currentStageIndex ?? 0]?.role === 'committee';
  const canApprove = COORDINATOR_APPROVE_ROLES.includes(viewerRole) && !awaitingCommittee && (milestone.status === 'supervisor_graded' || milestone.status === 'graded');
  const showCommitteeNotice = COORDINATOR_APPROVE_ROLES.includes(viewerRole) && awaitingCommittee && !isCompleted && milestone.status !== 'pending' && milestone.status !== 'rejected';
  const canScheduleDefense = COORDINATOR_APPROVE_ROLES.includes(viewerRole) && isDefense && milestone.status === 'coordinator_approved' && !milestone.defenseDate;
  const canExaminerGrade = EXAMINER_ROLES.includes(viewerRole) && isDefense && milestone.status === 'coordinator_approved';
  const canStudentSubmit = viewerRole === 'student' && milestone.status === 'pending' && !isDefense;
  const canSupervisorGrade = viewerRole === 'supervisor' && milestone.status === 'submitted';

  const handleSaveDate = async () => {
    if (!newDateText.trim()) return;
    const parsed = new Date(newDateText);
    if (isNaN(parsed.getTime())) {
      setAdjustError(lang === 'he' ? 'תאריך לא תקין' : 'Invalid date');
      return;
    }
    if (!reasonText.trim()) {
      setAdjustError(lang === 'he' ? 'יש לציין סיבה' : 'A reason is required');
      return;
    }
    setSavingDate(true);
    setAdjustError('');
    try {
      const result = await apiClient.updateMilestoneDueDate(milestone.id, {
        dueDate: parsed.toISOString(),
        reason: reasonText.trim(),
      });
      if (result.pendingApproval) {
        // coordinator/administrative coordinator — this now needs program_head/
        // faculty_admin sign-off before it actually takes effect (P1 #12).
        setShowAdjust(false);
        setNewDateText('');
        setReasonText('');
        setAdjustError('');
        setPendingApprovalNotice(true);
        return;
      }
      onAdjustDate?.(milestone, parsed);
      setShowAdjust(false);
      setNewDateText('');
      setReasonText('');
    } catch (err) {
      const message = err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'עדכון התאריך נכשל' : 'Failed to update the date';
      setAdjustError(message);
    } finally {
      setSavingDate(false);
    }
  };

  const isFuture = !isCompleted && !isCurrent;
  const dueLabel = formatDate(milestone.dueDate, lang, { day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <>
    <div
      className={`role-rail relative overflow-hidden rounded-[var(--radius)] border bg-surface p-4 transition-opacity ${
        isCurrent ? 'border-2' : 'border border-line'
      } ${isFuture ? 'opacity-75 hover:opacity-100' : ''}`}
      style={
        {
          '--rail-color': cfg.color,
          borderColor: isCurrent ? 'var(--primary)' : undefined,
          backgroundColor: isCurrent ? 'color-mix(in srgb, var(--primary) 5%, var(--surface))' : undefined,
        } as React.CSSProperties
      }
    >
      {/* Header: step marker + title/caption on the start side, status badge pinned to the end */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
              isFuture ? 'border-2 bg-surface' : 'text-white'
            }`}
            style={
              isFuture
                ? { borderColor: cfg.color, color: cfg.color }
                : { backgroundColor: isCompleted ? 'var(--success)' : cfg.color }
            }
          >
            {isCompleted ? '✓' : index + 1}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink">{label}</p>
            {!isCompleted && days !== null && (
              <p className={`mt-0.5 text-xs font-medium ${days < 0 ? 'text-danger' : days <= 7 ? 'text-accent' : 'text-muted'}`}>
                {days < 0 ? `${Math.abs(days)} ${lang === 'he' ? 'ימי איחור' : 'days overdue'}` : (isDefense ? null : underADayLeftLabel(milestone.dueDate, lang)) ?? `${days} ${lang === 'he' ? 'ימים' : 'days left'}`}
              </p>
            )}
          </div>
        </div>

        <span
          className="shrink-0 whitespace-nowrap rounded px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide"
          style={{ backgroundColor: cfg.bg, color: cfg.color }}
        >
          {cfg.icon} {statusLabel}
        </span>
      </div>

      {/* Due / submitted / grade / defense — a compact stat grid, icon-labeled */}
      <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line/60 pt-3 sm:grid-cols-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t('dueDate')}</p>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-ink">
            📅 {dueLabel}
            {canAdjustDate && (
              <button
                type="button"
                onClick={() => {
                  setShowAdjust((v) => !v);
                  setAdjustError('');
                }}
                className="text-xs font-medium text-primary hover:underline"
              >
                ✏️ {lang === 'he' ? 'שנה' : 'Adjust'}
              </button>
            )}
          </p>
        </div>
        {milestone.submittedAt && (
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'הוגש' : 'Submitted'}</p>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-ink">
              📤 {formatDate(milestone.submittedAt, lang, { day: 'numeric', month: 'short', year: 'numeric' })}
            </p>
          </div>
        )}
        {milestone.finalGrade !== null && (
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'ציון סופי' : 'Final grade'}</p>
            <p className="mt-0.5 flex items-center gap-1 text-xs font-bold text-ink">🏆 {milestone.finalGrade}</p>
          </div>
        )}
        {milestone.seminarSchedule && (
          <div className="col-span-2 sm:col-span-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'מועד סמינר' : 'Seminar'}</p>
            <p className="mt-0.5 text-xs text-ink">
              🎤 {formatSeminarDay(milestone.seminarSchedule.date, lang)} · 🕐 {milestone.seminarSchedule.time}
              {milestone.seminarSchedule.location ? ` · 🏫 ${milestone.seminarSchedule.location}` : ''}
            </p>
          </div>
        )}
        {isDefense && milestone.defenseDate && (
          <div className="col-span-2 sm:col-span-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'מועד הגנה' : 'Defense'}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink">
              🎓 {formatDate(milestone.defenseDate, lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
              {milestone.defenseTime ? <>· 🕐 {milestone.defenseTime}</> : ''}
              {milestone.defenseTime ? <>· {defenseModeIcon(resolveDefenseMode(milestone))} {defenseModeLabel(resolveDefenseMode(milestone), lang)}</> : ''}
              {showsDefensePlace(milestone) && milestone.defenseBuilding ? <>· 🏢 {lang === 'he' ? 'בניין' : 'Building'} {milestone.defenseBuilding}</> : ''}
              {showsDefensePlace(milestone) && milestone.defenseRoom ? <>· 🏛️ {milestone.defenseRoom}</> : ''}
              {showsDefenseLink(milestone) ? (
                <>
                  {' · 💻 '}
                  <a href={milestone.onlineDefenseLink!} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                    {lang === 'he' ? 'הצטרפות לזום' : 'Join Zoom'}
                  </a>
                  {milestone.zoomMeeting?.meetingId ? ` (${lang === 'he' ? 'מזהה' : 'ID'} ${milestone.zoomMeeting.meetingId}${milestone.zoomMeeting.passcode ? `, ${lang === 'he' ? 'סיסמה' : 'passcode'} ${milestone.zoomMeeting.passcode}` : ''})` : ''}
                </>
              ) : ''}
            </p>
          </div>
        )}
      </div>

      {/* Submitted files — chip list. enableFilePreview callers (see prop
          comment above) get click=preview/double-click=download; everyone
          else keeps the original plain new-tab link. */}
      {milestone.fileUrls && milestone.fileUrls.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
            {lang === 'he' ? 'קבצים שהוגשו' : 'Submitted Files'}
          </p>
          <div className="flex flex-wrap gap-2">
            {milestone.fileUrls.map((url, i) =>
              enableFilePreview ? (
                <span
                  key={i}
                  className="flex items-center overflow-hidden rounded-lg border border-line bg-paper text-xs text-ink"
                >
                  {/* A single click always previews — no double-click ambiguity;
                      download only ever happens from the separate ⬇ button. */}
                  <button
                    type="button"
                    title={lang === 'he' ? 'תצוגה מקדימה' : 'Preview'}
                    onClick={() => setFilePreview(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 transition-colors hover:text-primary"
                  >
                    📄 <span className="max-w-[14rem] truncate">{fileNameFromUrl(url, i, lang)}</span>
                  </button>
                  <button
                    type="button"
                    title={lang === 'he' ? 'הורדה' : 'Download'}
                    onClick={() => downloadFile(url, fileNameFromUrl(url, i, lang))}
                    className="border-s border-line px-2.5 py-1.5 text-muted transition-colors hover:text-primary"
                  >
                    ⬇
                  </button>
                </span>
              ) : (
                <a
                  key={i}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs text-ink transition-colors hover:border-primary hover:text-primary"
                >
                  📄 <span className="max-w-[14rem] truncate">{fileNameFromUrl(url, i, lang)}</span>
                </a>
              )
            )}
          </div>
        </div>
      )}

      {pendingApprovalNotice && (
        <p className="mt-2 rounded-md border border-accent bg-[#FBF3E3] px-2.5 py-1.5 text-xs text-accent">
          ⏳ {lang === 'he'
            ? 'הבקשה נשלחה לאישור ראש התוכנית/הפקולטה ותיושם רק לאחר אישור.'
            : 'This request was sent for program-head/faculty-admin approval and will only take effect once approved.'}
        </p>
      )}

      {/* Adjust-date inline form */}
      {showAdjust && (
        <div className="mt-3 rounded-lg border border-line bg-paper p-3">
          <label className="block text-xs font-medium text-ink">{lang === 'he' ? 'תאריך יעד חדש' : 'New due date'}</label>
          <IsraeliDateInput
            value={newDateText}
            onChange={(e) => setNewDateText(e.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none"
          />
          <label className="mt-2 block text-xs font-medium text-ink">{t('reason')}</label>
          <input
            type="text"
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            placeholder={lang === 'he' ? 'סיבת השינוי...' : 'Reason for the change...'}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none"
          />
          {adjustError && <p className="mt-1.5 text-xs text-danger">{adjustError}</p>}
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdjust(false)}
              disabled={savingDate}
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={handleSaveDate}
              disabled={savingDate || !newDateText.trim()}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60"
            >
              {savingDate ? '…' : t('save')}
            </button>
          </div>
        </div>
      )}

      {renderExtra?.(milestone)}

      {/* Expand toggle */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls={`approval-chain-${milestone.id}`}
        className="mt-3 flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        {expanded ? '▲' : '▼'} {lang === 'he' ? 'תהליך האישור' : 'Approval Process'}
      </button>

      {expanded && (
        <div id={`approval-chain-${milestone.id}`} className="mt-2 grid gap-1 border-t border-line pt-2.5">
          {buildApprovalChain(milestone, lang).map((step, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${step.done ? 'bg-success' : step.current ? 'bg-accent' : 'bg-line'}`} />
              <span className={`text-xs ${step.done ? 'font-medium text-ink' : step.current ? 'font-medium text-accent' : 'text-muted'}`}>
                {step.label}
                {step.current && (lang === 'he' ? ' · ממתין כעת' : ' · waiting now')}
              </span>
            </div>
          ))}
          {/* The "Examiners assigned" step above only shows a checkmark —
              nothing rendered who was actually assigned, on any screen that
              uses this shared component (Students Report drill-down,
              supervisor dashboard, admin panel). */}
          {isDefense && milestone.examinerNames && milestone.examinerNames.length > 0 && (
            <p className="mt-0.5 ps-4 text-xs text-muted">👥 {milestone.examinerNames.join(', ')}</p>
          )}

          {/* ── Role-appropriate action button ── */}
          {canStudentSubmit && (
            <button
              type="button"
              onClick={() => onStudentSubmit?.(milestone)}
              className="mt-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-ink hover:bg-primary-hover"
            >
              📤 {lang === 'he' ? 'הגש עכשיו' : 'Submit Now'}
            </button>
          )}
          {canSupervisorGrade && (
            <button
              type="button"
              onClick={() => onSupervisorGrade?.(milestone)}
              className="mt-2 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
            >
              ✏️ {lang === 'he' ? 'תן ציון' : 'Grade Submission'}
            </button>
          )}
          {canApprove && (
            <button
              type="button"
              onClick={() => onCoordinatorApprove?.(milestone)}
              className="mt-2 rounded-lg px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
              style={{ backgroundColor: '#6E5A99' }}
            >
              ✅ {lang === 'he' ? 'אשר ציון' : 'Approve Grade'}
            </button>
          )}
          {showCommitteeNotice && (
            <p className="mt-2 rounded-md bg-paper px-3 py-2 text-xs text-muted">
              {lang === 'he'
                ? 'שלב זה ממתין להחלטת הוועדה — חברי הוועדה מצביעים והיו"ר מחליט/ה. לא ניתן לאשר אותו מכאן.'
                : 'This step is waiting on the committee — members vote and the chair decides. It cannot be approved from here.'}
            </p>
          )}
          {canScheduleDefense && (
            <button
              type="button"
              onClick={() => onScheduleDefense?.(milestone)}
              className="mt-2 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
            >
              📅 {lang === 'he' ? 'תאם מועד הגנה' : 'Schedule Defense'}
            </button>
          )}
          {canExaminerGrade && (
            <button
              type="button"
              onClick={() => onExaminerGrade?.(milestone)}
              className="mt-2 rounded-lg px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
              style={{ backgroundColor: '#6E5A99' }}
            >
              ✏️ {lang === 'he' ? 'מלא טופס ציון הגנה' : 'Fill Defense Grade Form'}
            </button>
          )}

          {/* The thesis exam runs its own flow — the generic examiner-opinions
              panel only listed outside examiners' tokens and its decision
              buttons would overwrite the exam's status. */}
          {(viewerRole === 'supervisor' || COORDINATOR_APPROVE_ROLES.includes(viewerRole)) && (
            isThesisExamMilestone(milestone)
              ? <ThesisExamOverviewPanel milestoneId={milestone.id} />
              : <RevisionDecisionPanel milestoneId={milestone.id} canDecide />
          )}
        </div>
      )}
    </div>
    {enableFilePreview && filePreview && (
      <MilestoneFilePanel
        title={label}
        subtitle=""
        submissionNote={milestone.submissionNote ?? ''}
        fileUrls={milestone.fileUrls ?? []}
        onClose={() => setFilePreview(false)}
      />
    )}
    </>
  );
}

// ─── Main exported component ────────────────────────────────────────────────

export function MilestoneTimeline({
  milestones,
  viewerRole,
  onStudentSubmit,
  onSupervisorGrade,
  onCoordinatorApprove,
  onExaminerGrade,
  onScheduleDefense,
  onAdjustDate,
  enableFilePreview,
  renderExtra,
}: MilestoneTimelineProps) {
  const { lang } = useLanguage();

  if (milestones.length === 0) {
    return (
      <div className="rounded-[var(--radius)] border border-line bg-surface p-6 text-center">
        <p className="text-2xl">📋</p>
        <p className="mt-2 text-sm text-muted">
          {lang === 'he' ? 'אבני הדרך ייווצרו אוטומטית עם אישור הסטודנט לפרויקט.' : 'Milestones will be created automatically when the student is approved.'}
        </p>
      </div>
    );
  }

  const completed = milestones.filter((m) => isCompletedStatus(m.status)).length;
  const progress = Math.round((completed / milestones.length) * 100);
  // The first not-yet-completed milestone is "current" (highlighted, full
  // detail); anything after it is future/locked (dimmed, minimal detail) —
  // mirrors the Stitch "Project Milestone Tracker" active-vs-upcoming states.
  const firstIncompleteIndex = milestones.findIndex((m) => !isCompletedStatus(m.status));

  return (
    <div className="grid gap-3">
      <div className="rounded-[var(--radius)] border border-line bg-surface p-4">
        <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted">
          <span className="text-ink">{lang === 'he' ? 'התקדמות הפרויקט' : 'Project Progress'}</span>
          <span className="normal-case">{progress}%</span>
        </div>
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-paper">
          <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${progress}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-muted">
          <span dir="ltr">{completed} / {milestones.length}</span> {lang === 'he' ? 'אבני דרך הושלמו' : 'milestones completed'}
        </p>
      </div>

      {milestones.map((m, i) => (
        <MilestoneCard
          key={m.id}
          isCurrent={i === firstIncompleteIndex}
          milestone={m}
          index={i}
          viewerRole={viewerRole}
          onStudentSubmit={onStudentSubmit}
          onSupervisorGrade={onSupervisorGrade}
          onCoordinatorApprove={onCoordinatorApprove}
          onExaminerGrade={onExaminerGrade}
          onScheduleDefense={onScheduleDefense}
          onAdjustDate={onAdjustDate}
          enableFilePreview={enableFilePreview}
          renderExtra={renderExtra}
        />
      ))}
    </div>
  );
}
