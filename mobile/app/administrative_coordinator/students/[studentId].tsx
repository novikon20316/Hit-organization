// app/administrative_coordinator/students/[studentId].tsx
// A student's page — reached by tapping a student in the Students
// Report, the students lists, the program head's table or an open report.
// Mirrors web's StudentDetailView.tsx: average grade so far, current
// milestone and the courses behind the project come first. Personal details are
// shown and edited in the students list (components/StudentPersonalDetails.tsx);
// only staff without that list get them here. Every save asks first, and
// leaving with unsaved edits asks too. No grading/approval actions live here. Data comes from a single
// call, GET /api/project-coordinator/students/:id/detail (see
// server/src/controllers/projectCoordinatorController.ts's getStudentDetail).

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, Linking, TextInput, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { apiClient } from '@/src/api/apiClient';
import { facultyLabel, roleLabel, type AppRole, type FacultyId } from '@/components/i18n';
import { academicYearToHebrew } from '@/utils/hebrewYear';
import { MilestoneRoadmap, type RoadmapMilestone } from '@/components/MilestoneRoadmap';
import ImportedGradeEntry from '@/components/ImportedGradeEntry';
import { majorLabel, PersonalDetailsCard, useReportDirty, type StudentPerson } from '@/components/StudentPersonalDetails';
import { confirmDiscard, confirmSave } from '@/utils/confirmChanges';
import { ap } from '@/constants/theme';
import { auth } from '@/src/firebase/firebase';
import { supervisorsText, semesterText } from '@/utils/projectCardInfo';
import { SeminarDateModal, SeminarOutcomeModal, type SeminarRow } from '@/components/SeminarsPanel';
import { SEMINAR_COLOR, formatSeminarDay, seminarHasStarted } from '@/utils/seminar';
import { useActiveRole } from '@/contexts/ActiveRoleContext';

interface StudentDetail {
  /** The viewer sees and edits personal details in the students list, so this
   *  page leaves them out. */
  personalDetailsInList?: boolean;
  /** Withdrew / stopped studies (server studentWithdrawalController.ts). */
  withdrawal?: { kind: 'withdrew' | 'stopped_studies'; reason: string | null; at: string | null; byName: string | null; projectFrozen: boolean } | null;
  canSetWithdrawal?: boolean;
  /** Why the student counts as stuck / overdue (server studentProgress.ts). */
  stageProgress?: {
    isStuck: boolean; isOverdue: boolean; daysInStage: number; stuckAfterDays: number;
    since: string | null; sinceFrom: 'previous_milestone' | 'project_start' | 'stage';
  } | null;
  /** Average of the project's milestones graded so far. */
  averageGrade?: number | null;
  gradedCount?: number;
  student: StudentPerson & {
    completedCourses?: { subject: string; grade?: number }[];
    prerequisiteSubjects?: string[];
    trackPolicy: 'coordinator_gated' | 'signup_choice' | 'project_only';
    track: 'thesis' | 'project' | null;
    trackLocked: boolean;
    /** yearOfStudy counted from the start year (not stored). */
    yearOfStudyDerived?: boolean;
    /** Academic year the studies started, e.g. "2025-2026". */
    studiesStartYear?: string | null;
    thesisEligibility: { eligible: boolean; reason?: string | null; decidedAt?: string | null } | null;
  };
  project: { id: string; titleHe: string; titleEn: string; supervisorName: string | null; supervisorNames?: string[]; semester?: string | null; academicYear: string | null; projectStartDate?: string | null; kind?: 'thesis' | 'project'; prerequisites?: { subject: string; minGrade?: number }[] } | null;
  currentMilestone: { id: string; type: string; nameHe: string; nameEn: string; status: string; dueDate: string | null } | null;
  milestones: Array<{
    id: string;
    type: string;
    nameHe: string;
    nameEn: string;
    status: string;
    dueDate: string | null;
    submittedAt: string | null;
    finalGrade: number | null;
    gradeApproved: boolean;
  }>;
  /** Every milestone on the track, pending ones included — the same field
   *  web's students/[studentId]/page.tsx already renders via
   *  components/MilestoneTimeline. Powers the visual roadmap below;
   *  `milestones` above stays as the flat submitted/graded table it already
   *  was. */
  milestoneRoadmap?: RoadmapMilestone[];
}

// More tabs are expected here later — add a key + label and a branch below.
// Mirrors web's students/[studentId]/page.tsx DETAIL_TABS.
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
  seminar_awaiting_date: { he: 'ממתין למועד סמינר', en: 'Awaiting seminar date' },
  seminar_scheduled:     { he: 'מועד סמינר נקבע', en: 'Seminar date set' },
  scheduled:             { he: 'מתוזמן',         en: 'Scheduled' },
  completed:             { he: 'הושלם',          en: 'Completed' },
};

function statusLabel(status: string, lang: 'he' | 'en'): string {
  return MILESTONE_STATUS_LABEL[status]?.[lang] ?? status;
}

function academicYearText(academicYear: string | null, lang: 'he' | 'en'): string {
  if (!academicYear) return lang === 'he' ? 'לא ידוע' : 'Unknown';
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

export default function StudentDetailScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const { studentId, lang: langParam } = useLocalSearchParams<{ studentId: string; lang?: string }>();
  const lang: 'he' | 'en' = langParam === 'en' ? 'en' : 'he';
  const isRtl = lang === 'he';

  const [data, setData] = useState<StudentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [eligibilityReason, setEligibilityReason] = useState('');
  const [savingEligibility, setSavingEligibility] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [editingDetails, setEditingDetails] = useState(false);

  // Which cards hold unsaved edits. While any does, going back (button,
  // gesture or Android back) asks whether to delete them.
  const [dirtyCards, setDirtyCards] = useState<Record<string, boolean>>({});
  const reportDirty = useCallback((card: string, dirty: boolean) => {
    setDirtyCards((prev) => (!!prev[card] === dirty ? prev : { ...prev, [card]: dirty }));
  }, []);
  const hasUnsaved = Object.values(dirtyCards).some(Boolean);
  usePreventRemove(hasUnsaved, ({ data: blocked }) => {
    confirmDiscard(lang, () => navigation.dispatch(blocked.action));
  });

  // After a save it refreshes in place, so edits still open in another card
  // aren't thrown away.
  const loadDetail = () => {
    if (!studentId) return;
    setError('');
    return apiClient.get(`/api/project-coordinator/students/${studentId}/detail`)
      .then((res: any) => { setData(res.data); })
      .catch((err: any) => {
        setError(lang === 'he' ? 'טעינת נתוני הסטודנט נכשלה' : 'Failed to load student data');
      })
      .finally(() => { setLoading(false); });
  };

  useEffect(() => {
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId]);

  const handleSetEligibility = async (eligible: boolean) => {
    setSavingEligibility(true);
    try {
      await apiClient.post(`/api/project-coordinator/students/${studentId}/thesis-eligibility`, {
        eligible,
        reason: eligibilityReason.trim() || undefined,
      });
      setEligibilityReason('');
      await loadDetail();
    } catch (err: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        err?.response?.data?.message || (lang === 'he' ? 'העדכון נכשל' : 'Update failed')
      );
    } finally {
      setSavingEligibility(false);
    }
  };

  const student = data?.student ?? null;
  const showPersonal = !data?.personalDetailsInList;
  const major = student ? majorLabel(student.facultyId, student.major, student.degreeType, lang, student.specialization) : '—';
  const project = data?.project ?? null;
  const currentMilestone = data?.currentMilestone ?? null;
  const submittedMilestones = data?.milestones ?? [];
  const milestoneRoadmap = data?.milestoneRoadmap ?? [];
  const { roles: myRoles } = useActiveRole();
  const canScheduleSeminar = myRoles.some((r) => r === 'administrative_secretary' || r === 'system_admin');
  // Due-date changes: the administrative coordinator (goes for approval)
  // and the roles above her (applied at once) — mirrors web's DueDatesCard.
  const canEditDueDates = myRoles.some((r) => DUE_DATE_ROLES.includes(r));
  const dueDatesNeedApproval = !myRoles.some((r) => DUE_DATE_DIRECT_ROLES.includes(r));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ap.surface }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/administrative_coordinator/administrative_coordinator_dashboard' as any))}
          style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', marginBottom: 16 }}
          accessibilityRole="button"
        >
          <Text style={{ fontSize: 15, fontWeight: '600', color: ap.primary }}>
            {isRtl ? '→' : '←'} {lang === 'he' ? 'חזרה' : 'Back'}
          </Text>
        </Pressable>

        {loading && <ActivityIndicator style={{ marginTop: 24 }} />}
        {!!error && (
          <View style={{ backgroundColor: '#FEF2F2', borderRadius: 10, padding: 12 }}>
            <Text style={{ color: '#EF4444', fontSize: 13 }}>{error}</Text>
          </View>
        )}

        {!loading && !error && student && (
          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }} accessibilityRole="tablist">
            {DETAIL_TABS.map((t) => {
              const active = activeTab === t.key;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => {
                    if (active) return;
                    if (hasUnsaved) confirmDiscard(lang, () => setActiveTab(t.key));
                    else setActiveTab(t.key);
                  }}
                  style={{
                    borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6,
                    borderColor: active ? ap.primary : ap.outlineVariant,
                    backgroundColor: active ? ap.primary : 'transparent',
                  }}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#fff' : ap.onSurface }}>{t.icon} {t[lang]}</Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {!loading && !error && student && activeTab === 'log' && (
          <StudentLogSection studentId={student.id} lang={lang} isRtl={isRtl} />
        )}

        {!loading && !error && student && activeTab === 'messages' && (
          <StudentMessagesSection studentId={student.id} studentName={student.name} lang={lang} />
        )}

        {!loading && !error && student && activeTab === 'overview' && (
          <View style={{ gap: 12 }}>
            {!!data?.withdrawal && (
              <View style={{ backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', borderWidth: 1, borderRadius: 12, padding: 12 }} accessibilityRole="summary">
                <Text style={{ color: '#B91C1C', fontWeight: '700', fontSize: 13, textAlign: isRtl ? 'right' : 'left' }}>
                  ⛔ {withdrawalLabel(data.withdrawal.kind, lang)} · {formatDate(data.withdrawal.at, lang)}{data.withdrawal.byName ? ` · ${data.withdrawal.byName}` : ''}
                </Text>
                <Text style={{ color: '#B91C1C', fontSize: 12, marginTop: 4, textAlign: isRtl ? 'right' : 'left' }}>
                  {lang === 'he'
                    ? `הכניסה למערכת חסומה. ${data.withdrawal.projectFrozen ? 'הפרויקט/התזה מוקפאים באבן הדרך הנוכחית.' : 'הפרויקט לא הוקפא (סטודנטים אחרים בקבוצה ממשיכים).'}`
                    : `Login is blocked. ${data.withdrawal.projectFrozen ? 'The project/thesis is frozen at its current milestone.' : 'The project was not frozen (other group students continue).'}`}
                </Text>
                {!!data.withdrawal.reason && <Text style={{ color: ap.onSurface, fontSize: 12, marginTop: 4, textAlign: isRtl ? 'right' : 'left' }}>{data.withdrawal.reason}</Text>}
              </View>
            )}
            {/* What matters about the student first: the average so far, where
                they are now, and the courses behind their project. Personal
                details are in the students list (showPersonal covers staff who
                don't have it). */}
            <View style={styles.card}>
              <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.cardTitle, { textAlign: isRtl ? 'right' : 'left', marginBottom: 2 }]}>👤 {student.name}</Text>
                  <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6 }}>
                    {!!(project?.kind || student.track) && (
                      <Text style={{ fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden',
                        backgroundColor: (project?.kind ?? student.track) === 'thesis' ? '#F5F3FF' : '#EFF6FF', color: (project?.kind ?? student.track) === 'thesis' ? '#7C3AED' : '#1D4ED8' }}>
                        {(project?.kind ?? student.track) === 'thesis' ? (lang === 'he' ? '📘 תזה' : '📘 Thesis') : (lang === 'he' ? '🛠️ פרויקט' : '🛠️ Project')}
                      </Text>
                    )}
                    {!!data?.withdrawal && (
                      <Text style={{ fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden', backgroundColor: '#FEF2F2', color: '#EF4444' }}>
                        {withdrawalLabel(data.withdrawal.kind, lang)}
                      </Text>
                    )}
                  </View>
                </View>
                {/* Staff who edit details in the students list can edit them
                    here too (everyone else has the card lower down). */}
                {!showPersonal && !editingDetails && (
                  <Pressable
                    onPress={() => setEditingDetails(true)}
                    style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
                    accessibilityRole="button"
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: ap.primary }}>✏️ {lang === 'he' ? 'עריכת פרטים' : 'Edit details'}</Text>
                  </Pressable>
                )}
              </View>
              <Text style={[styles.cardSub, { textAlign: isRtl ? 'right' : 'left' }]}>
                {[
                  student.facultyId ? facultyLabel(student.facultyId as FacultyId, lang) : null,
                  student.degreeType ? (student.degreeType === 'masters' ? (lang === 'he' ? 'תואר שני' : "Master's") : (lang === 'he' ? 'תואר ראשון' : "Bachelor's")) : null,
                  major === '—' ? null : major,
                  project ? null : semesterText(student.startSemester, lang).replace(':', lang === 'he' ? ' התחלה:' : ' (start):'),
                  student.yearOfStudy ? `${lang === 'he' ? 'שנה' : 'Year'} ${student.yearOfStudy}${student.yearOfStudyDerived ? (lang === 'he' ? ' (לפי שנת ההתחלה)' : ' (from start year)') : ''}` : null,
                ].filter(Boolean).join(' · ')}
              </Text>
              {/* The project/thesis, merged into the header on a tinted panel. */}
              <View style={{ marginTop: 12, backgroundColor: '#EEF4FF', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#D6E4FF' }}>
                {project ? (
                  <>
                    <Text style={[styles.factLabel, { textAlign: isRtl ? 'right' : 'left' }]}>📁 {lang === 'he' ? 'שם התזה/הפרויקט' : 'Thesis/project title'}</Text>
                    <Text style={{ fontSize: 15, fontWeight: '700', color: ap.onSurface, textAlign: isRtl ? 'right' : 'left', marginBottom: 8 }}>
                      {(lang === 'he' ? project.titleHe : project.titleEn) || '—'}
                    </Text>
                    {([
                      ['👨‍🏫', (project.supervisorNames?.length ?? 0) > 1 ? (lang === 'he' ? 'מנחים' : 'Supervisors') : (lang === 'he' ? 'מנחה' : 'Supervisor'), supervisorsText(project.supervisorNames, project.supervisorName, lang).replace(/^👨‍🏫 [^:]+: /, '')],
                      ['🎓', lang === 'he' ? 'שנת לימודים' : 'Year of study', student.yearOfStudy != null ? `${student.yearOfStudy}${student.yearOfStudyDerived ? (lang === 'he' ? ' (לפי שנת ההתחלה)' : ' (from start year)') : ''}` : '—'],
                      ['📆', lang === 'he' ? 'תחילת הלימודים' : 'Studies started', `${academicYearText(student.studiesStartYear ?? project.academicYear, lang)} · ${semesterText(student.startSemester, lang)}${student.startSemesterIsDefault ? (lang === 'he' ? ' (ברירת מחדל)' : ' (default)') : ''}`],
                      ['📅', lang === 'he' ? 'תאריך תחילת הפרויקט' : 'Project start date', formatDate(project.projectStartDate ?? null, lang)],
                    ] as const).map(([icon, label, value]) => (
                      <View key={label} style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 3 }}>
                        <Text style={styles.factLabel}>{icon} {label}</Text>
                        <Text style={{ fontSize: 13, fontWeight: '600', color: ap.onSurface, flexShrink: 1, textAlign: isRtl ? 'left' : 'right' }}>{value}</Text>
                      </View>
                    ))}
                  </>
                ) : (
                  <Text style={[styles.cardSub, { textAlign: isRtl ? 'right' : 'left' }]}>📁 {lang === 'he' ? 'הסטודנט אינו רשום כרגע לפרויקט/תזה' : 'Student is not currently enrolled in a project/thesis'}</Text>
                )}
              </View>
              <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 10, marginTop: 10 }}>
                <View style={styles.summaryBox}>
                  <Text style={styles.summaryText}>📊 {lang === 'he' ? 'ממוצע ציונים עד כה' : 'Average grade so far'}</Text>
                  <Text style={{ fontSize: 24, fontWeight: '800', color: ap.onSurface, textAlign: 'center', marginVertical: 4 }}>{data?.averageGrade ?? '—'}</Text>
                  <Text style={styles.summaryText}>
                    {data?.gradedCount
                      ? (lang === 'he' ? `לפי ${data.gradedCount === 1 ? 'אבן דרך אחת' : `${data.gradedCount} אבני דרך`} עם ציון` : `From ${data.gradedCount} graded milestone${data.gradedCount === 1 ? '' : 's'}`)
                      : (lang === 'he' ? 'עדיין אין ציונים' : 'Nothing graded yet')}
                  </Text>
                </View>
                <View style={styles.summaryBox}>
                  <Text style={styles.summaryText}>📍 {lang === 'he' ? 'אבן דרך נוכחית' : 'Current Milestone'}</Text>
                  <Text style={{ fontSize: 15, fontWeight: '800', color: ap.onSurface, textAlign: 'center', marginVertical: 4 }}>
                    {currentMilestone ? (lang === 'he' ? currentMilestone.nameHe : currentMilestone.nameEn) : '—'}
                  </Text>
                  <Text style={styles.summaryText}>
                    {currentMilestone
                      ? `${statusLabel(currentMilestone.status, lang)} · ${lang === 'he' ? 'תאריך יעד:' : 'Due:'} ${formatDate(currentMilestone.dueDate, lang)}`
                      : project ? (lang === 'he' ? 'אין אבן דרך פעילה' : 'No active milestone') : (lang === 'he' ? 'עדיין לא בפרויקט/תזה' : 'Not in a project/thesis yet')}
                  </Text>
                  {stageProgressText(data?.stageProgress, currentMilestone?.dueDate ?? null, lang).map((line, i) => (
                    <Text key={line} style={[styles.summaryText, { marginTop: 4 }, i === 0 && { color: '#B3261E', fontWeight: '700' }]}>{line}</Text>
                  ))}
                </View>
              </View>
            </View>

            {editingDetails && !showPersonal && (
              <PersonalDetailsCard
                student={student}
                lang={lang}
                isRtl={isRtl}
                onSaved={loadDetail}
                onDirtyChange={reportDirty}
                onClose={() => { reportDirty('personal', false); setEditingDetails(false); }}
              />
            )}

            {/* Visual roadmap — the whole track at a glance: what's done, what's
                current, and what's still ahead, including submitted files.
                Like web's MilestoneTimeline embed, each card also holds this
                page's own actions (renderExtra): the due-date change, and on
                the seminar milestone its date plus performed / not performed. */}
            {project && milestoneRoadmap.length > 0 && (
              <View>
                <Text style={[styles.sectionTitle, { marginBottom: 8 }]}>
                  🗺️ {lang === 'he' ? 'מסלול אבני הדרך' : 'Milestone Roadmap'}
                </Text>
                <MilestoneRoadmap
                  milestones={milestoneRoadmap}
                  lang={lang}
                  isRtl={isRtl}
                  renderExtra={(m) => (
                    <>
                      {canScheduleSeminar && !!m.seminarScheduling && (
                        <SeminarInline
                          seminar={m}
                          row={{
                            milestoneId: m.id, projectTitleHe: project.titleHe, projectTitleEn: project.titleEn,
                            status: m.status, students: [{ id: student.id, name: student.name }],
                            supervisorName: project.supervisorName ?? '', schedule: m.seminarSchedule ?? null,
                            attempts: [], contactRequests: [],
                          }}
                          lang={lang}
                          isRtl={isRtl}
                          onSaved={loadDetail}
                        />
                      )}
                      {canEditDueDates && (
                        <DueDateInline milestone={m} needsApproval={dueDatesNeedApproval} lang={lang} isRtl={isRtl} onSaved={loadDetail} onDirtyChange={reportDirty} />
                      )}
                      {!!m.manualCompletion && (
                        <ManualCompletionInline milestone={m} lang={lang} isRtl={isRtl} onSaved={loadDetail} onDirtyChange={reportDirty} />
                      )}
                    </>
                  )}
                />
              </View>
            )}

            {/* Submitted milestones + grades */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>📤 {lang === 'he' ? 'אבני דרך שהוגשו' : 'Submitted Milestones'}</Text>
              {submittedMilestones.length === 0 ? (
                <Text style={styles.cardSub}>{lang === 'he' ? 'הסטודנט טרם הגיש אבני דרך' : 'The student has not submitted any milestones yet'}</Text>
              ) : (
                submittedMilestones.map((m, i) => (
                  <View
                    key={m.id}
                    style={{ paddingVertical: 8, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: ap.outlineVariant }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface }}>{lang === 'he' ? m.nameHe : m.nameEn}</Text>
                    <Text style={styles.cardSub}>
                      {lang === 'he' ? 'הוגש:' : 'Submitted:'} {formatDate(m.submittedAt, lang)} · {statusLabel(m.status, lang)}
                    </Text>
                    <Text style={[styles.cardSub, { fontWeight: '700' }]}>
                      {lang === 'he' ? 'ציון:' : 'Grade:'} {m.finalGrade !== null ? `${m.finalGrade}${m.gradeApproved || m.status === 'coordinator_approved' || m.status === 'completed' ? ' ✅' : ''}` : '—'}
                    </Text>
                  </View>
                ))
              )}
            </View>

            {/* Lower on the page, after the milestones. Completed courses — what project prerequisites are checked
                against when the student browses/applies. */}
            <CompletedCoursesCard
              key={`${student.id}-${JSON.stringify(student.completedCourses ?? [])}`}
              studentId={student.id}
              initial={student.completedCourses ?? []}
              suggestions={student.prerequisiteSubjects ?? []}
              required={project?.prerequisites ?? []}
              hasProject={!!project}
              lang={lang}
              isRtl={isRtl}
              onSaved={loadDetail}
              onDirtyChange={reportDirty}
            />

            {/* Thesis/project track — see server/src/config/studentTrack.ts */}
            {(student.trackPolicy === 'coordinator_gated' || showPersonal) && (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>🧭 {lang === 'he' ? 'מסלול (תזה/פרויקט)' : 'Track (Thesis/Project)'}</Text>
              {student.trackPolicy === 'coordinator_gated' ? (
                <>
                  <Text style={styles.cardSub}>
                    {lang === 'he' ? 'זכאות לתזה כרגע:' : 'Currently thesis-eligible:'}{' '}
                    {student.thesisEligibility?.eligible
                      ? (lang === 'he' ? 'כן ✅' : 'Yes ✅')
                      : (lang === 'he' ? 'לא' : 'No')}
                  </Text>
                  <Text style={styles.cardSub}>
                    {lang === 'he' ? 'מסלול שנבחר:' : 'Chosen track:'}{' '}
                    {student.track
                      ? (student.track === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : (lang === 'he' ? 'פרויקט' : 'Project'))
                      : (lang === 'he' ? 'טרם נבחר' : 'Not chosen yet')}
                    {student.trackLocked ? ` 🔒` : ''}
                  </Text>
                  <TextInput accessibilityLabel={lang === 'he' ? 'סיבה (אופציונלי)' : 'Reason (optional)'}
                    value={eligibilityReason}
                    onChangeText={setEligibilityReason}
                    placeholder={lang === 'he' ? 'סיבה (אופציונלי)' : 'Reason (optional)'}
                    style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8, marginTop: 8, fontSize: 13 }}
                  />
                  <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginTop: 8 }}>
                    <Pressable
                      disabled={savingEligibility}
                      onPress={() => confirmSave(lang, () => handleSetEligibility(true))}
                      style={{ flex: 1, backgroundColor: '#10B981', borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: savingEligibility ? 0.6 : 1 }}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: savingEligibility }}
                    >
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                        {lang === 'he' ? 'סמן כזכאי/ת לתזה' : 'Mark thesis-eligible'}
                      </Text>
                    </Pressable>
                    <Pressable
                      disabled={savingEligibility}
                      onPress={() => confirmSave(lang, () => handleSetEligibility(false))}
                      style={{ flex: 1, backgroundColor: '#EF4444', borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: savingEligibility ? 0.6 : 1 }}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: savingEligibility }}
                    >
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                        {lang === 'he' ? 'סמן כלא זכאי/ת' : 'Mark not eligible'}
                      </Text>
                    </Pressable>
                  </View>
                </>
              ) : (
                <Text style={styles.cardSub}>
                  {student.trackPolicy === 'signup_choice'
                    ? (lang === 'he'
                      ? `מסלול: ${student.track === 'thesis' ? 'תזה' : 'פרויקט'} (נבחר בהרשמה, נעול)`
                      : `Track: ${student.track === 'thesis' ? 'Thesis' : 'Project'} (chosen at signup, locked)`)
                    : (lang === 'he' ? 'מסלול: פרויקט בלבד (אין אפשרות תזה בתוכנית זו)' : 'Track: Project only (no thesis option in this program)')}
                </Text>
              )}
            </View>
            )}

            <RecentEventsCard studentId={student.id} lang={lang} isRtl={isRtl} onShowAll={() => {
              if (hasUnsaved) confirmDiscard(lang, () => setActiveTab('log'));
              else setActiveTab('log');
            }} />

            {!!data?.canSetWithdrawal && (
              <WithdrawalCard studentId={student.id} withdrawal={data.withdrawal ?? null} lang={lang} isRtl={isRtl} onChanged={loadDetail} />
            )}

            {showPersonal && (
              <PersonalDetailsCard student={student} lang={lang} isRtl={isRtl} onSaved={loadDetail} onDirtyChange={reportDirty} />
            )}

            {/* Communication */}
            {showPersonal && (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>☎️ {lang === 'he' ? 'פרטי התקשרות' : 'Communication'}</Text>
              {student.email ? (
                <Pressable onPress={() => Linking.openURL(`mailto:${student.email}`)} accessibilityRole="link">
                  <Text style={[styles.cardSub, { color: ap.primary, fontWeight: '600' }]}>✉️ {student.email}</Text>
                </Pressable>
              ) : (
                <Text style={[styles.cardSub, { fontStyle: 'italic' }]}>{lang === 'he' ? 'לא הוגדר אימייל' : 'No email on file'}</Text>
              )}
              {student.phoneNumber ? (
                <Pressable onPress={() => Linking.openURL(`tel:${student.phoneNumber}`)} accessibilityRole="link">
                  <Text style={[styles.cardSub, { color: ap.primary, fontWeight: '600' }]}>📞 {student.phoneNumber}</Text>
                </Pressable>
              ) : (
                <Text style={[styles.cardSub, { fontStyle: 'italic' }]}>{lang === 'he' ? 'לא הוגדר טלפון' : 'No phone number on file'}</Text>
              )}
            </View>
            )}
          </View>
        )}

        {!loading && !error && !student && (
          <Text style={styles.cardSub}>{lang === 'he' ? 'הסטודנט לא נמצא' : 'Student not found'}</Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// Coordinator / admin coordinator / system_admin only — the server
// (studentTrackController.ts's setStudentCompletedCourses) enforces the role
// and scope; anyone else gets its error message back on save. Replaces the
// whole list. Mirrors web's CompletedCoursesCard on students/[studentId].
function CompletedCoursesCard({
  studentId, initial, suggestions, required, hasProject, lang, isRtl, onSaved, onDirtyChange,
}: {
  studentId: string;
  initial: { subject: string; grade?: number }[];
  suggestions: string[];
  /** What the student's current project required of applicants. */
  required: { subject: string; minGrade?: number }[];
  hasProject: boolean;
  lang: 'he' | 'en';
  isRtl: boolean;
  onSaved: () => Promise<void> | undefined;
  onDirtyChange: (card: string, dirty: boolean) => void;
}) {
  const [rows, setRows] = useState(initial);
  const [subject, setSubject] = useState('');
  const [grade, setGrade] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  // A course typed but not added yet counts too — leaving would lose it.
  useReportDirty('courses', dirty || !!subject.trim() || !!grade.trim(), onDirtyChange);

  // Prerequisite names are matched exactly, so surface the faculty's
  // existing ones as tappable suggestions while typing.
  const query = subject.trim().toLowerCase();
  const matches = query
    ? suggestions.filter((s) => s.toLowerCase().includes(query) && s !== subject.trim()).slice(0, 5)
    : [];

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
    setRows((prev) => [...prev.filter((r) => r.subject !== trimmed), { subject: trimmed, grade: g }]);
    setSubject('');
    setGrade('');
    setError('');
  };

  const handleSave = () => {
    const missing = rows.find((r) => r.grade == null);
    if (missing) {
      setError(lang === 'he' ? `לקורס "${missing.subject}" אין ציון — הסר/י והוסף/י אותו מחדש עם ציון` : `"${missing.subject}" has no grade — remove it and add it again with a grade`);
      return;
    }
    confirmSave(lang, saveCourses);
  };

  const saveCourses = async () => {
    setSaving(true);
    setError('');
    try {
      await apiClient.put(`/api/project-coordinator/students/${studentId}/completed-courses`, {
        completedCourses: rows.map((r) => ({ subject: r.subject, grade: r.grade })),
      });
      await onSaved();
    } catch (err: any) {
      setError(err?.response?.data?.message || (lang === 'he' ? 'העדכון נכשל' : 'Update failed'));
    } finally {
      setSaving(false);
    }
  };

  const inputStyle = { borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8, fontSize: 13, color: ap.onSurface, textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>📚 {lang === 'he' ? 'קורסים שהושלמו' : 'Completed Courses'} ({rows.length})</Text>
      {hasProject && (
        <View style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 10, marginBottom: 8 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface, textAlign: isRtl ? 'right' : 'left' }}>
            {lang === 'he' ? 'קורסים שנדרשו כדי להגיש מועמדות לפרויקט/תזה הנוכחיים' : 'Courses required to apply for the current project/thesis'}
          </Text>
          {required.length === 0 && (
            <Text style={[styles.cardSub, { textAlign: isRtl ? 'right' : 'left' }]}>{lang === 'he' ? 'לא הוגדרו קורסי קדם לפרויקט/תזה' : 'No prerequisite courses were set for it'}</Text>
          )}
          {required.map((p) => {
            const done = initial.find((r) => r.subject === p.subject);
            return (
              <View key={p.subject} style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
                <Text style={{ flex: 1, fontSize: 13, color: ap.onSurface, textAlign: isRtl ? 'right' : 'left' }}>
                  {done && (p.minGrade == null || (done.grade ?? 0) >= p.minGrade) ? '✅' : '⚠️'} {p.subject}{p.minGrade != null ? ` (${lang === 'he' ? 'ציון מינימלי' : 'minimum'} ${p.minGrade})` : ''}
                </Text>
                <Text style={{ fontSize: 12, color: ap.onSurfaceVariant }}>{done ? `${lang === 'he' ? 'ציון:' : 'Grade:'} ${done.grade ?? '—'}` : lang === 'he' ? 'לא רשום שהושלם' : 'Not on record'}</Text>
              </View>
            );
          })}
        </View>
      )}
      <Text style={[styles.cardSub, { fontSize: 11 }]}>
        {lang === 'he'
          ? 'דרישות הקדם של פרויקטים נבדקות מול רשימה זו. שם הקורס חייב להיות זהה בדיוק לשם בדרישת הקדם — בחר/י מההצעות כשאפשר.'
          : "Project prerequisites are checked against this list. The course name must match the prerequisite's name exactly — pick from the suggestions when possible."}
      </Text>

      {rows.length === 0 && (
        <Text style={[styles.cardSub, { marginTop: 8 }]}>{lang === 'he' ? 'טרם נרשמו קורסים' : 'No courses on record yet'}</Text>
      )}
      {rows.map((r) => (
        <View key={r.subject} style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: ap.surfaceContainerLow, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginTop: 6 }}>
          <Text style={{ flex: 1, fontSize: 13, color: ap.onSurface, textAlign: isRtl ? 'right' : 'left' }}>{r.subject}</Text>
          <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, marginHorizontal: 8 }}>{lang === 'he' ? 'ציון:' : 'Grade:'} {r.grade ?? '—'}</Text>
          <Pressable
            onPress={() => setRows((prev) => prev.filter((x) => x.subject !== r.subject))}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`${lang === 'he' ? 'הסר' : 'Remove'} ${r.subject}`}
          >
            <Text style={{ color: '#EF4444', fontSize: 14 }}>✕</Text>
          </Pressable>
        </View>
      ))}

      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginTop: 10 }}>
        <TextInput
          value={subject}
          onChangeText={setSubject}
          placeholder={lang === 'he' ? 'שם הקורס' : 'Course name'}
          accessibilityLabel={lang === 'he' ? 'שם הקורס' : 'Course name'}
          style={[inputStyle, { flex: 1 }]}
        />
        <TextInput
          value={grade}
          onChangeText={setGrade}
          keyboardType="numeric"
          placeholder={lang === 'he' ? 'ציון' : 'Grade'}
          accessibilityLabel={lang === 'he' ? 'ציון' : 'Grade'}
          style={[inputStyle, { width: 70 }]}
        />
      </View>
      {matches.length > 0 && (
        <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {matches.map((m) => (
            <Pressable
              key={m}
              onPress={() => setSubject(m)}
              style={{ borderWidth: 1, borderColor: ap.primary, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 }}
              accessibilityRole="button"
            >
              <Text style={{ fontSize: 12, color: ap.primary }}>{m}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <Pressable
        onPress={addRow}
        style={{ borderWidth: 1, borderColor: ap.primary, borderRadius: 8, paddingVertical: 8, alignItems: 'center', marginTop: 8 }}
        accessibilityRole="button"
      >
        <Text style={{ color: ap.primary, fontWeight: '700', fontSize: 13 }}>{lang === 'he' ? '+ הוסף קורס' : '+ Add course'}</Text>
      </Pressable>

      {!!error && (
        <View style={{ backgroundColor: '#FEF2F2', borderRadius: 8, padding: 8, marginTop: 8 }}>
          <Text style={{ color: '#EF4444', fontSize: 12 }}>{error}</Text>
        </View>
      )}

      <Pressable
        disabled={saving || !dirty}
        onPress={handleSave}
        style={{ backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 10, alignItems: 'center', marginTop: 8, opacity: saving || !dirty ? 0.5 : 1 }}
        accessibilityRole="button"
        accessibilityState={{ disabled: saving || !dirty }}
      >
        <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{saving ? '…' : lang === 'he' ? 'שמור קורסים' : 'Save courses'}</Text>
      </Pressable>
      {dirty && !saving && (
        <Pressable onPress={() => { setRows(initial); setError(''); }} style={{ alignItems: 'center', marginTop: 6 }} accessibilityRole="button">
          <Text style={{ fontSize: 12, color: ap.onSurfaceVariant }}>{lang === 'he' ? 'בטל שינויים' : 'Discard changes'}</Text>
        </Pressable>
      )}
    </View>
  );
}

interface ChatMessage {
  id: string;
  type: 'text' | 'image';
  text: string;
  imageUrl: string | null;
  senderId: string;
  createdAt: string | null;
}

/** The staff member's own direct conversation with this student — the same
 *  thread as the Chats tab on the notifications screen (including messages
 *  sent from the Students Report's "Send message"). Shown inline here; the
 *  button opens the regular chat screen to reply. */
const DUE_DATE_ROLES: string[] = ['administrative_secretary', 'faculty_admin', 'program_head', 'grad_school_head', 'system_admin'];
const DUE_DATE_DIRECT_ROLES: string[] = ['faculty_admin', 'program_head', 'grad_school_head', 'system_admin'];

/** Inside each milestone's own card: change its due date while it still
 *  waits on the student (not yet submitted, or returned). PUT
 *  /api/milestones/:id — the administrative coordinator's change needs a
 *  reason and goes for approval; higher roles apply it at once. Mirrors
 *  web's DueDateInline. */
function DueDateInline({ milestone: m, needsApproval, lang, isRtl, onSaved, onDirtyChange }: {
  milestone: RoadmapMilestone; needsApproval: boolean; lang: 'he' | 'en'; isRtl: boolean;
  onSaved: () => Promise<void> | void; onDirtyChange: (card: string, dirty: boolean) => void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useReportDirty(`due-${m.id}`, editing && (!!date.trim() || !!reason.trim()), onDirtyChange);

  const editable = m.status === 'pending' || m.status === 'rejected';
  if (!editable && !notice) return null;

  const toInput = (iso: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  };
  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) || isNaN(Date.parse(`${date.trim()}T12:00:00`))) {
      setError(he ? 'תאריך לא תקין (YYYY-MM-DD).' : 'Invalid date (YYYY-MM-DD).'); return;
    }
    if (needsApproval && !reason.trim()) { setError(he ? 'יש לכתוב סיבה לשינוי.' : 'Please write a reason for the change.'); return; }
    setSaving(true); setError('');
    try {
      const res: any = await apiClient.put(`/api/milestones/${m.id}`, { dueDate: `${date.trim()}T12:00:00`, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setEditing(false);
      setNotice((res?.data ?? res)?.pendingApproval
        ? (he ? 'הבקשה לשינוי התאריך נשלחה לאישור.' : 'The date change was sent for approval.')
        : (he ? 'תאריך היעד עודכן והסטודנט/ית קיבל/ה הודעה.' : 'The due date was updated and the student was notified.'));
      await onSaved();
    } catch (err: any) {
      setError(err?.response?.data?.message ?? err?.message ?? (he ? 'עדכון התאריך נכשל.' : 'Could not update the date.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ marginTop: 6 }}>
      {!!notice && <Text style={[{ fontSize: 12, color: '#1b7f3b', marginBottom: 6 }, align]}>{notice}</Text>}
      {editable && !editing && (
        <Pressable
          onPress={() => { setEditing(true); setDate(toInput(m.dueDate)); setReason(''); setError(''); setNotice(''); }}
          accessibilityRole="button"
          style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
        >
          <Text style={{ fontSize: 12, fontWeight: '600', color: ap.onSurface }}>🗓️ {he ? 'שינוי תאריך יעד' : 'Change due date'}</Text>
        </Pressable>
      )}
      {editing && (
        <View style={{ gap: 6, backgroundColor: ap.surfaceContainerLow, borderRadius: 8, padding: 10 }}>
          <Text style={[{ fontSize: 12, color: ap.onSurface }, align]}>{he ? 'תאריך יעד חדש (YYYY-MM-DD)' : 'New due date (YYYY-MM-DD)'}</Text>
          <TextInput
            accessibilityLabel={he ? 'תאריך יעד חדש' : 'New due date'}
            value={date}
            onChangeText={setDate}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={ap.onSurfaceVariant}
            autoCapitalize="none"
            style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: ap.onSurface, backgroundColor: '#fff', textAlign: 'left' }}
          />
          <TextInput
            accessibilityLabel={he ? 'סיבה' : 'Reason'}
            value={reason}
            onChangeText={setReason}
            multiline
            placeholder={he ? (needsApproval ? 'סיבה (חובה — השינוי נשלח לאישור)' : 'סיבה (לא חובה)') : (needsApproval ? 'Reason (required — goes for approval)' : 'Reason (optional)')}
            placeholderTextColor={ap.onSurfaceVariant}
            style={[{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: ap.onSurface, backgroundColor: '#fff', minHeight: 50 }, align]}
          />
          {!!error && <Text style={[{ fontSize: 12, color: '#b3261e' }, align]}>{error}</Text>}
          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8 }}>
            <Pressable onPress={save} disabled={saving} accessibilityRole="button"
              style={{ backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14, opacity: saving ? 0.6 : 1 }}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{saving ? '…' : needsApproval ? (he ? 'שליחה לאישור' : 'Send for approval') : (he ? 'שמירה' : 'Save')}</Text>
            </Pressable>
            <Pressable onPress={() => setEditing(false)} disabled={saving} accessibilityRole="button"
              style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14 }}>
              <Text style={{ fontSize: 13, color: ap.onSurface }}>{he ? 'ביטול' : 'Cancel'}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

/** Inside a milestone's own card: mark it completed when the student finished
 *  it outside the system (with its grade, if known), or take that back.
 *  Mirrors web's ManualCompletionInline. */
function ManualCompletionInline({ milestone: m, lang, isRtl, onSaved, onDirtyChange }: {
  milestone: RoadmapMilestone; lang: 'he' | 'en'; isRtl: boolean;
  onSaved: () => Promise<void> | void; onDirtyChange: (card: string, dirty: boolean) => void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [grade, setGrade] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useReportDirty(`manual-${m.id}`, editing && (!!reason.trim() || !!grade.trim()), onDirtyChange);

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
      await apiClient.post(`/api/admin/milestones/${encodeURIComponent(m.id)}/override`, {
        reason: reason.trim(), completed: canComplete, ...(withGrade ? { grade: n } : {}),
      });
      setEditing(false);
      await onSaved();
    } catch (err: any) {
      setError(err?.response?.data?.message ?? err?.message ?? (he ? 'השמירה נכשלה.' : 'Save failed.'));
    } finally {
      setSaving(false);
    }
  };
  const input = { borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: ap.onSurface, backgroundColor: '#fff' };

  return (
    <View style={{ marginTop: 6, gap: 6 }}>
      {showGrade && <ImportedGradeEntry key={String(m.finalGrade)} milestoneId={m.id} finalGrade={m.finalGrade ?? null} lang={lang} onSaved={onSaved} />}
      {(canComplete || canUndo) && !editing && (
        <Pressable
          onPress={() => { setEditing(true); setReason(''); setGrade(''); setError(''); }}
          accessibilityRole="button"
          style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
        >
          <Text style={{ fontSize: 12, fontWeight: '600', color: ap.onSurface }}>
            {canComplete ? (he ? '✅ סימון כהושלמה' : '✅ Mark completed') : (he ? '↩️ ביטול הסימון כהושלמה' : '↩️ Undo mark completed')}
          </Text>
        </Pressable>
      )}
      {editing && (
        <View style={{ gap: 6, backgroundColor: ap.surfaceContainerLow, borderRadius: 8, padding: 10 }}>
          <Text style={[{ fontSize: 13, color: ap.onSurface }, align]}>
            {canComplete
              ? (he ? 'לאבן דרך שהושלמה מחוץ למערכת. הסטודנט/ית יעבור/תעבור לאבן הדרך הבאה.' : 'For a milestone finished outside the system. The student moves to the next milestone.')
              : (he ? 'הסטודנט/ית יחזור/תחזור לאבן הדרך הזו, וציון שהוזן ידנית יימחק.' : 'The student goes back to this milestone, and a grade entered by hand is removed.')}
          </Text>
          {canComplete && takesGrade && (
            <TextInput
              accessibilityLabel={he ? 'ציון' : 'Grade'}
              value={grade}
              onChangeText={setGrade}
              keyboardType="numeric"
              placeholder={he ? 'ציון 0–100 (אפשר להזין גם אחר כך)' : 'Grade 0–100 (can be entered later)'}
              placeholderTextColor={ap.onSurfaceVariant}
              style={[input, align]}
            />
          )}
          <TextInput
            accessibilityLabel={he ? 'סיבה' : 'Reason'}
            value={reason}
            onChangeText={setReason}
            multiline
            placeholder={he ? 'סיבה (חובה)' : 'Reason (required)'}
            placeholderTextColor={ap.onSurfaceVariant}
            style={[input, { minHeight: 50 }, align]}
          />
          {!!error && <Text accessibilityRole="alert" style={[{ fontSize: 12, color: '#b3261e' }, align]}>{error}</Text>}
          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8 }}>
            <Pressable onPress={save} disabled={saving} accessibilityRole="button"
              style={{ backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14, opacity: saving ? 0.6 : 1 }}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{saving ? '…' : he ? 'שמירה' : 'Save'}</Text>
            </Pressable>
            <Pressable onPress={() => setEditing(false)} disabled={saving} accessibilityRole="button"
              style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14 }}>
              <Text style={{ fontSize: 13, color: ap.onSurface }}>{he ? 'ביטול' : 'Cancel'}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

/** Inside the seminar milestone's own card: its date with the seminar
 *  calendar's set/change dialog, and once the seminar time has started,
 *  "performed" / "not performed" (components/SeminarsPanel.tsx). Not
 *  performed goes straight to picking a new date. Mirrors web's SeminarInline. */
function SeminarInline({ seminar, row, lang, isRtl, onSaved }: {
  seminar: RoadmapMilestone; row: SeminarRow; lang: 'he' | 'en'; isRtl: boolean; onSaved: () => Promise<void> | void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [dateOpen, setDateOpen] = useState<SeminarRow | null>(null);
  const [outcome, setOutcome] = useState<boolean | null | undefined>(undefined);
  // Re-checked every 30s so the outcome buttons appear once the time arrives.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const slot = seminar.seminarSchedule ?? null;
  const awaiting = seminar.status === 'seminar_awaiting_date';
  const scheduled = seminar.status === 'seminar_scheduled';
  const started = scheduled && seminarHasStarted(slot, now);
  const btn = { borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 };

  return (
    <View style={{ marginTop: 8, backgroundColor: '#F5F3FF', borderRadius: 10, padding: 10 }}>
      <Text style={[{ fontSize: 12, fontWeight: '700', color: SEMINAR_COLOR }, align]}>📅 {he ? 'מועד הסמינר' : 'Seminar date'}</Text>
      <Text style={[{ fontSize: 13, color: ap.onSurface, marginTop: 2 }, align]}>
        {slot?.date ? `${formatSeminarDay(slot.date, lang)} ${he ? 'בשעה' : 'at'} ${slot.time}${slot.location ? ` · ${slot.location}` : ''}` : (he ? 'טרם נקבע מועד' : 'No date set yet')}
      </Text>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        {(awaiting || (scheduled && !started)) && (
          <Pressable onPress={() => setDateOpen(row)} accessibilityRole="button" style={[btn, { backgroundColor: SEMINAR_COLOR }]}>
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{awaiting ? (he ? '📅 קביעת מועד' : '📅 Set date') : (he ? '✏️ שינוי מועד' : '✏️ Change date')}</Text>
          </Pressable>
        )}
        {/* Before the booked time too: the talk may have been held earlier.
            The dialog says so before anything is saved. */}
        {scheduled && !started && (
          <Pressable onPress={() => setOutcome(true)} accessibilityRole="button" style={[btn, { backgroundColor: '#10B981' }]}>
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>✅ {he ? 'אישור ביצוע' : 'Confirm performed'}</Text>
          </Pressable>
        )}
        {started && (
          <>
            <Pressable onPress={() => setOutcome(true)} accessibilityRole="button" style={[btn, { backgroundColor: '#10B981' }]}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>✅ {he ? 'הסמינר בוצע' : 'Performed'}</Text>
            </Pressable>
            <Pressable onPress={() => setOutcome(false)} accessibilityRole="button" style={[btn, { backgroundColor: '#EF4444' }]}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>✗ {he ? 'הסמינר לא בוצע' : 'Not performed'}</Text>
            </Pressable>
          </>
        )}
      </View>
      {scheduled && !started && !!slot?.time && (
        <Text style={[{ fontSize: 12, color: ap.onSurfaceVariant, marginTop: 6 }, align]}>
          🕐 {he ? 'הסמינר התקיים לפני המועד? אפשר לאשר ביצוע כבר עכשיו. "לא בוצע" ייפתח במועד הסמינר.' : 'Held before the booked date? You can confirm it now. "Not performed" opens at the seminar time.'}
        </Text>
      )}
      {!awaiting && !scheduled && (
        <Text style={[{ fontSize: 12, color: ap.onSurfaceVariant, marginTop: 4 }, align]}>
          {slot
            ? (he ? 'הסמינר הושלם.' : 'The seminar is done.')
            : (he ? 'הסטודנט/ית עוד לא הגיע/ה לשלב קביעת מועד הסמינר (ממתין לאישור המנחה).' : 'Not at the seminar-date stage yet (waiting for the supervisor).')}
        </Text>
      )}
      {!!dateOpen && (
        <SeminarDateModal
          seminar={dateOpen}
          initialDate={dateOpen.schedule?.date ?? ''}
          lang={lang}
          isRtl={isRtl}
          onClose={() => setDateOpen(null)}
          onSaved={() => { setDateOpen(null); onSaved(); }}
        />
      )}
      {outcome !== undefined && (
        <SeminarOutcomeModal
          seminar={row}
          choice={outcome}
          lang={lang}
          isRtl={isRtl}
          onClose={() => setOutcome(undefined)}
          onSaved={async (performed) => {
            setOutcome(undefined);
            await onSaved();
            if (!performed) setDateOpen({ ...row, status: 'seminar_awaiting_date', schedule: null });
          }}
        />
      )}
    </View>
  );
}

function withdrawalLabel(kind: 'withdrew' | 'stopped_studies', lang: 'he' | 'en'): string {
  return kind === 'withdrew' ? (lang === 'he' ? 'פרש/ה' : 'Withdrew') : (lang === 'he' ? 'הפסיק/ה לימודים' : 'Stopped studies');
}

/** The 5 newest log events on the overview (mirrors web's RecentEventsCard). */
function RecentEventsCard({ studentId, lang, isRtl, onShowAll }: { studentId: string; lang: 'he' | 'en'; isRtl: boolean; onShowAll: () => void }) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiClient.get(`/api/project-coordinator/students/${studentId}/timeline`)
      .then((res: any) => { if (!cancelled) setEvents(res.data?.events ?? []); })
      .catch(() => { if (!cancelled) setEvents([]); });
    return () => { cancelled = true; };
  }, [studentId]);
  return (
    <View style={styles.card}>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={styles.sectionTitle}>📜 {he ? 'אירועים ושינויים אחרונים' : 'Latest events and changes'}</Text>
        <Pressable onPress={onShowAll} accessibilityRole="button">
          <Text style={{ fontSize: 12, fontWeight: '700', color: ap.primary }}>{he ? 'ליומן המלא ←' : 'Full log →'}</Text>
        </Pressable>
      </View>
      {!events ? <ActivityIndicator /> : events.length === 0 ? (
        <Text style={[styles.cardSub, align]}>{he ? 'עדיין אין אירועים בתיק' : 'No events yet'}</Text>
      ) : events.slice(0, 5).map((e) => (
        <Text key={e.id} style={[{ fontSize: 12, color: ap.onSurface, marginTop: 4 }, align]}>
          <Text style={{ color: ap.onSurfaceVariant }}>{e.at ? new Date(e.at).toLocaleDateString(he ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short' }) : '—'}</Text>
          {' · '}<Text style={{ fontWeight: '700' }}>{he ? e.labelHe : e.labelEn}</Text>
          {(he ? e.milestoneNameHe : e.milestoneNameEn) ? ` · ${he ? e.milestoneNameHe : e.milestoneNameEn}` : ''}
          {e.change ? `  (${e.change})` : ''}
        </Text>
      ))}
    </View>
  );
}

/** Mark the student as withdrew / stopped studies, or undo it (web: WithdrawalCard). */
function WithdrawalCard({ studentId, withdrawal, lang, isRtl, onChanged }: {
  studentId: string;
  withdrawal: NonNullable<StudentDetail['withdrawal']> | null;
  lang: 'he' | 'en';
  isRtl: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [kind, setKind] = useState<'withdrew' | 'stopped_studies'>('withdrew');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = (err: any) => Alert.alert(he ? 'שגיאה' : 'Error', err?.response?.data?.message || (he ? 'העדכון נכשל' : 'Update failed'));
  const mark = () => Alert.alert(
    he ? 'לסמן?' : 'Mark?',
    he ? `לסמן את הסטודנט/ית כ"${withdrawalLabel(kind, 'he')}"? הכניסה תיחסם והפרויקט/התזה יוקפאו באבן הדרך הנוכחית. אפשר לבטל בהמשך.`
      : `Mark as "${withdrawalLabel(kind, 'en')}"? Login is blocked and the project/thesis frozen at its current milestone. This can be undone.`,
    [
      { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
      { text: he ? 'סמן/י' : 'Mark', style: 'destructive', onPress: async () => {
        setBusy(true);
        try { await apiClient.post(`/api/project-coordinator/students/${studentId}/withdrawal`, { kind, reason: reason.trim() || undefined }); setReason(''); await onChanged(); }
        catch (err) { fail(err); } finally { setBusy(false); }
      } },
    ],
  );
  const undo = () => Alert.alert(
    he ? 'החזרה ללימודים' : 'Back to studies',
    he ? 'הכניסה תיפתח, הפרויקט ימשיך מאותה אבן דרך ותאריכי היעד הפתוחים יידחו בזמן שהיה מוקפא.' : 'Login reopens, the project continues from the same milestone and open due dates move forward by the frozen time.',
    [
      { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
      { text: he ? 'אישור' : 'Confirm', onPress: async () => {
        setBusy(true);
        try {
          const res: any = await apiClient.delete(`/api/project-coordinator/students/${studentId}/withdrawal`);
          if (res?.data?.signInRestored === false) Alert.alert(he ? 'שימו לב' : 'Note', he ? 'הסימון בוטל, אך החשבון נעול מסיבת אבטחה — מנהל המערכת צריך לשחרר אותו.' : 'Undone, but the account is locked for a security reason — the system admin must release it.');
          await onChanged();
        } catch (err) { fail(err); } finally { setBusy(false); }
      } },
    ],
  );

  return (
    <View style={styles.card}>
      <Text style={[styles.sectionTitle, align]}>🚪 {he ? 'סטטוס לימודים' : 'Study status'}</Text>
      {withdrawal ? (
        <>
          <Text style={[styles.cardSub, align]}>{he ? 'מסומן/ת כ:' : 'Marked as:'} {withdrawalLabel(withdrawal.kind, lang)}</Text>
          <Pressable disabled={busy} onPress={undo} style={{ marginTop: 8, backgroundColor: '#10B981', borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: busy ? 0.6 : 1 }} accessibilityRole="button">
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{he ? '↩ החזרה ללימודים (ביטול הסימון)' : '↩ Back to studies (undo)'}</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={[styles.cardSub, align, { fontSize: 12 }]}>
            {he ? 'סימון חוסם את הכניסה ומקפיא את הפרויקט/התזה באבן הדרך הנוכחית. בדוחות יופיע אם פרש/ה או הפסיק/ה לימודים.' : 'Marking blocks login and freezes the project/thesis at its current milestone. Reports show which.'}
          </Text>
          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 6, marginTop: 8 }} accessibilityRole="radiogroup">
            {(['withdrew', 'stopped_studies'] as const).map((k) => (
              <Pressable key={k} onPress={() => setKind(k)} accessibilityRole="radio" accessibilityState={{ checked: kind === k }}
                style={{ borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, borderColor: kind === k ? '#EF4444' : ap.outlineVariant, backgroundColor: kind === k ? '#FEF2F2' : 'transparent' }}>
                <Text style={{ fontSize: 12, fontWeight: '600', color: kind === k ? '#B91C1C' : ap.onSurface }}>{withdrawalLabel(k, lang)}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput
            accessibilityLabel={he ? 'הערה / סיבה (לא חובה)' : 'Note / reason (optional)'}
            value={reason}
            onChangeText={setReason}
            placeholder={he ? 'הערה / סיבה (לא חובה)' : 'Note / reason (optional)'}
            multiline
            style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8, marginTop: 8, fontSize: 13, textAlign: isRtl ? 'right' : 'left' }}
          />
          <Pressable disabled={busy} onPress={mark} style={{ marginTop: 8, backgroundColor: '#EF4444', borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: busy ? 0.6 : 1 }} accessibilityRole="button">
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{he ? 'סמן/י' : 'Mark'}</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

interface TimelineEvent {
  id: string; source: 'record' | 'audit'; type: string;
  labelHe: string; labelEn: string; at: string | null;
  actorName: string | null; actorRole: string | null;
  milestoneNameHe: string | null; milestoneNameEn: string | null;
  reason: string | null; change: string | null;
}

const LOG_DOT: Record<string, string> = {
  milestone_rejected: '#EF4444', final_grade_rejected: '#EF4444', grade_override_rejected: '#EF4444', exceptional_action_rejected: '#EF4444',
  deadline_overridden: '#F59E0B', clock_paused: '#F59E0B', clock_resumed: '#F59E0B',
  milestone_approved: '#10B981', final_grade_approved: '#10B981', project_completed: '#10B981',
};

type LogFilter = 'all' | 'rejections' | 'extensions' | 'grades' | 'changes';
const LOG_FILTERS: Array<{ key: LogFilter; he: string; en: string }> = [
  { key: 'all', he: 'הכל', en: 'All' },
  { key: 'rejections', he: 'דחיות', en: 'Rejections' },
  { key: 'extensions', he: 'הארכות', en: 'Extensions' },
  { key: 'grades', he: 'ציונים', en: 'Grades' },
  { key: 'changes', he: 'שינויים', en: 'Changes' },
];

function logMatches(e: TimelineEvent, f: LogFilter): boolean {
  switch (f) {
    case 'all': return true;
    case 'rejections': return e.type.includes('rejected');
    case 'extensions': return e.type === 'deadline_overridden' || e.type.startsWith('clock_') || e.type.startsWith('exceptional_action');
    case 'grades': return e.type.includes('grade');
    case 'changes': return e.source === 'audit' && !e.type.includes('grade') && e.type !== 'deadline_overridden' && !e.type.startsWith('clock_');
  }
}

/** Everything that happened with the student's file, newest first — mirrors
 *  web's StudentLogTab (server studentTimelineController.ts). */
function StudentLogSection({ studentId, lang, isRtl }: { studentId: string; lang: 'he' | 'en'; isRtl: boolean }) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<LogFilter>('all');

  useEffect(() => {
    let cancelled = false;
    apiClient.get(`/api/project-coordinator/students/${studentId}/timeline`)
      .then((res: any) => { if (!cancelled) setEvents(res.data?.events ?? []); })
      .catch((err: any) => { if (!cancelled) setError(err?.response?.data?.message || (he ? 'טעינת היומן נכשלה' : 'Failed to load the log')); });
    return () => { cancelled = true; };
  }, [studentId, he]);

  if (error) return <Text style={{ color: '#EF4444', fontSize: 13 }}>{error}</Text>;
  if (!events) return <ActivityIndicator style={{ marginTop: 16 }} />;
  const shown = events.filter((e) => logMatches(e, filter));

  return (
    <View style={styles.card}>
      <Text style={[styles.sectionTitle, align]}>📜 {he ? 'יומן אירועים בתיק הסטודנט' : "Events in the student's file"}</Text>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6, marginVertical: 8 }}>
        {LOG_FILTERS.map((f) => {
          const active = filter === f.key;
          return (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              style={{ borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, borderColor: active ? ap.primary : ap.outlineVariant, backgroundColor: active ? ap.primary : 'transparent' }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#fff' : ap.onSurface }}>{he ? f.he : f.en}</Text>
            </Pressable>
          );
        })}
      </View>
      {shown.length === 0 ? (
        <Text style={[styles.cardSub, align]}>{he ? 'אין אירועים להצגה' : 'No events to show'}</Text>
      ) : shown.map((e, i) => {
        const milestone = he ? e.milestoneNameHe : e.milestoneNameEn;
        const by = [e.actorName, e.actorRole ? roleLabel(e.actorRole as AppRole, lang) : null].filter(Boolean).join(' · ');
        return (
          <View key={e.id} style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 10, paddingVertical: 8, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: ap.outlineVariant }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 4, backgroundColor: LOG_DOT[e.type] ?? ap.primary }} />
            <View style={{ flex: 1 }}>
              <Text style={[{ fontSize: 13, color: ap.onSurface }, align]}>
                <Text style={{ fontWeight: '700' }}>{he ? e.labelHe : e.labelEn}</Text>
                {milestone ? ` · ${milestone}` : ''}
                {e.change ? `  (${e.change})` : ''}
              </Text>
              <Text style={[styles.cardSub, align, { fontSize: 11 }]}>
                {e.at ? new Date(e.at).toLocaleString(he ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                {by ? ` · ${by}` : ''}
              </Text>
              {!!e.reason && (
                <Text style={[{ fontSize: 12, color: ap.onSurface, backgroundColor: ap.surfaceContainerLow, borderRadius: 6, padding: 6, marginTop: 4 }, align]}>{e.reason}</Text>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function StudentMessagesSection({ studentId, studentName, lang }: { studentId: string; studentName: string; lang: 'he' | 'en' }) {
  const router = useRouter();
  const isRtl = lang === 'he';
  const myUid = auth.currentUser?.uid;
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiClient.get('/api/chats/dashboard');
        const chat = (res.data?.chats ?? []).find((c: any) => c.otherUid === studentId && (c.type ?? 'direct') === 'direct');
        if (cancelled) return;
        setChatId(chat?.chatId ?? null);
        if (chat?.chatId) {
          const msgs = await apiClient.get(`/api/chats/${chat.chatId}/messages`);
          if (!cancelled) setMessages(Array.isArray(msgs.data?.messages) ? msgs.data.messages : Array.isArray(msgs.data) ? msgs.data : []);
        }
      } catch {
        if (!cancelled) setError(lang === 'he' ? 'טעינת השיחות נכשלה' : 'Failed to load conversations');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [studentId, lang]);

  const openChat = (id: string) => {
    router.push({ pathname: '/message/[chatId]', params: { chatId: id, otherName: studentName, otherRole: 'student', lang } } as any);
  };

  // Only creates the chat when staff explicitly asks to start one.
  const startChat = async () => {
    setStarting(true);
    try {
      const res = await apiClient.post('/api/chats', { recipientId: studentId });
      openChat(res.data.chatId);
    } catch (err: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', err?.response?.data?.message || (lang === 'he' ? 'פתיחת השיחה נכשלה' : 'Could not start the conversation'));
    } finally {
      setStarting(false);
    }
  };

  if (loading) return <ActivityIndicator style={{ marginTop: 24 }} />;

  return (
    <View style={styles.card}>
      {!!error && <Text style={{ color: '#EF4444', fontSize: 13, marginBottom: 8 }}>{error}</Text>}
      {!chatId || messages.length === 0 ? (
        <Text style={[styles.cardSub, { textAlign: isRtl ? 'right' : 'left' }]}>
          💬 {lang === 'he' ? 'עדיין לא נשלחו הודעות לסטודנט/ית זה/זו.' : 'No messages with this student yet.'}
        </Text>
      ) : (
        <View style={{ gap: 6 }}>
          {messages.map((m) => {
            const mine = m.senderId === myUid;
            return (
              <View key={m.id} style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
                <View style={{ maxWidth: '85%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: mine ? ap.primary : ap.surfaceContainer }}>
                  {m.type === 'image' && m.imageUrl ? (
                    <Pressable onPress={() => Linking.openURL(m.imageUrl!)} accessibilityRole="link">
                      <Text style={{ fontSize: 13, color: mine ? '#fff' : ap.onSurface }}>🖼️ {lang === 'he' ? 'תמונה' : 'Image'}</Text>
                    </Pressable>
                  ) : (
                    <Text style={{ fontSize: 13, color: mine ? '#fff' : ap.onSurface }}>{m.text}</Text>
                  )}
                </View>
                {!!m.createdAt && (
                  <Text style={{ fontSize: 10, color: ap.onSurfaceVariant, marginTop: 2 }}>
                    {new Date(m.createdAt).toLocaleString(lang === 'he' ? 'he-IL' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
      )}
      <Pressable
        disabled={starting}
        onPress={() => (chatId ? openChat(chatId) : startChat())}
        style={{ marginTop: 12, backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: starting ? 0.6 : 1 }}
        accessibilityRole="button"
        accessibilityState={{ disabled: starting }}
      >
        <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
          {starting ? '…' : chatId ? (lang === 'he' ? 'פתיחת השיחה' : 'Open conversation') : (lang === 'he' ? 'התחלת שיחה' : 'Start a conversation')}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = {
  card: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
  },
  cardTitle: { fontSize: 16, fontWeight: '700' as const, color: ap.onSurface, marginBottom: 6 },
  sectionTitle: { fontSize: 14, fontWeight: '700' as const, color: ap.onSurface, marginBottom: 6 },
  cardSub: { fontSize: 13, color: ap.onSurfaceVariant, marginTop: 2 },
  summaryBox: { flex: 1, backgroundColor: ap.surfaceContainerLow, borderRadius: 10, padding: 10 },
  summaryText: { fontSize: 12, color: ap.onSurfaceVariant, textAlign: 'center' as const },
  factLabel: { fontSize: 12, color: ap.onSurfaceVariant },
};
