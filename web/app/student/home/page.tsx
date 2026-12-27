'use client';

// app/student/home/page.tsx
// Ported from mobile/app/student/home.tsx — same state-machine routing
// (ineligible / no_project / pending / active) delegating to the same four
// sub-screens. The delete-account flow isn't built yet; the notification
// bell comes from the shared DashboardShell — sign-out and the language
// toggle now live in the sidebar (SidebarShell) instead, shared across every
// role. ChatbotFab is mounted globally by DashboardShell (for every role but
// system_admin), not here.

import { Suspense, useCallback, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useAuth } from '@/contexts/AuthContext';
import { GenderPrompt } from './GenderPrompt';
import { useLanguage } from '@/contexts/LanguageContext';
import { useStudentData } from '@/hooks/useStudentData';
import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { BrowseProjects } from './BrowseProjects';
import { SubmitIdeaSection } from '@/components/ideas/SubmitIdeaSection';
import { BrowseSupervisors } from './BrowseSupervisors';
import { ActiveDashboard } from './ActiveDashboard';
import { InfoScreen } from './InfoScreen';
import { AwaitingGradeScreen } from './AwaitingGradeScreen';
import { FinalReportCard } from './FinalReportCard';
import { NoProjectTabPlaceholder } from './NoProjectTabPlaceholder';

const STUDENT_ROLES: AppRole[] = ['student'];

type ActiveTab = 'overview' | 'milestones' | 'grades';
const isActiveTab = (v: string | null): v is ActiveTab => v === 'overview' || v === 'milestones' || v === 'grades';

function StudentHomeContent() {
  const { loading: guardLoading, isAllowed } = useRequireRole(STUDENT_ROLES);
  const { registerBeforeSignOut } = useAuth();
  const { t } = useLanguage();
  const searchParams = useSearchParams();
  // The URL's `?tab=` is the single source of truth for ActiveDashboard's
  // Overview/Milestones/Grades tab — see app/student/layout.tsx's sidebar
  // entries. Mirrors app/admin/panel/page.tsx's identical pattern.
  const activeTab: ActiveTab = isActiveTab(searchParams.get('tab')) ? (searchParams.get('tab') as ActiveTab) : 'overview';
  const {
    studentState,
    proposals,
    activeProjects,
    pendingApplications,
    supervisorSelectionRequiresApproval,
    studentDegree,
    studentFaculty,
    studentTrack,
    studentEffectiveTrack,
    studentCompletedCourses,
    refresh,
    cancelAllListeners,
  } = useStudentData();

  // Mirrors mobile's handleSignOut: best-effort backend logout call, then
  // stop the live Firestore listeners before Firebase itself signs out —
  // both run via the sidebar's Sign Out button through the registered
  // AuthContext hook below, ahead of the actual signOut()+redirect it
  // always performs.
  const handleBeforeSignOut = useCallback(async () => {
    try {
      await apiClient.logout();
    } catch {
      // non-fatal — sign-out proceeds regardless, same as mobile
    }
    cancelAllListeners();
  }, [cancelAllListeners]);

  useEffect(() => {
    registerBeforeSignOut(handleBeforeSignOut);
    return () => registerBeforeSignOut(null);
  }, [registerBeforeSignOut, handleBeforeSignOut]);

  if (guardLoading || !isAllowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted" role="status" aria-live="polite">…</p>
      </div>
    );
  }

  return (
    <DashboardShell title={t('appName')} showBackButton={activeTab !== 'overview'}>
        {studentState === 'loading' && (
          <div className="flex justify-center py-16">
            <p className="text-sm text-muted" role="status" aria-live="polite">{t('loading')}</p>
          </div>
        )}

        {studentState !== 'loading' && activeTab === 'overview' && <GenderPrompt />}

        {studentState !== 'loading' && activeTab === 'overview' && <FinalReportCard />}

        {studentState === 'ineligible' && <InfoScreen studentDegree={studentDegree} />}

        {studentState === 'awaiting_grade' && <AwaitingGradeScreen />}

        {studentState === 'no_project' && (
          activeTab === 'overview' ? (
            <>
            <SubmitIdeaSection />
            <BrowseProjects
              proposals={proposals}
              studentDegree={studentDegree}
              studentEffectiveTrack={studentEffectiveTrack}
              pendingApplications={pendingApplications}
              completedCourses={studentCompletedCourses}
              onApplicationsChanged={refresh}
            />
            </>
          ) : (
            <NoProjectTabPlaceholder tab={activeTab} studentDegree={studentDegree} studentTrack={studentTrack} />
          )
        )}

        {studentState === 'choose_supervisor' && (
          activeTab === 'overview' ? (
            <>
            <SubmitIdeaSection />
            <BrowseSupervisors
              studentFaculty={studentFaculty}
              studentDegree={studentDegree}
              studentEffectiveTrack={studentEffectiveTrack}
              pendingApplications={pendingApplications}
              completedCourses={studentCompletedCourses}
              supervisorSelectionRequiresApproval={supervisorSelectionRequiresApproval}
              onApplicationsChanged={refresh}
            />
            </>
          ) : (
            <NoProjectTabPlaceholder tab={activeTab} studentDegree={studentDegree} studentTrack={studentTrack} />
          )
        )}

        {studentState === 'active' && activeProjects.length > 0 && (
          <ActiveDashboard
            project={activeProjects[0].project}
            milestones={activeProjects[0].milestones}
            progress={activeProjects[0].progress}
            onChanged={refresh}
            tab={activeTab}
          />
        )}
    </DashboardShell>
  );
}

export default function StudentHomePage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted" role="status" aria-live="polite">…</p>}>
      <StudentHomeContent />
    </Suspense>
  );
}