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
  /** Row fields holding this column's value, first non-empty one wins. */
  sources?: { he: string[]; en: string[] };
  /** Display names for coded values. */
  labels?: Record<string, { he: string; en: string }>;
}

export type ReportRow = Record<string, unknown>;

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
  const v = rawValue(col, row, lang);
  if (col.type === 'boolean') return labelOf(col, v, lang);
  if (v == null) return '—';
  if (Array.isArray(v)) return v.length > 0 ? v.map((x) => labelOf(col, x, lang)).join(', ') : '—';
  return labelOf(col, v, lang);
}

/** A cell's value(s) for a 'values' filter — several for a list column.
 *  Read from the Hebrew source so a filter survives a language switch. */
function valueKeys(col: ReportColumn, row: ReportRow): string[] {
  const v = rawValue(col, row, 'he');
  if (col.type === 'boolean') return [String(v === true)];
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
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.key === EMPTY_KEY ? 1 : b.key === EMPTY_KEY ? -1 : a.label.localeCompare(b.label, lang, { numeric: true }));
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
  if (col.type === 'boolean') {
    return sign * (Number(rawValue(col, a, lang) === true) - Number(rawValue(col, b, lang) === true));
  }
  const va = rawValue(col, a, lang);
  const vb = rawValue(col, b, lang);
  // Empty cells stay last in both directions.
  if (va == null || vb == null) return Number(va == null) - Number(vb == null);
  if (col.type === 'number') return sign * (Number(va) - Number(vb));
  if (col.type === 'date') return sign * dayOf(va).localeCompare(dayOf(vb));
  return sign * cellText(col, a, lang).localeCompare(cellText(col, b, lang), lang, { numeric: true });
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
    && (!q || columns.some((col) => cellText(col, row, lang).toLowerCase().includes(q)))
  );
  const { sort } = view;
  const sortColumn = sort && columns.find((c) => c.key === sort.key);
  return sort && sortColumn ? filtered.sort((a, b) => compare(sortColumn, a, b, sort, lang)) : filtered;
}

/** Only the fields the given columns read — all an export needs to send. */
export function exportRow(row: ReportRow, columns: ReportColumn[]): ReportRow {
  const fields = columns.flatMap((c) => (c.sources ? [...c.sources.he, ...c.sources.en] : [c.key]));
  return Object.fromEntries(fields.map((f) => [f, row[f] ?? null]));
}
