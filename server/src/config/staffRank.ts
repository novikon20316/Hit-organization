// config/staffRank.ts
// Academic title and rank a staff member gives at signup
// (services/signupRequests.ts), stored on users/{uid} as academicTitle /
// academicRank. Mirrored in web/lib/staffRank.ts and
// mobile/constants/staffRank.ts.

export const STAFF_TITLES = ['doctor', 'professor'] as const;
export const STAFF_RANKS = ['senior_lecturer', 'lecturer', 'teacher'] as const;
export type StaffTitle = (typeof STAFF_TITLES)[number];
export type StaffRank = (typeof STAFF_RANKS)[number];

/** Faculties where only a Senior Lecturer may supervise a thesis. */
const SENIOR_ONLY_THESIS_FACULTIES = ['electrical'];

/** True when the rank rule bars this person from supervising a thesis of
 *  `facultyId`. It covers the faculty's own staff and its own theses. A person
 *  with no recorded rank (every account made before ranks existed) is not
 *  barred: nothing is known about them. */
export function barredFromThesis(
  staff: { facultyId?: unknown; academicRank?: unknown } | undefined,
  facultyId: unknown,
): boolean {
  if (!staff?.academicRank || staff.academicRank === 'senior_lecturer') return false;
  return SENIOR_ONLY_THESIS_FACULTIES.some((f) => f === staff.facultyId || f === facultyId);
}
