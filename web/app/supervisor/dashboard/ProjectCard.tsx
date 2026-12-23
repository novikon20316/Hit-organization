'use client';

// app/supervisor/dashboard/ProjectCard.tsx
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel } from '@/lib/i18n';
import { ProjectWorkflowSection } from './ProjectWorkflowSection';
import { RequestErasureModal } from './RequestErasureModal';
import type { FacultyId } from '@/lib/i18n';
import { supervisorsText, yearSemesterText } from '@/lib/projectCardInfo';
import type { MyProject, SupervisorPendingMilestone, OpenMilestoneRequest } from './types';
import { underADayLeftLabel } from '@/lib/timeLeft';
import { ImportedProjectPills } from '@/components/ImportedProjectFixes';

// Due-date urgency border color — green: more than a week left, orange:
// 1-7 days left, red: due today or already past due. Matches the same
// thresholds the server used to compute currentMilestone.urgency.
const URGENCY_COLOR: Record<'green' | 'orange' | 'red', string> = {
  green: '#3F6B4C',
  orange: '#B8862E',
  red: '#A8433A',
};

// Same "d MMM yyyy" convention as ProjectWorkflowSection.tsx's
// formatShortDate — kept local since this is the only literal-date spot on
// the collapsed card (the rest of the card only ever showed a countdown).
function formatDueDate(iso: string | null | undefined, lang: 'he' | 'en'): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

const PROJECT_STATUS_LABEL: Record<string, { he: string; en: string }> = {
  active: { he: 'פעיל', en: 'Active' },
  in_progress: { he: 'בתהליך', en: 'In Progress' },
};

// Fresh Project Card Designs' status-pill convention (10%-opacity tint +
// full-opacity text) — active gets the semantic success color, everything
// else stays a neutral badge so it doesn't compete with the urgency border.
const PROJECT_STATUS_BADGE_CLASS: Record<string, string> = {
  active: 'bg-success-bg text-success',
  in_progress: 'bg-supervisor-surface-container text-supervisor-on-surface',
};

interface ProjectCardProps {
  project: MyProject;
  onEdit: (project: MyProject) => void;
  onChanged: () => void;
  pendingGrades: SupervisorPendingMilestone[];
  onGrade: (milestone: SupervisorPendingMilestone) => void;
  /** Opens the examiner-recommendation modal for this project — the
   *  fallback path now that there's no standalone "Recommend Examiners" tab
   *  (the primary path is right after project creation, see page.tsx).
   *  Optional so other dashboards reusing this same card (e.g.
   *  program_head/dashboard/page.tsx) aren't affected unless they wire it. */
  onRecommendExaminers?: (project: MyProject) => void;
  /** Set when a Quick Tasks row targets this project — the card expands,
   *  scrolls into view, and ProjectWorkflowSection opens the milestone's form. */
  openRequest?: OpenMilestoneRequest | null;
}

export function ProjectCard({ project: p, onEdit, onChanged, pendingGrades, onGrade, onRecommendExaminers, openRequest }: ProjectCardProps) {
  const { lang, t } = useLanguage();
  const router = useRouter();
  const facultyColor = getFacultyColor(p.facultyId);
  const [showRequestErasure, setShowRequestErasure] = useState(false);
  const [messagingId, setMessagingId] = useState<string | null>(null);
  const [messageError, setMessageError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  // Adjust-state-during-render (not an effect) so the card is already
  // expanded on the same render the request arrives.
  const [seenOpenNonce, setSeenOpenNonce] = useState<number | null>(null);
  if (openRequest && openRequest.nonce !== seenOpenNonce) {
    setSeenOpenNonce(openRequest.nonce);
    setExpanded(true);
  }
  useEffect(() => {
    if (openRequest) cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [openRequest]);

  // Same reasoning as ApplicationCard.tsx's messageStudent — the chat
  // backend only needs the student's uid (no email/phone required), so an
  // enrolled student can be messaged from here with no new server-side
  // contact field, even though MyProjectEnrolledStudent never carries one.
  const messageStudent = async (studentId: string, studentName: string) => {
    setMessagingId(studentId);
    setMessageError('');
    try {
      const { chatId } = await apiClient.findOrCreateDirectChat(studentId);
      router.push(`/message/${chatId}?otherName=${encodeURIComponent(studentName)}&otherRole=${encodeURIComponent('student')}`);
    } catch (err) {
      setMessagingId(null);
      setMessageError(err instanceof Error ? err.message : lang === 'he' ? 'פתיחת השיחה נכשלה' : 'Failed to open chat');
    }
  };

  const urgency = p.currentMilestone?.urgency ?? null;
  const urgencyColor = urgency ? URGENCY_COLOR[urgency] : 'transparent';
  const dueDateLabel = formatDueDate(p.currentMilestone?.dueDate, lang);

  return (
    <div ref={cardRef} className="rounded-[12px] p-1" style={{ border: `2px solid ${urgencyColor}` }}>
    <div className="role-rail rounded-supervisor-lg border border-supervisor-outline-variant bg-supervisor-surface-container-lowest p-4" style={{ '--rail-color': facultyColor } as React.CSSProperties}>
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="block w-full"
      >
        <div className="flex items-center gap-1.5">
          <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${facultyColor}1F`, color: facultyColor }}>
            {facultyLabel(p.facultyId as FacultyId, lang)}
          </span>
          <span
            className={`rounded-supervisor px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
              PROJECT_STATUS_BADGE_CLASS[p.status] ?? PROJECT_STATUS_BADGE_CLASS.in_progress
            }`}
          >
            {PROJECT_STATUS_LABEL[p.status]?.[lang] ?? p.status}
          </span>
          <span className="ml-auto text-xs text-supervisor-outline">{expanded ? '▲' : '▼'}</span>
        </div>
        <p className="mt-2 text-sm font-semibold text-supervisor-on-surface">{lang === 'he' ? p.titleHe : p.titleEn}</p>
        <p className="mt-1 text-xs text-supervisor-on-surface-variant">
          {(p.degreeTypes?.length ? p.degreeTypes : [p.degreeType])
            .map((d) => (d === 'bachelors' ? t('bachelors') : t('masters')))
            .join('/')}{' '}
          ·{' '}
          {(p.projectTypes?.length ? p.projectTypes : [p.projectType])
            .map((tp) => (tp === 'project' ? (lang === 'he' ? 'פרויקט' : 'Project') : lang === 'he' ? 'תזה' : 'Thesis'))
            .join('/')}{' '}
          ·{' '}
          {/* Enrolled students by name, not a count (supervisor feedback). */}
          {(p.enrolledStudents?.length ?? 0) > 0
            ? `👤 ${p.enrolledStudents!.map((s) => s.name || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')).join(', ')}`
            : lang === 'he' ? 'אין סטודנטים רשומים עדיין' : 'No students enrolled yet'}
        </p>
        <p className="mt-1 text-xs text-supervisor-on-surface-variant">{supervisorsText(p.supervisorNames, null, lang)}</p>
        <p className="mt-1 text-xs text-supervisor-on-surface-variant">{yearSemesterText(p.academicYear, p.semester, lang)}</p>
        {p.projectStartDate && !p.startDateMissing && (
          <p className="mt-1 text-xs text-supervisor-on-surface-variant">
            📅 {lang === 'he' ? 'תאריך התחלה:' : 'Started:'} {new Date(p.projectStartDate).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB')}
          </p>
        )}
      </button>

      {p.awaitingRosterStudent && (
        <p className="mt-1.5 rounded-supervisor bg-supervisor-surface-container px-2 py-1 text-xs text-supervisor-on-surface-variant">
          {lang === 'he'
            ? `⏳ ממתין להרשמת ${p.rosterStudentName || 'הסטודנט/ית'} למערכת — אבני הדרך ייפתחו כשיירשם/תירשם`
            : `⏳ Waiting for ${p.rosterStudentName || 'the student'} to sign up — milestones open once they do`}
        </p>
      )}

      {/* Outside the toggle button — the pills are buttons themselves. */}
      {(p.titleIsPlaceholder || p.startDateMissing) && (
        <div className="mt-1.5"><ImportedProjectPills project={p} onChanged={onChanged} /></div>
      )}

      {expanded && (
      <>
      {(p.enrolledStudents?.length ?? 0) > 0 && (
        <div className="mt-1.5 grid gap-0.5">
          {p.enrolledStudents!.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-2">
              <p className="text-xs text-supervisor-on-surface-variant">
                👤 {s.name || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')}
                {s.degreeType ? ` · ${s.degreeType === 'bachelors' ? t('bachelors') : t('masters')}` : ''}
                {s.yearOfStudy ? ` · ${lang === 'he' ? 'שנה' : 'Year'} ${s.yearOfStudy}` : ''}
              </p>
              <button
                type="button"
                onClick={() => messageStudent(s.id, s.name)}
                disabled={messagingId === s.id}
                className="shrink-0 text-xs font-medium text-supervisor-primary hover:underline disabled:opacity-60"
              >
                💬 {messagingId === s.id ? '…' : lang === 'he' ? 'הודעה' : 'Message'}
              </button>
            </div>
          ))}
        </div>
      )}

      {messageError && <p className="mt-1.5 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger" role="alert">{messageError}</p>}

      {p.currentMilestone && (
        <p className="mt-1.5 text-xs font-medium" style={{ color: urgencyColor }}>
          🗓 {lang === 'he' ? p.currentMilestone.nameHe : p.currentMilestone.nameEn}
          {p.currentMilestone.daysLeft !== null && (
            <>
              {' — '}
              {/* Bolded per request — the countdown is the number staff act
                  on; the literal date alongside it is secondary context.
                  daysLeft is already negative once overdue (see
                  supervisorController.ts), so it prints its own minus sign
                  instead of needing a separate "overdue" phrasing. */}
              <span className="font-bold">
                {(p.currentMilestone.type !== 'defense' && underADayLeftLabel(p.currentMilestone.dueDate, lang)) || (p.currentMilestone.daysLeft < 0
                  ? (lang === 'he' ? `עברו ${-p.currentMilestone.daysLeft} ימים מתאריך היעד` : `${-p.currentMilestone.daysLeft} days since the due date`)
                  : lang === 'he'
                  ? `${p.currentMilestone.daysLeft} ${Math.abs(p.currentMilestone.daysLeft) === 1 ? 'יום' : 'ימים'} עד תאריך היעד`
                  : `${p.currentMilestone.daysLeft} day${Math.abs(p.currentMilestone.daysLeft) === 1 ? '' : 's'} until due date`)}
              </span>
            </>
          )}
          {dueDateLabel && ` (📅 ${dueDateLabel})`}
        </p>
      )}

      {p.thesisClosingForm && (
        <a
          href={`/thesis-closing-form?projectId=${encodeURIComponent(p.id)}`}
          className={`mt-2 flex items-center justify-between gap-2 rounded-supervisor border px-3 py-2 text-xs font-semibold ${p.thesisClosingForm.status === 'open' ? 'border-supervisor-primary bg-supervisor-surface-container text-supervisor-primary' : 'border-supervisor-outline-variant text-supervisor-secondary'}`}
        >
          <span>📄 {lang === 'he' ? 'טופס מעקב בסיום תזה' : 'Thesis closing form'}</span>
          <span>{p.thesisClosingForm.status === 'open' ? (lang === 'he' ? 'למילוי וחתימה ←' : 'Fill in and sign →') : (lang === 'he' ? '✓ הוגש — לצפייה' : '✓ Submitted — view')}</span>
        </a>
      )}

      {(p.applicationIds?.length ?? 0) > 0 && (
        <p className="mt-1.5 text-xs font-medium text-accent">
          📨 {p.applicationIds.length} {lang === 'he' ? 'מועמדויות' : 'applications'}
        </p>
      )}

      <div className="mt-3 flex gap-2 border-t border-supervisor-outline-variant pt-3">
        <button
          type="button"
          onClick={() => onEdit(p)}
          className="flex-1 rounded-supervisor border border-supervisor-outline-variant px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-supervisor-secondary hover:border-supervisor-primary hover:text-supervisor-primary"
        >
          {lang === 'he' ? 'עריכה' : 'Edit'}
        </button>
        {onRecommendExaminers && (
          <button
            type="button"
            onClick={() => onRecommendExaminers(p)}
            className="flex-1 rounded-supervisor border border-supervisor-outline-variant px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-supervisor-secondary hover:border-supervisor-primary hover:text-supervisor-primary"
          >
            🧑‍⚖️ {lang === 'he' ? 'המלצת בוחנים' : 'Recommend Examiners'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowRequestErasure(true)}
          className="flex-1 rounded-supervisor border border-danger px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger-bg"
        >
          {t('requestErasure')}
        </button>
      </div>

      <ProjectWorkflowSection project={p} pendingGrades={pendingGrades} onGrade={onGrade} openRequest={openRequest} />
      </>
      )}

      {showRequestErasure && (
        <RequestErasureModal project={p} onClose={() => setShowRequestErasure(false)} onSubmitted={onChanged} />
      )}
    </div>
    </div>
  );
}
