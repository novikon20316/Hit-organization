// src/services/manualCompletion.ts
//
// The rules for an administrative coordinator marking a milestone as
// completed by hand (adminMilestoneOverrideController.ts) — for a student
// whose milestone was finished outside the system. Pure functions: the
// student page uses them to decide which buttons to show, the endpoint to
// decide what to accept. A system admin is not bound by them.

import { resolveMilestoneOrder } from './workflowTemplates.js';

type Doc = Record<string, any> & { id: string; type?: unknown; order?: unknown };

const DONE = new Set(['coordinator_approved', 'completed']);
/** Nothing is waiting in the system's own approval process. */
const NOT_STARTED = new Set(['pending', 'rejected']);

export type CompletionBlock = 'not_open' | 'earlier_open' | 'closes_project';

/** The other milestones of the same student(s) on the project. */
function siblingsOf(m: Doc, all: Doc[]): Doc[] {
  const students: string[] = m.studentIds ?? [];
  return all.filter((o) => o.id !== m.id
    && (!students.length || !(o.studentIds ?? []).length || o.studentIds.some((s: string) => students.includes(s))));
}

/** Why a coordinator may not mark `m` completed, or null when she may:
 *  only the student's current milestone, only while nothing was submitted
 *  that is still being checked, and never the one that ends the project
 *  (that closes it and fixes the final grade — system admin only). */
export function completionBlock(m: Doc, all: Doc[]): CompletionBlock | null {
  if (!NOT_STARTED.has(m.status)) return 'not_open';
  const order = resolveMilestoneOrder(m);
  const siblings = siblingsOf(m, all);
  if (siblings.some((o) => resolveMilestoneOrder(o) < order && !DONE.has(o.status))) return 'earlier_open';
  if (m.type === 'defense' || m.thesisExamFlow === true || !siblings.some((o) => !DONE.has(o.status))) return 'closes_project';
  return null;
}

/** She may take back a manual completion until the next milestones move. */
export function canUndoCompletion(m: Doc, all: Doc[]): boolean {
  if (!DONE.has(m.status) || m.adminStatusOverride?.to !== 'accomplished') return false;
  const order = resolveMilestoneOrder(m);
  return siblingsOf(m, all).every((o) => resolveMilestoneOrder(o) <= order || o.status === 'pending');
}
