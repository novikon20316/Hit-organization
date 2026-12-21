// Shared text for project cards: the semester shown next to the academic
// year, and the supervisors' names (main first, then secondary). The server
// sends `semester` and `supervisorNames` (server/src/services/projectCardInfo.ts).

export type ProjectSemester = 'fall' | 'spring' | 'summer';

const SEMESTER_LABEL: Record<ProjectSemester, { he: string; en: string }> = {
  fall: { he: 'סתיו', en: 'Fall' },
  spring: { he: 'אביב', en: 'Spring' },
  summer: { he: 'קיץ', en: 'Summer' },
};

/** "סמסטר: סתיו", or "סמסטר: —" while it isn't set yet. */
export function semesterText(semester: string | null | undefined, lang: 'he' | 'en'): string {
  const label = semester && semester in SEMESTER_LABEL ? SEMESTER_LABEL[semester as ProjectSemester][lang] : '—';
  return `${lang === 'he' ? 'סמסטר:' : 'Semester:'} ${label}`;
}

/** "📅 2025-2026 · סמסטר: —" — the year (or "—") with the semester beside it. */
export function yearSemesterText(academicYear: string | null | undefined, semester: string | null | undefined, lang: 'he' | 'en'): string {
  return `📅 ${lang === 'he' ? 'שנה"ל:' : 'Year:'} ${academicYear || '—'} · ${semesterText(semester, lang)}`;
}

/** "מנחה: A" / "מנחים: A (ראשי), B (משני)". Falls back to a single name. */
export function supervisorsText(names: string[] | null | undefined, fallbackName: string | null | undefined, lang: 'he' | 'en'): string {
  const list = names && names.length > 0 ? names : fallbackName ? [fallbackName] : [];
  if (list.length === 0) return `👨‍🏫 ${lang === 'he' ? 'מנחה: לא צוין' : 'Supervisor: not specified'}`;
  if (list.length === 1) return `👨‍🏫 ${lang === 'he' ? 'מנחה:' : 'Supervisor:'} ${list[0]}`;
  const [main, ...rest] = list;
  return `👨‍🏫 ${lang === 'he' ? 'מנחים:' : 'Supervisors:'} ${main} (${lang === 'he' ? 'ראשי' : 'main'}), ${rest.map((n) => `${n} (${lang === 'he' ? 'משני' : 'secondary'})`).join(', ')}`;
}
