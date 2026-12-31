// utils/headCardRows.ts
// The list behind each number card on the graduate school head's and the
// school head's dashboards.
// Web copy: web/app/grad_school_head/dashboard/cardRows.ts.

import type { NumberDetailRow } from '@/components/NumberDetailsModal';

/** One project (server gradSchoolHeadController.ts's facultyProjects,
 *  schoolHeadController.ts's majorProjects). */
export interface HeadProject {
  id: string;
  titleHe: string;
  titleEn: string;
  students?: Array<{ id: string; name: string }>;
  supervisorName: string;
  currentMilestone?: string;
  currentMilestoneHe?: string;
  daysInStage: number;
  stuck: boolean;
  completedThisYearAt?: string | null;
}

/** The cards that open a list; "pending approvals" opens its own tab. */
export type HeadCard = 'total' | 'stuck' | 'completed';

const personOrBlank = (name: string) => (name === 'Unassigned' || name === 'Unknown' ? '' : name);

/** Exactly what each card counts: projects, except "stuck", which counts
 *  every student on a stuck project. */
export function headCardRows(projects: HeadProject[], card: HeadCard, lang: 'he' | 'en'): NumberDetailRow[] {
  const row = (p: HeadProject): NumberDetailRow => ({
    key: p.id,
    students: (p.students ?? []).map((s) => ({ id: s.id, name: personOrBlank(s.name) })),
    topic: lang === 'he' ? p.titleHe : p.titleEn,
    supervisor: personOrBlank(p.supervisorName),
    milestone: (lang === 'he' ? p.currentMilestoneHe : p.currentMilestone) ?? '',
    daysInStage: p.daysInStage,
  });
  switch (card) {
    case 'total':
      return projects.map(row);
    case 'stuck':
      return projects.filter((p) => p.stuck).flatMap((p) => row(p).students
        .map((s) => ({ ...row(p), key: `${p.id}:${s.id}`, students: [s], order: -p.daysInStage })));
    case 'completed':
      return projects.filter((p) => p.completedThisYearAt).map((p) => ({
        ...row(p),
        extra: new Date(p.completedThisYearAt!).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem' }),
        order: -Date.parse(p.completedThisYearAt!),
      }));
  }
}
