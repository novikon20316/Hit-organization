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
