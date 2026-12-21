'use client';

// app/supervisor/dashboard/page.tsx
// Ported from mobile/app/supervisor/dashboard.tsx — Applications, Projects,
// and Deadlines tabs. Grading lives inline on each milestone row inside the
// Projects tab (see ProjectWorkflowSection.tsx), not its own tab — and
// examiner recommendation now happens right after project creation (or via
// a project card's own button), not its own tab either.
//
// useSearchParams() forces this static route into client-side rendering at
// the Suspense boundary during prerendering (Next.js requirement) — wrapped
// below so the rest of the app shell can still be prerendered.

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { PendingSignoffsWidget } from '@/components/dashboard/PendingSignoffsWidget';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useMilestoneChangeRefresh } from '@/hooks/useMilestoneChangeRefresh';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { useAuth } from '@/contexts/AuthContext';
import type { FacultyId } from '@/lib/i18n';
import type { ExaminerUser } from '@/app/coordinator/home/types';
import { ApplicationCard } from './ApplicationCard';
import { SupervisorIdeasPanel } from '@/components/ideas/SupervisorIdeasPanel';
import { ProposeMeetingModal } from './ProposeMeetingModal';
import { GradeMilestoneModal } from './GradeMilestoneModal';
import { ProjectCard } from './ProjectCard';
import { EditProjectModal } from './EditProjectModal';
import { NewProjectModal } from './NewProjectModal';
import { RecommendExaminersModal, type RecommendExaminersTarget } from './RecommendExaminersModal';
import { QuickTasksPanel } from './QuickTasksPanel';
import { DefenseDatePicksPanel } from './DefenseDatePicksPanel';
import { GradingInboxModal } from './GradingInboxModal';
import { CompareApplicantsModal, comparableProjects } from './CompareApplicantsModal';
import type { MyProject, Application, SupervisorPendingMilestone, OpenMilestoneRequest, OpenMilestoneTarget, FocusApplicationRequest } from './types';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import {
  PROJECTS_TAB_FIELD_GUIDE, PROJECTS_TAB_GUIDE_KEY,
  APPLICATIONS_TAB_FIELD_GUIDE, APPLICATIONS_TAB_GUIDE_KEY,
  SIGNOFFS_TAB_FIELD_GUIDE, SIGNOFFS_TAB_GUIDE_KEY,
} from './fieldGuide';

const SUPERVISOR_ROLES: AppRole[] = ['supervisor', 'secondary_supervisor'];

// No standalone 'grading' tab — grading (and the file preview/download it
// needs) lives inline on each milestone row inside the Projects tab now, see
// ProjectWorkflowSection.tsx. Likewise, no standalone 'recommend' tab either
// — examiner recommendation now happens right after project creation (or,
// as a fallback, from a "Recommend Examiners" button on the project's own
// card), never a separate surface. See RecommendExaminersModal.tsx.
type Tab = 'projects' | 'applications' | 'signoffs';
const SUPERVISOR_TABS: Tab[] = ['projects', 'applications', 'signoffs'];
const isSupervisorTab = (v: string | null): v is Tab => !!v && (SUPERVISOR_TABS as string[]).includes(v);
type ApplicationFilter = 'all' | 'applied' | 'approved' | 'meeting_requested' | 'meeting_proposed' | 'meeting_confirmed' | 'rejected';
type ProjectFilter = 'all' | 'active' | 'offered';

const APPLICATION_FILTERS: { key: ApplicationFilter; he: string; en: string }[] = [
  { key: 'all', he: 'הכל', en: 'All' },
  { key: 'applied', he: 'ממתין לטיפול', en: 'Awaiting Response' },
  { key: 'approved', he: 'אושרו', en: 'Approved' },
  { key: 'meeting_proposed', he: 'ממתין לבחירת מועד', en: 'Awaiting Time Pick' },
  { key: 'meeting_confirmed', he: 'פגישה נקבעה', en: 'Meeting Set' },
  { key: 'rejected', he: 'נדחו', en: 'Rejected' },
];

// "active" = has at least one enrolled student; "offered" = posted but no
// student has been accepted into it yet. Deliberately keyed off
// enrolledStudentIds rather than the project doc's own `status` field —
// that field is literally 'active' for a freshly-posted, student-less
// project (see createSupervisorProject) and only flips to 'in_progress'
// once a student enrolls, the opposite of what "active" means here.
const PROJECT_FILTERS: { key: ProjectFilter; he: string; en: string }[] = [
  { key: 'all', he: 'הכל', en: 'All' },
  { key: 'active', he: 'פעילים', en: 'Active' },
  { key: 'offered', he: 'מוצעים', en: 'Offered' },
];

function SupervisorDashboardContent() {
  const { loading: guardLoading, isAllowed } = useRequireRole(SUPERVISOR_ROLES);
  const { lang, t } = useLanguage();
  const searchParams = useSearchParams();
  // Supervisor view = projects this person supervises; secondary-supervisor
  // view = projects they're secondary on (server getSupervisorDashboard).
  const { activeRole } = useAuth();
  const dashboardView = activeRole === 'secondary_supervisor' ? 'secondary_supervisor' : 'supervisor';

  // Same URL-as-source-of-truth pattern as app/admin/panel/page.tsx's `tab`
  // — the sidebar (app/supervisor/layout.tsx) links to
  // /supervisor/dashboard?tab=... for each top-level tab, so there's no
  // local state to keep in sync.
  const paramTab = searchParams.get('tab');
  const tab: Tab = isSupervisorTab(paramTab) ? paramTab : 'projects';
  // Deep-link params from a notification's "go to relevant screen" link (see
  // app/notifications/types.ts's withDeepLinkParams) — land the supervisor
  // on the specific item the notification was about, not just its tab.
  const deepLinkMilestoneId = searchParams.get('milestoneId');
  const deepLinkProjectId = searchParams.get('projectId');
  const [applicationFilter, setApplicationFilter] = useState<ApplicationFilter>('all');
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all');
  const [myProjects, setMyProjects] = useState<MyProject[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [pendingGrades, setPendingGrades] = useState<SupervisorPendingMilestone[]>([]);
  const [internalExaminers, setInternalExaminers] = useState<ExaminerUser[]>([]);
  const [facultyId, setFacultyId] = useState<FacultyId>('all');
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [gradingTarget, setGradingTarget] = useState<SupervisorPendingMilestone | null>(null);
  // A milestone approved by signing a form is signed on its own page.
  const openGrading = (m: SupervisorPendingMilestone) => {
    if (m.signedForm) {
      window.location.href = `/proposal-approval-form?milestoneId=${encodeURIComponent(m.id)}`;
      return;
    }
    setGradingTarget(m);
  };
  const [inboxOpen, setInboxOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [openMilestoneRequest, setOpenMilestoneRequest] = useState<OpenMilestoneRequest | null>(null);
  const router = useRouter();
  // Quick Tasks → expand that project's card, scroll to the milestone and
  // open its form (ProjectCard / ProjectWorkflowSection handle the rest).
  // scroll:false — the card scrolls itself into view; Next's default would
  // keep the current scroll position anyway while the page is on screen.
  const openProjectMilestone = (target: OpenMilestoneTarget) => {
    setProjectFilter('all');
    setOpenMilestoneRequest({ ...target, nonce: Date.now() });
    if (tab !== 'projects') router.push('/supervisor/dashboard?tab=projects', { scroll: false });
  };
  // Quick Tasks → a specific pending application. A bare link to the tab did
  // nothing visible when the tab was already open, when a status filter hid
  // the application, or below lg (this panel renders under the tab content,
  // so the tab switch happened off-screen).
  const [focusApplication, setFocusApplication] = useState<FocusApplicationRequest | null>(null);
  const openApplication = (app: Application) => {
    setApplicationFilter('all');
    setFocusApplication({ applicationId: app.id, nonce: Date.now() });
    if (tab !== 'applications') router.push('/supervisor/dashboard?tab=applications', { scroll: false });
  };
  const handledFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusApplication || tab !== 'applications' || handledFocusNonceRef.current === focusApplication.nonce) return;
    const el = document.getElementById(`application-${focusApplication.applicationId}`);
    if (!el) return;
    handledFocusNonceRef.current = focusApplication.nonce;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  // Opens GradeMilestoneModal automatically for deepLinkMilestoneId once
  // it shows up in pendingGrades — lands the supervisor straight on the
  // specific submission a notification was about, instead of a bare "here's
  // your Projects tab" they'd have to search through card by card. Fires
  // once per page load (openedDeepLinkRef guards against pendingGrades'
  // live listener re-running this after the supervisor closes the modal).
  const openedDeepLinkRef = useRef(false);
  useEffect(() => {
    if (!deepLinkMilestoneId || openedDeepLinkRef.current) return;
    const match = pendingGrades.find((m) => m.id === deepLinkMilestoneId);
    if (match) {
      setGradingTarget(match);
      openedDeepLinkRef.current = true;
    }
  }, [deepLinkMilestoneId, pendingGrades]);
  // application_received notifications carry the project, not the specific
  // application id (see app/notifications/types.ts's withDeepLinkParams) —
  // that project's still-pending application(s) are what the notification
  // was about, so those are what get highlighted/scrolled to below.
  const deepLinkApplicationIds = deepLinkProjectId
    ? applications.filter((app) => app.projectId === deepLinkProjectId && app.status === 'applied').map((app) => app.id)
    : [];
  // Scrolls to and highlights the pending application(s) matching
  // deepLinkProjectId once the applications list has loaded — same
  // one-shot-per-page-load guard as the grading modal above.
  const scrolledDeepLinkRef = useRef(false);
  useEffect(() => {
    if (!deepLinkProjectId || scrolledDeepLinkRef.current || deepLinkApplicationIds.length === 0) return;
    const el = document.getElementById(`application-${deepLinkApplicationIds[0]}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      scrolledDeepLinkRef.current = true;
    }
  }, [deepLinkProjectId, deepLinkApplicationIds]);
  const [editingProject, setEditingProject] = useState<MyProject | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  // Opened either right after creating a project (NewProjectModal's
  // onCreated) or via a project card's own "Recommend Examiners" button —
  // never a standalone tab anymore, see RecommendExaminersModal.tsx.
  const [recommendExaminersTarget, setRecommendExaminersTarget] = useState<RecommendExaminersTarget | null>(null);
  const [proposingMeetingFor, setProposingMeetingFor] = useState<Application | null>(null);
  // Whether this supervisor has granted Google Calendar write access (see
  // services/googleCalendarService.ts) — confirming a meeting time syncs it
  // to their calendar when connected, skips silently otherwise.
  // `configured: false` means the server itself has no GOOGLE_CALENDAR_*
  // env vars set yet, in which case the connect banner stays hidden rather
  // than offering a button that would 503.
  const [calendarStatus, setCalendarStatus] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const calendarParam = searchParams.get('calendar');

  const fetchCalendarStatus = useCallback(async () => {
    try {
      setCalendarStatus(await apiClient.getCalendarStatus());
    } catch {
      // non-fatal — the connect banner just stays hidden
    }
  }, []);

  const connectCalendar = async () => {
    try {
      const { url } = await apiClient.getCalendarConnectUrl();
      window.location.href = url;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'החיבור ליומן נכשל' : 'Failed to connect Google Calendar');
    }
  };

  useEffect(() => {
    if (isAllowed) fetchCalendarStatus();
  }, [isAllowed, fetchCalendarStatus]);

  const fetchDashboard = useCallback(async () => {
    try {
      const data = await apiClient.getSupervisorDashboard(dashboardView);
      setMyProjects((data.myProjects ?? []) as unknown as MyProject[]);
      setApplications((data.applications ?? []) as unknown as Application[]);
      setPendingGrades((data.pendingGrades ?? []) as unknown as SupervisorPendingMilestone[]);
      if (data.facultyId) setFacultyId(data.facultyId as FacultyId);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת לוח הבקרה נכשלה' : 'Failed to load the dashboard');
    } finally {
      setLoadingData(false);
    }
  }, [lang, dashboardView]);

  // Only the internal-examiner list is needed now — the RecommendExaminersModal
  // picker uses it; the (now-removed) recommend tab used to also fetch the
  // supervisor's own past recommendations to list them, which nothing
  // renders anymore.
  const fetchInternalExaminers = useCallback(async () => {
    try {
      const examiners = await apiClient.getInternalExaminerList();
      setInternalExaminers((examiners ?? []) as unknown as ExaminerUser[]);
    } catch {
      // non-fatal — the modal just shows an empty internal-examiner list
    }
  }, []);

  useEffect(() => {
    if (isAllowed) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState calls happen after the awaited network call resolves, not synchronously in this effect
      fetchDashboard();
      fetchInternalExaminers();
    }
  }, [isAllowed, fetchDashboard, fetchInternalExaminers]);

  // A new notification (a submission, an application, a committee outcome)
  // reloads the dashboard in place — see hooks/useLiveRefresh.ts.
  useLiveRefresh(() => { if (isAllowed) fetchDashboard(); });
  // Same for a defense being scheduled (examiners, agreed date, logistics) —
  // see hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => { if (isAllowed) fetchDashboard(); });

  // A change to any of this supervisor's milestones (a new submission, one
  // graded elsewhere) reloads the dashboard, whose pendingGrades the server
  // builds. Supervisors no longer read milestone docs directly — they carry
  // examiner-only forms — see hooks/useMilestoneChangeRefresh.ts.
  useMilestoneChangeRefresh(() => { if (isAllowed) fetchDashboard(); }, isAllowed);

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  const pendingApplicationsCount = applications.filter((app) => app.status === 'applied').length;
  const filteredApplications =
    applicationFilter === 'all' ? applications : applications.filter((app) => app.status === applicationFilter);

  const filteredProjects =
    projectFilter === 'all'
      ? myProjects
      : myProjects.filter((p) =>
          // A roster project waiting for its student is the student's own
          // project, not one on offer.
          projectFilter === 'active'
            ? (p.enrolledStudentIds?.length ?? 0) > 0 || !!p.awaitingRosterStudent
            : (p.enrolledStudentIds?.length ?? 0) === 0 && !p.awaitingRosterStudent
        );

  return (
    <DashboardShell
      title={lang === 'he' ? 'לוח בקרה — מנחה' : 'Supervisor Dashboard'}
      subtitle={lang === 'he' ? 'מועמדויות, ציונים ופרויקטים' : 'Applications, grading, and projects'}
      showBackButton={tab !== 'projects'}
    >
      {/* Academic Precision overview strip — real counts, no new fetches */}
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Link href="/supervisor/dashboard?tab=projects" className="rounded-supervisor-lg border border-supervisor-outline-variant bg-supervisor-surface-container-lowest p-4 transition-colors hover:border-supervisor-primary">
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-supervisor-secondary">
            {lang === 'he' ? 'הפרויקטים שלי' : 'Active Projects'}
          </h4>
          <div className="flex items-end justify-between">
            <span className="text-4xl font-bold leading-none text-supervisor-on-surface">{myProjects.length}</span>
            <span className="text-2xl">📁</span>
          </div>
        </Link>
        <Link href="/supervisor/dashboard?tab=applications" className="rounded-supervisor-lg border border-supervisor-outline-variant bg-supervisor-surface-container-lowest p-4 transition-colors hover:border-supervisor-primary">
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-supervisor-secondary">
            {lang === 'he' ? 'מועמדויות ממתינות' : 'Pending Applications'}
          </h4>
          <div className="flex items-end justify-between">
            <span className="text-4xl font-bold leading-none text-supervisor-on-surface">{pendingApplicationsCount}</span>
            <span className="text-2xl">📨</span>
          </div>
        </Link>
        {/* Pending grades render inline inside each project's card on the
            Projects tab (see ProjectCard's pendingGrades/onGrade props
            below) — there's no separate grading tab, so this must route
            there, not to `signoffs` (an unrelated final-grade-signoff
            widget) — that mismatch was why clicking this card never took a
            supervisor anywhere they could actually grade something. */}
        <Link href="/supervisor/dashboard?tab=projects" className="rounded-supervisor-lg border border-l-4 border-supervisor-outline-variant border-l-supervisor-primary bg-supervisor-surface-container-lowest p-4 transition-colors hover:border-supervisor-primary">
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-supervisor-primary">
            {lang === 'he' ? 'ציונים לבדיקה' : 'Milestones to Review'}
          </h4>
          <div className="flex items-end justify-between">
            <span className="text-4xl font-bold leading-none text-supervisor-on-surface">{pendingGrades.length}</span>
            <span className="text-2xl">⏰</span>
          </div>
        </Link>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row">
      <div className="flex-1">
      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}

      {loadingData ? (
        <p className="text-sm text-supervisor-on-surface-variant">{t('loading')}</p>
      ) : (
        <>
          {tab === 'applications' && (
            <div data-field-guide-id="applicationList">
              <FieldGuideOverlay guideKey={APPLICATIONS_TAB_GUIDE_KEY} steps={APPLICATIONS_TAB_FIELD_GUIDE} />

              {calendarParam === 'connected' && (
                <p className="mb-3 rounded-md bg-[var(--success-bg)] px-3 py-2 text-sm text-[#3F6B4C]">
                  ✅ {lang === 'he' ? 'יומן Google חובר בהצלחה.' : 'Google Calendar connected successfully.'}
                </p>
              )}
              {calendarParam === 'error' && (
                <p className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">
                  {lang === 'he' ? 'חיבור יומן Google נכשל, נסה שוב.' : 'Failed to connect Google Calendar — please try again.'}
                </p>
              )}
              {calendarStatus?.configured && !calendarStatus.connected && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-supervisor border border-supervisor-outline-variant bg-supervisor-surface-container-low px-3 py-2.5">
                  <p className="text-xs text-supervisor-on-surface">
                    📅 {lang === 'he'
                      ? 'חבר/י יומן Google כדי שפגישות מאושרות ייכנסו ליומנך אוטומטית.'
                      : 'Connect Google Calendar so confirmed meetings are added to your calendar automatically.'}
                  </p>
                  <button
                    type="button"
                    onClick={connectCalendar}
                    className="shrink-0 rounded-lg bg-supervisor-primary px-3 py-1.5 text-xs font-semibold text-supervisor-on-primary hover:opacity-90"
                  >
                    {lang === 'he' ? 'חבר יומן' : 'Connect Calendar'}
                  </button>
                </div>
              )}

              <SupervisorIdeasPanel onProjectCreated={fetchDashboard} />

              {comparableProjects(applications).length > 0 && (
                <div className="mb-3 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setCompareOpen(true)}
                    className="rounded-supervisor border border-supervisor-outline-variant px-3 py-1.5 text-xs font-semibold text-supervisor-on-surface hover:border-supervisor-primary hover:text-supervisor-primary"
                  >
                    ⚖️ {lang === 'he' ? 'השוואת מועמדים' : 'Compare applicants'}
                  </button>
                </div>
              )}
              <div className="mb-4 flex gap-1 overflow-x-auto">
                {APPLICATION_FILTERS.map(({ key, he, en }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setApplicationFilter(key)}
                    className={`shrink-0 rounded-supervisor px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
                      applicationFilter === key
                        ? 'bg-supervisor-primary text-supervisor-on-primary'
                        : 'bg-supervisor-surface-container text-supervisor-secondary hover:text-supervisor-on-surface'
                    }`}
                  >
                    {lang === 'he' ? he : en}
                  </button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {filteredApplications.map((app) => (
                  <ApplicationCard
                    // Remounted on each Quick Tasks click on it, so it opens
                    // expanded (its `expanded` state starts from `highlighted`).
                    key={focusApplication?.applicationId === app.id ? `${app.id}-${focusApplication.nonce}` : app.id}
                    application={app}
                    onDecided={fetchDashboard}
                    onProposeMeeting={() => setProposingMeetingFor(app)}
                    highlighted={deepLinkApplicationIds.includes(app.id) || focusApplication?.applicationId === app.id}
                  />
                ))}
                {filteredApplications.length === 0 && (
                  <p className="text-sm text-supervisor-on-surface-variant">
                    📬{' '}
                    {applicationFilter === 'all'
                      ? lang === 'he'
                        ? 'אין מועמדויות חדשות'
                        : 'No pending applications'
                      : lang === 'he'
                        ? 'אין מועמדויות התואמות את הסינון'
                        : 'No applications match this filter'}
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === 'projects' && (
            <div data-field-guide-id="projectList">
              <FieldGuideOverlay guideKey={PROJECTS_TAB_GUIDE_KEY} steps={PROJECTS_TAB_FIELD_GUIDE} />
              <DefenseDatePicksPanel />
              <div className="mb-4 flex gap-1 overflow-x-auto">
                {PROJECT_FILTERS.map(({ key, he, en }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setProjectFilter(key)}
                    className={`shrink-0 rounded-supervisor px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
                      projectFilter === key
                        ? 'bg-supervisor-primary text-supervisor-on-primary'
                        : 'bg-supervisor-surface-container text-supervisor-secondary hover:text-supervisor-on-surface'
                    }`}
                  >
                    {lang === 'he' ? he : en}
                  </button>
                ))}
              </div>
              <div className="grid gap-3 pb-20">
                {filteredProjects.map((p) => (
                  <ProjectCard
                    key={p.id}
                    project={p}
                    onEdit={setEditingProject}
                    onChanged={fetchDashboard}
                    pendingGrades={pendingGrades}
                    onGrade={openGrading}
                    onRecommendExaminers={(project) => setRecommendExaminersTarget(project)}
                    openRequest={openMilestoneRequest?.projectId === p.id ? openMilestoneRequest : null}
                  />
                ))}
                {filteredProjects.length === 0 && (
                  <p className="text-sm text-supervisor-on-surface-variant">
                    📭{' '}
                    {myProjects.length === 0
                      ? lang === 'he'
                        ? 'טרם פרסמת פרויקטים'
                        : 'No projects posted yet'
                      : lang === 'he'
                        ? 'אין פרויקטים התואמים את הסינון'
                        : 'No projects match this filter'}
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === 'signoffs' && (
            <div data-field-guide-id="signoffList">
              <FieldGuideOverlay guideKey={SIGNOFFS_TAB_GUIDE_KEY} steps={SIGNOFFS_TAB_FIELD_GUIDE} />
              <PendingSignoffsWidget showEmptyState />
            </div>
          )}
        </>
      )}
      </div>

      <div className="w-full shrink-0 lg:w-80">
        <QuickTasksPanel myProjects={myProjects} applications={applications} pendingGrades={pendingGrades} onOpenMilestone={openProjectMilestone} onOpenApplication={openApplication} onOpenInbox={() => setInboxOpen(true)} />
      </div>
      </div>

      {compareOpen && <CompareApplicantsModal applications={applications} onClose={() => setCompareOpen(false)} />}

      {inboxOpen && (
        <GradingInboxModal pendingGrades={pendingGrades} onGrade={openGrading} onClose={() => setInboxOpen(false)} />
      )}

      {gradingTarget && (
        <GradeMilestoneModal
          key={gradingTarget.id}
          milestone={gradingTarget}
          onClose={() => setGradingTarget(null)}
          onGraded={fetchDashboard}
        />
      )}

      {editingProject && (
        <EditProjectModal key={editingProject.id} project={editingProject} onClose={() => setEditingProject(null)} onSaved={fetchDashboard} />
      )}

      {showNewProject && (
        <NewProjectModal
          facultyId={facultyId}
          onClose={() => setShowNewProject(false)}
          onCreated={(project) => {
            fetchDashboard();
            setRecommendExaminersTarget(project);
          }}
        />
      )}

      {tab === 'projects' && (
        <div className="fixed start-0 end-0 bottom-0 z-30 border-t border-supervisor-outline-variant bg-supervisor-surface-container-lowest px-4 py-3 lg:start-64">
          <div className="mx-auto max-w-6xl">
            <button
              type="button"
              onClick={() => setShowNewProject(true)}
              className="w-full rounded-supervisor bg-supervisor-primary py-3 text-sm font-semibold uppercase tracking-wide text-supervisor-on-primary hover:opacity-90"
            >
              + {lang === 'he' ? 'פרסם פרויקט חדש' : 'Post New Project'}
            </button>
          </div>
        </div>
      )}

      {recommendExaminersTarget && (
        <RecommendExaminersModal
          key={recommendExaminersTarget.id}
          project={recommendExaminersTarget}
          internalExaminers={internalExaminers}
          onClose={() => setRecommendExaminersTarget(null)}
          onSubmitted={() => setRecommendExaminersTarget(null)}
        />
      )}

      {proposingMeetingFor && (
        <ProposeMeetingModal
          key={proposingMeetingFor.id}
          application={proposingMeetingFor}
          onClose={() => setProposingMeetingFor(null)}
          onProposed={fetchDashboard}
        />
      )}
    </DashboardShell>
  );
}

export default function SupervisorDashboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">…</p>}>
      <SupervisorDashboardContent />
    </Suspense>
  );
}
