'use client';

// app/program_head/dashboard/page.tsx
// Ported from mobile/app/program_head/program_head_dashboard.tsx. The
// dashboard data itself still comes from one read-only endpoint (GET
// /api/program-head/:uid/dashboard), but the Approvals tab's two real item
// types ('examiners', 'template') now actually act — program_head was added
// to the same first-tier approveExaminerRecommendation/approveTemplateProposal
// endpoints coordinator/faculty_admin already use (coordinatorController.ts,
// facultyTemplateController.ts) instead of staying a read-only display with
// no onPress at all, as it was on mobile.

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { SupervisorsOverviewTab } from '@/components/staff/SupervisorsOverviewTab';
import { useRouter, useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { getFacultyColor } from '@/lib/facultyColors';
import { DELEGATE_MANAGEABLE_ROLES, type AppRole } from '@/lib/roles';
import { ClockPauseControl } from '@/components/ClockPauseControl';
import { TrackChangeControl } from '@/components/TrackChangeControl';
import { ExceptionalActionQueue } from '@/components/ExceptionalActionQueue';
import { PendingSignoffsWidget } from '@/components/dashboard/PendingSignoffsWidget';
import { ManagedStaffTab } from '@/components/staff/ManagedStaffTab';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import {
  STUDENTS_TAB_FIELD_GUIDE, STUDENTS_TAB_GUIDE_KEY,
  APPROVALS_TAB_FIELD_GUIDE, APPROVALS_TAB_GUIDE_KEY,
  SUPERVISORS_TAB_FIELD_GUIDE, SUPERVISORS_TAB_GUIDE_KEY,
  STAFF_TAB_FIELD_GUIDE, STAFF_TAB_GUIDE_KEY,
} from './fieldGuide';
import type { AdminUserRecord } from '@/app/admin/panel/types';
import { NumberDetailsModal } from '@/components/dashboard/NumberDetailsModal';
import { programCardRows, type ProgramCard } from './cardRows';

const PROGRAM_HEAD_ROLES: AppRole[] = ['program_head', 'system_admin'];

// No "My Projects" tab: a program_head who's also a supervisor reaches their
// own projects by switching to the Supervisor role — supervisor content
// stays in the supervisor portal only.
type ProgramHeadTab = 'students' | 'approvals' | 'supervisors' | 'staff';
const PROGRAM_HEAD_TABS: ProgramHeadTab[] = ['students', 'approvals', 'supervisors', 'staff'];
const isProgramHeadTab = (v: string | null): v is ProgramHeadTab => !!v && (PROGRAM_HEAD_TABS as string[]).includes(v);

interface StudentRow {
  uid: string;
  projectId: string;
  studentName: string;
  titleHe?: string;
  titleEn?: string;
  primaryStatus?: string;
  trackType: 'thesis' | 'masters_project';
  supervisorName: string;
  currentMilestone: string;
  currentMilestoneHe?: string;
  daysInStage: number;
  daysInProject?: number | null;
  deadline: string | null;
  isOverdue: boolean;
  isActivelyPaused: boolean;
  facultyId: string;
}

interface PendingApproval {
  id: string;
  type: string;
  studentName: string;
  description: string;
  submittedAt: string;
}

// The only two types getProgramHeadDashboard's pendingApprovals ever
// contains (programHeadController.ts) — mirrors grad_school_head/
// dashboard/page.tsx's own APPROVAL_TYPE_LABEL, restricted to these two.
const APPROVAL_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  examiners: { he: 'אישור בוחנים', en: 'Examiner Approval' },
  template: { he: 'אישור תבנית פקולטית', en: 'Faculty Template' },
};

interface SupervisorLoad {
  supervisorName: string;
  supervisorEmail: string;
  activeStudents: number;
}

function ProgramHeadDashboardContent() {
  const { loading: guardLoading, isAllowed } = useRequireRole(PROGRAM_HEAD_ROLES);
  const { firebaseUser, activeRole } = useAuth();
  const { lang, t } = useLanguage();
  const searchParams = useSearchParams();
  const router = useRouter();

  // The URL's `?tab=` is the single source of truth for which tab is open —
  // no separate mirrored state — so the sidebar's links actually switch
  // tabs even when this page is already mounted.
  const paramTab = searchParams.get('tab');
  const tab: ProgramHeadTab = isProgramHeadTab(paramTab) ? paramTab : 'students';
  const [headName, setHeadName] = useState('');
  // The number card whose list is open.
  const [openCard, setOpenCard] = useState<ProgramCard | null>(null);
  const [facultyId, setFacultyId] = useState('');
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [, setSupervisorLoads] = useState<SupervisorLoad[]>([]);
  const [stats, setStats] = useState({ totalStudents: 0, activeStudents: 0, overdueCount: 0, pendingCount: 0 });
  const [staff, setStaff] = useState<AdminUserRecord[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Approvals tab. Server-side, program_head is now allowed onto the same
  // first-tier approveExaminerRecommendation/approveTemplateProposal
  // endpoints coordinator/faculty_admin already use (see
  // coordinatorController.ts and facultyTemplateController.ts) — this
  // dashboard's own pendingApprovals only ever surfaces 'examiners' and
  // 'template' items (programHeadController.ts), so those are the only two
  // types handled below. Examiner rejection needs no reason — same
  // no-reason convention coordinator/home/RecommendationCard.tsx's own
  // reject button already uses for this exact endpoint; template rejection
  // does require one (rejectTemplateProposal 400s without it), so that one
  // gets the reason-input step grad_school_head/dashboard/page.tsx already
  // established for its own reject-with-reason flows.
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [templateRejectTargetId, setTemplateRejectTargetId] = useState<string | null>(null);
  const [templateRejectReason, setTemplateRejectReason] = useState('');

  const [search, setSearch] = useState('');
  const [filterOverdue, setFilterOverdue] = useState(false);
  const [filterTrack, setFilterTrack] = useState<'all' | 'thesis' | 'masters_project'>('all');

  // Separate from the enrolled-students list/search above — that list only
  // covers students already on an active project, but a coordinator_gated
  // (CS) student needs their thesis eligibility set BEFORE they're ever
  // enrolled in one. Reuses apiClient.searchStudents, already scoped
  // server-side to this program_head's own assignment (see
  // adminController.ts's STUDENT_SEARCH_ROLES).
  const [eligibilityQuery, setEligibilityQuery] = useState('');
  const [eligibilityResults, setEligibilityResults] = useState<Awaited<ReturnType<typeof apiClient.searchStudents>>['students']>([]);
  const [eligibilitySearching, setEligibilitySearching] = useState(false);
  const [eligibilityError, setEligibilityError] = useState('');

  const runEligibilitySearch = async () => {
    const q = eligibilityQuery.trim();
    if (q.length < 2) {
      setEligibilityError(lang === 'he' ? 'יש להזין לפחות 2 תווים' : 'Enter at least 2 characters');
      return;
    }
    setEligibilitySearching(true);
    setEligibilityError('');
    try {
      const res = await apiClient.searchStudents(q);
      setEligibilityResults(res.students.filter((s) => s.trackPolicy === 'coordinator_gated'));
    } catch (err) {
      setEligibilityError(err instanceof Error ? err.message : lang === 'he' ? 'החיפוש נכשל' : 'Search failed');
    } finally {
      setEligibilitySearching(false);
    }
  };

  const fetchDashboard = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      const data = await apiClient.getProgramHeadDashboard(firebaseUser.uid);
      setHeadName(data.headName ?? '');
      setFacultyId(data.facultyId ?? '');
      setStudents((data.students ?? []) as StudentRow[]);
      setApprovals(data.pendingApprovals ?? []);
      setSupervisorLoads(data.supervisorLoads ?? []);
      setStats(data.stats ?? { totalStudents: 0, activeStudents: 0, overdueCount: 0, pendingCount: 0 });
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data');
    } finally {
      setLoadingData(false);
    }
  }, [firebaseUser, lang]);

  const handleApproveExaminers = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.approveExaminerRecommendation(item.id);
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'אישור רשימת הבוחנים נכשל' : 'Failed to approve the examiner list');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectExaminers = async (id: string) => {
    setApprovingId(id);
    try {
      await apiClient.rejectExaminerRecommendation(id);
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'דחיית רשימת הבוחנים נכשלה' : 'Failed to reject the examiner list');
    } finally {
      setApprovingId(null);
    }
  };

  const handleApproveTemplate = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.approveTemplateProposal(item.id);
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'אישור התבנית נכשל' : 'Failed to approve the template');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectTemplate = async (id: string) => {
    if (!templateRejectReason.trim()) return;
    setApprovingId(id);
    try {
      await apiClient.rejectTemplateProposal(id, templateRejectReason.trim());
      setTemplateRejectTargetId(null);
      setTemplateRejectReason('');
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'דחיית התבנית נכשלה' : 'Failed to reject the template');
    } finally {
      setApprovingId(null);
    }
  };

  // Own-faculty staff this role can now manage directly (see
  // server/src/config/permissionScopes.ts's DELEGATE_ADMIN_ROLES) — a
  // separate endpoint from the read-only dashboard data above, since
  // program_head never had a user-listing endpoint of any kind before this.
  const fetchStaff = useCallback(async () => {
    try {
      const res = await apiClient.listManagedStaff();
      setStaff((res.staff ?? []) as unknown as AdminUserRecord[]);
    } catch {
      // Non-fatal — the Staff tab just shows an empty list if this fails;
      // the rest of the dashboard doesn't depend on it.
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState calls happen after the awaited network call resolves, not synchronously in this effect
    if (isAllowed) fetchDashboard();
    if (isAllowed) fetchStaff();
  }, [isAllowed, fetchDashboard, fetchStaff]);
  // A submission/approval that reaches this program head notifies them —
  // refresh the queues in place.
  useLiveRefresh(() => { if (isAllowed) fetchDashboard(); });

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((st) => {
      const matchesSearch = !q || st.studentName.toLowerCase().includes(q) || st.supervisorName.toLowerCase().includes(q) || st.currentMilestone.toLowerCase().includes(q) || (st.currentMilestoneHe ?? '').toLowerCase().includes(q);
      const matchesOverdue = !filterOverdue || st.isOverdue;
      const matchesTrack = filterTrack === 'all' || st.trackType === filterTrack;
      return matchesSearch && matchesOverdue && matchesTrack;
    });
  }, [students, search, filterOverdue, filterTrack]);

  const facultyColor = getFacultyColor(facultyId);

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-program-head-surface">
        <p className="text-sm text-program-head-on-surface-variant">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      // PROGRAM_HEAD_ROLES above is only program_head + system_admin — the
      // fallback title must say which one is actually looking, not always
      // claim "Program Head" (that misled a system_admin into thinking
      // their own role had changed — same class of bug fixed on the
      // sidebar in app/administrative_coordinator/layout.tsx).
      title={
        headName
          ? `${lang === 'he' ? 'שלום' : 'Hello'}, ${headName}`
          : activeRole === 'system_admin'
            ? (lang === 'he' ? 'ראש תוכנית — תצוגת מנהל מערכת' : 'Program Head View (System Admin)')
            : (lang === 'he' ? 'ראש תוכנית תואר שני' : "Master's Program Head")
      }
      subtitle={lang === 'he' ? 'סטודנטים, אישורים ועומס הנחיה' : 'Students, approvals, and supervision load'}
      showBackButton={tab !== 'students'}
    >
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard value={stats.totalStudents} label={lang === 'he' ? 'סה"כ' : 'Total'} color={facultyColor} onClick={() => setOpenCard('total')} />
        <StatCard value={stats.activeStudents} label={lang === 'he' ? 'פעילים' : 'Active'} color="var(--success)" onClick={() => setOpenCard('active')} />
        <StatCard value={stats.overdueCount} label={lang === 'he' ? 'באיחור' : 'Overdue'} color="var(--danger)" onClick={() => setOpenCard('overdue')} />
        <StatCard value={stats.pendingCount} label={lang === 'he' ? 'ממתינים' : 'Pending'} color="var(--accent)" href="/program_head/dashboard?tab=approvals" />
      </div>
      {openCard && (
        <NumberDetailsModal
          title={openCard === 'total' ? (lang === 'he' ? 'סה"כ' : 'Total') : openCard === 'active' ? (lang === 'he' ? 'פעילים' : 'Active') : (lang === 'he' ? 'באיחור' : 'Overdue')}
          rows={programCardRows(students, openCard, lang)}
          extraLabel={lang === 'he' ? 'תאריך יעד' : 'Due date'}
          studentHref={(id) => `/administrative_coordinator/dashboard/students/${id}?from=${encodeURIComponent(`/program_head/dashboard?tab=${tab}`)}&fromLabel=${encodeURIComponent(lang === 'he' ? 'לוח הבקרה' : 'the dashboard')}`}
          onClose={() => setOpenCard(null)}
        />
      )}

      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}

      {loadingData ? (
        <p className="text-sm text-program-head-on-surface-variant">{t('loading')}</p>
      ) : tab === 'students' ? (
        <div>
          <FieldGuideOverlay guideKey={STUDENTS_TAB_GUIDE_KEY} steps={STUDENTS_TAB_FIELD_GUIDE} />
          <div data-field-guide-id="eligibilityLookup" className="mb-4 rounded-program-head border border-program-head-outline-variant bg-program-head-surface-container-lowest p-4">
            <p className="text-sm font-semibold text-program-head-on-surface">
              🎓 {lang === 'he' ? 'בדיקת זכאות לתזה' : 'Thesis Eligibility Lookup'}
            </p>
            <p className="mt-0.5 text-xs text-program-head-on-surface-variant">
              {lang === 'he'
                ? 'חיפוש סטודנט/ית (גם ללא פרויקט פעיל עדיין) כדי להזין ממוצע או לעדכן זכאות לתזה.'
                : "Search for a student (even one without an active project yet) to enter an average or update thesis eligibility."}
            </p>
            <div className="mt-2 flex gap-2">
              <input
                value={eligibilityQuery}
                onChange={(e) => setEligibilityQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && runEligibilitySearch()}
                placeholder={lang === 'he' ? 'שם, אימייל או מספר סטודנט...' : 'Name, email, or student ID...'}
                className="w-full max-w-sm rounded-lg border border-program-head-outline-variant bg-program-head-surface-container-low px-3.5 py-2 text-sm text-program-head-on-surface focus:border-program-head-primary focus:outline-none"
              />
              <button
                type="button"
                onClick={runEligibilitySearch}
                disabled={eligibilitySearching}
                className="shrink-0 rounded-lg bg-program-head-primary px-3.5 py-2 text-sm font-semibold text-program-head-on-primary hover:opacity-90 disabled:opacity-60"
              >
                {eligibilitySearching ? '…' : lang === 'he' ? 'חפש' : 'Search'}
              </button>
            </div>
            {eligibilityError && <p className="mt-2 text-xs text-danger" role="alert">{eligibilityError}</p>}
            {eligibilityResults.length > 0 && (
              <div className="mt-3 grid gap-1.5">
                {eligibilityResults.map((s) => (
                  <Link
                    key={s.id}
                    href={`/administrative_coordinator/dashboard/students/${s.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-program-head-outline-variant bg-program-head-surface-container-low px-3 py-2 text-sm text-program-head-on-surface hover:border-program-head-primary hover:text-program-head-primary"
                  >
                    <span>{s.displayName || s.email}</span>
                    <span className="text-xs text-program-head-on-surface-variant">
                      {s.thesisEligibility?.eligible ? (lang === 'he' ? '✓ זכאי/ת לתזה' : '✓ Thesis-eligible') : (lang === 'he' ? 'פרויקט בלבד' : 'Project only')}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div data-field-guide-id="studentList">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="mb-3 w-full max-w-sm rounded-lg border border-program-head-outline-variant bg-program-head-surface-container-lowest px-3.5 py-2 text-sm text-program-head-on-surface focus:border-program-head-primary focus:outline-none"
          />
          <div className="mb-4 flex flex-wrap gap-1.5">
            {(['all', 'thesis', 'masters_project'] as const).map((track) => (
              <button
                key={track}
                type="button"
                onClick={() => setFilterTrack(track)}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                  filterTrack === track ? 'border-program-head-primary bg-program-head-primary text-program-head-on-primary' : 'border-program-head-outline-variant bg-program-head-surface-container-lowest text-program-head-on-surface'
                }`}
              >
                {track === 'all' ? t('all') : track === 'thesis' ? t('trackThesis') : t('trackMastersProject')}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setFilterOverdue((v) => !v)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                filterOverdue ? 'border-danger bg-danger text-white' : 'border-program-head-outline-variant bg-program-head-surface-container-lowest text-program-head-on-surface'
              }`}
            >
              ⚠️ {lang === 'he' ? 'באיחור' : 'Overdue'}
            </button>
          </div>

          {filteredStudents.length === 0 ? (
            <p className="text-sm text-program-head-on-surface-variant">🎓 {lang === 'he' ? 'אין סטודנטים להצגה' : 'No students to show'}</p>
          ) : (
            <div className="overflow-x-auto rounded-program-head border border-program-head-outline-variant">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-program-head-surface-container-low">
                    {(lang === 'he'
                      ? ['שם הסטודנט', 'מסלול', 'מנחה', 'שלב נוכחי', 'ימים בשלב', 'ימים בתזה', 'תאריך יעד', 'מצב', 'פעולות']
                      : ['Student name', 'Track', 'Supervisor', 'Current stage', 'Days in stage', 'Days in thesis', 'Due date', 'Status', 'Actions']
                    ).map((title) => (
                      <th key={title} scope="col" className="whitespace-nowrap border-b border-program-head-outline-variant px-3 py-2 text-start font-semibold text-program-head-on-surface">{title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredStudents.map((st) => {
                    const href = `/administrative_coordinator/dashboard/students/${st.uid}`;
                    const cell = 'border-b border-program-head-outline-variant px-3 py-2 align-top text-program-head-on-surface-variant';
                    return (
                      // The whole row opens the student; the name is a real
                      // link, for the keyboard and for opening in a new tab.
                      <tr
                        key={`${st.projectId}-${st.uid}`}
                        onClick={() => router.push(href)}
                        className="cursor-pointer bg-program-head-surface-container-lowest hover:bg-program-head-surface-container-low"
                      >
                        <td className={cell}>
                          <Link href={href} onClick={(e) => e.stopPropagation()} className="font-semibold text-program-head-on-surface hover:text-program-head-primary hover:underline">
                            {st.studentName}
                          </Link>
                        </td>
                        <td className={cell}>{st.trackType === 'thesis' ? t('trackThesis') : t('trackMastersProject')}</td>
                        <td className={cell}>{st.supervisorName}</td>
                        <td className={cell}>{(lang === 'he' && st.currentMilestoneHe) || st.currentMilestone || '—'}</td>
                        <td className={cell}>{st.daysInStage}</td>
                        <td className={cell}>{st.daysInProject ?? '—'}</td>
                        <td className={cell}>{st.deadline ? new Date(st.deadline).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US') : '—'}</td>
                        <td className={cell}>
                          {st.isOverdue
                            ? <span className="whitespace-nowrap rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">⚠️ {t('overdue')}</span>
                            : lang === 'he' ? 'בזמן' : 'On time'}
                        </td>
                        <td className={`${cell} cursor-default`} onClick={(e) => e.stopPropagation()}>
                          <ClockPauseControl projectId={st.projectId} />
                          <TrackChangeControl projectId={st.projectId} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          </div>
        </div>
      ) : tab === 'approvals' ? (
        <div data-field-guide-id="approvalList" className="grid gap-3 sm:grid-cols-2">
          <FieldGuideOverlay guideKey={APPROVALS_TAB_GUIDE_KEY} steps={APPROVALS_TAB_FIELD_GUIDE} />
          <div className="sm:col-span-2">
            <PendingSignoffsWidget showEmptyState />
          </div>
          <div className="sm:col-span-2">
            <ExceptionalActionQueue />
          </div>
          {approvals.map((item) => (
            <div key={item.id} className="role-rail rounded-program-head border border-program-head-outline-variant bg-program-head-surface-container-lowest p-4" style={{ '--rail-color': 'var(--accent)' } as React.CSSProperties}>
              <p className="text-sm font-semibold text-program-head-on-surface">{item.studentName}</p>
              <p className="mt-0.5 text-xs font-semibold text-accent">{APPROVAL_TYPE_LABEL[item.type]?.[lang] ?? item.type}</p>
              <p className="mt-0.5 text-xs text-program-head-on-surface-variant">{item.description}</p>
              {item.submittedAt && (
                <p className="mt-1 text-xs text-program-head-on-surface-variant">{new Date(item.submittedAt).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}</p>
              )}

              {item.type === 'examiners' ? (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleRejectExaminers(item.id)}
                    disabled={approvingId === item.id}
                    className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger disabled:opacity-60"
                  >
                    {lang === 'he' ? 'דחה' : 'Reject'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApproveExaminers(item)}
                    disabled={approvingId === item.id}
                    className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                  >
                    {approvingId === item.id ? (lang === 'he' ? 'מאשר...' : 'Approving...') : `✅ ${lang === 'he' ? 'אשר' : 'Approve'}`}
                  </button>
                </div>
              ) : item.type === 'template' ? (
                <>
                  {templateRejectTargetId === item.id && (
                    <input
                      value={templateRejectReason}
                      onChange={(e) => setTemplateRejectReason(e.target.value)}
                      placeholder={lang === 'he' ? 'סיבת הדחייה' : 'Rejection reason'}
                      className="mt-2 w-full rounded-md border border-program-head-outline-variant bg-program-head-surface-container-low px-2.5 py-1.5 text-xs text-program-head-on-surface"
                    />
                  )}
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => (templateRejectTargetId === item.id ? handleRejectTemplate(item.id) : setTemplateRejectTargetId(item.id))}
                      disabled={approvingId === item.id}
                      className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger disabled:opacity-60"
                    >
                      {templateRejectTargetId === item.id ? (lang === 'he' ? 'שלח דחייה' : 'Submit rejection') : (lang === 'he' ? 'דחה' : 'Reject')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveTemplate(item)}
                      disabled={approvingId === item.id}
                      className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      {approvingId === item.id ? (lang === 'he' ? 'מאשר...' : 'Approving...') : `✅ ${lang === 'he' ? 'אשר' : 'Approve'}`}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          ))}
          {approvals.length === 0 && <p className="text-sm text-program-head-on-surface-variant">✅ {lang === 'he' ? 'אין פריטים ממתינים' : 'Nothing pending'}</p>}
        </div>
      ) : tab === 'supervisors' ? (
        <div data-field-guide-id="supervisorList">
          <FieldGuideOverlay guideKey={SUPERVISORS_TAB_GUIDE_KEY} steps={SUPERVISORS_TAB_FIELD_GUIDE} />
          <SupervisorsOverviewTab backHref="/program_head/dashboard?tab=supervisors" />
        </div>
      ) : tab === 'staff' ? (
        <div data-field-guide-id="staffList">
          <FieldGuideOverlay guideKey={STAFF_TAB_GUIDE_KEY} steps={STAFF_TAB_FIELD_GUIDE} />
          <ManagedStaffTab staff={staff} onRefresh={fetchStaff} scope={{ selectableRoles: DELEGATE_MANAGEABLE_ROLES, lockedFacultyId: facultyId }} />
        </div>
      ) : null}
    </DashboardShell>
  );
}

export default function ProgramHeadDashboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-program-head-on-surface-variant">…</p>}>
      <ProgramHeadDashboardContent />
    </Suspense>
  );
}

function StatCard({ value, label, color, href, onClick }: { value: number; label: string; color: string; href?: string; onClick?: () => void }) {
  const content = (
    <>
      <div className="text-2xl font-semibold" style={{ color }}>
        {value}
      </div>
      <div className="text-xs text-program-head-on-surface-variant">{label}</div>
    </>
  );
  const className = 'rounded-program-head border border-program-head-outline-variant bg-program-head-surface-container-lowest p-4 transition-colors hover:border-program-head-primary text-start';
  return href
    ? <Link href={href} className={className}>{content}</Link>
    : <button type="button" onClick={onClick} aria-haspopup="dialog" className={className}>{content}</button>;
}
