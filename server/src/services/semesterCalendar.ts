// src/services/semesterCalendar.ts
//
// The real semester start/end dates, read once a day from HIT's public
// academic calendar page (see index.ts's refreshSemesterCalendar job), and
// what a milestone due at "end of semester" resolves to
// (WorkflowMilestoneSpec.dateMode === 'semester_end').
//
// Not to be confused with services/academicCalendar.ts, which holds two
// admin-typed month/day start dates used by account deletion, the semester
// report and the roster import.
//
// Stored in config/semesterCalendar, one entry per semester, keyed
// `<year the academic year starts>-<semester>` ('2026-spring' = spring of
// 2026/27). HIT's page shows one academic year at a time, so:
//   - past years stay stored once they leave the page;
//   - a year not published yet is ESTIMATED from the nearest known one, and
//     corrected by the daily job once HIT publishes it.
//
// Every milestone dated this way carries `dueDateSemester` — which semester,
// and the date it was given. When the calendar moves, syncSemesterDueDates
// moves the milestones not submitted yet with it, unless staff changed that
// milestone's date by hand meanwhile.

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { atDueTime } from '../utils/dueTime.js';
import { deadlineReminderResetFields } from './notificationScheduler.js';

export const SEMESTER_CALENDAR_URL = 'https://www.hit.ac.il/students/calender/';

export const SEMESTERS = ['fall', 'spring', 'summer'] as const;
export type Semester = typeof SEMESTERS[number];

/** `semester: 'any'` = whichever semester ends next. `count` = which such
 *  end after the project's start (1 = the first one). */
export interface SemesterEndSpec {
  semester: Semester | 'any';
  count: number;
}
export const MAX_SEMESTER_COUNT = 6;

export interface SemesterDates { start: string; end: string } // YYYY-MM-DD
export type SemesterMap = Record<string, SemesterDates>;

/** Snapshot kept on a milestone doc — see file header. */
export interface SemesterDueRef { key: string; semester: Semester; date: string }

// HIT's published 2026/27 calendar, as read on 2026-12-15 — used only until
// the first successful daily check has stored its own copy.
const SEED: SemesterMap = {
  '2026-fall':   { start: '2026-10-18', end: '2027-01-17' },
  '2026-spring': { start: '2027-02-21', end: '2027-06-04' },
  '2026-summer': { start: '2027-07-11', end: '2027-09-17' },
};

const DOC = () => db.collection('config').doc('semesterCalendar');

// ── In-memory copy ───────────────────────────────────────────────────────────
// Due dates are resolved synchronously, inside transactions and pure planning
// code — so every server instance keeps the doc in memory, live.
let semesters: SemesterMap = { ...SEED };
let lastSuccessAtMs: number | null = null;

export function startSemesterCalendarWatcher(): void {
  DOC().onSnapshot(
    (snap) => {
      const data = snap.data();
      if (!data) return;
      semesters = { ...SEED, ...(data.semesters ?? {}) };
      lastSuccessAtMs = data.lastSuccessAt?.toMillis?.() ?? null;
    },
    (err) => {
      console.error('semesterCalendar watcher failed, restarting:', err);
      setTimeout(startSemesterCalendarWatcher, 30_000);
    },
  );
}

// ── Reading HIT's page ───────────────────────────────────────────────────────

/** "18/10/26" → "2026-10-18"; null when it isn't a real date. */
function isoFromDmy(text: string): string | null {
  const m = /(?<!\d)(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})(?!\d)/.exec(text);
  if (!m) return null;
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const iso = `${year}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** The semesters found in the calendar page's HTML. Reads visible text (a
 *  heading, then a label line followed by its date line), not CSS classes,
 *  so a restyle of the page doesn't break it. A semester that is missing or
 *  makes no sense is named in `problems` instead of being guessed. */
export function parseSemesterCalendar(html: string): { semesters: SemesterMap; problems: string[] } {
  const lines = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&#0?39;|&#8217;|&rsquo;|[׳’‘`]/g, "'")
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

  const headings: Array<{ semester: Semester; test: RegExp }> = [
    { semester: 'fall',   test: /^סמסטר א'?$/ },
    { semester: 'spring', test: /^סמסטר ב'?$/ },
    { semester: 'summer', test: /^סמסטר ה?קיץ$/ },
  ];
  const sectionStart = new Map<Semester, number>();
  lines.forEach((line, i) => {
    const h = headings.find((x) => x.test.test(line));
    if (h && !sectionStart.has(h.semester)) sectionStart.set(h.semester, i);
  });
  const firstSection = Math.min(...sectionStart.values());

  // The year title ("תשפ״ז 2027-2026") — the first one after the page's
  // "לוח שנה" heading; the year picker right below it lists other years too.
  let startYear: number | null = null;
  const intro = lines.slice(0, Number.isFinite(firstSection) ? firstSection : 0);
  for (const line of intro.slice(intro.map((l) => l.startsWith('לוח שנה')).lastIndexOf(true) + 1)) {
    const m = /(20\d{2})\s*[-–/]\s*(20\d{2})/.exec(line);
    if (m && Math.abs(Number(m[1]) - Number(m[2])) === 1) { startYear = Math.min(Number(m[1]), Number(m[2])); break; }
  }

  const found: Partial<Record<Semester, SemesterDates>> = {};
  const problems: string[] = [];
  for (const semester of SEMESTERS) {
    const from = sectionStart.get(semester);
    if (from === undefined) { problems.push(`${semester}: section not found`); continue; }
    const to = Math.min(lines.length, ...[...sectionStart.values()].filter((i) => i > from));
    const section = lines.slice(from + 1, to);
    const dateAfter = (label: RegExp): string | null => {
      const i = section.findIndex((l) => label.test(l));
      if (i === -1) return null;
      for (const l of section.slice(i, i + 4)) { const iso = isoFromDmy(l); if (iso) return iso; }
      return null;
    };
    const start = dateAfter(/^היום הראשון ל/);
    const end = dateAfter(/^היום האחרון לסמסטר/);
    if (!start || !end) { problems.push(`${semester}: ${!start ? 'first' : 'last'} day not found`); continue; }
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    if (days < 28 || days > 200) { problems.push(`${semester}: implausible dates ${start} to ${end}`); continue; }
    found[semester] = { start, end };
  }
  // The page's year title picks the keys — cross-checked against the dates,
  // so a title updated before the list below it can't file one year's dates
  // under another.
  const fallYear = found.fall ? new Date(Date.parse(found.fall.end) - 120 * 86_400_000).getUTCFullYear() : null;
  if (startYear === null) return { semesters: {}, problems: ['academic year title not found', ...problems] };
  if (fallYear !== null && fallYear !== startYear) return { semesters: {}, problems: [`year title says ${startYear} but the fall dates are ${fallYear}`, ...problems] };

  const result: SemesterMap = {};
  let previousEnd = `${startYear}-08-01`;
  for (const semester of SEMESTERS) {
    const s = found[semester];
    if (!s) continue;
    if (s.start <= previousEnd || s.end > `${startYear + 1}-12-31`) { problems.push(`${semester}: out of order (${s.start} to ${s.end})`); continue; }
    previousEnd = s.end;
    result[`${startYear}-${semester}`] = s;
  }
  return { semesters: result, problems };
}

async function fetchCalendarPage(): Promise<string> {
  const res = await fetch(SEMESTER_CALENDAR_URL, {
    headers: { 'User-Agent': 'AcademicCalendarCheck/1.0', Accept: 'text/html' },
    signal: AbortSignal.timeout(30_000),
  });
  const host = new URL(res.url).hostname;
  if (!res.ok || !/(^|\.)hit\.ac\.il$/.test(host)) throw new Error(`HIT calendar page not available (HTTP ${res.status} from ${host})`);
  return res.text();
}

/** Daily (index.ts). Throws when any part of the page couldn't be read, so
 *  System Health shows it — after saving the semesters that could, and with
 *  the last known dates still in use for the rest. */
export async function refreshSemesterCalendar(): Promise<void> {
  let problems: string[];
  try {
    const parsed = parseSemesterCalendar(await fetchCalendarPage());
    problems = parsed.problems;
    if (Object.keys(parsed.semesters).length) {
      await DOC().set({
        semesters: parsed.semesters,
        sourceUrl: SEMESTER_CALENDAR_URL,
        ...(problems.length ? {} : { lastSuccessAt: admin.firestore.FieldValue.serverTimestamp() }),
      }, { merge: true });
    }
  } catch (err) {
    problems = [err instanceof Error ? err.message : String(err)];
  }
  // Even after a failed check: catches milestones dated from an older copy.
  const stored = (await DOC().get()).data()?.semesters as SemesterMap | undefined;
  semesters = { ...SEED, ...(stored ?? {}) };
  await syncSemesterDueDates();
  if (problems.length) throw new Error(`HIT calendar: ${problems.join('; ')}`);
}

// ── Resolving ────────────────────────────────────────────────────────────────

function endOf(startYear: number, semester: Semester, known: SemesterMap): { date: string; estimated: boolean } {
  const exact = known[`${startYear}-${semester}`];
  if (exact) return { date: exact.end, estimated: false };
  const years = Object.keys(known).filter((k) => k.endsWith(`-${semester}`)).map((k) => Number(k.slice(0, 4)));
  const nearest = years.sort((a, b) => Math.abs(a - startYear) - Math.abs(b - startYear) || b - a)[0]!;
  // Whole weeks (52 a year), so the estimate keeps the same weekday.
  const ms = Date.parse(`${known[`${nearest}-${semester}`]!.end}T12:00:00Z`) + (startYear - nearest) * 364 * 86_400_000;
  return { date: new Date(ms).toISOString().slice(0, 10), estimated: true };
}

export interface ResolvedSemesterEnd { due: Date; ref: SemesterDueRef; estimated: boolean }

/** The `count`-th end of the chosen semester after `base`. With `notBefore`,
 *  a result already past it moves to the first such end after it — for a
 *  student brought in part-way, whose project started semesters ago. */
export function resolveSemesterEnd(spec: SemesterEndSpec, base: Date, notBefore?: Date, known: SemesterMap = semesters): ResolvedSemesterEnd {
  const wanted = spec.semester === 'any' ? SEMESTERS : [spec.semester];
  const endsAfter = (after: Date, n: number): ResolvedSemesterEnd => {
    let left = n;
    for (let year = after.getUTCFullYear() - 2; ; year++) {
      for (const semester of wanted) {
        const { date, estimated } = endOf(year, semester, known);
        const due = atDueTime(date);
        if (due.getTime() > after.getTime() && --left === 0) return { due, ref: { key: `${year}-${semester}`, semester, date }, estimated };
      }
    }
  };
  const count = Math.min(MAX_SEMESTER_COUNT, Math.max(1, Math.trunc(Number(spec.count)) || 1));
  const result = endsAfter(isNaN(base.getTime()) ? new Date() : base, count);
  return notBefore && result.due.getTime() <= notBefore.getTime() ? endsAfter(notBefore, 1) : result;
}

/** null when the value isn't a valid semester-end setting. */
export function validateSemesterEnd(input: any): SemesterEndSpec | null {
  if (!input || (input.semester !== 'any' && !SEMESTERS.includes(input.semester))) return null;
  const count = Number(input.count);
  return Number.isInteger(count) && count >= 1 && count <= MAX_SEMESTER_COUNT ? { semester: input.semester, count } : null;
}

/** For the template editors: what each choice means for a project starting
 *  today, so staff see real dates while picking. */
export function semesterEndOptions(now: Date = new Date()) {
  const options = Object.fromEntries((['fall', 'spring', 'summer', 'any'] as const).map((semester) => [
    semester,
    Array.from({ length: MAX_SEMESTER_COUNT }, (_, i) => {
      const r = resolveSemesterEnd({ semester, count: i + 1 }, now);
      return { date: r.ref.date, semester: r.ref.semester, estimated: r.estimated };
    }),
  ]));
  return { options, lastCheckedAt: lastSuccessAtMs ? new Date(lastSuccessAtMs).toISOString() : null, sourceUrl: SEMESTER_CALENDAR_URL };
}

// ── Keeping existing milestones in step ──────────────────────────────────────

const NOT_SUBMITTED = new Set(['pending', 'rejected']);
const displayDate = (iso: string) => iso.split('-').reverse().join('/');

/** Moves every not-yet-submitted milestone whose semester's end date has
 *  changed, and tells its students. Safe to repeat. */
export async function syncSemesterDueDates(): Promise<number> {
  const snap = await db.collection('milestones').where('dueDateSemester.semester', 'in', [...SEMESTERS]).get();
  let moved = 0;
  for (const doc of snap.docs) {
    try {
      const change = await db.runTransaction(async (tx) => {
        const data = (await tx.get(doc.ref)).data();
        const ref = data?.dueDateSemester as SemesterDueRef | undefined;
        if (!data || !ref || !NOT_SUBMITTED.has(data.status)) return null;
        const { date } = endOf(Number(ref.key.slice(0, 4)), ref.semester, semesters);
        if (date === ref.date) return null;
        // Staff gave this milestone another date — theirs stands.
        if (data.dueDate?.toMillis?.() !== atDueTime(ref.date).getTime()) return null;
        tx.update(doc.ref, {
          dueDate: admin.firestore.Timestamp.fromDate(atDueTime(date)),
          'dueDateSemester.date': date,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          ...deadlineReminderResetFields(),
        });
        return { data, date };
      });
      if (!change) continue;
      moved++;
      const { data, date } = change;
      await Promise.all(((data.studentIds ?? []) as string[]).map((studentId) =>
        db.collection('notifications').add({
          recipientId: studentId,
          type: 'milestone_date_adjusted',
          titleHe: 'תאריך יעד עודכן 📅',
          titleEn: 'Milestone Due Date Updated 📅',
          bodyHe: `לוח השנה האקדמי התעדכן — תאריך היעד עבור "${data.nameHe ?? data.type}" (סוף הסמסטר) הוא עכשיו ${displayDate(date)}.`,
          bodyEn: `The academic calendar changed — the due date for "${data.nameEn ?? data.type}" (end of semester) is now ${displayDate(date)}.`,
          isRead: false,
          relatedProjectId: data.projectId ?? null,
          relatedMilestoneId: doc.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        })));
    } catch (err) {
      console.error(`syncSemesterDueDates: milestone ${doc.id} failed:`, err);
    }
  }
  if (moved) console.log(`syncSemesterDueDates: moved ${moved} milestone(s) to the updated semester dates`);
  return moved;
}
