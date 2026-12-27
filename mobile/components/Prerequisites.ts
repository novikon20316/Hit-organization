// components/Prerequisites.ts
//
// Client-side mirror of server/src/services/prerequisites.ts and
// web/lib/prerequisites.ts — mobile's Browseprojects.tsx reads project docs
// straight off a live Firestore listener, not through a server endpoint, so
// there's no backend layer to normalize legacy data on the way out. A
// project created before minGrade shipped still has `prerequisites` as a
// plain string[] in Firestore; normalizePrerequisites accepts both shapes so
// callers never have to branch on which one they got.

export interface PrerequisiteSpec {
  subject: string;
  minGrade?: number;
}

export function normalizePrerequisites(raw: unknown): PrerequisiteSpec[] {
  if (!Array.isArray(raw)) return [];
  const result: PrerequisiteSpec[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const subject = entry.trim();
      if (subject) result.push({ subject });
      continue;
    }
    if (entry && typeof entry === 'object' && typeof (entry as { subject?: unknown }).subject === 'string') {
      const subject = ((entry as { subject: string }).subject).trim();
      if (!subject) continue;
      const rawGrade = (entry as { minGrade?: unknown }).minGrade;
      const minGrade = typeof rawGrade === 'number' && Number.isFinite(rawGrade) && rawGrade >= 0 && rawGrade <= 100
        ? rawGrade
        : undefined;
      result.push(minGrade != null ? { subject, minGrade } : { subject });
    }
  }
  return result;
}

/** Renders one prerequisite for display, e.g. "Computer Science (min grade: 80)". */
export function formatPrerequisite(p: PrerequisiteSpec, lang: 'he' | 'en'): string {
  if (p.minGrade == null) return p.subject;
  return lang === 'he' ? `${p.subject} (ציון מינימלי: ${p.minGrade})` : `${p.subject} (min grade: ${p.minGrade})`;
}

// A student's own self-reported course history — stored as `completedCourses`
// on their users/{uid} doc. Kept alongside prerequisites (rather than in its
// own file) since normalizing it needs the exact same legacy-string-vs-object
// handling: older accounts still have a plain string[] of course names (from
// before grades were tracked), so `grade` is optional here too.
export interface CompletedCourse {
  subject: string;
  grade?: number;
}

export function normalizeCompletedCourses(raw: unknown): CompletedCourse[] {
  if (!Array.isArray(raw)) return [];
  const result: CompletedCourse[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const subject = entry.trim();
      if (subject) result.push({ subject });
      continue;
    }
    if (entry && typeof entry === 'object' && typeof (entry as { subject?: unknown }).subject === 'string') {
      const subject = ((entry as { subject: string }).subject).trim();
      if (!subject) continue;
      const rawGrade = (entry as { grade?: unknown }).grade;
      const grade = typeof rawGrade === 'number' && Number.isFinite(rawGrade) && rawGrade >= 0 && rawGrade <= 100
        ? rawGrade
        : undefined;
      result.push(grade != null ? { subject, grade } : { subject });
    }
  }
  return result;
}

/** A prerequisite is met when the subject was completed and, if the
 *  prerequisite has a minGrade, the recorded grade meets it. A completed
 *  course with no recorded grade (legacy data) can't satisfy a minGrade. */
export function meetsPrerequisite(pr: PrerequisiteSpec, completed: CompletedCourse[]): boolean {
  const done = completed.find((c) => c.subject === pr.subject);
  if (!done) return false;
  if (pr.minGrade == null) return true;
  return done.grade != null && done.grade >= pr.minGrade;
}

/** The note shown to a student whose record is missing some of a project's
 *  prerequisites, or null when none are. A warning, not a block: the record is
 *  often incomplete, and the gradesheet sent with an application is what
 *  proves the courses. `applies` is false where they join with no application. */
export function missingPrerequisitesNote(rawPrerequisites: unknown, completed: CompletedCourse[], lang: 'he' | 'en', applies = true): string | null {
  const missing = normalizePrerequisites(rawPrerequisites).filter((pr) => !meetsPrerequisite(pr, completed));
  if (missing.length === 0) return null;
  const list = missing.map((c) => formatPrerequisite(c, lang)).join(', ');
  if (lang === 'he') {
    return `דרישות קדם שעדיין לא רשומות אצלך במערכת: ${list}.${applies ? ' אפשר להגיש בכל זאת, והדרישות ייבדקו מול גיליון הציונים שתצרף/י.' : ''}`;
  }
  return `Prerequisites not in your record yet: ${list}.${applies ? ' You can still apply; they will be checked against the gradesheet you attach.' : ''}`;
}
