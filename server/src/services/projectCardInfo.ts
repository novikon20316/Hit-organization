// Extra details every project card shows: the semester next to the academic
// year, and the supervisors' names — the main supervisor first, then the
// secondary one.
//
// Supervisor names are looked up live from users/{supervisorId} and
// users/{secondarySupervisorId} on every read, never copied onto the project,
// so a reassignment or a name change shows up at once.

import { db } from '../config/firebase.js';

export const PROJECT_SEMESTERS = ['fall', 'spring', 'summer'] as const;
export type ProjectSemester = typeof PROJECT_SEMESTERS[number];

/** A stored semester value, or null when it is unset or not one of the three. */
export function projectSemesterOf(v: unknown): ProjectSemester | null {
  return typeof v === 'string' && (PROJECT_SEMESTERS as readonly string[]).includes(v) ? v as ProjectSemester : null;
}

/** For a write: { ok, value } where value null clears the field. Anything
 *  other than the three semesters, '' or null is refused. */
export function validateProjectSemester(v: unknown): { ok: true; value: ProjectSemester | null } | { ok: false } {
  if (v === null || v === '') return { ok: true, value: null };
  const s = projectSemesterOf(v);
  return s ? { ok: true, value: s } : { ok: false };
}

interface SupervisedProject { supervisorId?: string | null; secondarySupervisorId?: string | null }

/** supervisorId → name, secondarySupervisorId → name, for every project given
 *  (one batched read). Pass known names to skip reading those users again. */
export async function supervisorNameMap(projects: SupervisedProject[], known?: Record<string, string>): Promise<Map<string, string>> {
  const names = new Map<string, string>(Object.entries(known ?? {}).filter(([, v]) => !!v && v !== 'Unknown'));
  const ids = [...new Set(projects.flatMap((p) => [p.supervisorId, p.secondarySupervisorId]).filter((id): id is string => !!id && !names.has(id)))];
  for (let i = 0; i < ids.length; i += 300) {
    const snaps = await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection('users').doc(id)));
    snaps.forEach((s) => {
      const d = s.data();
      const name = String(d?.displayName || d?.displayNameHe || d?.displayNameEn || '').trim();
      if (name) names.set(s.id, name);
    });
  }
  return names;
}

/** Main supervisor's name first, then the secondary's. Unknown ids are left out. */
export function supervisorNamesOf(p: SupervisedProject, names: Map<string, string>): string[] {
  const out: string[] = [];
  if (p.supervisorId && names.get(p.supervisorId)) out.push(names.get(p.supervisorId)!);
  if (p.secondarySupervisorId && p.secondarySupervisorId !== p.supervisorId && names.get(p.secondarySupervisorId)) {
    out.push(names.get(p.secondarySupervisorId)!);
  }
  return out;
}

/** The two card fields for each project, ready to spread onto a response row. */
export async function projectCardFields<T extends SupervisedProject & { semester?: unknown }>(
  projects: T[], known?: Record<string, string>,
): Promise<Array<{ semester: ProjectSemester | null; supervisorNames: string[] }>> {
  const names = await supervisorNameMap(projects, known);
  return projects.map((p) => ({ semester: projectSemesterOf(p.semester), supervisorNames: supervisorNamesOf(p, names) }));
}
