// components/MilestoneRoadmap.tsx
//
// Shared "Mobile Milestone Tracker with Files" visual — ported from the
// Stitch design of the same name. A project-progress bar plus one card per
// milestone: numbered/checked step marker, status badge, a due/submitted/
// grade stat row, and a "Submitted Files" chip list that opens each file in
// the device browser. Read-only by design — every current consumer
// (system_admin's project milestones screen, administrative_coordinator's
// student drill-down) only ever displays milestones, never grades/approves
// them here; that stays on each role's own dedicated action screens. Mirrors
// web's components/MilestoneTimeline.tsx card layout so both platforms read
// as one design.

import { formatSeminarDay } from '@/utils/seminar';
import React, { useState } from 'react';
import { defenseModeIcon, defenseModeLabel, resolveDefenseMode, showsDefenseLink, showsDefensePlace } from '@/utils/defenseDisplay';
import type { DefenseMode, DefenseZoomMeeting } from '@/utils/defenseDisplay';
import { View, Text, Pressable, Linking, StyleSheet } from 'react-native';
import { ROLE_LABELS, type AppRole } from '@/components/i18n';
import { milestonePalette as p, milestoneRadius as radius, milestoneSpacing as spacing } from '@/constants/milestoneTheme';
import { milestoneDisplayName } from '@/utils/milestoneLabel';

export interface RoadmapMilestone {
  id: string;
  type: string;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has (see utils/milestoneLabel.ts's
   *  milestoneDisplayName). */
  nameHe?: string | null;
  nameEn?: string | null;
  status: string;
  dueDate: string | null;
  submittedAt?: string | null;
  fileUrls?: string[];
  finalGrade?: number | null;
  defenseDate?: string | null;
  /** Only on a seminar milestone — see utils/seminar.ts. */
  seminarScheduling?: boolean;
  seminarSchedule?: { date: string; time: string; location?: string } | null;
  defenseRoom?: string | null;
  defenseBuilding?: string | null;
  defenseTime?: string | null;
  onlineDefenseLink?: string | null;
  defenseMode?: DefenseMode | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  examinerIds?: string[];
  /** The milestone's approval chain, snapshotted from its workflow template
   *  at enrollment, and the index of the stage currently awaiting action.
   *  Absent on legacy milestones — the "Approval Process" section is then
   *  simply not shown. */
  routing?: RoutingStage[];
  currentStageIndex?: number;
  /** CS M.Sc. "בחינה" milestone — runs the server's thesisExam.ts flow
   *  instead of its routing; see buildThesisExamChain. */
  thesisExamFlow?: boolean;
  /** Mirrored onto the milestone once both heads approved the exam time. */
  examSchedule?: { date: string; from: string; to: string } | null;
  /** Electrical M.Sc. project combined defense — see coordinatorPicksTail. */
  coordinatorPicksDefenseDate?: boolean;
  gradeApproved?: boolean;
  gradeOverride?: { status?: string | null } | null;
  /** Finished outside the system — its grade is entered by hand. */
  importedAsDone?: boolean;
  importedApprovalOnly?: boolean;
  /** Marking it completed by hand (student page); null = not for this viewer. */
  manualCompletion?: { canComplete: boolean; canUndo: boolean; takesGrade: boolean } | null;
}

export interface RoutingStage {
  id: string;
  role: string;
  action: 'grade' | 'approve' | 'notify';
}

interface Props {
  milestones: RoadmapMilestone[];
  lang: 'he' | 'en';
  isRtl: boolean;
  /** Extra controls a screen puts inside a milestone's own card (above the
   *  approval chain) — e.g. the student page's due-date and seminar
   *  date/outcome actions. */
  renderExtra?: (milestone: RoadmapMilestone) => React.ReactNode;
}

// Duplicated locally rather than imported — this repo's own convention is a
// small per-screen/per-component copy since a milestone type can also be a
// faculty-defined `custom_xxxxx` string none of these maps cover (see web's
// app/student/home/types.ts's own comment on MILESTONE_LABEL).
const MILESTONE_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
  poster: { he: 'פוסטר', en: 'Poster Session' },
};

const STATUS_CONFIG: Record<string, { color: string; bg: string; icon: string; he: string; en: string }> = {
  pending: { color: p.outline, bg: p.surfaceVariant, icon: '⏳', he: 'ממתין', en: 'Pending' },
  submitted: { color: '#b8862e', bg: '#fbf3e3', icon: '📤', he: 'הוגש', en: 'Submitted' },
  rejected: { color: p.error, bg: p.errorContainer, icon: '❌', he: 'הוחזר לתיקון', en: 'Returned' },
  supervisor_graded: { color: '#3e6c8c', bg: '#e9f0f5', icon: '👨‍🏫', he: 'נוקד ע"י מנחה', en: 'Supervisor Graded' },
  graded: { color: '#3e6c8c', bg: '#e9f0f5', icon: '👨‍🏫', he: 'נוקד', en: 'Graded' },
  coordinator_approved: { color: p.primary, bg: '#e3e8f7', icon: '✅', he: 'אושר', en: 'Approved' },
  examiners_assigned: { color: '#736b8c', bg: '#edebf2', icon: '👥', he: 'בוחנים הוקצו', en: 'Examiners Assigned' },
  examiner_graded: { color: p.success, bg: p.successContainer, icon: '🎓', he: 'נוקד ע"י בוחן', en: 'Examiner Graded' },
  both_examiners_graded: { color: p.success, bg: p.successContainer, icon: '🎓', he: 'שני הבוחנים ניקדו', en: 'Both Graded' },
  awaiting_defense_date: { color: '#b8862e', bg: '#fbf3e3', icon: '📅', he: 'ממתין לתאריך', en: 'Awaiting Date' },
  date_conflict: { color: p.error, bg: p.errorContainer, icon: '⚠️', he: 'התנגשות מועדים', en: 'Date Conflict' },
  defense_date_coordinator: { color: '#b8862e', bg: '#fbf3e3', icon: '📅', he: 'ממתין לקביעת מועד ע״י הרכזת', en: 'Awaiting Date From Coordinator' },
  defense_date_set: { color: '#736b8c', bg: '#edebf2', icon: '📌', he: 'מועד הגנה נקבע', en: 'Date Set' },
  scheduled: { color: p.success, bg: p.successContainer, icon: '🎓', he: 'מתוזמן', en: 'Scheduled' },
  seminar_awaiting_date: { color: '#7c3aed', bg: '#f1ecfd', icon: '📅', he: 'ממתין למועד סמינר', en: 'Awaiting Seminar Date' },
  seminar_scheduled: { color: '#7c3aed', bg: '#f1ecfd', icon: '🎤', he: 'מועד סמינר נקבע', en: 'Seminar Date Set' },
  exam_nomination: { color: '#736b8c', bg: '#edebf2', icon: '👥', he: 'ממתין למינוי בוחנים', en: 'Awaiting Nomination' },
  exam_nomination_review: { color: '#736b8c', bg: '#edebf2', icon: '👥', he: 'מינוי בוחנים בבדיקה', en: 'Nomination in Review' },
  exam_availability: { color: '#b8862e', bg: '#fbf3e3', icon: '📅', he: 'בחירת תאריכים לבחינה', en: 'Picking Exam Dates' },
  exam_date_coordinator: { color: '#b8862e', bg: '#fbf3e3', icon: '📅', he: 'הרכזת קובעת מועד', en: 'Coordinator Setting the Time' },
  exam_date_review: { color: '#b8862e', bg: '#fbf3e3', icon: '⏳', he: 'מועד ממתין לאישור', en: 'Date Awaiting Approval' },
  exam_date_final_review: { color: '#b8862e', bg: '#fbf3e3', icon: '⏳', he: 'מועד ממתין לאישור', en: 'Date Awaiting Approval' },
  exam_scheduled: { color: p.success, bg: p.successContainer, icon: '🎓', he: 'מועד הבחינה נקבע', en: 'Exam Scheduled' },
  exam_committee_review: { color: '#736b8c', bg: '#edebf2', icon: '🧮', he: 'ממתין לציון המחקר של המנחה', en: "Waiting for the Supervisor's Research Grade" },
  exam_signatures: { color: '#736b8c', bg: '#edebf2', icon: '✍️', he: 'טופס הבחינה ממתין לחתימת הבוחנים', en: "Exam Form Awaiting the Examiners' Signatures" },
  exam_grades_pending: { color: '#736b8c', bg: '#edebf2', icon: '🧮', he: 'הציון הסופי בהשלמה', en: 'Final Grade Being Completed' },
  exam_grade_review: { color: '#b8862e', bg: '#fbf3e3', icon: '⏳', he: 'הציון ממתין לאישור ראש בית הספר', en: 'Grade Awaiting the Grad School Head' },
  exam_grade_denied: { color: '#b54141', bg: '#fdecec', icon: '⚠️', he: 'הציון נדחה ע"י ראש בית הספר', en: 'Grade Denied by the Grad School Head' },
  exam_returned_to_supervisor: { color: '#b54141', bg: '#fdecec', icon: '↩️', he: 'הוחזר למנחה להמשך עבודה', en: 'Returned to the Supervisor' },
  exam_supervisor_fix: { color: '#b54141', bg: '#fdecec', icon: '✏️', he: 'המנחה מתקן את הציון', en: 'Supervisor Fixing the Grade' },
  exam_fix_committee_review: { color: '#736b8c', bg: '#edebf2', icon: '🏛️', he: 'הוועדה בודקת את תיקון הציון', en: 'Committee Reviewing the Grade Fix' },
  exam_coordinator_approval: { color: '#b8862e', bg: '#fbf3e3', icon: '⏳', he: 'ממתין לאישור סופי של הרכזת', en: "Awaiting the Coordinator's Final Approval" },
  completed: { color: p.success, bg: p.successContainer, icon: '🏁', he: 'הושלם', en: 'Completed' },
};

// Exported so app/admin/panel.tsx's per-card progress bar counts exactly
// what this component's progress bar counts.
export function isCompletedStatus(status: string): boolean {
  return status === 'coordinator_approved' || status === 'completed';
}

function toDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function formatDate(v: string | null | undefined, lang: 'he' | 'en'): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

// Milestone file URLs carry no separate filename field — derive a
// human-readable one from the URL itself, same approach as web's
// components/MilestoneTimeline.tsx fileNameFromUrl.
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

// Labels for a routing stage's role — ChainRole (server/src/services/
// workflowTemplates.ts) has a few values that aren't AppRoles.
const CHAIN_ROLE_LABEL: Record<string, { he: string; en: string }> = {
  examiner: { he: 'בוחנים', en: 'Examiners' },
  committee: { he: 'ועדה', en: 'Committee' },
};

function chainStageLabel(stage: RoutingStage, lang: 'he' | 'en'): string {
  const roleLabels = CHAIN_ROLE_LABEL[stage.role] ?? ROLE_LABELS[stage.role as AppRole];
  const role = roleLabels?.[lang] ?? stage.role;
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

/** Same derivation as web's components/MilestoneTimeline.tsx
 *  buildApprovalChain — currentStageIndex is the stage currently awaiting
 *  action, so every stage before it is done; a 'graded' status parked ON a
 *  grade stage means that final grade stage itself already finished. */
// Same as web's components/MilestoneTimeline.tsx buildThesisExamChain — the
// CS "בחינה" milestone runs server/src/services/thesisExam.ts's own status
// machine, never its template routing.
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

function buildThesisExamChain(m: RoadmapMilestone, lang: 'he' | 'en'): ChainStep[] {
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
  // with no common time she sets the date and hours herself. Mirrors web.
  steps.push(step('exam_date_coordinator', he ? 'קביעת שעות הבחינה ע״י הרכזת האדמיניסטרטיבית' : 'Admin coordinator sets the exam hours'));
  steps.push(
    step('exam_date_review', he ? 'אישור המועד ע״י ראש התוכנית' : 'Program head approves the date'),
    step('exam_date_final_review', he ? 'אישור המועד ע״י ראש בית הספר ללימודים מתקדמים' : 'Grad school head approves the date'),
    step('exam_scheduled', sched ? `${examLabel} · ${formatDate(sched.date, lang)} ${sched.from}–${sched.to}` : examLabel),
    // The only thing this step waits for is the supervisor's research grade
    // (or another weighted milestone's grade); the final grade itself is
    // computed automatically the moment the grades are in.
    step('exam_signatures', he ? 'חתימת הבוחנים על טופס הבחינה' : 'The examiners sign the exam form'),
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

function buildApprovalChain(m: RoadmapMilestone, lang: 'he' | 'en'): ChainStep[] {
  if (m.thesisExamFlow || (EXAM_STATUS_ORDER as readonly string[]).includes(m.status) || m.status in EXAM_STATUS_AS) return buildThesisExamChain(m, lang);
  const routing = (m.routing ?? []).filter((st) => st && typeof st.role === 'string');
  if (m.type === 'defense' && m.coordinatorPicksDefenseDate && routing.length === 0) return coordinatorPicksTail(m, lang);
  // A defense with no pre-check (e.g. Electrical M.Sc.) still has its
  // examiner steps — the admin coordinator starts it from the Defenses tab.
  if (routing.length === 0) return m.type === 'defense' ? defenseTailSteps(m, lang) : [];
  // A 'rejected' milestone is back with the student — currentStageIndex still
  // reads 0 until they resubmit, so the first reviewer isn't "waiting now".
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
  if (m.seminarScheduling) {
    // The chain only covers the supervisor — the booked date and the talk
    // itself are what actually finish a seminar.
    steps.push(
      { label: lang === 'he' ? 'קביעת מועד סמינר' : 'Seminar date set', done: allDone || m.status === 'seminar_scheduled', current: m.status === 'seminar_awaiting_date' },
      { label: lang === 'he' ? 'ביצוע הסמינר' : 'Seminar performed', done: allDone, current: m.status === 'seminar_scheduled' },
    );
  }
  // A defense's routing is only its pre-check chain — the examiner
  // scheduling/grading engine takes over after it.
  if (m.type === 'defense') steps.push(...(m.coordinatorPicksDefenseDate ? coordinatorPicksTail(m, lang) : defenseTailSteps(m, lang)));
  return steps;
}

/** Electrical M.Sc. project "סמינר, מצגת הפרויקט וההגנה" — same 4 steps as
 *  web MilestoneTimeline's coordinatorPicksTail. */
function coordinatorPicksTail(m: RoadmapMilestone, lang: 'he' | 'en'): ChainStep[] {
  const he = lang === 'he';
  const examinersAssigned = !!m.examinerIds?.length;
  const dateSet = !!m.defenseDate;
  const approved = !!m.gradeApproved || isCompletedStatus(m.status);
  const gradesIn = approved || !!m.gradeOverride || ['examiner_graded', 'both_examiners_graded'].includes(m.status);
  return [
    { label: he ? 'שיבוץ בוחנים' : 'Examiners assigned', done: examinersAssigned, current: !examinersAssigned && m.status !== 'pending' },
    {
      label: m.status === 'defense_date_coordinator'
        ? (he ? 'קביעת מועד ההגנה — הרכזת האדמיניסטרטיבית קובעת תאריך ושעה' : 'Defense date — the administrative coordinator sets the date and time')
        : (he ? 'קביעת מועד ההגנה — הבוחנים והמנחה בוחרים 3 מועדים' : 'Defense date — examiners and supervisor pick 3 dates'),
      done: dateSet,
      current: examinersAssigned && !dateSet,
    },
    { label: he ? 'הגשת הציונים' : 'Grades submitted', done: gradesIn, current: dateSet && !gradesIn },
    { label: he ? 'אישור רכזת אדמיניסטרטיבית' : 'Administrative coordinator approval', done: approved, current: gradesIn && !approved },
  ];
}

function defenseTailSteps(m: RoadmapMilestone, lang: 'he' | 'en'): ChainStep[] {
  return [
    { label: lang === 'he' ? 'שיבוץ בוחנים' : 'Examiners assigned', done: !!m.examinerIds?.length },
    { label: lang === 'he' ? 'קביעת מועד הגנה' : 'Defense date set', done: !!m.defenseDate },
    {
      label: lang === 'he' ? 'הגשת הציונים' : 'Grades submitted',
      done: ['examiner_graded', 'both_examiners_graded', 'completed'].includes(m.status),
    },
  ];
}

function ApprovalChain({ milestone, lang, isRtl }: { milestone: RoadmapMilestone; lang: 'he' | 'en'; isRtl: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const steps = buildApprovalChain(milestone, lang);
  if (steps.length === 0) return null;
  return (
    <View style={{ marginTop: spacing.sm }}>
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={8}
      >
        <Text style={[s.chainToggle, isRtl && s.textRight]}>
          {expanded ? '▲' : '▼'} {lang === 'he' ? 'תהליך האישור' : 'Approval Process'}
        </Text>
      </Pressable>
      {expanded && (
        <View style={s.chainList}>
          {steps.map((step, i) => (
            <View key={i} style={[s.chainRow, isRtl && s.rowReverse]}>
              <View style={[s.chainDot, { backgroundColor: step.done ? p.success : step.current ? '#b8862e' : p.outlineVariant }]} />
              <Text
                style={[
                  s.chainText,
                  step.done && s.chainTextDone,
                  step.current && s.chainTextCurrent,
                  isRtl && s.textRight,
                ]}
              >
                {step.label}
                {step.current ? (lang === 'he' ? ' · ממתין כעת' : ' · waiting now') : ''}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function MilestoneRoadmap({ milestones, lang, isRtl, renderExtra }: Props) {
  if (milestones.length === 0) {
    return (
      <View style={s.empty}>
        <Text style={s.emptyIcon}>📋</Text>
        <Text style={s.emptyText}>
          {lang === 'he'
            ? 'אבני הדרך ייווצרו אוטומטית עם אישור הסטודנט לפרויקט.'
            : 'Milestones will be created automatically when the student is approved.'}
        </Text>
      </View>
    );
  }

  const completed = milestones.filter((m) => isCompletedStatus(m.status)).length;
  const progress = Math.round((completed / milestones.length) * 100);
  const firstIncompleteIndex = milestones.findIndex((m) => !isCompletedStatus(m.status));

  return (
    <View style={{ gap: spacing.sm }}>
      <View style={s.progressCard}>
        <View style={[s.rowBetween, isRtl && s.rowReverse]}>
          <Text style={s.progressTitle}>{lang === 'he' ? 'התקדמות הפרויקט' : 'Project Progress'}</Text>
          <Text style={s.progressPct}>{progress}%</Text>
        </View>
        <View style={s.progressTrack}>
          <View style={[s.progressFill, { width: `${progress}%` }]} />
        </View>
        <Text style={[s.progressSub, isRtl && s.textRight]}>
          <Text style={{ writingDirection: 'ltr' }}>{completed} / {milestones.length}</Text>{' '}
          {lang === 'he' ? 'אבני דרך הושלמו' : 'milestones completed'}
        </Text>
      </View>

      {milestones.map((m, i) => {
        const isCompleted = isCompletedStatus(m.status);
        const isCurrent = !isCompleted && i === firstIncompleteIndex;
        const isFuture = !isCompleted && !isCurrent;
        const cfg = STATUS_CONFIG[m.status] ?? { color: p.outline, bg: p.surfaceVariant, icon: '❔', he: m.status, en: m.status };
        const label = milestoneDisplayName(m, lang, MILESTONE_TYPE_LABEL);
        const isDefense = m.type === 'defense';

        return (
          <View
            key={m.id}
            style={[
              s.card,
              { borderLeftColor: cfg.color, borderLeftWidth: 4 },
              isCurrent && s.cardCurrent,
              isFuture && s.cardFuture,
            ]}
          >
            <View style={[s.rowBetween, { alignItems: 'flex-start' }, isRtl && s.rowReverse]}>
              <View style={[s.cardHeaderLeft, isRtl && s.rowReverse]}>
                <View
                  style={[
                    s.stepCircle,
                    isFuture
                      ? { borderWidth: 2, borderColor: cfg.color, backgroundColor: p.surface }
                      : { backgroundColor: isCompleted ? p.success : cfg.color },
                  ]}
                >
                  <Text style={[s.stepCircleText, isFuture && { color: cfg.color }]}>{isCompleted ? '✓' : i + 1}</Text>
                </View>
                <Text style={[s.cardTitle, isRtl && s.textRight]} numberOfLines={2}>
                  {label}
                </Text>
              </View>
              <View style={[s.badge, { backgroundColor: cfg.bg }]}>
                <Text style={[s.badgeText, { color: cfg.color }]}>
                  {cfg.icon} {lang === 'he' ? cfg.he : cfg.en}
                </Text>
              </View>
            </View>

            <View style={[s.statsGrid, isRtl && s.rowReverse]}>
              <View style={s.statCell}>
                <Text style={[s.statLabel, isRtl && s.textRight]}>{lang === 'he' ? 'תאריך יעד' : 'Due Date'}</Text>
                <Text style={[s.statValue, isRtl && s.textRight]}>📅 {formatDate(m.dueDate, lang)}</Text>
              </View>
              {!!m.submittedAt && (
                <View style={s.statCell}>
                  <Text style={[s.statLabel, isRtl && s.textRight]}>{lang === 'he' ? 'הוגש' : 'Submitted'}</Text>
                  <Text style={[s.statValue, isRtl && s.textRight]}>📤 {formatDate(m.submittedAt, lang)}</Text>
                </View>
              )}
              {m.finalGrade != null && (
                <View style={s.statCell}>
                  <Text style={[s.statLabel, isRtl && s.textRight]}>{lang === 'he' ? 'ציון סופי' : 'Final Grade'}</Text>
                  <Text style={[s.statValue, s.statValueStrong, isRtl && s.textRight]}>🏆 {m.finalGrade}</Text>
                </View>
              )}
            </View>

            {!!m.seminarSchedule && (
              <Text style={[s.defenseText, isRtl && s.textRight]}>
                🎤 {formatSeminarDay(m.seminarSchedule.date, lang)}  ·  🕐 {m.seminarSchedule.time}
                {m.seminarSchedule.location ? `  ·  🏫 ${m.seminarSchedule.location}` : ''}
              </Text>
            )}
            {isDefense && !!m.defenseDate && (
              <Text style={[s.defenseText, isRtl && s.textRight]}>
                🎓 {formatDate(m.defenseDate, lang)}
                {m.defenseTime ? `  ·  🕐 ${m.defenseTime}` : ''}
                {m.defenseTime ? `  ·  ${defenseModeIcon(resolveDefenseMode(m))} ${defenseModeLabel(resolveDefenseMode(m), lang)}` : ''}
                {showsDefensePlace(m) && m.defenseBuilding ? `  ·  🏢 ${m.defenseBuilding}` : ''}
                {showsDefensePlace(m) && m.defenseRoom ? `  ·  🏛️ ${m.defenseRoom}` : ''}
              </Text>
            )}
            {isDefense && showsDefenseLink(m) && (
              <Pressable onPress={() => Linking.openURL(m.onlineDefenseLink!)} accessibilityRole="link">
                <Text style={[s.linkText, isRtl && s.textRight]}>
                  💻 {lang === 'he' ? 'הצטרפות לזום' : 'Join Zoom'}
                  {m.zoomMeeting?.passcode ? ` (${lang === 'he' ? 'סיסמה' : 'passcode'} ${m.zoomMeeting.passcode})` : ''}
                </Text>
              </Pressable>
            )}

            {!!m.fileUrls?.length && (
              <View style={{ marginTop: spacing.sm }}>
                <Text style={[s.statLabel, isRtl && s.textRight]}>{lang === 'he' ? 'קבצים שהוגשו' : 'Submitted Files'}</Text>
                <View style={[s.filesRow, isRtl && s.rowReverse]}>
                  {m.fileUrls.map((url, idx) => (
                    <Pressable key={idx} onPress={() => Linking.openURL(url)} style={s.fileChip} accessibilityRole="link">
                      <Text style={s.fileChipText} numberOfLines={1}>
                        📄 {fileNameFromUrl(url, idx, lang)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            {renderExtra?.(m)}

            <ApprovalChain milestone={m} lang={lang} isRtl={isRtl} />
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  empty: {
    alignItems: 'center',
    paddingVertical: 24,
    backgroundColor: p.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: p.outlineVariant,
  },
  emptyIcon: { fontSize: 28, marginBottom: 8 },
  emptyText: { fontSize: 13, color: p.onSurfaceVariant, textAlign: 'center', paddingHorizontal: 24 },

  chainToggle: { fontSize: 12, fontWeight: '600', color: p.primary },
  chainList: { marginTop: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: p.outlineVariant, gap: 6 },
  chainRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chainDot: { width: 8, height: 8, borderRadius: 4 },
  chainText: { flex: 1, fontSize: 12, color: p.onSurfaceVariant },
  chainTextDone: { fontWeight: '600', color: p.onSurface },
  chainTextCurrent: { fontWeight: '600', color: '#b8862e' },

  rowBetween: { flexDirection: 'row', justifyContent: 'space-between' },
  rowReverse: { flexDirection: 'row-reverse' },
  textRight: { textAlign: 'right' },

  progressCard: { backgroundColor: p.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: p.outlineVariant, padding: spacing.md },
  progressTitle: { fontSize: 12, fontWeight: '700', color: p.onSurface, textTransform: 'uppercase' },
  progressPct: { fontSize: 12, fontWeight: '700', color: p.onSurfaceVariant },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: p.surfaceContainer, overflow: 'hidden', marginTop: 8 },
  progressFill: { height: '100%', borderRadius: 3, backgroundColor: p.primary },
  progressSub: { fontSize: 11, color: p.onSurfaceVariant, marginTop: 6 },

  card: { backgroundColor: p.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: p.outlineVariant, padding: spacing.md },
  cardCurrent: { borderColor: p.primary, borderWidth: 2 },
  cardFuture: { opacity: 0.75 },
  cardHeaderLeft: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, flex: 1, paddingRight: 8 },
  stepCircle: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  stepCircleText: { fontSize: 12, fontWeight: '700', color: '#fff' },
  cardTitle: { fontSize: 14, fontWeight: '700', color: p.onSurface, flexShrink: 1 },
  badge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  badgeText: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },

  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: p.outlineVariant },
  statCell: { minWidth: '30%' },
  statLabel: { fontSize: 9, fontWeight: '700', color: p.onSurfaceVariant, textTransform: 'uppercase', marginBottom: 2 },
  statValue: { fontSize: 12, color: p.onSurface },
  statValueStrong: { fontWeight: '700' },

  defenseText: { fontSize: 12, color: p.onSurface, marginTop: 10 },
  linkText: { fontSize: 12, color: p.primary, marginTop: 4, textDecorationLine: 'underline' },

  filesRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: p.outlineVariant,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: p.surfaceContainerLow,
    maxWidth: 220,
  },
  fileChipText: { fontSize: 11, color: p.onSurface },
});
