'use client';

// app/grad_school_head/dashboard/page.tsx
// Ported from mobile/app/grad_school_head/grad_school_head_dashboard.tsx.
// final_grade, examiners, and template all have real endpoints now
// (POST /api/grad-school-head/milestones/:id/approve-grade,
// .../examiner-recommendations/:id/approve, and facultyTemplateController.ts's
// approveTemplateProposal, which grad_school_head was added to). The
// remaining three types — supervisor/proposal/thesis — have no schema or
// status of their own anywhere in the backend (getGradSchoolHeadDashboard
// never actually produces one), so those Approve/Return buttons stay
// informational only rather than as dead links, same as before.
//
// useSearchParams() forces this static route into client-side rendering at
// the Suspense boundary during prerendering (Next.js requirement) — wrapped
// below so the rest of the app shell can still be prerendered.

import { PlaceholderTitleBlockedNotice, placeholderBlockedProjectId } from '@/components/ImportedProjectFixes';
import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { compareByLastName } from '@/lib/personName';
import { SupervisorsOverviewTab } from '@/components/staff/SupervisorsOverviewTab';
import { useRouter, useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { DELEGATE_MANAGEABLE_ROLES, type AppRole } from '@/lib/roles';
import { withinCoordinatorScope, CS_MASTERS_SCOPE } from '@/lib/permissions';
import { ExceptionalActionQueue } from '@/components/ExceptionalActionQueue';
import { PendingSignoffsWidget } from '@/components/dashboard/PendingSignoffsWidget';
import { ExaminerEscalationPanel } from '@/components/ExaminerEscalationPanel';
import { ManagedStaffTab } from '@/components/staff/ManagedStaffTab';
import { StudentsListTab } from '@/components/students/StudentsListTab';
import { UngradedCsMastersTab } from '@/components/students/UngradedCsMastersTab';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import {
  APPROVALS_TAB_FIELD_GUIDE, APPROVALS_TAB_GUIDE_KEY,
  STUCK_TAB_FIELD_GUIDE, STUCK_TAB_GUIDE_KEY,
  EXAMINERS_TAB_FIELD_GUIDE, EXAMINERS_TAB_GUIDE_KEY,
  GRADES_TAB_FIELD_GUIDE, GRADES_TAB_GUIDE_KEY,
  STAFF_TAB_FIELD_GUIDE, STAFF_TAB_GUIDE_KEY,
  STUDENTS_TAB_FIELD_GUIDE, STUDENTS_TAB_GUIDE_KEY,
  UNGRADED_TAB_FIELD_GUIDE, UNGRADED_TAB_GUIDE_KEY,
} from './fieldGuide';
import { NewProjectModal } from './NewProjectModal';
import type { AdminUserRecord } from '@/app/admin/panel/types';

const GRAD_SCHOOL_HEAD_ROLES: AppRole[] = ['grad_school_head', 'system_admin'];

type GradSchoolHeadTab = 'overview' | 'approvals' | 'stuck' | 'examiners' | 'grades' | 'staff' | 'students' | 'supervisors' | 'ungraded';
const GRAD_SCHOOL_HEAD_TABS: GradSchoolHeadTab[] = ['overview', 'approvals', 'stuck', 'examiners', 'grades', 'staff', 'students', 'supervisors', 'ungraded'];
const isGradSchoolHeadTab = (v: string | null): v is GradSchoolHeadTab => !!v && (GRAD_SCHOOL_HEAD_TABS as string[]).includes(v);

type ApprovalType = 'supervisor' | 'proposal' | 'thesis' | 'examiners' | 'final_grade' | 'template';

interface PendingApproval {
  id: string;
  type: ApprovalType;
  studentName: string;
  facultyId: string;
  title: string;
  submittedAt: string;
  urgency: 'low' | 'medium' | 'high';
}
interface ProcessSummary {
  facultyId: string;
  facultyNameHe: string;
  facultyNameEn: string;
  total: number;
  active: number;
  stuck: number;
  completed: number;
  overdue: number;
}
interface FacultyProject {
  id: string;
  facultyId: string;
  titleHe: string;
  titleEn: string;
  studentNames: string[];
  students?: Array<{ id: string; name: string }>;
  supervisorId: string;
  supervisorName: string;
  status: string;
  trackType: string;
  currentMilestone: string;
  currentMilestoneHe: string;
  daysInStage: number;
  daysInProject?: number | null;
  active: boolean;
  stuck: boolean;
  completed: boolean;
  overdue: boolean;
}
// Overview drill-down: ?faculty=<facultyId>&show=<category>. 'all' is what
// the faculty name (and the box's Total) opens; the others match the box's
// per-category counts one-to-one (same server-side flags they're tallied from).
type FacultyCategory = 'all' | 'active' | 'stuck' | 'completed' | 'overdue';
const FACULTY_CATEGORIES: FacultyCategory[] = ['all', 'active', 'stuck', 'completed', 'overdue'];
const isFacultyCategory = (v: string | null): v is FacultyCategory => !!v && (FACULTY_CATEGORIES as string[]).includes(v);
const FACULTY_CATEGORY_LABEL: Record<FacultyCategory, { he: string; en: string }> = {
  all: { he: 'סה"כ', en: 'Total' },
  active: { he: 'פעילים', en: 'Active' },
  stuck: { he: 'תקועים', en: 'Stuck' },
  completed: { he: 'סיימו', en: 'Done' },
  overdue: { he: 'באיחור', en: 'Overdue' },
};
const FACULTY_CATEGORY_COLOR: Record<FacultyCategory, string | undefined> = {
  all: undefined,
  active: '#3E6C8C',
  stuck: 'var(--danger)',
  completed: 'var(--success)',
  overdue: 'var(--accent)',
};
// The faculty table's Project/Thesis column (server trackTypeOf: 'thesis' | 'masters_project').
const trackLabel = (trackType: string) => (trackType === 'thesis' ? 'Thesis' : 'Final project');
const facultyDrillHref = (facultyId: string, show: FacultyCategory) =>
  `/grad_school_head/dashboard?tab=overview&faculty=${encodeURIComponent(facultyId)}&show=${show}`;

interface StuckStudent {
  studentName: string;
  supervisorName: string;
  currentMilestone: string;
  daysInStage: number;
  daysInProject?: number | null;
}
interface ExaminerLoad {
  examinerName: string;
  institution: string;
  activeReviews: number;
  pending: number;
  overdue: number;
}
interface ApprovedFinalGrade {
  id: string;
  studentName: string;
  facultyId: string;
  title: string;
  finalGrade: number;
  approvedAt: string;
  michlolTransferStatus: string | null;
}

const APPROVAL_TYPE_LABEL: Record<ApprovalType, { he: string; en: string }> = {
  supervisor: { he: 'אישור מנחה', en: 'Supervisor Approval' },
  proposal: { he: 'אישור הצעת מחקר', en: 'Research Proposal' },
  thesis: { he: 'אישור תזה לשיפוט', en: 'Thesis for Judgment' },
  examiners: { he: 'אישור בוחנים', en: 'Examiner Approval' },
  final_grade: { he: 'אישור ציון סופי', en: 'Final Grade' },
  template: { he: 'אישור תבנית פקולטית', en: 'Faculty Template' },
};

// The line under "Hello, <name>": what the open tab is about.
const TAB_SUBTITLE: Record<GradSchoolHeadTab, { he: string; en: string }> = {
  overview: { he: 'סקירה כללית של כל הפקולטות', en: 'An overview of every faculty' },
  approvals: { he: 'החלטות הממתינות לאישורך', en: 'Decisions waiting on your approval' },
  stuck: { he: 'סטודנטים שנתקעו בשלב הנוכחי', en: 'Students stalled at their current stage' },
  examiners: { he: 'עומס העבודה של הבוחנים', en: "Examiners' current workload" },
  grades: { he: 'ציונים סופיים שאושרו', en: 'Approved final grades' },
  staff: { he: 'חשבונות סגל', en: 'Staff accounts' },
  students: { he: 'רשימת הסטודנטים', en: 'The students list' },
  supervisors: { he: 'המנחים — מי מנחה כעת ובעבר, וכמה', en: 'Supervisors — who supervises now and before, and how many' },
  ungraded: { he: 'סטודנטים ללא ציון ממוצע', en: 'Students without a grade average' },
};
// Tabs about people, not project progress: no progress tiles over them.
const TABS_WITHOUT_SUMMARY: GradSchoolHeadTab[] = ['staff', 'students', 'supervisors', 'ungraded'];

const URGENCY_COLOR: Record<PendingApproval['urgency'], string> = {
  high: 'var(--danger)',
  medium: 'var(--accent)',
  low: 'var(--success)',
};

function GradSchoolHeadDashboardContent() {
  const { loading: guardLoading, isAllowed, userData } = useRequireRole(GRAD_SCHOOL_HEAD_ROLES);
  const { firebaseUser } = useAuth();
  // "Students Without a Grade Average" only ever lists computer_science
  // master's students (UngradedCsMastersTab.tsx) — a grad_school_head not
  // scoped to that population has no business with it. The sidebar link is
  // already hidden for her (navSections.ts's `visible`), but this re-checks
  // scope here too so a direct/typed ?tab=ungraded URL can't bypass it.
  const canSeeUngraded = withinCoordinatorScope(userData, CS_MASTERS_SCOPE);
  const { lang, t } = useLanguage();
  const router = useRouter();
  const searchParams = useSearchParams();

  // "Post New Project" used to be a DashboardShell hamburger action — it
  // now lives in the sidebar (app/grad_school_head/layout.tsx) and opens
  // via this ?modal= param instead, same "URL is the source of truth"
  // pattern as app/admin/panel/page.tsx.
  const showNewProject = searchParams.get('modal') === 'newProject';
  const closeNewProject = useCallback(() => {
    const qs = new URLSearchParams(searchParams);
    qs.delete('modal');
    const query = qs.toString();
    router.replace(query ? `/grad_school_head/dashboard?${query}` : '/grad_school_head/dashboard', { scroll: false });
  }, [router, searchParams]);

  // The URL's `?tab=` is the single source of truth for which tab is open —
  // no separate mirrored state — same pattern as app/admin/panel/page.tsx.
  // Tab switching now happens via GradSchoolHeadLayout's sidebar links.
  const paramTab = searchParams.get('tab');
  const tab: GradSchoolHeadTab = isGradSchoolHeadTab(paramTab) && (paramTab !== 'ungraded' || canSeeUngraded) ? paramTab : 'overview';
  // Overview's per-faculty drill-down (see FacultyCategory above).
  const drillFacultyId = tab === 'overview' ? searchParams.get('faculty') : null;
  const paramShow = searchParams.get('show');
  const drillCategory: FacultyCategory = isFacultyCategory(paramShow) ? paramShow : 'all';
  const [headName, setHeadName] = useState('');
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [processSummaries, setProcessSummaries] = useState<ProcessSummary[]>([]);
  const [facultyProjects, setFacultyProjects] = useState<FacultyProject[]>([]);
  const [stuckStudents, setStuckStudents] = useState<StuckStudent[]>([]);
  const [examinerLoad, setExaminerLoad] = useState<ExaminerLoad[]>([]);
  const [approvedFinalGrades, setApprovedFinalGrades] = useState<ApprovedFinalGrade[]>([]);
  const [staff, setStaff] = useState<AdminUserRecord[]>([]);
  const [stats, setStats] = useState({ totalMasters: 0, pendingCount: 0, stuckCount: 0, completedThisYear: 0 });
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');
  // Closing approval refused: the imported project still has its placeholder title.
  const [placeholderBlockedId, setPlaceholderBlockedId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [unlockTargetId, setUnlockTargetId] = useState<string | null>(null);
  const [unlockReason, setUnlockReason] = useState('');
  const [unlockingId, setUnlockingId] = useState<string | null>(null);
  const [examinerRejectTargetId, setExaminerRejectTargetId] = useState<string | null>(null);
  const [examinerRejectReason, setExaminerRejectReason] = useState('');
  const [finalGradeRejectTargetId, setFinalGradeRejectTargetId] = useState<string | null>(null);
  const [finalGradeRejectReason, setFinalGradeRejectReason] = useState('');
  const [templateRejectTargetId, setTemplateRejectTargetId] = useState<string | null>(null);
  const [templateRejectReason, setTemplateRejectReason] = useState('');

  const fetchDashboard = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      const data = await apiClient.getGradSchoolHeadDashboard(firebaseUser.uid);
      setHeadName(data.headName ?? '');
      setApprovals(data.pendingApprovals ?? []);
      setProcessSummaries(data.processSummaries ?? []);
      setFacultyProjects(data.facultyProjects ?? []);
      setStuckStudents(data.stuckStudents ?? []);
      setExaminerLoad(data.examinerLoad ?? []);
      setApprovedFinalGrades(data.approvedFinalGrades ?? []);
      setStats(data.stats ?? { totalMasters: 0, pendingCount: 0, stuckCount: 0, completedThisYear: 0 });
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data');
    } finally {
      setLoadingData(false);
    }
  }, [firebaseUser, lang]);

  // Cross-faculty staff this role can now manage directly (see
  // server/src/config/permissionScopes.ts's DELEGATE_ADMIN_ROLES) —
  // grad_school_head had zero user-management endpoints of any kind before
  // this.
  const fetchStaff = useCallback(async () => {
    try {
      const res = await apiClient.listManagedStaff();
      setStaff((res.staff ?? []) as unknown as AdminUserRecord[]);
    } catch {
      // Non-fatal — the Staff tab just shows an empty list if this fails.
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState calls happen after the awaited network call resolves, not synchronously in this effect
    if (isAllowed) fetchDashboard();
    if (isAllowed) fetchStaff();
  }, [isAllowed, fetchDashboard, fetchStaff]);
  // A final grade/approval reaching this head notifies them — refresh in place.
  useLiveRefresh(() => { if (isAllowed) fetchDashboard(); });

  const handleApproveFinalGrade = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.approveFinalGrade(item.id);
      setPlaceholderBlockedId(null);
      await fetchDashboard();
    } catch (err) {
      const blockedProjectId = placeholderBlockedProjectId(err);
      if (blockedProjectId) { setPlaceholderBlockedId(blockedProjectId); return; }
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'אישור הציון נכשל' : 'Failed to approve the grade');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectFinalGrade = async (id: string) => {
    if (!finalGradeRejectReason.trim()) return;
    setApprovingId(id);
    try {
      await apiClient.rejectFinalGrade(id, finalGradeRejectReason.trim());
      setFinalGradeRejectTargetId(null);
      setFinalGradeRejectReason('');
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'דחיית הציון נכשלה' : 'Failed to reject the grade');
    } finally {
      setApprovingId(null);
    }
  };

  const handleApproveExaminers = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.approveExaminerRecommendationFinal(item.id);
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'אישור רשימת הבוחנים נכשל' : 'Failed to approve the examiner list');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectExaminers = async (id: string) => {
    if (!examinerRejectReason.trim()) return;
    setApprovingId(id);
    try {
      await apiClient.rejectExaminerRecommendationFinal(id, examinerRejectReason.trim());
      setExaminerRejectTargetId(null);
      setExaminerRejectReason('');
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'דחיית רשימת הבוחנים נכשלה' : 'Failed to reject the examiner list');
    } finally {
      setApprovingId(null);
    }
  };

  // 'template' has real backing data (facultyTemplates docs, pending
  // status) and a real endpoint (facultyTemplateController.ts's
  // approveTemplateProposal/rejectTemplateProposal, which grad_school_head
  // was just added to) — unlike supervisor/proposal/thesis, which have no
  // schema of their own and stay informational-only below.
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

  const handleUnlockGrade = async (milestoneId: string) => {
    if (!unlockReason.trim()) return;
    setUnlockingId(milestoneId);
    try {
      await apiClient.unlockFinalGrade(milestoneId, unlockReason.trim());
      setUnlockTargetId(null);
      setUnlockReason('');
      await fetchDashboard();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'פתיחת הציון נכשלה' : 'Failed to unlock the grade');
    } finally {
      setUnlockingId(null);
    }
  };

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      title={headName ? `${lang === 'he' ? 'שלום' : 'Hello'}, ${headName}` : lang === 'he' ? 'ראש בית הספר ללימודי מוסמכים' : 'Graduate School Head'}
      subtitle={TAB_SUBTITLE[tab][lang]}
      showBackButton={tab !== 'overview' || !!drillFacultyId}
    >
      {!TABS_WITHOUT_SUMMARY.includes(tab) && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard value={stats.totalMasters} label={t('gradSchoolMastersOverview')} color="#6E5A99" href="/grad_school_head/dashboard?tab=overview" />
            <StatCard value={stats.pendingCount} label={t('gradSchoolPendingApprovals')} color="var(--accent)" href="/grad_school_head/dashboard?tab=approvals" />
            <StatCard value={stats.stuckCount} label={t('gradSchoolStuckStudents')} color="var(--danger)" href="/grad_school_head/dashboard?tab=stuck" />
            <StatCard value={stats.completedThisYear} label={lang === 'he' ? 'סיימו השנה' : 'Completed'} color="var(--success)" href="/grad_school_head/dashboard?tab=grades" />
          </div>
        </>
      )}

      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}
      {placeholderBlockedId && (
        <div className="mb-4"><PlaceholderTitleBlockedNotice projectId={placeholderBlockedId} onRenamed={() => { setPlaceholderBlockedId(null); fetchDashboard(); }} /></div>
      )}

      {loadingData ? (
        <p className="text-sm text-grad-school-head-on-surface-variant">{t('loading')}</p>
      ) : tab === 'approvals' ? (
        <div data-field-guide-id="approvalList" className="grid gap-3 sm:grid-cols-2">
          <FieldGuideOverlay guideKey={APPROVALS_TAB_GUIDE_KEY} steps={APPROVALS_TAB_FIELD_GUIDE} />
          <div className="sm:col-span-2">
            <ExceptionalActionQueue />
            {/* Workflow-chain stages waiting on the grad school head (e.g. Electrical M.Sc.
                thesis milestones) — examiner/final-grade items are already listed below. */}
            <PendingSignoffsWidget onlyTypes={['chain_stage']} />
          </div>
          {approvals.map((item) => (
            <div
              key={item.id}
              className="role-rail rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4"
              style={{ '--rail-color': URGENCY_COLOR[item.urgency] } as React.CSSProperties}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${URGENCY_COLOR[item.urgency] ?? '#8899BB'}22`, color: URGENCY_COLOR[item.urgency] ?? '#8899BB' }}>
                  {APPROVAL_TYPE_LABEL[item.type]?.[lang] ?? item.type}
                </span>
                {item.submittedAt && <span className="text-xs text-grad-school-head-on-surface-variant">{new Date(item.submittedAt).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}</span>}
              </div>
              <p className="mt-1.5 text-sm font-semibold text-grad-school-head-on-surface">{item.studentName}</p>
              <p className="mt-0.5 text-xs text-grad-school-head-on-surface-variant">{item.title}</p>

              {item.type === 'final_grade' ? (
                <>
                  {finalGradeRejectTargetId === item.id && (
                    <input
                      value={finalGradeRejectReason}
                      onChange={(e) => setFinalGradeRejectReason(e.target.value)}
                      placeholder={lang === 'he' ? 'סיבת הדחייה' : 'Rejection reason'}
                      className="mt-2 w-full rounded-md border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-low px-2.5 py-1.5 text-xs text-grad-school-head-on-surface"
                    />
                  )}
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => (finalGradeRejectTargetId === item.id ? handleRejectFinalGrade(item.id) : setFinalGradeRejectTargetId(item.id))}
                      disabled={approvingId === item.id}
                      className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger disabled:opacity-60"
                    >
                      {finalGradeRejectTargetId === item.id ? (lang === 'he' ? 'שלח דחייה' : 'Submit rejection') : (lang === 'he' ? 'דחה' : 'Reject')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveFinalGrade(item)}
                      disabled={approvingId === item.id}
                      className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      {approvingId === item.id ? (lang === 'he' ? 'מאשר...' : 'Approving...') : `✅ ${t('gradeApproved')}`}
                    </button>
                  </div>
                </>
              ) : item.type === 'examiners' ? (
                <>
                  <p className="mt-2 text-xs text-grad-school-head-on-surface-variant">
                    {lang === 'he' ? 'רשימת בוחנים לתזת מוסמכים — אושרה ע"י הרכז, ממתינה לאישורך' : 'Master\'s thesis examiner list — coordinator-approved, awaiting your sign-off'}
                  </p>
                  {examinerRejectTargetId === item.id && (
                    <input
                      value={examinerRejectReason}
                      onChange={(e) => setExaminerRejectReason(e.target.value)}
                      placeholder={lang === 'he' ? 'סיבת הדחייה' : 'Rejection reason'}
                      className="mt-2 w-full rounded-md border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-low px-2.5 py-1.5 text-xs text-grad-school-head-on-surface"
                    />
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => (examinerRejectTargetId === item.id ? handleRejectExaminers(item.id) : setExaminerRejectTargetId(item.id))}
                      disabled={approvingId === item.id}
                      className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger disabled:opacity-60"
                    >
                      {examinerRejectTargetId === item.id ? (lang === 'he' ? 'שלח דחייה' : 'Submit rejection') : (lang === 'he' ? 'דחה' : 'Reject')}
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
                </>
              ) : item.type === 'template' ? (
                <>
                  {templateRejectTargetId === item.id && (
                    <input
                      value={templateRejectReason}
                      onChange={(e) => setTemplateRejectReason(e.target.value)}
                      placeholder={lang === 'he' ? 'סיבת הדחייה' : 'Rejection reason'}
                      className="mt-2 w-full rounded-md border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-low px-2.5 py-1.5 text-xs text-grad-school-head-on-surface"
                    />
                  )}
                  <div className="mt-2 flex gap-2">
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
              ) : (
                <p className="mt-3 text-xs italic text-grad-school-head-on-surface-variant">
                  {lang === 'he' ? 'לצפייה ואישור, יש לפתוח את פאנל הניהול' : 'View and act on this from the admin panel'}
                </p>
              )}
            </div>
          ))}
          {approvals.length === 0 && <p className="text-sm text-grad-school-head-on-surface-variant">✅ {lang === 'he' ? 'אין פריטים הממתינים לאישורך' : 'Nothing pending your approval'}</p>}
        </div>
      ) : tab === 'overview' && drillFacultyId ? (
        <FacultyDrillDown
          facultyId={drillFacultyId}
          category={drillCategory}
          summary={processSummaries.find((f) => f.facultyId === drillFacultyId)}
          projects={facultyProjects}
          lang={lang}
          // A system_admin can open this dashboard too, but the grad-head
          // record page is gated to grad_school_head — send them to the
          // admin record page instead (both only read projectId).
          recordHref={(p) =>
            [userData?.role, ...(userData?.roles ?? [])].includes('grad_school_head')
              ? `/grad_school_head/records/${encodeURIComponent(p.supervisorId || '_')}/${encodeURIComponent(p.id)}`
              : `/admin/records/${encodeURIComponent(p.facultyId)}/_/${encodeURIComponent(p.supervisorId || '_')}/${encodeURIComponent(p.id)}`}
        />
      ) : tab === 'overview' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {processSummaries.length > 0 && (
            <div className="overflow-x-auto rounded-grad-school-head border border-grad-school-head-outline-variant sm:col-span-2">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-grad-school-head-surface-container-low">
                    <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'פקולטה' : 'Faculty'}</th>
                    {FACULTY_CATEGORIES.map((c) => (
                      <th key={c} scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{FACULTY_CATEGORY_LABEL[c][lang]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {processSummaries.map((f) => (
                    <tr key={f.facultyId} className="bg-grad-school-head-surface-container-lowest">
                      <td className="border-b border-grad-school-head-outline-variant px-3 py-2">
                        <Link
                          href={facultyDrillHref(f.facultyId, 'all')}
                          className="font-semibold text-grad-school-head-on-surface hover:text-grad-school-head-primary hover:underline"
                        >
                          {lang === 'he' ? f.facultyNameHe : f.facultyNameEn}
                        </Link>
                      </td>
                      {FACULTY_CATEGORIES.map((c) => {
                        const value = c === 'all' ? f.total : f[c];
                        return (
                          <td key={c} className="border-b border-grad-school-head-outline-variant px-3 py-2">
                            <Link
                              href={facultyDrillHref(f.facultyId, c)}
                              aria-label={`${FACULTY_CATEGORY_LABEL[c][lang]}: ${value}`}
                              className="font-semibold hover:underline"
                              style={{ color: FACULTY_CATEGORY_COLOR[c] ?? 'var(--grad-school-head-on-surface)' }}
                            >
                              {value}
                            </Link>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {processSummaries.length === 0 && <p className="text-sm text-grad-school-head-on-surface-variant">📊 {lang === 'he' ? 'אין נתוני פקולטות' : 'No faculty data'}</p>}
        </div>
      ) : tab === 'stuck' ? (
        <div data-field-guide-id="stuckList" className="grid gap-3 sm:grid-cols-2">
          <FieldGuideOverlay guideKey={STUCK_TAB_GUIDE_KEY} steps={STUCK_TAB_FIELD_GUIDE} />
          {stuckStudents.map((st, i) => (
            <div key={i} className="role-rail rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4" style={{ '--rail-color': 'var(--danger)' } as React.CSSProperties}>
              <p className="text-sm font-semibold text-grad-school-head-on-surface">👤 {st.studentName}</p>
              <p className="mt-0.5 text-xs text-grad-school-head-on-surface-variant">👨‍🏫 {st.supervisorName}</p>
              <p className="mt-0.5 text-xs text-grad-school-head-on-surface-variant">
                📍 {lang === 'he' ? 'שלב נוכחי:' : 'Current stage:'} {st.currentMilestone}
              </p>
              <span className="mt-2 inline-block rounded-full bg-danger-bg px-2.5 py-1 text-xs font-medium text-danger">
                ⏱ {st.daysInStage} {lang === 'he' ? 'ימים בשלב' : 'days in stage'}
              </span>
            </div>
          ))}
          {stuckStudents.length === 0 && <p className="text-sm text-grad-school-head-on-surface-variant">🎉 {lang === 'he' ? 'אין סטודנטים תקועים' : 'No stuck students'}</p>}
        </div>
      ) : tab === 'examiners' ? (
        <div data-field-guide-id="examinerList" className="grid gap-3 sm:grid-cols-2">
          <FieldGuideOverlay guideKey={EXAMINERS_TAB_GUIDE_KEY} steps={EXAMINERS_TAB_FIELD_GUIDE} />
          <div className="sm:col-span-2">
            <ExaminerEscalationPanel />
          </div>
          {examinerLoad.map((ex, i) => (
            <div
              key={i}
              className="role-rail rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4"
              style={{ '--rail-color': ex.overdue > 0 ? 'var(--danger)' : 'var(--success)' } as React.CSSProperties}
            >
              <p className="text-sm font-semibold text-grad-school-head-on-surface">{ex.examinerName}</p>
              <p className="mt-0.5 text-xs text-grad-school-head-on-surface-variant">{ex.institution}</p>
              <div className="mt-2 grid grid-cols-3 gap-1 text-center">
                <MiniStat value={ex.activeReviews} label={lang === 'he' ? 'פעילים' : 'Active'} color="#3E6C8C" />
                <MiniStat value={ex.pending} label={lang === 'he' ? 'ממתינים' : 'Pending'} color="var(--accent)" />
                <MiniStat value={ex.overdue} label={lang === 'he' ? 'באיחור' : 'Overdue'} color="var(--danger)" />
              </div>
            </div>
          ))}
          {examinerLoad.length === 0 && <p className="text-sm text-grad-school-head-on-surface-variant">📭 {lang === 'he' ? 'אין בוחנים פעילים' : 'No active examiners'}</p>}
        </div>
      ) : tab === 'grades' ? (
        <div data-field-guide-id="gradeList" className="grid gap-3 sm:grid-cols-2">
          <FieldGuideOverlay guideKey={GRADES_TAB_GUIDE_KEY} steps={GRADES_TAB_FIELD_GUIDE} />
          {approvedFinalGrades.map((g) => (
            <div key={g.id} className="role-rail rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4" style={{ '--rail-color': 'var(--success)' } as React.CSSProperties}>
              <p className="text-sm font-semibold text-grad-school-head-on-surface">{g.studentName}</p>
              <p className="mt-0.5 text-xs text-grad-school-head-on-surface-variant">{g.title}</p>
              <p className="mt-1 text-xs text-grad-school-head-on-surface-variant">
                {lang === 'he' ? 'ציון סופי:' : 'Final grade:'} <span className="font-semibold text-grad-school-head-on-surface">{g.finalGrade}</span>
                {g.approvedAt && ` · ${new Date(g.approvedAt).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}`}
              </p>
              {g.michlolTransferStatus === 'transferred' && (
                <p className="mt-0.5 text-xs text-success">✅ {lang === 'he' ? 'הועבר למכלול' : 'Transferred to Michlol'}</p>
              )}

              {unlockTargetId === g.id ? (
                <div className="mt-3 grid gap-2">
                  <textarea
                    rows={2}
                    value={unlockReason}
                    onChange={(e) => setUnlockReason(e.target.value)}
                    placeholder={lang === 'he' ? 'סיבת פתיחת הציון לתיקון (חובה)' : 'Reason for unlocking this grade (required)'}
                    className="w-full rounded-lg border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-low px-3 py-2 text-sm text-grad-school-head-on-surface focus:border-grad-school-head-primary focus:bg-grad-school-head-surface-container-lowest focus:outline-none"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleUnlockGrade(g.id)}
                      disabled={!unlockReason.trim() || unlockingId === g.id}
                      className="flex-1 rounded-lg bg-danger px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      {unlockingId === g.id ? (lang === 'he' ? 'פותח...' : 'Unlocking...') : lang === 'he' ? 'אשר פתיחה' : 'Confirm Unlock'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setUnlockTargetId(null); setUnlockReason(''); }}
                      className="flex-1 rounded-lg border border-grad-school-head-outline-variant px-3 py-2 text-xs font-semibold text-grad-school-head-on-surface-variant hover:bg-grad-school-head-surface-container-low"
                    >
                      {lang === 'he' ? 'ביטול' : 'Cancel'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setUnlockTargetId(g.id)}
                  className="mt-3 w-full rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger hover:bg-danger-bg"
                >
                  🔓 {lang === 'he' ? 'פתח לתיקון' : 'Unlock for Correction'}
                </button>
              )}
            </div>
          ))}
          {approvedFinalGrades.length === 0 && <p className="text-sm text-grad-school-head-on-surface-variant">📭 {lang === 'he' ? 'אין ציונים מאושרים' : 'No approved grades'}</p>}
        </div>
      ) : tab === 'students' ? (
        <div data-field-guide-id="studentList">
          <FieldGuideOverlay guideKey={STUDENTS_TAB_GUIDE_KEY} steps={STUDENTS_TAB_FIELD_GUIDE} />
          <StudentsListTab
            canManageStudents
            addStudentDegreeType="masters"
            layout="table"
            studentDetailHref={(id) => `/administrative_coordinator/dashboard/students/${id}`}
          />
        </div>
      ) : tab === 'supervisors' ? (
        <SupervisorsOverviewTab backHref="/grad_school_head/dashboard?tab=supervisors" />
      ) : tab === 'ungraded' ? (
        <div data-field-guide-id="ungradedList">
          <FieldGuideOverlay guideKey={UNGRADED_TAB_GUIDE_KEY} steps={UNGRADED_TAB_FIELD_GUIDE} />
          <UngradedCsMastersTab />
        </div>
      ) : (
        <div data-field-guide-id="staffList">
          <FieldGuideOverlay guideKey={STAFF_TAB_GUIDE_KEY} steps={STAFF_TAB_FIELD_GUIDE} />
          <ManagedStaffTab staff={staff} onRefresh={fetchStaff} scope={{ selectableRoles: DELEGATE_MANAGEABLE_ROLES }} />
        </div>
      )}
      <NewProjectModal open={showNewProject} onClose={closeNewProject} onCreated={fetchDashboard} />
    </DashboardShell>
  );
}

export default function GradSchoolHeadDashboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">…</p>}>
      <GradSchoolHeadDashboardContent />
    </Suspense>
  );
}

function StatCard({ value, label, color, href }: { value: number; label: string; color: string; href?: string }) {
  const content = (
    <>
      <div className="text-2xl font-semibold" style={{ color }}>
        {value}
      </div>
      <div className="text-xs text-grad-school-head-on-surface-variant">{label}</div>
    </>
  );
  return href ? (
    <Link href={href} className="rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4 transition-colors hover:border-grad-school-head-primary">
      {content}
    </Link>
  ) : (
    <div className="rounded-grad-school-head border border-grad-school-head-outline-variant bg-grad-school-head-surface-container-lowest p-4">{content}</div>
  );
}

function MiniStat({ value, label, color, href }: { value: number; label: string; color?: string; href?: string }) {
  const content = (
    <>
      <div className="text-sm font-semibold" style={{ color: color ?? 'var(--grad-school-head-on-surface)' }}>
        {value}
      </div>
      <div className="text-[10px] leading-tight text-grad-school-head-on-surface-variant">{label}</div>
    </>
  );
  return href ? (
    <Link href={href} className="block rounded-md py-0.5 transition-colors hover:bg-grad-school-head-surface-container-low" aria-label={`${label}: ${value}`}>
      {content}
    </Link>
  ) : (
    <div>{content}</div>
  );
}

// The list a per-faculty box on the Overview tab drills into: that
// faculty's master's projects, narrowed to the clicked category. Filter
// chips switch category in place; every row opens the project's read-only
// record (recordHref — chosen by the caller per the viewer's role).
function FacultyDrillDown({ facultyId, category, summary, projects, lang, recordHref }: {
  facultyId: string;
  category: FacultyCategory;
  summary: ProcessSummary | undefined;
  projects: FacultyProject[];
  lang: 'he' | 'en';
  recordHref: (p: FacultyProject) => string;
}) {
  const inFaculty = projects.filter((p) => p.facultyId === facultyId);
  const countFor = (c: FacultyCategory) => (c === 'all' ? inFaculty.length : inFaculty.filter((p) => p[c]).length);
  const rows = category === 'all' ? inFaculty : inFaculty.filter((p) => p[category]);
  const titleOf = (p: FacultyProject) => (lang === 'he' ? p.titleHe : p.titleEn);
  // Stuck/overdue lists read best longest-waiting first; the rest by student name.
  const sorted = [...rows].sort((a, b) =>
    category === 'stuck' || category === 'overdue' ? b.daysInStage - a.daysInStage : compareByLastName(a.studentNames[0], b.studentNames[0]),
  );
  const facultyLabel = summary ? (lang === 'he' ? summary.facultyNameHe : summary.facultyNameEn) : facultyId;

  return (
    <div>
      <Link href="/grad_school_head/dashboard?tab=overview" className="text-xs font-medium text-grad-school-head-primary hover:underline">
        {lang === 'he' ? '→ כל הפקולטות' : '← All faculties'}
      </Link>
      <h2 className="mt-2 text-base font-semibold text-grad-school-head-on-surface">{facultyLabel}</h2>
      <nav className="mt-3 flex flex-wrap gap-2" aria-label={lang === 'he' ? 'סינון לפי מצב' : 'Filter by status'}>
        {FACULTY_CATEGORIES.map((c) => {
          const selected = c === category;
          return (
            <Link
              key={c}
              href={facultyDrillHref(facultyId, c)}
              replace
              scroll={false}
              aria-current={selected ? 'page' : undefined}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                selected
                  ? 'border-grad-school-head-primary bg-grad-school-head-primary text-white'
                  : 'border-grad-school-head-outline-variant text-grad-school-head-on-surface-variant hover:border-grad-school-head-primary'
              }`}
            >
              {FACULTY_CATEGORY_LABEL[c][lang]} · {countFor(c)}
            </Link>
          );
        })}
      </nav>

      {sorted.length === 0 ? (
        <p className="mt-4 text-sm text-grad-school-head-on-surface-variant">
          📭 {lang === 'he' ? 'אין פרויקטים בקטגוריה הזו' : 'No projects in this category'}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-grad-school-head border border-grad-school-head-outline-variant">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-grad-school-head-surface-container-low">
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'שם הסטודנט' : 'Student name'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'פרויקט/תזה' : 'Project/Thesis'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'מנחה' : 'Supervisor'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'שלב נוכחי' : 'Current stage'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'ימים בשלב' : 'Days in stage'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'ימים בתזה' : 'Days in thesis'}</th>
                <th scope="col" className="border-b border-grad-school-head-outline-variant px-3 py-2 text-start font-semibold text-grad-school-head-on-surface">{lang === 'he' ? 'מצב' : 'Status'}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((p) => {
                const stage = lang === 'he' ? p.currentMilestoneHe : p.currentMilestone;
                return (
                  <tr key={p.id} className="bg-grad-school-head-surface-container-lowest hover:bg-grad-school-head-surface-container-low">
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">
                      {(p.students ?? []).length > 0 ? (
                        <div className="grid gap-0.5">
                          {p.students!.map((st) => (
                            <Link key={st.id} href={`/administrative_coordinator/dashboard/students/${st.id}`} className="font-semibold text-grad-school-head-on-surface hover:text-grad-school-head-primary hover:underline">
                              {st.name}
                            </Link>
                          ))}
                        </div>
                      ) : p.studentNames.length > 0 ? (
                        <span className="font-semibold text-grad-school-head-on-surface">{p.studentNames.join(', ')}</span>
                      ) : lang === 'he' ? 'אין סטודנטים רשומים' : 'No enrolled students'}
                    </td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">
                      {/* The project's record stays one click away here, now that the Topic column is gone. */}
                      <Link href={recordHref(p)} title={titleOf(p) || undefined} className="hover:text-grad-school-head-primary hover:underline">
                        {trackLabel(p.trackType)}
                      </Link>
                    </td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">{p.supervisorName || '—'}</td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">{stage || '—'}</td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">{p.daysInStage}</td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">{p.daysInProject ?? '—'}</td>
                    <td className="border-b border-grad-school-head-outline-variant px-3 py-2 align-top text-grad-school-head-on-surface-variant">
                      <div className="flex flex-wrap gap-1.5">
                        {p.stuck && <span className="rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">{lang === 'he' ? 'תקוע' : 'Stuck'}</span>}
                        {p.overdue && <span className="rounded-full border border-accent px-2 py-0.5 text-xs font-medium text-accent">{lang === 'he' ? 'באיחור' : 'Overdue'}</span>}
                        {p.completed && <span className="rounded-full border border-success px-2 py-0.5 text-xs font-medium text-success">✅ {lang === 'he' ? 'הסתיים' : 'Completed'}</span>}
                        {!p.stuck && !p.overdue && !p.completed && <span className="text-xs">{p.active ? (lang === 'he' ? 'פעיל' : 'Active') : '—'}</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
