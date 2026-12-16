'use client';

// app/reports/page.tsx
// Thin dispatcher — every report-viewing role gets the same project-first
// experience (see ProjectFirstReportsFlow.tsx), scoped to whatever that
// role's own permissions allow (enforced server-side, see
// reportsController.ts's resolveFacultyScope).

import { Suspense } from 'react';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useAuth } from '@/contexts/AuthContext';
import type { AppRole } from '@/lib/roles';
import { ProjectFirstReportsFlow } from './ProjectFirstReportsFlow';

const REPORT_ROLES: AppRole[] = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head', 'system_admin'];

export default function ReportsPage() {
  const { loading: guardLoading } = useRequireRole(REPORT_ROLES);
  const { activeRole } = useAuth();

  if (guardLoading || !activeRole) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  // Keyed by role: each of a multi-role user's roles has its own saved
  // choices, so switching roles starts the screen over with that role's.
  // Suspense: the flow reads ?student= (useSearchParams).
  return (
    <Suspense fallback={null}>
      <ProjectFirstReportsFlow key={activeRole} activeRole={activeRole} />
    </Suspense>
  );
}
