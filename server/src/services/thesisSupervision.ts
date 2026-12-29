// services/thesisSupervision.ts
// The rank rule of config/staffRank.ts, checked wherever a supervisor is put
// on a thesis: posting / editing / admin-creating a project, reassigning a
// supervisor, a student's own idea, the roster import, and enrolment.

import { db } from '../config/firebase.js';
import { barredFromThesis } from '../config/staffRank.js';

export class ThesisSupervisorError extends Error {
  readonly status = 403;
  constructor(public en: string, public he: string) { super(en); }
}

/** The first of these supervisors who may not supervise a thesis in one of
 *  these faculties, or null. */
export async function findBarredSupervisor(
  supervisorIds: Array<string | null | undefined>,
  facultyIds: unknown[],
): Promise<{ uid: string; name: string } | null> {
  const uids = [...new Set(supervisorIds.filter((id): id is string => !!id))];
  for (const uid of uids) {
    const u = (await db.collection('users').doc(uid).get()).data();
    if (facultyIds.some((f) => barredFromThesis(u, f))) return { uid, name: u?.displayNameHe || u?.displayName || '' };
  }
  return null;
}

export async function assertMaySuperviseThesis(
  supervisorIds: Array<string | null | undefined>,
  facultyIds: unknown[],
): Promise<void> {
  const barred = await findBarredSupervisor(supervisorIds, facultyIds);
  if (!barred) return;
  throw new ThesisSupervisorError(
    `${barred.name || 'This supervisor'} can't supervise a thesis: in Electrical Engineering only a Senior Lecturer may.`,
    `${barred.name || 'המנחה'} אינו/ה יכול/ה להנחות תזה: בהנדסת חשמל רק מרצה בכיר/ה רשאי/ת להנחות תזה.`,
  );
}
