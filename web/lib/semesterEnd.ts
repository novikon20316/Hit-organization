// lib/semesterEnd.ts — labels for the "end of semester" due date option.
// Mirrors server/src/services/semesterCalendar.ts; keep in sync with
// mobile/constants/semesterEnd.ts.

export type SemesterChoice = 'fall' | 'spring' | 'summer' | 'any';
/** `count` = which such semester end after the project starts (1 = first). */
export interface SemesterEndSpec { semester: SemesterChoice; count: number }

export interface SemesterEndOptions {
  /** Per semester: the 1st, 2nd, … end for a project starting today. */
  options: Record<SemesterChoice, Array<{ date: string; semester: 'fall' | 'spring' | 'summer'; estimated: boolean }>>;
  lastCheckedAt: string | null;
  sourceUrl: string;
}

export const DEFAULT_SEMESTER_END: SemesterEndSpec = { semester: 'fall', count: 1 };

export const SEMESTER_CHOICES: Array<{ key: SemesterChoice; he: string; en: string }> = [
  { key: 'fall', he: "סמסטר א'", en: 'Fall' },
  { key: 'spring', he: "סמסטר ב'", en: 'Spring' },
  { key: 'summer', he: 'סמסטר קיץ', en: 'Summer' },
  { key: 'any', he: 'כל סמסטר', en: 'Any semester' },
];

export const SEMESTER_COUNTS: Array<{ he: string; en: string }> = [
  { he: 'הראשון', en: '1st' }, { he: 'השני', en: '2nd' }, { he: 'השלישי', en: '3rd' },
  { he: 'הרביעי', en: '4th' }, { he: 'החמישי', en: '5th' }, { he: 'השישי', en: '6th' },
];

export function semesterChoiceLabel(key: SemesterChoice, lang: 'he' | 'en'): string {
  return SEMESTER_CHOICES.find((c) => c.key === key)?.[lang] ?? key;
}

/** "סוף סמסטר א' הראשון" / "End of 1st fall semester". */
export function semesterEndLabel(spec: SemesterEndSpec | undefined, lang: 'he' | 'en'): string {
  if (!spec) return lang === 'he' ? 'סוף סמסטר' : 'End of semester';
  const nth = SEMESTER_COUNTS[spec.count - 1]?.[lang] ?? `${spec.count}`;
  if (lang === 'he') return spec.semester === 'any' ? `סוף הסמסטר ${nth}` : `סוף ${semesterChoiceLabel(spec.semester, 'he')} ${nth}`;
  return spec.semester === 'any' ? `End of ${nth} semester` : `End of ${nth} ${semesterChoiceLabel(spec.semester, 'en').toLowerCase()} semester`;
}

/** What the current choice means, in a sentence with a real date. */
export function semesterEndExample(spec: SemesterEndSpec, data: SemesterEndOptions, lang: 'he' | 'en'): string {
  const hit = data.options[spec.semester]?.[spec.count - 1];
  if (!hit) return '';
  const date = hit.date.split('-').reverse().join('/');
  const which = spec.semester === 'any' ? ` (${semesterChoiceLabel(hit.semester, lang)})` : '';
  if (lang === 'he') return `לפרויקט שמתחיל היום: ${date}${which}${hit.estimated ? ' — תאריך משוער, יתעדכן כש-HIT תפרסם את לוח השנה' : ''}`;
  return `For a project starting today: ${date}${which}${hit.estimated ? ' — estimated, updates once HIT publishes that calendar' : ''}`;
}

export function semesterEndHelp(lang: 'he' | 'en'): string {
  return lang === 'he'
    ? 'היום האחרון של הסמסטר לפי לוח השנה של HIT, שנבדק מדי יום. אם התאריך משתנה, אבני דרך שעוד לא הוגשו מתעדכנות לבד. הספירה מתחילה מתחילת הפרויקט.'
    : "The last day of the semester in HIT's calendar, which is checked daily. If the date changes, milestones not submitted yet move with it. Counted from the start of the project.";
}
