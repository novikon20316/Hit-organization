// utils/personName.ts (same as web/lib/personName.ts)
// Names are stored whole ("first last" — no separate last-name field), so a
// list sorted "by name" sorted by first name. lastNameSortKey puts the last
// word first, so lists sort by last name. A two-word last name (e.g.
// "בן דוד") sorts by its last word only.

export function lastNameSortKey(fullName: string | null | undefined): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  const last = parts[parts.length - 1];
  return `${last} ${parts.slice(0, -1).join(' ')}`;
}

/** Compare two names by last name, then first name (Hebrew-aware). */
export function compareByLastName(a: string | null | undefined, b: string | null | undefined): number {
  return lastNameSortKey(a).localeCompare(lastNameSortKey(b), 'he', { sensitivity: 'base', numeric: true });
}
// ── Search by the start of a name ───────────────────────────────────────────
// Staff search people by how a first or last name begins: "ש" finds
// "שלי לויאן" and "ספיר שנהב", not "אחמד מלשוט". Every typed word must start
// one of the name's words ("שלי ל" still finds "שלי לויאן").

const WORD_SPLIT = /[\s\-־'"׳״().,]+/;

/** Whether `name` matches the search by the start of its words. */
export function nameMatches(name: string | null | undefined, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  const words = (name ?? '').toLowerCase().split(WORD_SPLIT).filter(Boolean);
  return q.split(WORD_SPLIT).filter(Boolean).every((part) => words.some((w) => w.startsWith(part)));
}

/** Email searched from its beginning; ID and phone numbers anywhere in them. */
export function contactMatches(search: string, email?: string | null, ...numbers: (string | null | undefined)[]): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  if (email && email.toLowerCase().startsWith(q)) return true;
  const digits = q.replace(/\D/g, '');
  return digits.length > 0 && digits.length === q.replace(/[\s-]/g, '').length
    && numbers.some((n) => (n ?? '').replace(/\D/g, '').includes(digits));
}
