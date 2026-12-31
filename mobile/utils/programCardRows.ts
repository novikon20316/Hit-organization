// utils/programCardRows.ts
// The list behind each number card on the program head's dashboard.
// Web copy: web/app/program_head/dashboard/cardRows.ts.

import type { NumberDetailRow } from '@/components/NumberDetailsModal';

/** One enrolled student (server programHeadController.ts's students). */
export interface ProgramStudent {
  uid: string;
  projectId: string;
  studentName: string;
  titleHe?: string;
  titleEn?: string;
  supervisorName: string;
  currentMilestone: string;
  currentMilestoneHe?: string;
  primaryStatus?: string;
  daysInStage: number;
  deadline: string | null;
  isOverdue: boolean;
}

/** The cards that open a list; "pending" opens the approvals tab. */
export type ProgramCard = 'total' | 'active' | 'overdue';

const personOrBlank = (name: string) => (name === 'Unassigned' || name === 'Unknown' ? '' : name);

/** Exactly what each card counts, one row per student per project. */
export function programCardRows(students: ProgramStudent[], card: ProgramCard, lang: 'he' | 'en'): NumberDetailRow[] {
  return students
    .filter((s) => card === 'total' || (card === 'overdue' ? s.isOverdue : s.primaryStatus === 'active' || s.primaryStatus === 'in_progress'))
    .map((s) => ({
      key: `${s.projectId}:${s.uid}`,
      students: [{ id: s.uid, name: personOrBlank(s.studentName) }],
      topic: (lang === 'he' ? s.titleHe : s.titleEn) ?? '',
      supervisor: personOrBlank(s.supervisorName),
      milestone: (lang === 'he' ? s.currentMilestoneHe : null) || s.currentMilestone,
      daysInStage: s.daysInStage,
      extra: s.deadline ? new Date(s.deadline).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem' }) : '',
      ...(card === 'overdue' && s.deadline ? { order: Date.parse(s.deadline) } : {}),
    }));
}
