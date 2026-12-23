'use client';

// app/coordinator/home/DefenseTab.tsx
// Ported from mobile/app/coordinator/home.tsx's 'defense' tab — merges six
// derived buckets (setup / stuckPending / awaitingDate / conflict / dateSet /
// scheduledUpcoming / expiredUngraded) into one sortable list, computed
// entirely client-side from data already fetched for the Pending tab
// (dashboard.projects, embedded milestones) — no dedicated endpoint.

import { useMemo, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel } from '@/lib/i18n';
import { PendingMilestoneCard } from './PendingMilestoneCard';
import { DefenseLogisticsModal } from './DefenseLogisticsModal';
import { DateConflictModal } from './DateConflictModal';
import { ReserveDateModal } from './ReserveDateModal';
import type { AssignedMilestone, CoordinatorPendingMilestone, ExaminerUser, Project } from './types';
import { SEMINAR_COLOR, isSeminarInProgress, seminarDayToDate } from '@/lib/seminar';
import { defenseIsOver } from '@/lib/israelTime';
import { useAuth } from '@/contexts/AuthContext';
import { datePickParticipants, isCoordinatorPickMilestone } from '@/lib/defenseDatePicks';
import { DatePicksSummary } from './DatePicksSummary';

// The matched defense date lives on the milestone's `dueDate` field (set by
// the date-matching flow), not `defenseDate` — and it can arrive either as
// an ISO string, a client Timestamp instance, or an Admin-SDK-serialized
// `{ _seconds, _nanoseconds }` object depending on the code path, so
// normalize all three shapes here.
export function parseServerDate(value: AssignedMilestone['dueDate']): Date | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof value.toDate === 'function') return value.toDate();
  if (typeof value._seconds === 'number') return new Date(value._seconds * 1000);
  return null;
}

type DefenseCardKind =
  | 'setup'
  | 'stuckPending'
  | 'awaitingDate'
  // Coordinator-picks defense: everyone picked 3 dates, the administrative
  // coordinator now sets the date (lib/defenseDatePicks.ts).
  | 'coordinatorPick'
  | 'conflict'
  | 'dateSet'
  | 'scheduledUpcoming'
  | 'expiredUngraded';

export interface DefenseCard {
  kind: DefenseCardKind;
  key: string;
  titleHe: string;
  titleEn: string;
  daysLeft: number | null;
  needsExaminers: boolean;
  setup?: CoordinatorPendingMilestone;
  project?: Project;
  milestone?: AssignedMilestone;
}

/** Card kinds whose defense is already fully scheduled (date, time and
 *  place set — milestone status 'scheduled'), whether still upcoming or
 *  already past and waiting on examiner grades. The Defenses list is only
 *  for defenses still being coordinated, so these show on its calendar but
 *  not in the card list (or the tab's count). 'dateSet' stays in the list:
 *  its date is confirmed but the coordinator still has to set the format,
 *  time and place. */
export function isScheduledDefenseCard(card: Pick<DefenseCard, 'kind'>): boolean {
  return card.kind === 'scheduledUpcoming' || card.kind === 'expiredUngraded';
}

const daysUntil = (date: Date | null): number | null =>
  date ? Math.ceil((date.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : null;

// Milestone TYPE ordering used only as a last resort, for a milestone doc
// that predates the `order` field being stored at all. A per-faculty/major
// workflow template can define its own milestones in any order (including
// custom types this list has never heard of) — see
// server/src/services/workflowTemplates.ts's own LEGACY_MILESTONE_TYPE_ORDER,
// which this mirrors. Never trust this as "the" ordering going forward.
const LEGACY_MILESTONE_TYPE_ORDER = ['research_proposal', 'progress_report', 'final_report', 'defense', 'poster'];

/** Sort value for a milestone doc relative to its siblings on the same
 *  project. Prefers the doc's own `order` (correct for ANY template shape,
 *  including chains with no 'final_report' step at all — see
 *  seedDataScienceWorkflowTemplate.ts). An unrecognized/legacy type with no
 *  `order` sorts LAST, so it's never mistaken for "the next one due". */
function resolveMilestoneOrder(m: { type?: string; order?: number }): number {
  if (typeof m.order === 'number') return m.order;
  const idx = m.type ? LEGACY_MILESTONE_TYPE_ORDER.indexOf(m.type) : -1;
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

// A team project can still have one milestone doc per student rather than
// one shared doc per type for older enrollments (see projectEnrollment.ts's
// own comments on that migration) — so "every earlier milestone is done"
// has to mean "every earlier milestone for THIS student", not every earlier
// milestone doc in the whole project, or one teammate's still-in-progress
// research proposal would block a different, further-along teammate's
// defense from ever showing up.
function sharesStudent(a: { studentIds?: string[] }, b: { studentIds?: string[] }): boolean {
  const as = a.studentIds ?? [];
  return (b.studentIds ?? []).some((id) => as.includes(id));
}

/** Pure builder — also used by page.tsx just to get a count for the tab badge. */
export function buildDefenseCards(allMilestones: CoordinatorPendingMilestone[], projects: Project[]): DefenseCard[] {
  const now = Date.now();

  // Only the "still needs coordinator approval" half — once approved, this
  // milestone itself needs no further action; whether the (possibly
  // final_report-less) 'defense' milestone is ready for examiners is decided
  // by stuckPendingItems below, generalized on milestone order rather than
  // hardcoded to follow a 'final_report' step.
  const defenseSetups = allMilestones.filter((m) => m.type === 'final_report' && m.status === 'graded');

  // 'defense' milestones stuck at their initial 'pending' state, ready for
  // the coordinator to assign examiners. Every milestone (including defense)
  // is created 'pending' upfront at project enrollment (see
  // projectEnrollment.ts), so status alone can't tell "genuinely next up"
  // apart from "just hasn't been reached yet" — only checking that every
  // earlier-ordered milestone on the same project has actually finished can.
  // Generalized on `order` instead of assuming a 'final_report' milestone
  // exists right before 'defense' — some faculty chains don't have one at
  // all (see seedDataScienceWorkflowTemplate.ts), and this still works for
  // the ones that do. Also still catches the case where examiners were
  // already assigned but the panel never opened (e.g.
  // openDefenseSchedulingIfPanelReady threw) — the render branch below
  // distinguishes the two with different copy. Still mid-chain (has
  // `routing` and hasn't finished its pre-checks yet) means it's genuinely
  // handled elsewhere — the chain UI, not this tab; once the chain finishes
  // (chainPrecheckComplete) it's back to being this tab's problem, same as
  // a defense milestone with no chain at all.
  const stuckPendingItems = projects.flatMap((p) => {
    const milestones = p.milestones ?? [];
    return milestones
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'pending') return false;
        if (m.routing && m.routing.length > 0 && !m.chainPrecheckComplete) return false;
        const myOrder = resolveMilestoneOrder(m);
        return !milestones.some(
          (other) => other.id !== m.id && sharesStudent(other, m) && resolveMilestoneOrder(other) < myOrder && other.status !== 'coordinator_approved'
        );
      })
      .map((m) => ({ project: p, milestone: m }));
  });

  const awaitingDateItems = projects.flatMap((p) =>
    (p.milestones ?? []).filter((m) => m.type === 'defense' && m.status === 'awaiting_defense_date').map((m) => ({ project: p, milestone: m }))
  );

  const coordinatorPickItems = projects.flatMap((p) =>
    (p.milestones ?? []).filter((m) => m.type === 'defense' && m.status === 'defense_date_coordinator').map((m) => ({ project: p, milestone: m }))
  );

  const defenseSchedulingItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => m.type === 'defense' && (m.status === 'date_conflict' || m.status === 'defense_date_set'))
      .map((m) => ({ project: p, milestone: m }))
  );

  const scheduledUpcomingItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'scheduled') return false;
        const d = parseServerDate(m.dueDate);
        return !!d && !defenseIsOver(d, m, now);
      })
      .map((m) => ({ project: p, milestone: m }))
  );

  const expiredUngradedItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'scheduled') return false;
        const d = parseServerDate(m.dueDate);
        if (!defenseIsOver(d, m, now)) return false;
        const grading = m.examinerGrading ?? {};
        return (m.defensePanel ?? []).some((member) => !grading[member.ref]?.gradedAt);
      })
      .map((m) => ({ project: p, milestone: m }))
  );

  return [
    ...defenseSetups.map(
      (m): DefenseCard => ({
        kind: 'setup',
        key: m.id,
        titleHe: m.projectTitleHe,
        titleEn: m.projectTitleEn,
        daysLeft: null,
        needsExaminers: true,
        setup: m,
      })
    ),
    ...stuckPendingItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: 'stuckPending',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: null,
        needsExaminers: true,
        project,
        milestone,
      })
    ),
    ...awaitingDateItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: 'awaitingDate',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: null,
        needsExaminers: false,
        project,
        milestone,
      })
    ),
    ...coordinatorPickItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: 'coordinatorPick',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: null,
        needsExaminers: false,
        project,
        milestone,
      })
    ),
    ...defenseSchedulingItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: milestone.status === 'date_conflict' ? 'conflict' : 'dateSet',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: milestone.status === 'defense_date_set' ? daysUntil(parseServerDate(milestone.dueDate)) : null,
        needsExaminers: false,
        project,
        milestone,
      })
    ),
    ...scheduledUpcomingItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: 'scheduledUpcoming',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: daysUntil(parseServerDate(milestone.dueDate)),
        needsExaminers: false,
        project,
        milestone,
      })
    ),
    ...expiredUngradedItems.map(
      ({ project, milestone }): DefenseCard => ({
        kind: 'expiredUngraded',
        key: milestone.id,
        titleHe: project.titleHe,
        titleEn: project.titleEn,
        daysLeft: daysUntil(parseServerDate(milestone.dueDate)),
        needsExaminers: false,
        project,
        milestone,
      })
    ),
  ];
}

function getDefenseAccent(card: DefenseCard): string {
  if (card.kind === 'conflict' || card.kind === 'expiredUngraded') return '#EF4444';
  if (card.kind === 'coordinatorPick') return '#EF4444';
  if (card.kind === 'setup' || card.kind === 'awaitingDate' || card.kind === 'stuckPending') return '#F59E0B';
  if (card.daysLeft === null) return '#F59E0B';
  if (card.daysLeft <= 3) return '#EF4444';
  if (card.daysLeft <= 7) return '#F59E0B';
  return '#10B981';
}

/** Secondary action under a card's main button: fix the defense date directly. */
function ReserveDateButton({ onClick }: { onClick: () => void }) {
  const { lang } = useLanguage();
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-xs font-semibold text-ink hover:border-primary hover:text-primary"
    >
      📅 {lang === 'he' ? 'שריין מועד הגנה' : 'Reserve defense date'}
    </button>
  );
}

interface DefenseTabProps {
  cards: DefenseCard[];
  /** Shown on the calendar only, read-only — the administrative coordinator
   *  runs them from her own Seminars tab. */
  projects: Project[];
  examiners: ExaminerUser[];
  onChanged: () => void;
  onApproveFinalReport: (milestone: CoordinatorPendingMilestone) => void;
  onOpenAssignExaminers: (milestone: CoordinatorPendingMilestone) => void;
}

export function DefenseTab({ cards, projects, examiners, onChanged, onApproveFinalReport, onOpenAssignExaminers }: DefenseTabProps) {
  const { lang } = useLanguage();
  const { roles } = useAuth();
  // Only she decides a coordinator-picks defense date (server COORDINATOR_PICK_ROLES).
  const mayDecidePicks = roles.includes('administrative_secretary') || roles.includes('system_admin');
  const [sort, setSort] = useState<'daysLeft' | 'needsExaminers' | 'name'>('daysLeft');
  const [logisticsTarget, setLogisticsTarget] = useState<{ project: Project; milestone: AssignedMilestone } | null>(null);
  const [conflictTarget, setConflictTarget] = useState<AssignedMilestone | null>(null);
  const [reserveTarget, setReserveTarget] = useState<{ project: Project; milestone: AssignedMilestone } | null>(null);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d;
  });

  // Only these three kinds carry a real, confirmed defense date — the rest
  // (setup/stuckPending/awaitingDate/conflict) have no date yet, so a
  // calendar can't place them; they stay in the list below.
  const datedCards = useMemo(
    () => cards.filter((c) => (c.kind === 'dateSet' || c.kind === 'scheduledUpcoming' || c.kind === 'expiredUngraded') && c.milestone),
    [cards]
  );

  const sortedCards = useMemo(() => {
    // Only defenses still being coordinated — scheduled ones are on the
    // calendar above (see isScheduledDefenseCard).
    const copy = cards.filter((c) => !isScheduledDefenseCard(c));
    copy.sort((a, b) => {
      if (sort === 'name') {
        const an = (lang === 'he' ? a.titleHe : a.titleEn) || '';
        const bn = (lang === 'he' ? b.titleHe : b.titleEn) || '';
        return an.localeCompare(bn);
      }
      if (sort === 'needsExaminers' && a.needsExaminers !== b.needsExaminers) return a.needsExaminers ? -1 : 1;
      if (a.daysLeft === null && b.daysLeft === null) return 0;
      if (a.daysLeft === null) return 1;
      if (b.daysLeft === null) return -1;
      return a.daysLeft - b.daysLeft;
    });
    return copy;
  }, [cards, sort, lang]);

  // Re-opens the same assign-examiners flow that actually opens the defense
  // panel on the milestone (see AssignExaminersModal) — its examiner-picker
  // starts blank; this only supplies the milestone/project identifiers it
  // needs to submit against.
  const handleReopenScheduling = (project: Project, milestone: AssignedMilestone) => {
    onOpenAssignExaminers({
      id: milestone.id,
      projectId: project.id,
      projectTitleHe: project.titleHe,
      projectTitleEn: project.titleEn,
      type: 'defense',
      status: milestone.status,
      studentNames: milestone.studentNames,
      studentIds: project.enrolledStudentIds ?? [],
      supervisorId: project.supervisorId ?? '',
      supervisorScore: null,
      facultyId: project.facultyId,
      examinerIds: project.examinerIds ?? [],
    });
  };

  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstWeekday = new Date(year, month, 1).getDay(); // 0 = Sunday
  const monthLabel = calendarMonth.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { month: 'long', year: 'numeric' });
  const weekdayLabels = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(2024, 0, 7 + i); // a known Sun..Sat week
    return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { weekday: 'short' });
  });

  const cardsByDay = useMemo(() => {
    const map = new Map<number, DefenseCard[]>();
    for (const c of datedCards) {
      const d = parseServerDate(c.milestone!.dueDate);
      if (!d || d.getFullYear() !== year || d.getMonth() !== month) continue;
      const day = d.getDate();
      if (!map.has(day)) map.set(day, []);
      map.get(day)!.push(c);
    }
    return map;
  }, [datedCards, year, month]);

  const seminarsByDay = useMemo(() => {
    const map = new Map<number, { key: string; title: string; time: string }[]>();
    for (const p of projects) {
      for (const m of p.milestones ?? []) {
        if (!m.seminarSchedule || !isSeminarInProgress(m.status)) continue;
        const d = seminarDayToDate(m.seminarSchedule.date);
        if (d.getFullYear() !== year || d.getMonth() !== month) continue;
        const day = d.getDate();
        if (!map.has(day)) map.set(day, []);
        map.get(day)!.push({ key: m.id, title: (lang === 'he' ? p.titleHe : p.titleEn) ?? '', time: m.seminarSchedule.time });
      }
    }
    return map;
  }, [projects, year, month, lang]);

  const totalCells = firstWeekday + daysInMonth;
  const cellCount = Math.ceil(totalCells / 7) * 7;

  return (
    <div>
      {/* Defense date calendar — visualizes every confirmed/scheduled defense date this month */}
      <div className="mb-5 overflow-hidden rounded-coordinator-lg border border-coordinator-outline-variant bg-coordinator-surface-container-lowest">
        <div className="flex items-center justify-between border-b border-coordinator-outline-variant bg-coordinator-surface-container-low px-4 py-2.5">
          <h3 className="text-sm font-bold text-coordinator-on-surface">{monthLabel}</h3>
          <span className="flex items-center gap-1 text-xs text-coordinator-secondary">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SEMINAR_COLOR }} />
            {lang === 'he' ? 'סמינר' : 'Seminar'}
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setCalendarMonth(new Date(year, month - 1, 1))}
              className="rounded-coordinator border border-coordinator-outline-variant px-2 py-1 text-xs text-coordinator-secondary hover:bg-coordinator-surface-container-lowest"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => setCalendarMonth(new Date())}
              className="rounded-coordinator border border-coordinator-outline-variant px-2 py-1 text-xs text-coordinator-secondary hover:bg-coordinator-surface-container-lowest"
            >
              {lang === 'he' ? 'היום' : 'Today'}
            </button>
            <button
              type="button"
              onClick={() => setCalendarMonth(new Date(year, month + 1, 1))}
              className="rounded-coordinator border border-coordinator-outline-variant px-2 py-1 text-xs text-coordinator-secondary hover:bg-coordinator-surface-container-lowest"
            >
              ›
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 border-b border-coordinator-outline-variant bg-coordinator-surface-container-low">
          {weekdayLabels.map((wd) => (
            <div
              key={wd}
              className="border-e border-coordinator-outline-variant py-1.5 text-center text-[10px] font-semibold uppercase tracking-wide text-coordinator-secondary last:border-e-0"
            >
              {wd}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-px bg-coordinator-outline-variant">
          {Array.from({ length: cellCount }, (_, i) => {
            const dayNum = i - firstWeekday + 1;
            const inMonth = dayNum >= 1 && dayNum <= daysInMonth;
            const dayCards = inMonth ? (cardsByDay.get(dayNum) ?? []) : [];
            return (
              <div
                key={i}
                className={`min-h-[86px] p-1.5 ${inMonth ? 'bg-coordinator-surface-container-lowest' : 'bg-coordinator-surface-container-low text-coordinator-outline-variant'}`}
              >
                {inMonth && <span className="text-xs text-coordinator-on-surface-variant">{dayNum}</span>}
                <div className="mt-1 grid gap-1">
                  {dayCards.map((c) => {
                    const accent = getDefenseAccent(c);
                    const title = lang === 'he' ? c.titleHe : c.titleEn;
                    // dateSet = set logistics; scheduledUpcoming = edit them.
                    // Coordinator-picks defenses: only the administrative coordinator sets logistics.
                    const clickable = (c.kind === 'dateSet' || c.kind === 'scheduledUpcoming') && c.project && c.milestone
                      && (mayDecidePicks || !isCoordinatorPickMilestone(c.milestone));
                    return (
                      <button
                        key={c.key}
                        type="button"
                        disabled={!clickable}
                        onClick={() => clickable && setLogisticsTarget({ project: c.project!, milestone: c.milestone! })}
                        title={title}
                        className="truncate rounded-coordinator-sm px-1 py-0.5 text-start text-[10px] leading-tight text-white disabled:cursor-default"
                        style={{ backgroundColor: accent }}
                      >
                        {c.milestone?.defenseTime ? `${c.milestone.defenseTime} ` : ''}
                        {title}
                      </button>
                    );
                  })}
                  {(inMonth ? (seminarsByDay.get(dayNum) ?? []) : []).map((s) => (
                    <span
                      key={s.key}
                      title={s.title}
                      className="truncate rounded-coordinator-sm px-1 py-0.5 text-start text-[10px] leading-tight text-white"
                      style={{ backgroundColor: SEMINAR_COLOR }}
                    >
                      {s.time} {s.title}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {(
          [
            { key: 'daysLeft' as const, he: 'ימים להגנה', en: 'Days left' },
            { key: 'needsExaminers' as const, he: 'טרם הוקצו בוחנים', en: 'Needs examiners' },
            { key: 'name' as const, he: 'שם פרויקט', en: 'Name' },
          ]
        ).map((opt) => (
          <button
            key={opt.key}
            type="button"
            onClick={() => setSort(opt.key)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
              sort === opt.key ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-paper text-ink'
            }`}
          >
            {lang === 'he' ? opt.he : opt.en}
          </button>
        ))}
      </div>

      {sortedCards.length === 0 ? (
        <p className="text-sm text-muted">🎓 {lang === 'he' ? 'אין הגנות לתיאום' : 'No defenses to schedule'}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {/* Each card sits in an id'd wrapper so the coordinator home's
              Urgent Actions rows can deep-link to it (?focus=defense-…).
              The wrapper is a 1-cell grid so the card still stretches to
              its row's height like before. */}
          {sortedCards.map((card) => <div key={card.key} id={`defense-${card.key}`} className="grid">{(() => {
            if (card.kind === 'setup' && card.setup) {
              return <PendingMilestoneCard key={card.key} milestone={card.setup} onChanged={onChanged} onApproveFinalReport={onApproveFinalReport} />;
            }

            const accent = getDefenseAccent(card);
            const project = card.project!;
            const milestone = card.milestone!;
            const title = lang === 'he' ? project.titleHe : project.titleEn;
            const facultyColor = getFacultyColor(project.facultyId);

            const Header = (
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">{title}</p>
                <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${facultyColor}1F`, color: facultyColor }}>
                  {facultyLabel(project.facultyId, lang)}
                </span>
              </div>
            );

            if (card.kind === 'stuckPending') {
              const hasExaminersAlready = (project.examinerIds ?? []).length > 0;
              return (
                <div key={card.key} className="rounded-[var(--radius)] border-s-4 border border-line bg-surface p-4" style={{ borderInlineStartColor: accent }}>
                  {Header}
                  <p className="mt-1 text-xs text-muted">👤 {milestone.studentNames.join(', ')}</p>
                  <p className="mt-1 text-xs font-semibold" style={{ color: accent }}>
                    ⚠️ {hasExaminersAlready
                      ? (lang === 'he' ? 'בוחנים משובצים בפרויקט אך לא נפתח מסלול ההגנה' : 'Examiners assigned but the defense pipeline never opened')
                      : (lang === 'he' ? 'טרם שובצו בוחנים להגנה' : 'No examiners assigned yet for this defense')}
                  </p>
                  <button
                    type="button"
                    onClick={() => handleReopenScheduling(project, milestone)}
                    className="mt-3 w-full rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
                  >
                    {hasExaminersAlready
                      ? `🔄 ${lang === 'he' ? 'פתח מסלול הגנה' : 'Re-open defense scheduling'}`
                      : `👥 ${lang === 'he' ? 'שבץ בוחנים' : 'Assign examiners'}`}
                  </button>
                  <ReserveDateButton onClick={() => setReserveTarget({ project, milestone })} />
                </div>
              );
            }

            if (card.kind === 'awaitingDate') {
              return (
                <div key={card.key} className="rounded-[var(--radius)] border-s-4 border border-line bg-surface p-4" style={{ borderInlineStartColor: accent }}>
                  {Header}
                  <p className="mt-1 text-xs text-muted">👤 {milestone.studentNames.join(', ')}</p>
                  <p className="mt-1 text-xs text-muted">
                    🔬 {lang === 'he' ? 'בוחנים:' : 'Examiners:'} {(milestone.defensePanel ?? []).map((e) => e.displayName).join(', ') || '—'}
                  </p>
                  {isCoordinatorPickMilestone(milestone) ? (
                    <>
                      <p className="mt-1 text-xs font-semibold" style={{ color: accent }}>
                        ⏳ {lang === 'he' ? 'ממתין לבחירת 3 מועדים ע״י הבוחנים והמנחה' : 'Waiting for the examiners and supervisor to pick 3 dates'}
                      </p>
                      <DatePicksSummary participants={datePickParticipants(milestone.dateMatching, milestone.defensePanel)} />
                      {mayDecidePicks && <ReserveDateButton onClick={() => setReserveTarget({ project, milestone })} />}
                    </>
                  ) : (
                    <>
                      <p className="mt-1 text-xs font-semibold" style={{ color: accent }}>
                        ⏳ {lang === 'he' ? 'ממתין לתאריכים מהבוחנים' : 'Waiting on dates from examiners'}
                      </p>
                      <ReserveDateButton onClick={() => setReserveTarget({ project, milestone })} />
                    </>
                  )}
                </div>
              );
            }

            if (card.kind === 'coordinatorPick') {
              return (
                <div key={card.key} className="rounded-[var(--radius)] border-s-4 border border-line bg-surface p-4" style={{ borderInlineStartColor: accent }}>
                  {Header}
                  <p className="mt-1 text-xs text-muted">👤 {milestone.studentNames.join(', ')}</p>
                  <p className="mt-1 text-xs font-semibold" style={{ color: accent }}>
                    📅 {lang === 'he' ? 'כולם בחרו 3 מועדים — יש לקבוע תאריך ושעה' : 'Everyone picked 3 dates — set the date and time'}
                  </p>
                  <DatePicksSummary participants={datePickParticipants(milestone.dateMatching, milestone.defensePanel)} />
                  {mayDecidePicks ? (
                    <button
                      type="button"
                      onClick={() => setReserveTarget({ project, milestone })}
                      className="mt-3 w-full rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
                    >
                      📅 {lang === 'he' ? 'קביעת מועד ההגנה' : 'Set the defense date'}
                    </button>
                  ) : (
                    <p className="mt-2 text-xs text-muted">{lang === 'he' ? 'הרכזת האדמיניסטרטיבית קובעת את המועד.' : 'The administrative coordinator sets the date.'}</p>
                  )}
                </div>
              );
            }

            if (card.kind === 'conflict') {
              return (
                <div key={card.key} className="rounded-[var(--radius)] border-s-4 border border-line bg-surface p-4" style={{ borderInlineStartColor: accent }}>
                  {Header}
                  <p className="mt-1 text-xs font-semibold text-danger">
                    ⚠️ {lang === 'he' ? 'לא נמצא תאריך משותף בין הבוחנים' : 'No common date found between examiners'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setConflictTarget(milestone)}
                    className="mt-3 w-full rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
                  >
                    🛠️ {lang === 'he' ? 'פתור התנגשות' : 'Resolve conflict'}
                  </button>
                  <ReserveDateButton onClick={() => setReserveTarget({ project, milestone })} />
                </div>
              );
            }

            if (card.kind === 'dateSet') {
              return (
                <div key={card.key} className="rounded-[var(--radius)] border-s-4 border border-line bg-surface p-4" style={{ borderInlineStartColor: accent }}>
                  {Header}
                  <p className="mt-1 text-xs font-semibold text-success">
                    📅 {lang === 'he' ? 'מועד הגנה אושר — יש לקבוע אופן הגנה, שעה ומקום' : 'Defense date confirmed — set format, time & place'}
                    {card.daysLeft !== null ? ` (${card.daysLeft}${lang === 'he' ? ' ימים' : 'd'})` : ''}
                  </p>
                  {mayDecidePicks || !isCoordinatorPickMilestone(milestone) ? (
                    <button
                      type="button"
                      onClick={() => setLogisticsTarget({ project, milestone })}
                      className="mt-3 w-full rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
                    >
                      📍 {lang === 'he' ? 'קבע פרטים' : 'Set logistics'}
                    </button>
                  ) : (
                    <p className="mt-2 text-xs text-muted">{lang === 'he' ? 'הרכזת האדמיניסטרטיבית קובעת את השעה והמקום.' : 'The administrative coordinator sets the time and place.'}</p>
                  )}
                  {(milestone.defensePanel ?? []).length === 0 && (
                    <>
                      <p className="mt-2 text-xs text-muted">👥 {lang === 'he' ? 'טרם שובצו בוחנים להגנה' : 'No examiners assigned yet for this defense'}</p>
                      <button
                        type="button"
                        onClick={() => handleReopenScheduling(project, milestone)}
                        className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-xs font-semibold text-ink hover:border-primary hover:text-primary"
                      >
                        👥 {lang === 'he' ? 'שבץ בוחנים' : 'Assign examiners'}
                      </button>
                    </>
                  )}
                </div>
              );
            }

            return null;
          })()}</div>)}
        </div>
      )}

      {logisticsTarget && (
        <DefenseLogisticsModal
          project={logisticsTarget.project}
          milestone={logisticsTarget.milestone}
          onClose={() => setLogisticsTarget(null)}
          onSaved={() => {
            setLogisticsTarget(null);
            onChanged();
          }}
        />
      )}

      {reserveTarget && (
        <ReserveDateModal
          milestoneId={reserveTarget.milestone.id}
          projectTitle={(lang === 'he' ? reserveTarget.project.titleHe : reserveTarget.project.titleEn) ?? ''}
          overridesExaminerDates={reserveTarget.milestone.status === 'awaiting_defense_date' || reserveTarget.milestone.status === 'date_conflict'}
          picks={isCoordinatorPickMilestone(reserveTarget.milestone) && reserveTarget.milestone.status !== 'pending'
            ? datePickParticipants(reserveTarget.milestone.dateMatching, reserveTarget.milestone.defensePanel)
            : undefined}
          onClose={() => setReserveTarget(null)}
          onReserved={() => {
            setReserveTarget(null);
            onChanged();
          }}
        />
      )}

      {conflictTarget && (
        <DateConflictModal
          milestone={conflictTarget}
          examiners={examiners}
          onClose={() => setConflictTarget(null)}
          onResolved={() => {
            setConflictTarget(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
