'use client';

// app/administrative_coordinator/dashboard/StudentDetailView.tsx
// A student's personal page: details, track, courses, contact, project and
// milestones, plus a Messages tab. Every staff member who can open it can
// edit the personal details (PersonalDetailsCard). Every save asks "save the
// changes?" first, and leaving with unsaved edits asks too
// (lib/unsavedChanges.tsx). No grading/approval actions live here. Data comes
// from a single consolidated call, apiClient.getStudentDetail(studentId) (see
// server/src/controllers/projectCoordinatorController.ts's getStudentDetail).

import { Select } from '@/components/ui/Select';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { MilestoneTimeline, type MilestoneData } from '@/components/MilestoneTimeline';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { academicYearToHebrew, currentHebrewYear } from '@/lib/hebrewYear';
import type { AppRole } from '@/lib/roles';
import { UnsavedChangesGuard, confirmLeave, useConfirmSave, useUnsavedChanges } from '@/lib/unsavedChanges';
import { profileFieldLabel } from '@/lib/profileFields';
import { majorCellText } from './StudentsReportTab';
import { SPECIALIZATION_LABELS } from '@/lib/specialization';
import { ChatConversation } from '@/components/ChatConversation';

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
const THESIS_AVERAGE_ROLES: AppRole[] = ['program_head', 'administrative_secretary', 'grad_school_head', 'faculty_admin', 'system_admin'];

type StudentDetail = Awaited<ReturnType<typeof apiClient.getStudentDetail>>;

// More tabs are expected here later — add a key + label and a branch below.
type DetailTab = 'personal' | 'messages';
const DETAIL_TABS: Array<{ key: DetailTab; icon: string; he: string; en: string }> = [
  { key: 'personal', icon: '👤', he: 'פרטים אישיים', en: 'Personal Data' },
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
  const [activeTab, setActiveTab] = useState<DetailTab>('personal');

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
  const project = data?.project ?? null;
  const currentMilestone = data?.currentMilestone ?? null;
  const submittedMilestones = data?.milestones ?? [];
  const milestoneRoadmap = data?.milestoneRoadmap ?? [];

  return (
    <DashboardShell
      title={lang === 'he' ? 'פרטי סטודנט' : 'Student Detail'}
      subtitle={student?.name || ''}
    >
      <UnsavedChangesGuard />
      {confirmSaveDialog}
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

      {!loadingData && !error && student && activeTab === 'messages' && (
        <div className="mt-4">
          <StudentMessagesTab studentId={student.id} studentName={student.name} />
        </div>
      )}

      {!loadingData && !error && student && activeTab === 'personal' && (
        <div className="mt-4 grid gap-4">
          <PersonalDetailsCard student={student} onSaved={loadDetail} />

          {/* Thesis/project track — see server/src/config/studentTrack.ts */}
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

          {/* Completed courses — what project prerequisites are checked
              against when the student browses/applies. */}
          <CompletedCoursesCard
            key={`${student.id}-${JSON.stringify(student.completedCourses)}`}
            studentId={student.id}
            initial={student.completedCourses}
            suggestions={student.prerequisiteSubjects}
            canEdit={canEditCourses}
            onSaved={loadDetail}
          />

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

          {/* Communication */}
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

          {/* Project */}
          <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
            <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📁 {lang === 'he' ? 'הפרויקט/התזה' : 'Project/Thesis'}</p>
            {project ? (
              <>
                <p className="mt-1 text-sm text-administrative-coordinator-on-surface">{lang === 'he' ? project.titleHe : project.titleEn}</p>
                <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">👨‍🏫 {project.supervisorName || (lang === 'he' ? 'ללא מנחה' : 'No supervisor')}</p>
                <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
                  📆 {lang === 'he' ? 'שנת לימודים (תחילת הפרויקט):' : 'Study year (project start):'} {academicYearLabel(project.academicYear, lang)}
                </p>
                {project.projectStartDate && (
                  <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
                    📅 {lang === 'he' ? 'תאריך תחילת הפרויקט:' : 'Project start date:'} {formatDate(project.projectStartDate, lang)}
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'הסטודנט אינו רשום כרגע לפרויקט/תזה' : 'Student is not currently enrolled in a project/thesis'}</p>
            )}
          </div>

          {/* Current milestone */}
          {project && (
            <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
              <p className="text-sm font-semibold text-administrative-coordinator-on-surface">📍 {lang === 'he' ? 'אבן דרך נוכחית' : 'Current Milestone'}</p>
              {currentMilestone ? (
                <>
                  <p className="mt-1 text-sm text-administrative-coordinator-on-surface">{lang === 'he' ? currentMilestone.nameHe : currentMilestone.nameEn}</p>
                  <p className="mt-1 text-xs text-administrative-coordinator-on-surface-variant">
                    {statusLabel(currentMilestone.status, lang)}
                    {' · '}
                    📅 {lang === 'he' ? 'תאריך יעד:' : 'Due:'} {formatDate(currentMilestone.dueDate, lang)}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-sm text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'אין אבן דרך פעילה' : 'No active milestone'}</p>
              )}
            </div>
          )}

          {/* Visual roadmap — the whole track at a glance: what's done, what's
              current, and what's still ahead. Read-only view of the same
              component the student/supervisor dashboards use; viewerRole is
              deliberately a string that matches none of MilestoneTimeline's
              action-granting role lists, so no grade/date/schedule actions
              render here. */}
          {project && milestoneRoadmap.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold text-administrative-coordinator-on-surface">🗺️ {lang === 'he' ? 'מסלול אבני הדרך' : 'Milestone Roadmap'}</p>
              <MilestoneTimeline
                milestones={milestoneRoadmap as unknown as MilestoneData[]}
                viewerRole="coordinator_readonly"
                projectId={project.id}
                enableFilePreview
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
        </div>
      )}

      {!loadingData && !error && !student && (
        <p className="mt-4 text-sm text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'הסטודנט לא נמצא' : 'Student not found'}</p>
      )}
    </DashboardShell>
  );
}

const EDIT_FIELDS = ['displayNameHe', 'displayNameEn', 'studentId', 'phoneNumber', 'gender', 'specialization'] as const;
type EditField = (typeof EDIT_FIELDS)[number];

/** The student's personal details, with an edit mode. Only what changed is
 *  sent, all in one save (profileFieldsController.ts's
 *  updateStudentDetailsByStaff). Email, faculty, degree, major and year are
 *  set by the system administrator only. */
function PersonalDetailsCard({ student, onSaved }: { student: StudentDetail['student']; onSaved: () => Promise<void> }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<Partial<Record<EditField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [askSave, confirmSaveDialog] = useConfirmSave();

  const saved: Record<EditField, string> = {
    displayNameHe: student.displayNameHe,
    displayNameEn: student.displayNameEn,
    studentId: student.studentIdNumber,
    phoneNumber: student.phoneNumber ?? '',
    gender: student.gender ?? '',
    specialization: student.specialization ?? '',
  };
  const value = (f: EditField) => edits[f] ?? saved[f];
  const changed = EDIT_FIELDS.filter((f) => value(f).trim() !== saved[f].trim());
  const dirty = changed.length > 0;
  useUnsavedChanges(dirty);

  const label = (f: EditField) => (f === 'specialization' ? (he ? 'תחום התמחות' : 'Specialization') : profileFieldLabel(f, lang));
  const shown = (f: EditField) => {
    if (f === 'gender') return saved.gender === 'male' ? (he ? 'זכר' : 'Male') : saved.gender === 'female' ? (he ? 'נקבה' : 'Female') : '—';
    if (f === 'specialization') return saved.specialization ? SPECIALIZATION_LABELS[saved.specialization]?.[lang] ?? saved.specialization : '—';
    return saved[f] || '—';
  };
  const fields = EDIT_FIELDS.filter((f) => f !== 'specialization' || student.specializationOptions.length > 0);

  const close = () => {
    setEdits({});
    setError('');
    setEditing(false);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const body: Record<string, string | null> = {};
      for (const f of changed) body[f] = f === 'specialization' ? value(f) || null : value(f).trim();
      await apiClient.updateStudentPersonalDetails(student.id, body);
      await onSaved();
      close();
      setSavedMsg(he ? 'הפרטים נשמרו' : 'Details saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'mt-1 w-full rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none';

  const input = (f: EditField) => {
    const onChange = (v: string) => setEdits((prev) => ({ ...prev, [f]: v }));
    if (f === 'gender' || f === 'specialization') {
      const options = f === 'gender'
        ? [['male', he ? 'זכר' : 'Male'], ['female', he ? 'נקבה' : 'Female']]
        : student.specializationOptions.map((key) => [key, SPECIALIZATION_LABELS[key]?.[lang] ?? key]);
      return (
        <Select value={value(f)} onChange={(e) => onChange(e.target.value)} aria-label={label(f)} className={inputClass}>
          {/* A gender once set can be corrected, not cleared. */}
          {(f === 'specialization' || !saved.gender) && <option value="">{he ? 'לא הוגדר' : 'Not set'}</option>}
          {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </Select>
      );
    }
    return (
      <input
        value={value(f)}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label(f)}
        dir={f === 'displayNameHe' ? 'rtl' : 'ltr'}
        type={f === 'phoneNumber' ? 'tel' : 'text'}
        inputMode={f === 'studentId' ? 'numeric' : undefined}
        autoComplete="off"
        className={inputClass}
      />
    );
  };

  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      {confirmSaveDialog}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-lg font-semibold text-administrative-coordinator-on-surface">👤 {student.name}</p>
        {!editing && (
          <button
            type="button"
            onClick={() => { setSavedMsg(''); setEditing(true); }}
            className="rounded-lg border border-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-primary hover:bg-administrative-coordinator-primary/10"
          >
            ✏️ {he ? 'עריכת פרטים' : 'Edit details'}
          </button>
        )}
      </div>

      {editing ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f} className="text-xs font-medium text-administrative-coordinator-on-surface-variant">
              {label(f)}
              {input(f)}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2 grid gap-1 text-sm text-administrative-coordinator-on-surface-variant sm:grid-cols-2">
          {fields.map((f) => (
            <span key={f}>{label(f)}: <bdi>{shown(f)}</bdi></span>
          ))}
        </div>
      )}

      <div className="mt-3 grid gap-1 border-t border-administrative-coordinator-outline-variant pt-3 text-sm text-administrative-coordinator-on-surface-variant sm:grid-cols-2">
        <span>🏛️ {he ? 'פקולטה:' : 'Faculty:'} {student.facultyId ? facultyLabel(student.facultyId as FacultyId, lang) : '—'}</span>
        <span>🎓 {he ? 'תואר:' : 'Degree:'} {student.degreeType ? (student.degreeType === 'masters' ? (he ? 'תואר שני' : "Master's") : (he ? 'תואר ראשון' : "Bachelor's")) : '—'}</span>
        <span>📚 {he ? 'מגמה:' : 'Major:'} {majorCellText(student, lang)}</span>
        {/* Year in the program (1/2/3), not the Hebrew academic year — which
            is shown right next to it so the two aren't confused. */}
        <span>📆 {he ? 'שנה בתואר:' : 'Year in program:'} {student.yearOfStudy ?? '—'}</span>
        <span>🗓️ {he ? 'שנת הלימודים הנוכחית:' : 'Current academic year:'} {currentHebrewYear() ?? '—'}</span>
      </div>

      {error && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      {savedMsg && !editing && <p className="mt-3 text-sm text-success" role="status">✅ {savedMsg}</p>}

      {editing && (
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => askSave(save, changed.map(label).join(', '))}
            className="rounded-lg bg-administrative-coordinator-primary px-4 py-1.5 text-sm font-semibold text-administrative-coordinator-on-primary hover:opacity-90 disabled:opacity-60"
          >
            {saving ? '…' : he ? 'שמור שינויים' : 'Save changes'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => (dirty ? confirmLeave(close) : close())}
            className="rounded-lg border border-administrative-coordinator-outline-variant px-4 py-1.5 text-sm font-medium text-administrative-coordinator-on-surface disabled:opacity-60"
          >
            {he ? 'ביטול' : 'Cancel'}
          </button>
        </div>
      )}
    </div>
  );
}

/** The staff member's own direct conversation with this student — the same
 *  thread as the Chats tab on /notifications (including messages sent from
 *  the Students Report's "Send message"), embedded instead of linked. */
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
  studentId, initial, suggestions, canEdit, onSaved,
}: {
  studentId: string;
  initial: { subject: string; grade?: number }[];
  suggestions: string[];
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
      <p className="mt-0.5 text-[11px] text-administrative-coordinator-on-surface-variant">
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
