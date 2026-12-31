// utils/coordinatorCardRows.ts
// The list behind each number card on the administrative coordinator's
// dashboard. Web copy: web/app/administrative_coordinator/dashboard/cardRows.ts.

import type { NumberDetailRow } from '@/components/NumberDetailsModal';

/** The fields of a dashboard project the cards read. */
interface ProjectGroup {
  id: string;
  projectTitle: string;
  supervisorName: string;
  members: Array<{ uid: string; name: string }>;
  currentMilestone: string;
  currentMilestoneHe?: string;
  primaryStatus: string;
  defenseDate: string | null;
  defenseTime?: string | null;
  isOverdue: boolean;
  overdueMilestones?: Array<{ nameHe: string; nameEn: string; dueDate: string | null }>;
  isStuck?: boolean;
  daysInStage?: number;
}

/** The cards over the coordinator's dashboard. */
export type CoordinatorCard = 'students' | 'active' | 'defenses' | 'overdue' | 'stuck';

const personOrBlank = (name: string) => (name === 'Unassigned' || name === 'Unknown' ? '' : name);

/** Exactly what each card counts: every student once on the first, one row
 *  per project on the rest (server projectCoordinatorController.ts's stats). */
export function coordinatorCardRows(groups: ProjectGroup[], card: CoordinatorCard, lang: 'he' | 'en'): NumberDetailRow[] {
  const date = (iso: string) => new Date(iso).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem' });
  const row = (g: ProjectGroup): NumberDetailRow => ({
    key: g.id,
    students: g.members.map((m) => ({ id: m.uid, name: personOrBlank(m.name) })),
    topic: g.projectTitle,
    supervisor: personOrBlank(g.supervisorName),
    milestone: (lang === 'he' ? g.currentMilestoneHe : null) || g.currentMilestone,
    daysInStage: g.daysInStage ?? null,
  });
  switch (card) {
    case 'students': {
      const seen = new Set<string>();
      return groups.flatMap((g) => g.members
        .filter((m) => !seen.has(m.uid) && !!seen.add(m.uid))
        .map((m) => ({ ...row(g), key: m.uid, students: [{ id: m.uid, name: personOrBlank(m.name) }] })));
    }
    case 'active':
      return groups.filter((g) => g.primaryStatus === 'active' || g.primaryStatus === 'in_progress').map(row);
    case 'defenses':
      return groups.filter((g) => g.defenseDate).map((g) => ({
        ...row(g),
        extra: [date(g.defenseDate!), g.defenseTime].filter(Boolean).join(' · '),
        order: Date.parse(g.defenseDate!),
      }));
    case 'overdue':
      return groups.filter((g) => g.isOverdue).map((g) => ({
        ...row(g),
        extra: (g.overdueMilestones ?? [])
          .map((m) => `${lang === 'he' ? m.nameHe : m.nameEn}${m.dueDate ? ` (${date(m.dueDate)})` : ''}`).join(', '),
        order: Math.min(...(g.overdueMilestones ?? []).map((m) => (m.dueDate ? Date.parse(m.dueDate) : Infinity)), Number.MAX_SAFE_INTEGER),
      }));
    case 'stuck':
      return groups.filter((g) => g.isStuck).map((g) => ({ ...row(g), order: -(g.daysInStage ?? 0) }));
  }
}

export const COORDINATOR_CARD_EXTRA: Partial<Record<CoordinatorCard, { he: string; en: string }>> = {
  defenses: { he: 'תאריך ההגנה', en: 'Defense date' },
  overdue: { he: 'באיחור (תאריך יעד)', en: 'Overdue (due date)' },
};
