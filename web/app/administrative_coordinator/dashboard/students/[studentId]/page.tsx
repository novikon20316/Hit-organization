'use client';

// app/administrative_coordinator/dashboard/students/[studentId]/page.tsx
// Drill-down reached by clicking a student's name in the Students Report tab
// (../../StudentsReportTab.tsx), the students lists and the program head's
// dashboard. The content is ../../StudentDetailView.tsx, which the Reports
// screen also opens (app/reports/ProjectFirstReportsFlow.tsx).

import { Suspense } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useAuth } from '@/contexts/AuthContext';
import type { AppRole } from '@/lib/roles';
import { StudentDetailView } from '../../StudentDetailView';

// Widened to include 'coordinator' — the plain faculty coordinator role is
// who actually grants thesis eligibility for a coordinator_gated student
// (see the Track card below); all of these roles may also edit the
// student's personal details. 'program_head' added so a
// CS program head has somewhere to reach a specific student (see the new
// search box on app/program_head/dashboard/page.tsx's students tab).
// 'grad_school_head' added the same way, via the search box on
// app/grad_school_head/dashboard/page.tsx's overview tab. 'faculty_admin'
// added to match — already permitted on the write endpoints via
// studentTrackController.ts's THESIS_ELIGIBILITY_ROLES and on this page's
// own data load via projectCoordinatorController.ts's STUDENT_DETAIL_ROLES,
// but missing here; no dedicated search box yet on their dashboard, so today
// they'd need a direct link (e.g. from the Students List tab) to land here.
const ADMIN_COORDINATOR_ROLES: AppRole[] = ['administrative_secretary', 'coordinator', 'program_head', 'grad_school_head', 'faculty_admin', 'system_admin'];

export default function StudentDetailPage() {
  return (
    <Suspense fallback={null}>
      <StudentDetailPageInner />
    </Suspense>
  );
}

/** `?from=` — the exact list this page was opened from (e.g. one
 *  supervisor's students), with `fromLabel` naming it. Only same-site paths. */
function safeFrom(from: string | null): string | null {
  return from && from.startsWith('/') && !from.startsWith('//') ? from : null;
}

function StudentDetailPageInner() {
  const { loading: guardLoading, isAllowed } = useRequireRole(ADMIN_COORDINATOR_ROLES);
  const { activeRole } = useAuth();
  const { studentId } = useParams<{ studentId: string }>();
  const searchParams = useSearchParams();
  const from = safeFrom(searchParams.get('from'));
  const fromLabel = (searchParams.get('fromLabel') ?? '').slice(0, 80);
  // Back goes to the exact list that opened this page when it said so,
  // otherwise to whichever portal's list.
  const back = from
    ? { href: from, he: `← חזרה${fromLabel ? ` ל${fromLabel}` : ''}`, en: `← Back${fromLabel ? ` to ${fromLabel}` : ''}` }
    :
    activeRole === 'grad_school_head'
      ? { href: '/grad_school_head/dashboard?tab=students', he: '← חזרה לרשימת הסטודנטים', en: '← Back to Students List' }
      : activeRole === 'program_head'
        ? { href: '/program_head/dashboard?tab=students', he: '← חזרה לרשימת הסטודנטים', en: '← Back to Students' }
        : { href: '/administrative_coordinator/dashboard?tab=students', he: '← חזרה לדוח הסטודנטים', en: '← Back to Students Report' };

  if (guardLoading || !isAllowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-administrative-coordinator-surface">
        <p className="text-sm text-administrative-coordinator-on-surface-variant">…</p>
      </div>
    );
  }
  return <StudentDetailView key={studentId} studentId={studentId} back={back} />;
}
