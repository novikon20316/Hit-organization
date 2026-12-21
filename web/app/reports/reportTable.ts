// app/reports/reportTable.ts
// How an open report's cells are shown, filtered and sorted. Pure functions,
// no React. mobile/components/reports/reportTable.ts is the same file — keep the
// two in sync. The Excel file formats the same values server-side
// (server/src/services/reportColumns.ts, which also owns the column list).

export type ReportLang = 'he' | 'en';

export interface ReportColumn {
  key: string;
  he: string;
  en: string;
  type: 'text' | 'number' | 'date' | 'boolean' | 'list';
  /** Heading it's listed under in the column picker. */
  group: { he: string; en: string };
  /** Row fields holding this column's value, first non-empty one wins. */
  sources?: { he: string[]; en: string[] };
  /** Display names for coded values. */
  labels?: Record<string, { he: string; en: string }>;
  /** A numeric row field to sort by instead of the shown text (the current
   *  milestone sorts by the step the student is on, not A–Z). */
  sortBy?: string;
}

/** The column's sort number for a row, when it sorts by one (see sortBy). */
function sortNumber(col: ReportColumn, row: ReportRow): number | null {
  const v = col.sortBy ? row[col.sortBy] : null;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export type ReportRow = Record<string, unknown>;

// A column the user wrote: a header over empty cells, to fill in once the
// report is in Excel. Its key is "custom:<header>", kept among the chosen
// built-in keys. The limits match reportColumns.ts's pickColumns.
const CUSTOM_PREFIX = 'custom:';
export const MAX_CUSTOM_COLUMNS = 20;
export const MAX_CUSTOM_HEADER = 60;

export function isCustomKey(key: string): boolean {
  return key.startsWith(CUSTOM_PREFIX);
}

export function customHeader(key: string): string {
  return key.slice(CUSTOM_PREFIX.length);
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What writing `text` as a column gives: the system's own column if it has
 *  one by that name in either language, otherwise a new custom one. */
export function columnKeyFor(text: string, columns: ReportColumn[], selected: string[]): string {
  const header = text.replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM_HEADER);
  const known = columns.find((c) => sameText(c.he, header) || sameText(c.en, header));
  if (known) return known.key;
  return selected.find((k) => isCustomKey(k) && sameText(customHeader(k), header)) ?? CUSTOM_PREFIX + header;
}

/** The columns a report opens with: the chosen built-in ones in the report's
 *  order, then the custom ones in the order they were added. */
export function chosenColumns(columns: ReportColumn[], keys: string[]): ReportColumn[] {
  return [
    ...columns.filter((c) => keys.includes(c.key)),
    ...keys.filter(isCustomKey).map((key): ReportColumn => {
      const header = customHeader(key);
      return { key, he: header, en: header, type: 'text', group: { he: '', en: '' } };
    }),
  ];
}

/** The columns whose name contains `search`, under their picker headings. */
export function groupColumns(columns: ReportColumn[], search: string, lang: ReportLang): { title: string; columns: ReportColumn[] }[] {
  const q = search.trim().toLowerCase();
  const groups = new Map<string, ReportColumn[]>();
  for (const c of columns) {
    if (q && !c.he.toLowerCase().includes(q) && !c.en.toLowerCase().includes(q)) continue;
    const title = c.group[lang];
    groups.set(title, [...(groups.get(title) ?? []), c]);
  }
  return [...groups].map(([title, cols]) => ({ title, columns: cols }));
}

/** `?columns=` for the Excel download. A custom header can contain a comma,
 *  so commas and percent signs are escaped within each key. Only those: the
 *  URL encodes everything again, and Hebrew headers would get very long. */
export function columnsParam(keys: string[]): string {
  return keys.map((key) => key.replace(/[%,]/g, (ch) => encodeURIComponent(ch))).join(',');
}

/** 'values': keep rows whose value is one of these (see valueKeys).
 *  'range': number/date columns; either end may be '' (open). Dates are
 *  YYYY-MM-DD. */
export type ColumnFilter =
  | { kind: 'values'; values: string[] }
  | { kind: 'range'; from: string; to: string };

export type ColumnFilters = Record<string, ColumnFilter>;

export interface ReportSort {
  key: string;
  dir: 'asc' | 'desc';
}

/** Stands for an empty cell in a 'values' filter. */
export const EMPTY_KEY = '';

function rawValue(col: ReportColumn, row: ReportRow, lang: ReportLang): unknown {
  for (const field of col.sources?.[lang] ?? [col.key]) {
    const v = row[field];
    if (v != null && v !== '') return v;
  }
  return null;
}

/** The Israel calendar day of a timestamp, as YYYY-MM-DD ('' if not a date). */
function dayOf(v: unknown): string {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return '';
  // en-GB with explicit parts is dd/mm/yyyy on every engine (mobile's too).
  return d.toLocaleDateString('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' })
    .split('/').reverse().join('-');
}

function labelOf(col: ReportColumn, value: unknown, lang: ReportLang): string {
  if (col.type === 'boolean') return value === true ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No');
  if (col.type === 'date') {
    const day = dayOf(value);
    return day ? day.split('-').reverse().join('/') : String(value);
  }
  return col.labels?.[String(value)]?.[lang] ?? String(value);
}

/** The text shown in a cell. */
export function cellText(col: ReportColumn, row: ReportRow, lang: ReportLang): string {
  if (isCustomKey(col.key)) return '';
  const v = rawValue(col, row, lang);
  if (v == null) return '—';
  if (Array.isArray(v)) return v.length > 0 ? v.map((x) => labelOf(col, x, lang)).join(', ') : '—';
  return labelOf(col, v, lang);
}

/** A cell's value(s) for a 'values' filter — several for a list column.
 *  Read from the Hebrew source so a filter survives a language switch. */
function valueKeys(col: ReportColumn, row: ReportRow): string[] {
  const v = rawValue(col, row, 'he');
  if (v == null) return [EMPTY_KEY];
  if (Array.isArray(v)) return v.length > 0 ? v.map(String) : [EMPTY_KEY];
  return [String(v)];
}

export function usesRange(col: ReportColumn): boolean {
  return col.type === 'number' || col.type === 'date';
}

/** Every distinct value in a column, for its filter's checklist. */
export function columnOptions(col: ReportColumn, rows: ReportRow[], lang: ReportLang): { key: string; label: string; count: number }[] {
  const byKey = new Map<string, { key: string; label: string; count: number }>();
  // Sort-by-number columns (sortBy) list their values in that order.
  const orderOf = new Map<string, number>();
  for (const row of rows) {
    for (const key of valueKeys(col, row)) {
      const known = byKey.get(key);
      if (known) {
        known.count++;
        continue;
      }
      const label = key === EMPTY_KEY
        ? (lang === 'he' ? '(ריק)' : '(Empty)')
        : col.type === 'list' ? labelOf(col, key, lang) : cellText(col, row, lang);
      byKey.set(key, { key, label, count: 1 });
      const n = sortNumber(col, row);
      if (n != null) orderOf.set(key, n);
    }
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.key === EMPTY_KEY) return 1;
    if (b.key === EMPTY_KEY) return -1;
    const oa = orderOf.get(a.key);
    const ob = orderOf.get(b.key);
    if (oa != null && ob != null && oa !== ob) return oa - ob;
    return a.label.localeCompare(b.label, lang, { numeric: true });
  });
}

/** False for a filter that can't hide anything (e.g. a range with both ends open). */
export function isActiveFilter(filter: ColumnFilter | undefined): filter is ColumnFilter {
  return !!filter && (filter.kind === 'values' || filter.from !== '' || filter.to !== '');
}

function matches(col: ReportColumn, row: ReportRow, filter: ColumnFilter): boolean {
  if (filter.kind === 'values') return valueKeys(col, row).some((k) => filter.values.includes(k));
  const v = rawValue(col, row, 'he');
  if (col.type === 'date') {
    const day = v == null ? '' : dayOf(v);
    return day !== '' && (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to);
  }
  return typeof v === 'number' && (!filter.from || v >= Number(filter.from)) && (!filter.to || v <= Number(filter.to));
}

function compare(col: ReportColumn, a: ReportRow, b: ReportRow, sort: ReportSort, lang: ReportLang): number {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const va = rawValue(col, a, lang);
  const vb = rawValue(col, b, lang);
  // Empty cells stay last in both directions.
  if (va == null || vb == null) return Number(va == null) - Number(vb == null);
  if (col.sortBy) {
    const na = sortNumber(col, a);
    const nb = sortNumber(col, b);
    if (na != null && nb != null && na !== nb) return sign * (na - nb);
    if ((na == null) !== (nb == null)) return Number(na == null) - Number(nb == null);
  }
  if (col.type === 'boolean') return sign * (Number(va) - Number(vb));
  if (col.type === 'number') {
    // A number column can hold a labelled word (a milestone approved without a
    // grade): numbers first, the words after them.
    const na = typeof va === 'number';
    const nb = typeof vb === 'number';
    if (na && nb) return sign * ((va as number) - (vb as number));
    if (na !== nb) return Number(nb) - Number(na);
  }
  if (col.type === 'date') return sign * dayOf(va).localeCompare(dayOf(vb));
  return sign * cellText(col, a, lang).localeCompare(cellText(col, b, lang), lang, { numeric: true });
}

// The report search matches the start of a word, so "ש" finds "שלי לויאן"
// and "ספיר שנהב" but not "אחמד מלשוט". Every typed word must start a word
// of the cell. Same rule as nameMatches in lib/personName.ts (web) /
// utils/personName.ts (mobile) — this file stays import-free.
const SEARCH_WORD_SPLIT = /[\s\-־'"׳״().,]+/;
function startsAWord(text: string, q: string): boolean {
  const words = text.toLowerCase().split(SEARCH_WORD_SPLIT).filter(Boolean);
  return q.split(SEARCH_WORD_SPLIT).filter(Boolean).every((part) => words.some((w) => w.startsWith(part)));
}

/** The rows left on screen after the search, every column's filter, and the
 *  sort — also exactly what gets exported. */
export function visibleRows(
  rows: ReportRow[], columns: ReportColumn[],
  view: { search: string; filters: ColumnFilters; sort: ReportSort | null },
  lang: ReportLang,
): ReportRow[] {
  const q = view.search.trim().toLowerCase();
  const filtered = rows.filter((row) =>
    columns.every((col) => {
      const filter = view.filters[col.key];
      return !isActiveFilter(filter) || matches(col, row, filter);
    })
    && (!q || columns.some((col) => startsAWord(cellText(col, row, lang), q)))
  );
  const { sort } = view;
  const sortColumn = sort && columns.find((c) => c.key === sort.key);
  return sort && sortColumn ? filtered.sort((a, b) => compare(sortColumn, a, b, sort, lang)) : filtered;
}

/** Only the fields the given columns read — all an export needs to send. */
export function exportRow(row: ReportRow, columns: ReportColumn[]): ReportRow {
  const fields = columns.filter((c) => !isCustomKey(c.key)).flatMap((c) => (c.sources ? [...c.sources.he, ...c.sources.en] : [c.key]));
  return Object.fromEntries(fields.map((f) => [f, row[f] ?? null]));
}
