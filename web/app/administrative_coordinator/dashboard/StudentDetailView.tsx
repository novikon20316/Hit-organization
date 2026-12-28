'use client';

// app/administrative_coordinator/dashboard/StudentDetailView.tsx
// A student's page: average grade so far, current milestone, the courses
// behind their project, the project and its milestones, plus a Messages tab.
// Personal details (gender, phone, email, track...) are shown and edited in
// the Students Report; only staff without that list get them here too. Every save asks "save the
// changes?" first, and leaving with unsaved edits asks too
// (lib/unsavedChanges.tsx). No grading/approval actions live here. Data comes
// from a single consolidated call, apiClient.getStudentDetail(studentId) (see
// server/src/controllers/projectCoordinatorController.ts's getStudentDetail).

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { MilestoneTimeline, type MilestoneData } from '@/components/MilestoneTimeline';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { facultyLabel, roleLabel, type FacultyId } from '@/lib/i18n';
import { academicYearToHebrew, currentHebrewYear } from '@/lib/hebrewYear';
import type { AppRole } from '@/lib/roles';
import { UnsavedChangesGuard, confirmLeave, useConfirmSave, useUnsavedChanges } from '@/lib/unsavedChanges';
import { majorCellText } from './studentCells';
import { PersonalDetailsCard } from './PersonalDetailsCard';
import { StudentEditModal } from './StudentEditModal';
import { ChatConversation } from '@/components/ChatConversation';
import { supervisorsText, semesterText } from '@/lib/projectCardInfo';
import { SeminarDateModal, SeminarOutcomeModal } from './SeminarsTab';
import { ImportedGradeEntry } from '@/app/supervisor/dashboard/ImportedGradeEntry';
import { SEMINAR_COLOR, formatSeminarDay, seminarHasStarted } from '@/lib/seminar';
import type { SeminarRow } from '@/lib/apiClient';

// Grade-average entry is narrower than the page's own role guard — originally
// confirmed with the user as exactly program_head/administrative_secretary/
// system_admin; grad_school_head and faculty_admin added later so they can
// enter averages too (server-side scope-checked to their own facultyId via
// withinCoordinatorScope, same as program_head). Plain 'coordinator' keeps
// the existing manual eligible/not-eligible buttons only, same as before
// this feature existed.
// Mirrors studentTrackController.ts's COMPLETED_COURSES_ROLES. Other roles
// that can open this page see the list read-only.
const COMPLETED_COURSES_ROLES: AppRole[] = ['coordinator', 'administrative_secretary', 'system_admin'];
// Who may change a milestone's due date from this page: the administrative
// coordinator (her change goes for approval, as everywhere else) and the
// roles above her, which apply it directly. Mirrors milestoneController.ts's
// updateMilestoneByCoordinator.
const DUE_DATE_ROLES: AppRole[] = ['administrative_secretary', 'faculty_admin', 'program_head', 'grad_school_head', 'system_admin'];
const DUE_DATE_DIRECT_ROLES: AppRole[] = ['faculty_admin', 'program_head', 'grad_school_head', 'system_admin'];

const THESIS_AVERAGE_ROLES: AppRole[] = ['program_head', 'administrative_secretary', 'grad_school_head', 'faculty_admin', 'system_admin'];

type StudentDetail = Awaited<ReturnType<typeof apiClient.getStudentDetail>>;

// More tabs are expected here later — add a key + label and a branch below.
type DetailTab = 'overview' | 'log' | 'messages';
const DETAIL_TABS: Array<{ key: DetailTab; icon: string; he: string; en: string }> = [
  { key: 'overview', icon: '📊', he: 'סקירה', en: 'Overview' },
  { key: 'log', icon: '📜', he: 'יומן אירועים', en: 'Event log' },
  { key: 'messages', icon: '💬', he: 'הודעות', en: 'Messages' },
];

const MILESTONE_STATUS_LABEL: Record<string, { he: string; en: string }> = {
  pending:               { he: 'טרם הוגש',      en: 'Not submitted yet' },
  submitted:             { he: 'הוגש, בבדיקה',  en: 'Submitted, under review' },
  rejected:              { he: 'נדחה',           en: 'Rejected' },
  supervisor_graded:     { he: 'צוין ע"י מנחה',  en: 'Graded by supervisor' },
  graded:                { he: 'צוין',           en: 'Graded' },
  coordinator_approved:  { he: 'אושר',           en: 'Approved' },
  examiners_assigned:    { he: 'בוחנים שובצו',   en: 'Examiners assigned' },
  examiner_graded:       { he: 'צוין ע"י בוחן',  en: 'Graded by examiner' },
  both_examiners_graded: { he: 'שני הבוחנים ציינו', en: 'Both examiners graded' },
  awaiting_defense_date: { he: 'ממתין למועד הגנה', en: 'Awaiting defense date' },
  date_conflict:         { he: 'התנגשות מועדים', en: 'Date conflict' },
  defense_date_coordinator: { he: 'ממתין לקביעת מועד ע״י הרכזת', en: 'Awaiting date from coordinator' },
  defense_date_set:      { he: 'מועד הגנה נקבע', en: 'Defense date set' },
  scheduled:             { he: 'מתוזמן',         en: 'Scheduled' },
  seminar_awaiting_date: { he: 'ממתין למועד סמינר', en: 'Awaiting seminar date' },
  seminar_scheduled:     { he: 'מועד סמינר נקבע', en: 'Seminar date set' },
  completed:             { he: 'הושלם',          en: 'Completed' },
};

function statusLabel(status: string, lang: 'he' | 'en'): string {
  return MILESTONE_STATUS_LABEL[status]?.[lang] ?? status;
}

// Falls back to today's real current Hebrew year (Rosh-Hashanah-accurate,
// not a rough "September" guess — see currentHebrewYear's comment) when the
// project has no academicYear recorded at all, which happens often since
// most project-creation paths don't reliably set that field.
function academicYearLabel(academicYear: string | null, lang: 'he' | 'en'): string {
  if (!academicYear) {
    const current = currentHebrewYear();
    return current ? `${current} (${lang === 'he' ? 'משוער לפי השנה הנוכחית' : 'estimated from the current year'})` : '—';
  }
  const hebrew = academicYearToHebrew(academicYear);
  return hebrew ? `${hebrew} (${academicYear})` : academicYear;
}

function formatDate(iso: string | null, lang: 'he' | 'en'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Why the student is listed as stuck / overdue: the headline first, then
 *  what the days are counted from. Empty when neither applies. */
function stageProgressText(p: StudentDetail['stageProgress'], dueDate: string | null, lang: 'he' | 'en'): string[] {
  if (!p || (!p.isStuck && !p.isOverdue)) return [];
  const he = lang === 'he';
  const lines: string[] = [];
  if (p.isStuck) {
    lines.push(he
      ? `⏳ תקוע/ה: ${p.daysInStage} ימים בשלב הנוכחי (מעל ${p.stuckAfterDays} ימים)`
      : `⏳ Stuck: ${p.daysInStage} days in the current stage (over ${p.stuckAfterDays})`);
  }
  if (p.isOverdue) lines.push(he ? `⚠️ באיחור: תאריך היעד ${formatDate(dueDate, lang)} עבר` : `⚠️ Overdue: the due date ${formatDate(dueDate, lang)} has passed`);
  if (p.isStuck && p.since) {
    const since = formatDate(p.since, lang);
    lines.push(p.sinceFrom === 'project_start'
      ? (he ? `נספר מתחילת הפרויקט (${since}), כי לא רשום מתי הסתיימה אבן הדרך הקודמת` : `Counted from the project start (${since}): no completion date is recorded for an earlier milestone`)
      : p.sinceFrom === 'previous_milestone'
        ? (he ? `נספר מסיום אבן הדרך הקודמת (${since})` : `Counted from the previous milestone's completion (${since})`)
        : (he ? `נספר מהכניסה לשלב (${since})` : `Counted from entering the stage (${since})`));
  }
  if (p.isStuck && !p.isOverdue && dueDate && new Date(dueDate).getTime() > new Date().getTime()) {
    lines.push(he ? 'תאריך היעד עוד לא עבר, ולכן לא מופיע/ה כ"באיחור"' : 'The due date has not passed yet, so this does not count as overdue');
  }
  return lines;
}

export function StudentDetailView({ studentId, back }: {
  studentId: string;
  /** Where "Back" goes — the list or report this was opened from. */
  back: { href: string; he: string; en: string };
}) {
  const { userData } = useAuth();
  const { lang } = useLanguage();
  const role = userData?.role as AppRole | undefined;
  const canSetAverage = !!role && THESIS_AVERAGE_ROLES.includes(role);
  const roles = [role, ...((userData?.roles ?? []) as AppRole[])].filter(Boolean) as AppRole[];
  const canEditCourses = roles.some((r) => COMPLETED_COURSES_ROLES.includes(r));

  const [data, setData] = useState<StudentDetail | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [error, setError] = useState('');
  const [eligibilityReason, setEligibilityReason] = useState('');
  const [savingEligibility, setSavingEligibility] = useState(false);
  const [averageInput, setAverageInput] = useState('');
  const [savingAverage, setSavingAverage] = useState(false);
  const [revokingReport, setRevokingReport] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [editingDetails, setEditingDetails] = useState(false);

  const [askSave, confirmSaveDialog] = useConfirmSave();

  // After a save it refreshes in place, so edits still open in another card
  // aren't thrown away.
  const loadDetail = async () => {
    if (!studentId) return;
    setError('');
    try {
      const res = await apiClient.getStudentDetail(studentId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת נתוני הסטודנט נכשלה' : 'Failed to load student data');
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; the data arrives after the awaited call
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId]);

  const savedAverage = data?.student?.thesisEligibility?.average != null ? String(data.student.thesisEligibility.average) : '';
  useUnsavedChanges(canSetAverage && averageInput.trim() !== savedAverage);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs the editable input to freshly-loaded server data (e.g. after loadDetail() re-fetches following a save) rather than leaving a stale value in place
    setAverageInput(savedAverage);
  }, [savedAverage]);

  const handleSetAverage = () => {
    const parsed = Number(averageInput);
    if (averageInput.trim() === '' || !Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      alert(lang === 'he' ? 'יש להזין ממוצע תקין בין 0 ל-100' : 'Enter a valid average between 0 and 100');
      return;
    }
    askSave(async () => {
      setSavingAverage(true);
      try {
        await apiClient.setStudentThesisAverage(studentId, parsed);
        await loadDetail();
      } catch (err) {
        alert(err instanceof Error ? err.message : lang === 'he' ? 'העדכון נכשל' : 'Update failed');
      } finally {
        setSavingAverage(false);
      }
    });
  };

  const handleRevokeReportLink = async () => {
    const ok = window.confirm(lang === 'he'
      ? 'לבטל את הקישור הנוכחי לדוח המסכם ולשלוח לסטודנט/ית קישור חדש?'
      : 'Revoke the current final report link and send the student a new one?');
    if (!ok) return;
    setRevokingReport(true);
    try {
      const res = await apiClient.revokeStudentFinalReportLinks(studentId);
      alert(lang === 'he'
        ? `הקישור בוטל. נשלחו ${res.reissued} קישורים חדשים.`
        : `Link revoked. ${res.reissued} new link(s) sent.`);
    } catch (err) {
      alert(err instanceof Error ? err.message : lang === 'he' ? 'הביטול נכשל' : 'Revoke failed');
    } finally {
      setRevokingReport(false);
    }
  };

  const handleSetEligibility = async (eligible: boolean) => {
    setSavingEligibility(true);
    try {
      await apiClient.setStudentThesisEligibility(studentId, eligible, eligibilityReason.trim() || undefined);
      setEligibilityReason('');
      await loadDetail();
    } catch (err) {
      alert(err instanceof Error ? err.message : lang === 'he' ? 'העדכון נכשל' : 'Update failed');
    } finally {
      setSavingEligibility(false);
    }
  };

  const student = data?.student ?? null;
  const showPersonal = !data?.personalDetailsInList;
  const project = data?.project ?? null;
  const currentMilestone = data?.currentMilestone ?? null;
  const submittedMilestones = data?.milestones ?? [];
  const milestoneRoadmap = data?.milestoneRoadmap ?? [];

  return (
    <DashboardShell
      title={lang === 'he' ? 'פרטי סטודנט' : 'Student Detail'}
      subtitle={student?.name || ''}
    >
      {confirmSaveDialog}
      {editingDetails && student && (
        <StudentEditModal
          studentId={student.id}
          track={student.track ?? null}
          onSaved={async () => { await loadDetail(); }}
          onClose={() => setEditingDetails(false)}
        />
      )}
      {/* After the edit window, so its question shows on top of it. */}
      <UnsavedChangesGuard />
      <Link href={back.href} className="text-sm font-medium text-administrative-coordinator-primary hover:underline">
        {lang === 'he' ? back.he : back.en}
      </Link>

      {loadingData && <p className="mt-4 text-sm text-administrative-coordinator-on-surface-variant" role="status" aria-live="polite">{lang === 'he' ? 'טוען…' : 'Loading…'}</p>}
      {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      {!loadingData && !error && student && (
        <div role="tablist" className="mt-4 flex flex-wrap gap-1.5">
          {DETAIL_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={activeTab === t.key}
              onClick={() => { if (t.key !== activeTab) confirmLeave(() => setActiveTab(t.key)); }}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                activeTab === t.key ? 'border-administrative-coordinator-primary bg-administrative-coordinator-primary text-administrative-coordinator-on-primary' : 'border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest text-administrative-coordinator-on-surface'
              }`}
            >
              {t.icon} {t[lang]}
            </button>
          ))}
        </div>
      )}

      {!loadingData && !error && student && activeTab === 'log' && (
        <div className="mt-4">
          <StudentLogTab studentId={student.id} />
        </div>
      )}

      {!loadingData && !error && student && activeTab === 'messages' && (
        <div className="mt-4">
          <StudentMessagesTab studentId={student.id} studentName={student.name} />
        </div>
      )}

      {!loadingData && !error && student && activeTab === 'overview' && (
        <div className="mt-4 grid gap-4">
          {data?.withdrawal && (
            <div role="status" className="rounded-administrative-coordinator border border-danger bg-danger-bg p-4 text-sm text-danger">
              <p className="font-semibold">⛔ {withdrawalLabel(data.withdrawal.kind, lang)} · {formatDate(data.withdrawal.at, lang)}{data.withdrawal.byName ? ` · ${data.withdrawal.byName}` : ''}</p>
              <p className="mt-1">
                {lang === 'he'
                  ? `הכניסה למערכת חסומה. ${data.withdrawal.projectFrozen ? 'הפרויקט/התזה מוקפאים באבן הדרך הנוכחית — אין תזכורות ואין חריגות.' : 'הפרויקט לא הוקפא (סטודנטים אחרים בקבוצה ממשיכים).'}`
                  : `Login is blocked. ${data.withdrawal.projectFrozen ? 'The project/thesis is frozen at its current milestone — no reminders, nothing turns overdue.' : 'The project was not frozen (other students in the group continue).'}`}
              </p>
              {data.withdrawal.reason && <p className="mt-1 whitespace-pre-wrap text-ink">{data.withdrawal.reason}</p>}
            </div>
          )}
          {/* What matters about the student first: the average so far, where
              they are now, and the courses behind their project. Personal
              details are in the Students Report (showPersonal covers staff
              who don't have that list). */}
          <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-lg font-semibold text-administrative-coordinator-on-surface">👤 {student.name}</p>
                {/* Thesis or project, at a glance. */}
                {(project?.kind || student.track) && (
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${(project?.kind ?? student.track) === 'thesis' ? 'bg-[#EFEBF6] text-[#6E5A99]' : 'bg-[#E9F0F5] text-[#3E6C8C]'}`}>
                    {(project?.kind ?? student.track) === 'thesis' ? (lang === 'he' ? '📘 תזה' : '📘 Thesis') : (lang === 'he' ? '🛠️ פרויקט' : '🛠️ Project')}
                  </span>
                )}
                {data?.withdrawal && (
                  <span className="rounded-full bg-danger-bg px-2.5 py-0.5 text-xs font-semibold text-danger">
                    {withdrawalLabel(data.withdrawal.kind, lang)}
                  </span>
                )}
              </div>
              {/* Staff who edit details in the Students Report can also edit
                  them here (the card itself is lower down for everyone else). */}
              {!showPersonal && (
                <button
                  type="button"
                  onClick={() => setEditingDetails(true)}
                  className="rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-xs font-semibold text-administrative-coordinator-on-surface hover:border-administrative-coordinator-primary hover:text-administrative-coordinator-primary"
                >
                  ✏️ {lang === 'he' ? 'עריכת פרטים' : 'Edit details'}
                </button>
              )}
            </div>
            <p className="mt-0.5 text-xs text-administrative-coordinator-on-surface-variant">
              {[
                student.facultyId ? facultyLabel(student.facultyId as FacultyId, lang) : null,
                student.degreeType ? (student.degreeType === 'masters' ? (lang === 'he' ? 'תואר שני' : "Master's") : (lang === 'he' ? 'תואר ראשון' : "Bachelor's")) : null,
                majorCellText(student, lang) === '—' ? null : majorCellText(student, lang),
                project ? null : semesterText(student.startSemester, lang).replace(':', lang === 'he' ? ' התחלה:' : ' (start):'),
                student.yearOfStudy ? `${lang === 'he' ? 'שנה' : 'Year'} ${student.yearOfStudy}${student.yearOfStudyDerived ? (lang === 'he' ? ' (לפי שנת ההתחלה)' : ' (from start year)') : ''}` : null,
              ].filter(Boolean).join(' · ')}
            </p>
            {/* The project/thesis, merged into the header on a tinted panel. */}
            <div className="mt-4 rounded-lg bg-administrative-coordinator-primary/5 p-4 ring-1 ring-administrative-coordinator-primary/15">
              {project ? (
                <>
                  <p className="text-xs font-medium text-administrative-coordinator-on-surface-variant">📁 {lang === 'he' ? 'שם התזה/הפרויקט' : 'Thesis/project title'}</p>
                  <p className="mt-0.5 text-base font-semibold text-administrative-coordinator-on-surface">{(lang === 'he' ? project.titleHe : project.titleEn) || '—'}</p>
                  <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className="text-xs text-administrative-coordinator-on-surface-variant">👨‍🏫 {(project.supervisorNames?.length ?? 0) > 1 ? (lang === 'he' ? 'מנחים' : 'Supervisors') : (lang === 'he' ? 'מנחה' : 'Supervisor')}</dt>
                      <dd className="font-medium text-administrative-coordinator-on-surface">{supervisorsText(project.supervisorNames, project.supervisorName, lang).replace(/^👨‍🏫 [^:]+: /, '')}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-administrative-coordinator-on-surface-variant">🎓 {lang === 'he' ? 'שנת לימודים' : 'Year of study'}</dt>
                      <dd className="font-medium text-administrative-coordinator-on-surface" title={student.yearOfStudyDerived ? (lang === 'he' ? 'מחושב לפי שנת ההתחלה' : 'Counted from the start year') : undefined}>
                        {student.yearOfStudy ?? '—'}{student.yearOfStudyDerived && student.yearOfStudy ? (lang === 'he' ? ' (לפי שנת ההתחלה)' : ' (from start year)') : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-administrative-coordinator-on-surface-variant">📆 {lang === 'he' ? 'תחילת הלימודים' : 'Studies started'}</dt>
                      <dd className="font-medium text-administrative-coordinator-on-surface">
                        {academicYearLabel(student.studiesStartYear ?? project.academicYear, lang)} · {semesterText(student.startSemester, lang)}
                        {student.startSemesterIsDefault ? (lang === 'he' ? ' (ברירת מחדל)' : ' (default)') : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-administrative-coordinator-on-surface-variant">📅 {lang === 'he' ? 'תאריך תחילת הפרויקט' : 'Project start date'}</dt>
                      <dd className="font-medium text-administrative-coordinator-on-surface">{formatDate(project.projectStartDate ?? null, lang)}</dd>
                    </div>
                  </dl>
                </>
              ) : (
                <p className="text-sm text-administrative-coordinator-on-surface-variant">📁 {lang === 'he' ? 'הסטודנט אינו רשום כרגע לפרויקט/תזה' : 'Student is not currently enrolled in a project/thesis'}</p>
              )}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg bg-administrative-coordinator-surface-container-low p-4">
                <p className="text-xs font-medium text-administrative-coordinator-on-surface-variant">📊 {lang === 'he' ? 'ממוצע ציונים עד כה' : 'Average grade so far'}</p>
                <p className="mt-1 text-2xl font-bold text-administrative-coordinator-on-surface">{data?.averageGrade ?? '—'}</p>
                <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
                  {data?.gradedCount
                    ? (lang === 'he' ? `לפי ${data.gradedCount === 1 ? 'אבן דרך אחת' : `${data.gradedCount} אבני דרך`} עם ציון` : `From ${data.gradedCount} graded milestone${data.gradedCount === 1 ? '' : 's'}`)
                    : (lang === 'he' ? 'עדיין אין ציונים באבני הדרך' : 'No milestone has been graded yet')}
                </p>
              </div>
              <div className="rounded-lg bg-administrative-coordinator-surface-container-low p-4">
                <p className="text-xs font-medium text-administrative-coordinator-on-surface-variant">📍 {lang === 'he' ? 'אבן דרך נוכחית' : 'Current Milestone'}</p>
                <p className="mt-1 text-lg font-bold text-administrative-coordinator-on-surface">
                  {currentMilestone ? (lang === 'he' ? currentMilestone.nameHe : currentMilestone.nameEn) : '—'}
                </p>
                <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
                  {currentMilestone
                    ? `${statusLabel(currentMilestone.status, lang)} · ${lang === 'he' ? 'תאריך יעד:' : 'Due:'} ${formatDate(currentMilestone.dueDate, lang)}`
                    : project ? (lang === 'he' ? 'אין אבן דרך פעילה' : 'No active milestone') : (lang === 'he' ? 'הסטודנט/ית עדיין לא בפרויקט/תזה' : 'Not in a project/thesis yet')}
                </p>
                {stageProgressText(data?.stageProgress, currentMilestone?.dueDate ?? null, lang).map((line, i) => (
                  <p key={line} className={i === 0 ? 'mt-2 text-sm font-semibold text-danger' : 'mt-0.5 text-xs text-administrative-coordinator-on-surface-variant'}>{line}</p>
                ))}
              </div>
            </div>
          </div>

          {/* Visual roadmap — the whole track at a glance: what's done, what's
              current, and what's still ahead. Read-only view of the same
              component the student/supervisor dashboards use; viewerRole is
              deliberately a string that matches none of MilestoneTimeline's
              action-granting role lists, so its own grade/date/schedule actions
              don't render. This page adds its own inside each card instead
              (renderExtra): the due-date change, and on the seminar milestone
              its date plus performed / not performed. */}
          {project && milestoneRoadmap.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold text-administrative-coordinator-on-surface">🗺️ {lang === 'he' ? 'מסלול אבני הדרך' : 'Milestone Roadmap'}</p>
              <MilestoneTimeline
                milestones={milestoneRoadmap as unknown as MilestoneData[]}
                viewerRole="coordinator_readonly"
                projectId={project.id}
                enableFilePreview
                renderExtra={(m) => {
                  const canDue = roles.some((r) => DUE_DATE_ROLES.includes(r));
                  const seminar = m as unknown as RoadmapSeminar;
                  const canSeminar = !!seminar.seminarScheduling && roles.some((r) => r === 'administrative_secretary' || r === 'system_admin');
                  const manual = m as unknown as RoadmapManual;
                  const canManual = !!manual.manualCompletion;
                  if (!canDue && !canSeminar && !canManual) return null;
                  return (
                    <div className="mt-3 grid gap-2 border-t border-administrative-coordinator-outline-variant pt-3">
                      {canSeminar && (
                        <SeminarInline
                          seminar={seminar}
                          row={{
                            milestoneId: seminar.id, projectId: project.id,
                            projectTitleHe: project.titleHe, projectTitleEn: project.titleEn,
                            facultyId: '', major: '', nameHe: seminar.nameHe ?? '', nameEn: seminar.nameEn ?? '',
                            status: seminar.status, students: [{ id: student.id, name: student.name }],
                            supervisorName: project.supervisorName ?? '', schedule: seminar.seminarSchedule ?? null,
                            attempts: [], contactRequests: [],
                          }}
                          onSaved={loadDetail}
                        />
                      )}
                      {canDue && (
                        <DueDateInline
                          milestone={m as unknown as RoadmapDue}
                          needsApproval={!roles.some((r) => DUE_DATE_DIRECT_ROLES.includes(r))}
                          onSaved={loadDetail}
                        />
                      )}
                      {canManual && <ManualCompletionInline milestone={manual} onSaved={loadDetail} />}
                    </div>
                  );
                }}
              />
            </div>
          )}

          {/* Submitted milestones + grades */}
          <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
            <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📤 {lang === 'he' ? 'אבני דרך שהוגשו' : 'Submitted Milestones'}</p>
            {submittedMilestones.length === 0 ? (
              <p className="mt-2 text-sm text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'הסטודנט טרם הגיש אבני דרך' : 'The student has not submitted any milestones yet'}</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[560px] text-start text-sm">
                  <thead>
                    <tr className="border-b border-administrative-coordinator-outline-variant text-xs text-administrative-coordinator-on-surface-variant">
                      <th className="px-2 py-1.5 text-start font-medium">{lang === 'he' ? 'אבן דרך' : 'Milestone'}</th>
                      <th className="px-2 py-1.5 text-start font-medium">{lang === 'he' ? 'הוגש בתאריך' : 'Submitted'}</th>
                      <th className="px-2 py-1.5 text-start font-medium">{lang === 'he' ? 'סטטוס' : 'Status'}</th>
                      <th className="px-2 py-1.5 text-start font-medium">{lang === 'he' ? 'ציון' : 'Grade'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submittedMilestones.map((m) => (
                      <tr key={m.id} className="border-b border-administrative-coordinator-outline-variant last:border-b-0">
                        <td className="px-2 py-1.5 text-administrative-coordinator-on-surface">{lang === 'he' ? m.nameHe : m.nameEn}</td>
                        <td className="px-2 py-1.5 text-administrative-coordinator-on-surface">{formatDate(m.submittedAt, lang)}</td>
                        <td className="px-2 py-1.5 text-administrative-coordinator-on-surface">{statusLabel(m.status, lang)}</td>
                        <td className="px-2 py-1.5 font-semibold text-administrative-coordinator-on-surface">
                          {m.finalGrade !== null ? `${m.finalGrade}${m.gradeApproved ? ' ✅' : ''}` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Lower on the page, after the milestones (as asked). Completed courses — what project prerequisites are checked
              against when the student browses/applies. */}
          <CompletedCoursesCard
            key={`${student.id}-${JSON.stringify(student.completedCourses)}`}
            studentId={student.id}
            initial={student.completedCourses}
            suggestions={student.prerequisiteSubjects}
            required={project?.prerequisites ?? []}
            hasProject={!!project}
            canEdit={canEditCourses}
            onSaved={loadDetail}
          />

          {/* Thesis/project track — see server/src/config/studentTrack.ts */}
          {(student.trackPolicy === 'coordinator_gated' || showPersonal) && (
          <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
            <p className="text-sm font-semibold text-administrative-coordinator-on-surface">🧭 {lang === 'he' ? 'מסלול (תזה/פרויקט)' : 'Track (Thesis/Project)'}</p>
            {student.trackPolicy === 'coordinator_gated' ? (
              <>
                <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">
                  {lang === 'he' ? 'זכאות לתזה כרגע:' : 'Currently thesis-eligible:'}{' '}
                  <span className={student.thesisEligibility?.eligible ? 'text-success' : 'text-danger'}>
                    {student.thesisEligibility?.eligible ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No')}
                  </span>
                  {student.thesisEligibility?.method === 'average' && student.thesisEligibility.average != null && (
                    <span className="text-administrative-coordinator-on-surface-variant">
                      {' '}
                      ({lang === 'he' ? 'ממוצע' : 'average'} {student.thesisEligibility.average} {student.thesisEligibility.eligible ? '≥' : '<'} {student.thesisEligibility.threshold ?? ''})
                    </span>
                  )}
                </p>

                {canSetAverage && (
                  <div className="mt-3 rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low p-3">
                    <p className="text-xs font-medium text-administrative-coordinator-on-surface">
                      {lang === 'he' ? '📊 ממוצע ציונים' : '📊 Grade average'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-administrative-coordinator-on-surface-variant">
                      {lang === 'he'
                        ? 'מוזן ידנית כרגע — בעתיד יגיע אוטומטית מהמכלול. מעל הסף הסטודנט/ית זכאי/ת לבחור בין תזה לפרויקט; מתחתיו נשאר/ת קבוע/ה על פרויקט.'
                        : "Entered manually for now — will come automatically from Michlol in the future. At or above the threshold the student may choose thesis or project; below it, they stay fixed on project."}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="any"
                        value={averageInput}
                        onChange={(e) => setAverageInput(e.target.value)}
                        placeholder={lang === 'he' ? 'ממוצע (0-100)' : 'Average (0-100)'}
                        className="w-32 rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingAverage}
                        onClick={handleSetAverage}
                        className="rounded-lg bg-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-on-primary hover:opacity-90 disabled:opacity-60"
                      >
                        {savingAverage ? '…' : lang === 'he' ? 'שמור' : 'Save'}
                      </button>
                    </div>
                  </div>
                )}

                <p className="mt-3 text-sm text-administrative-coordinator-on-surface-variant">
                  {lang === 'he' ? 'מסלול שנבחר:' : 'Chosen track:'}{' '}
                  {student.track
                    ? `${student.track === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : (lang === 'he' ? 'פרויקט' : 'Project')}${student.trackLocked ? ' 🔒' : ''}`
                    : (lang === 'he' ? 'טרם נבחר' : 'Not chosen yet')}
                </p>
                {/* Manual eligible/not-eligible buttons are for roles without
                    grade-average entry (plain 'coordinator' — see
                    THESIS_AVERAGE_ROLES above). For canSetAverage roles,
                    saving the average already derives eligibility via
                    setThesisEligibilityFromAverage, so a manual override
                    here would be redundant and confusing. */}
                {!canSetAverage && (
                  <>
                    <input
                      value={eligibilityReason}
                      onChange={(e) => setEligibilityReason(e.target.value)}
                      placeholder={lang === 'he' ? 'סיבה (אופציונלי)' : 'Reason (optional)'}
                      className="mt-2 w-full rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none"
                    />
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        disabled={savingEligibility}
                        onClick={() => askSave(() => handleSetEligibility(true))}
                        className="rounded-lg bg-success px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                      >
                        {lang === 'he' ? 'סמן כזכאי/ת לתזה' : 'Mark thesis-eligible'}
                      </button>
                      <button
                        type="button"
                        disabled={savingEligibility}
                        onClick={() => askSave(() => handleSetEligibility(false))}
                        className="rounded-lg bg-danger px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                      >
                        {lang === 'he' ? 'סמן כלא זכאי/ת' : 'Mark not eligible'}
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">
                {student.trackPolicy === 'signup_choice'
                  ? (lang === 'he'
                    ? `מסלול: ${student.track === 'thesis' ? 'תזה' : 'פרויקט'} (נבחר בהרשמה, נעול)`
                    : `Track: ${student.track === 'thesis' ? 'Thesis' : 'Project'} (chosen at signup, locked)`)
                  : (lang === 'he' ? 'מסלול: פרויקט בלבד (אין אפשרות תזה בתוכנית זו)' : 'Track: Project only (no thesis option in this program)')}
              </p>
            )}
          </div>
          )}

          {/* The latest entries of the event log, so changes are visible
              without opening the log tab. */}
          <RecentEventsCard studentId={student.id} onShowAll={() => confirmLeave(() => setActiveTab('log'))} />

          {data?.canSetWithdrawal && (
            <WithdrawalCard studentId={student.id} withdrawal={data.withdrawal ?? null} onChanged={loadDetail} />
          )}

          {/* Final report link — revoke (e.g. emailed to a wrong address)
              and send the student a fresh one. Only once a link exists. */}
          {data?.finalReport?.hasLink && data.finalReport.canRevoke && (
            <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
              <p className="text-sm font-semibold text-administrative-coordinator-on-surface">🎓 {lang === 'he' ? 'קישור לדוח המסכם' : 'Final report link'}</p>
              <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">
                {lang === 'he'
                  ? 'אם הקישור נשלח לכתובת שגויה או דלף, אפשר לבטל אותו. הקישור הישן יפסיק לעבוד מיד, והסטודנט/ית יקבל/תקבל קישור חדש במייל ובלוח הבקרה.'
                  : 'If the link was sent to a wrong address or leaked, revoke it. The old link stops working immediately and the student gets a new one by email and on their dashboard.'}
              </p>
              <button
                type="button"
                disabled={revokingReport}
                onClick={handleRevokeReportLink}
                className="mt-3 rounded-lg bg-danger px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {revokingReport ? '…' : lang === 'he' ? 'בטל קישור ושלח חדש' : 'Revoke link and send a new one'}
              </button>
            </div>
          )}

          {showPersonal && <PersonalDetailsCard student={student} onSaved={loadDetail} />}

          {/* Communication */}
          {showPersonal && (
          <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
            <p className="text-sm font-semibold text-administrative-coordinator-on-surface">☎️ {lang === 'he' ? 'פרטי התקשרות' : 'Communication'}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {student.email ? (
                <a href={`mailto:${student.email}`} dir="ltr" className="flex items-center gap-1.5 rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-2 text-sm text-administrative-coordinator-on-surface hover:border-administrative-coordinator-primary hover:text-administrative-coordinator-primary">
                  ✉️ {student.email}
                </a>
              ) : (
                <p className="text-sm italic text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'לא הוגדר אימייל' : 'No email on file'}</p>
              )}
              {student.phoneNumber ? (
                <a href={`tel:${student.phoneNumber}`} dir="ltr" className="flex items-center gap-1.5 rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-2 text-sm text-administrative-coordinator-on-surface hover:border-administrative-coordinator-primary hover:text-administrative-coordinator-primary">
                  📞 {student.phoneNumber}
                </a>
              ) : (
                <p className="text-sm italic text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'לא הוגדר טלפון' : 'No phone number on file'}</p>
              )}
            </div>
          </div>
          )}
        </div>
      )}

      {!loadingData && !error && !student && (
        <p className="mt-4 text-sm text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'הסטודנט לא נמצא' : 'Student not found'}</p>
      )}
    </DashboardShell>
  );
}

/** The staff member's own direct conversation with this student — the same
 *  thread as the Chats tab on /notifications (including messages sent from
 *  the Students Report's "Send message"), embedded instead of linked. */
type TimelineEvent = Awaited<ReturnType<typeof apiClient.getStudentTimeline>>['events'][number];

function withdrawalLabel(kind: 'withdrew' | 'stopped_studies', lang: 'he' | 'en'): string {
  return kind === 'withdrew' ? (lang === 'he' ? 'פרש/ה' : 'Withdrew') : (lang === 'he' ? 'הפסיק/ה לימודים' : 'Stopped studies');
}

/** The 5 newest log events on the overview, with a way into the full log. */
interface RoadmapSeminar {
  id: string; status: string; nameHe?: string; nameEn?: string;
  seminarScheduling?: boolean;
  seminarSchedule?: SeminarRow['schedule'];
}

/** Inside the seminar milestone's own card on the student page: its date
 *  with the same set/change dialog the seminar calendar uses, "performed",
 *  and once the seminar time has started "not performed" (SeminarsTab.tsx).
 *  Not performed goes straight to picking a new date, as on that screen. */
function SeminarInline({ seminar, row, onSaved }: { seminar: RoadmapSeminar; row: SeminarRow; onSaved: () => Promise<void> | void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [dateOpen, setDateOpen] = useState<SeminarRow | null>(null);
  const [outcome, setOutcome] = useState<boolean | null | undefined>(undefined);
  // Re-checked every 30s so the performed / not-performed buttons appear
  // once the seminar time arrives, as on the seminar calendar.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const slot = seminar.seminarSchedule ?? null;
  const awaiting = seminar.status === 'seminar_awaiting_date';
  const scheduled = seminar.status === 'seminar_scheduled';
  const started = scheduled && seminarHasStarted(slot, now);
  const done = !awaiting && !scheduled && !!slot;

  return (
    <div className="rounded-lg p-3" style={{ backgroundColor: `${SEMINAR_COLOR}0F` }}>
      <p className="text-xs font-semibold" style={{ color: SEMINAR_COLOR }}>📅 {he ? 'מועד הסמינר' : 'Seminar date'}</p>
      {slot?.date ? (
        <p className="mt-0.5 text-sm">
          <strong>{formatSeminarDay(slot.date, lang)}</strong> {he ? 'בשעה' : 'at'} <strong>{slot.time}</strong>
          {slot.location ? ` · ${slot.location}` : ''}
        </p>
      ) : (
        <p className="mt-0.5 text-sm text-administrative-coordinator-on-surface-variant">{he ? 'טרם נקבע מועד' : 'No date set yet'}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {(awaiting || (scheduled && !started)) && (
          <button
            type="button"
            onClick={() => setDateOpen(row)}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
            style={{ backgroundColor: SEMINAR_COLOR }}
          >
            {awaiting ? (he ? '📅 קביעת מועד' : '📅 Set date') : (he ? '✏️ שינוי מועד' : '✏️ Change date')}
          </button>
        )}
        {/* Before the booked time too: the talk may have been held earlier.
            The dialog says so before anything is saved. */}
        {scheduled && !started && (
          <button type="button" onClick={() => setOutcome(true)} className="rounded-lg bg-success px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90">
            ✅ {he ? 'אישור ביצוע' : 'Confirm performed'}
          </button>
        )}
        {started && (
          <>
            <button type="button" onClick={() => setOutcome(true)} className="rounded-lg bg-success px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90">
              ✅ {he ? 'הסמינר בוצע' : 'Performed'}
            </button>
            <button type="button" onClick={() => setOutcome(false)} className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90">
              ✗ {he ? 'הסמינר לא בוצע' : 'Not performed'}
            </button>
          </>
        )}
      </div>
      {scheduled && !started && slot?.time && (
        <p className="mt-1.5 text-xs text-administrative-coordinator-on-surface-variant">
          🕐 {he ? 'הסמינר התקיים לפני המועד? אפשר לאשר ביצוע כבר עכשיו. "לא בוצע" ייפתח במועד הסמינר.' : 'Held before the booked date? You can confirm it now. "Not performed" opens at the seminar time.'}
        </p>
      )}
      {!awaiting && !scheduled && (
        <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
          {done
            ? (he ? 'הסמינר הושלם.' : 'The seminar is done.')
            : (he ? 'הסטודנט/ית עוד לא הגיע/ה לשלב קביעת מועד הסמינר (ממתין לאישור המנחה).' : 'The student has not reached the seminar-date stage yet (waiting for the supervisor).')}
        </p>
      )}
      {dateOpen && (
        <SeminarDateModal
          seminar={dateOpen}
          options={[]}
          initialDate={dateOpen.schedule?.date ?? ''}
          today=""
          onClose={() => setDateOpen(null)}
          onSaved={onSaved}
        />
      )}
      {outcome !== undefined && (
        <SeminarOutcomeModal
          seminar={row}
          choice={outcome}
          onClose={() => setOutcome(undefined)}
          onSaved={async (performed) => {
            setOutcome(undefined);
            await onSaved();
            // Not performed means a new date is mandatory — go straight to it.
            if (!performed) setDateOpen({ ...row, status: 'seminar_awaiting_date', schedule: null });
          }}
        />
      )}
    </div>
  );
}

interface RoadmapDue {
  id: string; status: string; nameHe?: string | null; nameEn?: string | null;
  dueDate: string | null; order?: number;
}

/** Inside each milestone's own card: change its due date while it still
 *  waits on the student (not yet submitted, or returned). Same server rules
 *  as the coordinator's own date edit: the administrative coordinator's
 *  change needs a reason and goes for approval; higher roles apply it at once. */
function DueDateInline({ milestone: m, needsApproval, onSaved }: { milestone: RoadmapDue; needsApproval: boolean; onSaved: () => Promise<void> | void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useUnsavedChanges(editing && !!date);

  const editable = m.status === 'pending' || m.status === 'rejected';
  if (!editable && !notice) return null;

  const toInput = (iso: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  };
  const save = async () => {
    if (!date) { setError(he ? 'יש לבחור תאריך.' : 'Pick a date.'); return; }
    if (needsApproval && !reason.trim()) { setError(he ? 'יש לכתוב סיבה לשינוי.' : 'Please write a reason for the change.'); return; }
    setSaving(true); setError('');
    try {
      const res = await apiClient.updateMilestoneDueDate(m.id, { dueDate: `${date}T12:00:00`, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setEditing(false);
      setNotice(res.pendingApproval
        ? (he ? 'הבקשה לשינוי התאריך נשלחה לאישור.' : 'The date change was sent for approval.')
        : (he ? 'תאריך היעד עודכן והסטודנט/ית קיבל/ה הודעה.' : 'The due date was updated and the student was notified.'));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'עדכון התאריך נכשל.' : 'Could not update the date.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {notice && <p className="mb-2 rounded-md bg-success-bg px-3 py-1.5 text-xs text-success" role="status">{notice}</p>}
      {editable && !editing && (
        <button
          type="button"
          onClick={() => { setEditing(true); setDate(toInput(m.dueDate)); setReason(''); setError(''); setNotice(''); }}
          className="rounded-md border border-administrative-coordinator-outline-variant px-2.5 py-1 text-xs font-medium hover:border-administrative-coordinator-primary"
        >
          🗓️ {he ? 'שינוי תאריך יעד' : 'Change due date'}
        </button>
      )}
      {editing && (
        <div className="grid gap-2 rounded-lg bg-administrative-coordinator-surface-container-low p-3">
          <label className="text-xs font-medium">
            {he ? 'תאריך יעד חדש' : 'New due date'}
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block rounded-md border border-administrative-coordinator-outline-variant bg-white px-2 py-1 text-sm" />
          </label>
          <label className="text-xs font-medium">
            {he ? (needsApproval ? 'סיבה (חובה — השינוי נשלח לאישור)' : 'סיבה (לא חובה)') : (needsApproval ? 'Reason (required — the change goes for approval)' : 'Reason (optional)')}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 block w-full rounded-md border border-administrative-coordinator-outline-variant bg-white px-2 py-1 text-sm" />
          </label>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={saving} onClick={save} className="rounded-lg bg-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">
              {saving ? '…' : needsApproval ? (he ? 'שליחה לאישור' : 'Send for approval') : (he ? 'שמירה' : 'Save')}
            </button>
            <button type="button" disabled={saving} onClick={() => setEditing(false)} className="rounded-lg border border-administrative-coordinator-outline-variant px-3 py-1.5 text-sm">
              {he ? 'ביטול' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

type RoadmapManual = StudentDetail['milestoneRoadmap'][number];

/** Inside a milestone's own card: mark it completed when the student finished
 *  it outside the system (with its grade, if known), or take that back. The
 *  server decides when each is allowed (services/manualCompletion.ts). */
function ManualCompletionInline({ milestone: m, onSaved }: { milestone: RoadmapManual; onSaved: () => Promise<void> | void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [grade, setGrade] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useUnsavedChanges(editing && (!!reason.trim() || !!grade.trim()));

  const { canComplete = false, canUndo = false, takesGrade = false } = m.manualCompletion ?? {};
  const showGrade = !!m.importedAsDone && !m.importedApprovalOnly;
  if (!canComplete && !canUndo && !showGrade) return null;

  const save = async () => {
    if (!reason.trim()) { setError(he ? 'יש לכתוב סיבה לשינוי.' : 'Please write a reason for the change.'); return; }
    const n = Number(grade);
    const withGrade = canComplete && takesGrade && grade.trim() !== '';
    if (withGrade && (!Number.isFinite(n) || n < 0 || n > 100)) { setError(he ? 'יש להזין ציון בין 0 ל-100.' : 'Enter a grade from 0 to 100.'); return; }
    setSaving(true); setError('');
    try {
      await apiClient.adminOverrideMilestone(m.id, { reason: reason.trim(), completed: canComplete, ...(withGrade ? { grade: n } : {}) });
      setEditing(false);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה.' : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-2">
      {showGrade && <ImportedGradeEntry key={String(m.finalGrade)} milestoneId={m.id} finalGrade={m.finalGrade} lang={lang} onSaved={onSaved} />}
      {(canComplete || canUndo) && !editing && (
        <button
          type="button"
          onClick={() => { setEditing(true); setReason(''); setGrade(''); setError(''); }}
          className="justify-self-start rounded-md border border-administrative-coordinator-outline-variant px-2.5 py-1 text-xs font-medium hover:border-administrative-coordinator-primary"
        >
          {canComplete ? (he ? '✅ סימון כהושלמה' : '✅ Mark completed') : (he ? '↩️ ביטול הסימון כהושלמה' : '↩️ Undo mark completed')}
        </button>
      )}
      {editing && (
        <div className="grid gap-2 rounded-lg bg-administrative-coordinator-surface-container-low p-3">
          <p className="text-sm">
            {canComplete
              ? (he ? 'לאבן דרך שהושלמה מחוץ למערכת. הסטודנט/ית יעבור/תעבור לאבן הדרך הבאה.' : 'For a milestone finished outside the system. The student moves to the next milestone.')
              : (he ? 'הסטודנט/ית יחזור/תחזור לאבן הדרך הזו, וציון שהוזן ידנית יימחק.' : 'The student goes back to this milestone, and a grade entered by hand is removed.')}
          </p>
          {canComplete && takesGrade && (
            <label className="text-xs font-medium">
              {he ? 'ציון 0–100 (אפשר להזין גם אחר כך)' : 'Grade 0–100 (can be entered later)'}
              <input type="number" min={0} max={100} inputMode="numeric" value={grade} onChange={(e) => setGrade(e.target.value)} className="mt-1 block w-28 rounded-md border border-administrative-coordinator-outline-variant bg-white px-2 py-1 text-sm" />
            </label>
          )}
          <label className="text-xs font-medium">
            {he ? 'סיבה (חובה)' : 'Reason (required)'}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 block w-full rounded-md border border-administrative-coordinator-outline-variant bg-white px-2 py-1 text-sm" />
          </label>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={saving} onClick={save} className="rounded-lg bg-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">
              {saving ? '…' : he ? 'שמירה' : 'Save'}
            </button>
            <button type="button" disabled={saving} onClick={() => setEditing(false)} className="rounded-lg border border-administrative-coordinator-outline-variant px-3 py-1.5 text-sm">
              {he ? 'ביטול' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function RecentEventsCard({ studentId, onShowAll }: { studentId: string; onShowAll: () => void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiClient.getStudentTimeline(studentId)
      .then((res) => { if (!cancelled) setEvents(res.events); })
      .catch(() => { if (!cancelled) setEvents([]); });
    return () => { cancelled = true; };
  }, [studentId]);
  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📜 {he ? 'אירועים ושינויים אחרונים' : 'Latest events and changes'}</p>
        <button type="button" onClick={onShowAll} className="text-xs font-semibold text-administrative-coordinator-primary hover:underline">
          {he ? 'ליומן המלא ←' : 'Full log →'}
        </button>
      </div>
      {!events ? (
        <p className="mt-2 text-sm text-administrative-coordinator-on-surface-variant">{he ? 'טוען…' : 'Loading…'}</p>
      ) : events.length === 0 ? (
        <p className="mt-2 text-sm text-administrative-coordinator-on-surface-variant">{he ? 'עדיין אין אירועים בתיק' : 'No events yet'}</p>
      ) : (
        <ul className="mt-2 grid gap-1.5">
          {events.slice(0, 5).map((e) => (
            <li key={e.id} className="text-sm text-administrative-coordinator-on-surface">
              <span className="text-xs text-administrative-coordinator-on-surface-variant">{e.at ? new Date(e.at).toLocaleDateString(he ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</span>
              {' · '}<span className="font-semibold">{he ? e.labelHe : e.labelEn}</span>
              {(he ? e.milestoneNameHe : e.milestoneNameEn) && <span> · {he ? e.milestoneNameHe : e.milestoneNameEn}</span>}
              {e.change && <span dir="ltr" className="ms-1 text-administrative-coordinator-on-surface-variant">({e.change})</span>}
              {e.actorName && <span className="text-xs text-administrative-coordinator-on-surface-variant"> · {e.actorName}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Mark the student as withdrew / stopped studies, or undo it — see
 *  server/src/controllers/studentWithdrawalController.ts. */
function WithdrawalCard({ studentId, withdrawal, onChanged }: {
  studentId: string;
  withdrawal: NonNullable<StudentDetail['withdrawal']> | null;
  onChanged: () => Promise<void> | void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [kind, setKind] = useState<'withdrew' | 'stopped_studies'>('withdrew');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const mark = async () => {
    const ok = window.confirm(he
      ? `לסמן את הסטודנט/ית כ"${withdrawalLabel(kind, 'he')}"? הכניסה למערכת תיחסם והפרויקט/התזה יוקפאו באבן הדרך הנוכחית. אפשר לבטל בהמשך.`
      : `Mark the student as "${withdrawalLabel(kind, 'en')}"? Their login will be blocked and the project/thesis frozen at its current milestone. This can be undone.`);
    if (!ok) return;
    setBusy(true); setError('');
    try {
      await apiClient.setStudentWithdrawal(studentId, kind, reason.trim() || undefined);
      setReason('');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'העדכון נכשל' : 'Update failed');
    } finally { setBusy(false); }
  };

  const undo = async () => {
    const ok = window.confirm(he
      ? 'להחזיר את הסטודנט/ית ללימודים? הכניסה תיפתח, הפרויקט ימשיך מאותה אבן דרך ותאריכי היעד הפתוחים יידחו בזמן שהיה מוקפא.'
      : 'Return the student to studies? Login reopens, the project continues from the same milestone and open due dates move forward by the frozen time.');
    if (!ok) return;
    setBusy(true); setError('');
    try {
      const res = await apiClient.clearStudentWithdrawal(studentId);
      if (!res.signInRestored) {
        alert(he ? 'הסימון בוטל, אך החשבון נעול מסיבת אבטחה — מנהל המערכת צריך לשחרר אותו.' : 'Undone, but the account is locked for a security reason — the system admin must release it.');
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'העדכון נכשל' : 'Update failed');
    } finally { setBusy(false); }
  };

  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      <p className="text-sm font-semibold text-administrative-coordinator-on-surface">🚪 {he ? 'סטטוס לימודים' : 'Study status'}</p>
      {withdrawal ? (
        <>
          <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">
            {he ? 'מסומן/ת כ:' : 'Marked as:'} <span className="font-semibold text-danger">{withdrawalLabel(withdrawal.kind, lang)}</span>
          </p>
          <button type="button" disabled={busy} onClick={undo} className="mt-3 rounded-lg bg-success px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60">
            {busy ? '…' : he ? '↩ החזרה ללימודים (ביטול הסימון)' : '↩ Back to studies (undo)'}
          </button>
        </>
      ) : (
        <>
          <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
            {he ? 'סימון חוסם את הכניסה של הסטודנט/ית ומקפיא את הפרויקט/התזה באבן הדרך הנוכחית. בדוחות יופיע אם פרש/ה או הפסיק/ה לימודים.' : 'Marking blocks the student’s login and freezes the project/thesis at its current milestone. Reports show whether they withdrew or stopped studies.'}
          </p>
          <div className="mt-3 flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label={he ? 'סיבה' : 'Kind'}>
            {(['withdrew', 'stopped_studies'] as const).map((k) => (
              <label key={k} className="inline-flex items-center gap-1.5 text-administrative-coordinator-on-surface">
                <input type="radio" name="withdrawal-kind" checked={kind === k} onChange={() => setKind(k)} />
                {withdrawalLabel(k, lang)}
              </label>
            ))}
          </div>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder={he ? 'הערה / סיבה (לא חובה)' : 'Note / reason (optional)'}
            className="mt-2 w-full rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none"
          />
          <button type="button" disabled={busy} onClick={mark} className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60">
            {busy ? '…' : he ? 'סמן/י' : 'Mark'}
          </button>
        </>
      )}
      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}

const LOG_TONE: Record<string, string> = {
  milestone_rejected: 'bg-danger',
  final_grade_rejected: 'bg-danger',
  grade_override_rejected: 'bg-danger',
  exceptional_action_rejected: 'bg-danger',
  deadline_overridden: 'bg-amber-500',
  clock_paused: 'bg-amber-500',
  clock_resumed: 'bg-amber-500',
  milestone_approved: 'bg-success',
  final_grade_approved: 'bg-success',
  project_completed: 'bg-success',
};

/** Everything that happened with the student's file, newest first — see
 *  server/src/controllers/studentTimelineController.ts. */
function StudentLogTab({ studentId }: { studentId: string }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'rejections' | 'extensions' | 'grades' | 'changes'>('all');

  useEffect(() => {
    let cancelled = false;
    apiClient.getStudentTimeline(studentId)
      .then((res) => { if (!cancelled) setEvents(res.events); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : he ? 'טעינת היומן נכשלה' : 'Failed to load the log'); });
    return () => { cancelled = true; };
  }, [studentId, he]);

  const matches = (e: TimelineEvent) => {
    switch (filter) {
      case 'all': return true;
      case 'rejections': return e.type.includes('rejected');
      case 'extensions': return e.type === 'deadline_overridden' || e.type.startsWith('clock_') || e.type.startsWith('exceptional_action');
      case 'grades': return e.type.includes('grade');
      case 'changes': return e.source === 'audit' && !e.type.includes('grade') && e.type !== 'deadline_overridden' && !e.type.startsWith('clock_');
    }
  };

  if (error) return <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  if (!events) return <p className="text-sm text-administrative-coordinator-on-surface-variant" role="status">{he ? 'טוען…' : 'Loading…'}</p>;

  const shown = events.filter(matches);
  const FILTERS: Array<{ key: typeof filter; he: string; en: string }> = [
    { key: 'all', he: 'הכל', en: 'All' },
    { key: 'rejections', he: 'דחיות', en: 'Rejections' },
    { key: 'extensions', he: 'הארכות', en: 'Extensions' },
    { key: 'grades', he: 'ציונים', en: 'Grades' },
    { key: 'changes', he: 'שינויים', en: 'Changes' },
  ];

  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📜 {he ? 'יומן אירועים בתיק הסטודנט' : "Events in the student's file"}</p>
      <p className="mt-0.5 text-xs text-administrative-coordinator-on-surface-variant">
        {he ? 'הגשות, אישורים, דחיות, ציונים, הארכות ושינויים — מהחדש לישן.' : 'Submissions, approvals, rejections, grades, extensions and changes — newest first.'}
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={he ? 'סינון' : 'Filter'}>
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === f.key ? 'border-administrative-coordinator-primary bg-administrative-coordinator-primary text-administrative-coordinator-on-primary' : 'border-administrative-coordinator-outline-variant text-administrative-coordinator-on-surface'}`}
          >
            {he ? f.he : f.en}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 text-sm text-administrative-coordinator-on-surface-variant">{he ? 'אין אירועים להצגה' : 'No events to show'}</p>
      ) : (
        <ol className="mt-4 space-y-3 border-s border-administrative-coordinator-outline-variant ps-4">
          {shown.map((e) => {
            const milestone = he ? e.milestoneNameHe : e.milestoneNameEn;
            const by = [e.actorName, e.actorRole ? roleLabel(e.actorRole as AppRole, lang) : null].filter(Boolean).join(' · ');
            return (
              <li key={e.id} className="relative">
                <span aria-hidden className={`absolute -start-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${LOG_TONE[e.type] ?? 'bg-administrative-coordinator-primary'}`} />
                <p className="text-sm text-administrative-coordinator-on-surface">
                  <span className="font-semibold">{he ? e.labelHe : e.labelEn}</span>
                  {milestone && <span> · {milestone}</span>}
                  {e.change && <span dir="ltr" className="ms-1 text-administrative-coordinator-on-surface-variant">({e.change})</span>}
                </p>
                <p className="text-xs text-administrative-coordinator-on-surface-variant">
                  {e.at ? new Date(e.at).toLocaleString(he ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                  {by && <> · {by}</>}
                </p>
                {e.reason && <p className="mt-1 whitespace-pre-wrap rounded-md bg-administrative-coordinator-surface-container-low px-2 py-1 text-xs text-administrative-coordinator-on-surface">{e.reason}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function StudentMessagesTab({ studentId, studentName }: { studentId: string; studentName: string }) {
  const { lang } = useLanguage();
  const [chatId, setChatId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getChatDashboard()
      .then((res) => {
        if (cancelled) return;
        const chat = (res.chats ?? []).find((c) => c.otherUid === studentId && (c.type ?? 'direct') === 'direct');
        setChatId(chat?.chatId ?? null);
      })
      .catch(() => {
        if (!cancelled) setError(lang === 'he' ? 'טעינת השיחות נכשלה' : 'Failed to load conversations');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [studentId, lang]);

  // Only creates the chat when she explicitly asks to start one — just
  // opening the tab never writes anything.
  const startChat = async () => {
    setStarting(true);
    setError('');
    try {
      const res = await apiClient.findOrCreateDirectChat(studentId);
      setChatId(res.chatId);
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'פתיחת השיחה נכשלה' : 'Could not start the conversation');
    } finally {
      setStarting(false);
    }
  };

  if (loading) return <p className="text-sm text-administrative-coordinator-on-surface-variant" role="status">{lang === 'he' ? 'טוען…' : 'Loading…'}</p>;
  if (chatId) return <ChatConversation key={chatId} chatId={chatId} initialName={studentName} initialRole="student" embedded />;
  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      {error && <p className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      <p className="text-sm text-administrative-coordinator-on-surface-variant">
        💬 {lang === 'he' ? 'עדיין לא נשלחו הודעות לסטודנט/ית זה/זו.' : 'No messages with this student yet.'}
      </p>
      <button
        type="button"
        disabled={starting}
        onClick={startChat}
        className="mt-3 rounded-lg bg-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-on-primary hover:opacity-90 disabled:opacity-60"
      >
        {starting ? '…' : lang === 'he' ? 'התחלת שיחה' : 'Start a conversation'}
      </button>
    </div>
  );
}

function CompletedCoursesCard({
  studentId, initial, suggestions, required, hasProject, canEdit, onSaved,
}: {
  studentId: string;
  initial: { subject: string; grade?: number }[];
  suggestions: string[];
  /** What the student's current project required of applicants. */
  required: { subject: string; minGrade?: number }[];
  hasProject: boolean;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const { lang } = useLanguage();
  const [rows, setRows] = useState(initial);
  const [subject, setSubject] = useState('');
  const [grade, setGrade] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const [askSave, confirmSaveDialog] = useConfirmSave();
  // A course typed but not added yet counts too — leaving would lose it.
  useUnsavedChanges(dirty || !!subject.trim() || !!grade.trim());

  const addRow = () => {
    const trimmed = subject.trim();
    if (!trimmed) {
      setError(lang === 'he' ? 'יש להזין שם קורס' : 'Enter a course name');
      return;
    }
    const g = Number(grade);
    if (grade.trim() === '' || !Number.isFinite(g) || g < 0 || g > 100) {
      setError(lang === 'he' ? 'ציון חייב להיות בין 0 ל-100' : 'Grade must be between 0 and 100');
      return;
    }
    // Re-adding an existing course name updates its grade in place.
    setRows((prev) => [...prev.filter((r) => r.subject !== trimmed), { subject: trimmed, grade: g }]);
    setSubject('');
    setGrade('');
    setError('');
  };

  const removeRow = (subj: string) => setRows((prev) => prev.filter((r) => r.subject !== subj));

  const handleSave = () => {
    // Legacy entries (from before grades were tracked) have no grade — the
    // server requires one, so make the user re-add them rather than saving 0.
    const missing = rows.find((r) => r.grade == null);
    if (missing) {
      setError(lang === 'he' ? `לקורס "${missing.subject}" אין ציון — הסר/י והוסף/י אותו מחדש עם ציון` : `"${missing.subject}" has no grade — remove it and add it again with a grade`);
      return;
    }
    askSave(saveCourses);
  };

  const saveCourses = async () => {
    setSaving(true);
    setError('');
    try {
      await apiClient.setStudentCompletedCourses(studentId, rows.map((r) => ({ subject: r.subject, grade: r.grade! })));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'העדכון נכשל' : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none';

  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      {confirmSaveDialog}
      <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📚 {lang === 'he' ? 'קורסים שהושלמו' : 'Completed Courses'} ({rows.length})</p>
      {hasProject && (
        <div className="mt-3 rounded-lg border border-administrative-coordinator-outline-variant p-3">
          <p className="text-xs font-semibold text-administrative-coordinator-on-surface">{lang === 'he' ? 'קורסים שנדרשו כדי להגיש מועמדות לפרויקט/תזה הנוכחיים' : 'Courses required to apply for the current project/thesis'}</p>
          {required.length === 0 ? (
            <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'לא הוגדרו קורסי קדם לפרויקט/תזה' : 'No prerequisite courses were set for it'}</p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm text-administrative-coordinator-on-surface">
              {required.map((p) => {
                const done = initial.find((r) => r.subject === p.subject);
                return (
                  <li key={p.subject} className="flex items-center justify-between gap-3">
                    <span>{done && (p.minGrade == null || (done.grade ?? 0) >= p.minGrade) ? '✅' : '⚠️'} {p.subject}{p.minGrade != null && <span className="text-xs text-administrative-coordinator-on-surface-variant"> ({lang === 'he' ? 'ציון מינימלי' : 'minimum'} {p.minGrade})</span>}</span>
                    <span className="text-xs text-administrative-coordinator-on-surface-variant">{done ? `${lang === 'he' ? 'ציון:' : 'Grade:'} ${done.grade ?? '—'}` : lang === 'he' ? 'לא רשום שהושלם' : 'Not on record'}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      <p className="mt-3 text-[11px] text-administrative-coordinator-on-surface-variant">
        {lang === 'he'
          ? 'דרישות הקדם של פרויקטים נבדקות מול רשימה זו. שם הקורס חייב להיות זהה בדיוק לשם בדרישת הקדם — בחר/י מההצעות כשאפשר.'
          : "Project prerequisites are checked against this list. The course name must match the prerequisite's name exactly — pick from the suggestions when possible."}
      </p>

      <div className="mt-3 grid gap-2">
        {rows.length === 0 && (
          <p className="text-xs text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'טרם נרשמו קורסים' : 'No courses on record yet'}</p>
        )}
        {rows.map((r) => (
          <div key={r.subject} className="flex items-center justify-between rounded-lg bg-administrative-coordinator-surface-container-low px-3 py-2 text-sm">
            <span className="text-administrative-coordinator-on-surface">{r.subject}</span>
            <div className="flex items-center gap-3">
              <span className="text-xs text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'ציון:' : 'Grade:'} {r.grade ?? '—'}</span>
              {canEdit && (
                <button type="button" onClick={() => removeRow(r.subject)} aria-label={`${lang === 'he' ? 'הסר' : 'Remove'} ${r.subject}`} className="text-danger hover:opacity-70">
                  ✕
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {canEdit && (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addRow()}
              list={`prereq-subjects-${studentId}`}
              placeholder={lang === 'he' ? 'שם הקורס' : 'Course name'}
              aria-label={lang === 'he' ? 'שם הקורס' : 'Course name'}
              className={`min-w-0 flex-1 ${inputClass}`}
            />
            <datalist id={`prereq-subjects-${studentId}`}>
              {suggestions.map((s) => <option key={s} value={s} />)}
            </datalist>
            <input
              type="number"
              min={0}
              max={100}
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addRow()}
              placeholder={lang === 'he' ? 'ציון' : 'Grade'}
              aria-label={lang === 'he' ? 'ציון' : 'Grade'}
              className={`w-24 ${inputClass}`}
            />
            <button
              type="button"
              onClick={addRow}
              className="rounded-lg border border-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-primary hover:bg-administrative-coordinator-primary/10"
            >
              {lang === 'he' ? '+ הוסף' : '+ Add'}
            </button>
          </div>
          {error && <p className="mt-2 rounded-md bg-danger-bg px-3 py-2 text-xs text-danger" role="alert">{error}</p>}
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={handleSave}
              className="rounded-lg bg-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-on-primary hover:opacity-90 disabled:opacity-60"
            >
              {saving ? '…' : lang === 'he' ? 'שמור קורסים' : 'Save courses'}
            </button>
            {dirty && !saving && (
              <button type="button" onClick={() => { setRows(initial); setError(''); }} className="text-xs text-administrative-coordinator-on-surface-variant hover:underline">
                {lang === 'he' ? 'בטל שינויים' : 'Discard changes'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
