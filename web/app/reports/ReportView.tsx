'use client';

// app/reports/ReportView.tsx
// An open report: every project/thesis the role may see, under the chosen
// columns, with search, a filter on every column, sorting, adding/removing
// columns, and taking rows (a whole project/thesis at a time) out of the
// report. A student's name opens their personal page. "Export to Excel" here
// downloads exactly what's on screen.

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ColumnFilterDialog } from './ColumnFilterDialog';
import { downloadReportView } from './downloadExport';
import { ReportColumnPicker } from './ReportColumnPicker';
import {
  cellText, chosenColumns, isCustomKey, visibleRows,
  type ColumnFilters, type ReportColumn, type ReportLang, type ReportRow, type ReportSort,
} from './reportTable';
import type { ReportDef } from './types';

export interface OpenReport {
  def: ReportDef;
  rows: ReportRow[];
  /** Stuck-students only: the day count that makes a student "stuck". */
  threshold?: number;
}

interface ReportViewProps {
  lang: ReportLang;
  report: OpenReport;
  /** Every column this report type has, and the ones on screen now. */
  allColumns: ReportColumn[];
  columnKeys: string[];
  defaultColumnKeys: string[];
  onColumnsChange: (keys: string[]) => void;
  onBack: () => void;
}

/** The project/thesis a row belongs to; '' when it has none (e.g. a
 *  student without a project yet, or a per-advisor row). */
function rowProjectId(row: ReportRow): string {
  return typeof row.projectId === 'string' ? row.projectId : '';
}

export function ReportView({ lang, report, allColumns, columnKeys, defaultColumnKeys, onColumnsChange, onBack }: ReportViewProps) {
  const { def, rows: allRows, threshold } = report;
  const columns = useMemo(() => chosenColumns(allColumns, columnKeys), [allColumns, columnKeys]);
  // Rows taken out of the report (by identity), and rows checked for removal.
  const [removed, setRemoved] = useState<Set<ReportRow>>(new Set());
  const [checked, setChecked] = useState<Set<ReportRow>>(new Set());
  const [showColumns, setShowColumns] = useState(false);
  const rows = useMemo(() => allRows.filter((r) => !removed.has(r)), [allRows, removed]);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [sort, setSort] = useState<ReportSort | null>(null);
  const [filtering, setFiltering] = useState<ReportColumn | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const shown = useMemo(
    () => visibleRows(rows, columns, { search, filters, sort }, lang),
    [rows, columns, search, filters, sort, lang]
  );
  const filteredColumns = columns.filter((c) => filters[c.key]);

  const setFilter = (key: string, filter: ColumnFilters[string] | undefined) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (filter) next[key] = filter; else delete next[key];
      return next;
    });
  };

  // Ascending → descending → the report's own order.
  const cycleSort = (key: string) => {
    setSort((prev) => (prev?.key !== key ? { key, dir: 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : null));
  };

  const toggleChecked = (row: ReportRow) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(row)) next.delete(row); else next.add(row);
      return next;
    });
  };
  const allShownChecked = shown.length > 0 && shown.every((r) => checked.has(r));
  const toggleCheckAllShown = () => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (allShownChecked) shown.forEach((r) => next.delete(r));
      else shown.forEach((r) => next.add(r));
      return next;
    });
  };

  // Removing a row removes its whole project/thesis — every student row of it.
  const removeChecked = () => {
    const pids = new Set([...checked].map(rowProjectId).filter(Boolean));
    setRemoved((prev) => {
      const next = new Set(prev);
      for (const r of allRows) {
        if (checked.has(r) || (pids.size > 0 && pids.has(rowProjectId(r)))) next.add(r);
      }
      return next;
    });
    setChecked(new Set());
  };

  const handleExport = async () => {
    setExporting(true);
    setError('');
    try {
      await downloadReportView(def.key, columns, shown, lang);
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'הייצוא נכשל' : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg border border-line bg-surface px-3.5 py-2 text-sm font-medium text-ink hover:border-primary hover:text-primary"
        >
          {lang === 'he' ? '→ חזרה לסוגי הדוחות' : '← Back to report types'}
        </button>
        <h2 className="text-base font-semibold text-ink">{def[lang]}</h2>
        <button
          type="button"
          onClick={() => setShowColumns((v) => !v)}
          aria-expanded={showColumns}
          className={`ms-auto rounded-lg border px-3.5 py-2 text-sm font-medium ${
            showColumns ? 'border-primary bg-primary/5 text-primary' : 'border-line bg-surface text-ink hover:border-primary hover:text-primary'
          }`}
        >
          {lang === 'he' ? `🧩 עמודות (${columnKeys.length})` : `🧩 Columns (${columnKeys.length})`}
        </button>
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting || shown.length === 0}
          className="rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {exporting ? '…' : `📤 ${lang === 'he' ? 'ייצוא לאקסל' : 'Export to Excel'}`}
        </button>
      </div>

      {showColumns && (
        <ReportColumnPicker
          key={def.key}
          lang={lang}
          columns={allColumns}
          selected={columnKeys}
          defaults={defaultColumnKeys}
          onChange={onColumnsChange}
        />
      )}

      {threshold != null && (
        <p className="mb-3 text-xs text-muted">{lang === 'he' ? `סף "תקוע": ${threshold} ימים` : `"Stuck" threshold: ${threshold} days`}</p>
      )}
      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      {removed.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-muted">
          {lang === 'he' ? `${removed.size} שורות הוסרו מהדוח` : `${removed.size} row(s) removed from the report`}
          <button type="button" onClick={() => setRemoved(new Set())} className="text-xs font-semibold text-primary hover:underline">
            {lang === 'he' ? 'החזר/י את כולן' : 'Restore all'}
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted">📭 {lang === 'he' ? 'אין נתונים' : 'No data'}</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === 'he' ? 'חיפוש בדוח...' : 'Search in the report...'}
              aria-label={lang === 'he' ? 'חיפוש בדוח' : 'Search in the report'}
              className="w-full max-w-xs rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
            />
            <p className="text-sm text-muted" aria-live="polite">
              {lang === 'he' ? `${shown.length} מתוך ${rows.length} שורות` : `${shown.length} of ${rows.length} rows`}
            </p>
            {checked.size > 0 && (
              <button
                type="button"
                onClick={removeChecked}
                title={lang === 'he' ? 'כל השורות של הפרויקט/התזה יוסרו' : 'All rows of the project/thesis are removed'}
                className="rounded-lg border border-danger px-3.5 py-2 text-sm font-semibold text-danger hover:bg-danger-bg"
              >
                {lang === 'he' ? `🗑 הסר/י מהדוח (${checked.size})` : `🗑 Remove from report (${checked.size})`}
              </button>
            )}
          </div>

          {/* Every filter lives here, inside the report: one per column
              (the same dialog as the funnel in each column's header). */}
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-ink">{lang === 'he' ? 'סינון לפי:' : 'Filter by:'}</span>
            {columns.filter((c) => !isCustomKey(c.key)).map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setFiltering(c)}
                className={`rounded-full border px-2.5 py-1 text-xs ${
                  filters[c.key] ? 'border-primary bg-primary text-white' : 'border-line bg-surface text-muted hover:border-primary hover:text-primary'
                }`}
              >
                {c[lang]}
              </button>
            ))}
          </div>

          {filteredColumns.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {filteredColumns.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setFilter(c.key, undefined)}
                  aria-label={lang === 'he' ? `הסר סינון: ${c.he}` : `Remove filter: ${c.en}`}
                  className="rounded-full border border-line bg-paper px-2.5 py-1 text-xs text-muted hover:border-danger hover:text-danger"
                >
                  {c[lang]} ✕
                </button>
              ))}
              <button type="button" onClick={() => setFilters({})} className="text-xs font-semibold text-primary hover:underline">
                {lang === 'he' ? 'נקה סינון' : 'Clear filters'}
              </button>
            </div>
          )}

          {/* The header row stays even when no row is left, so the filter
              that hid them can be changed from its own column. */}
          <div className="max-h-[75vh] overflow-auto rounded-[var(--radius)] border border-line">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 z-10">
                <tr className="bg-paper">
                  <th scope="col" className="w-10 border-b border-line px-3 py-2">
                    <input
                      type="checkbox"
                      checked={allShownChecked}
                      onChange={toggleCheckAllShown}
                      aria-label={lang === 'he' ? 'סמן/י הכל' : 'Check all'}
                      className="h-4 w-4 accent-[var(--primary)]"
                    />
                  </th>
                  {columns.map((c) => {
                    // Its cells are all empty, so there's nothing to sort or filter.
                    if (isCustomKey(c.key)) {
                      return (
                        <th key={c.key} scope="col" className="border-b border-line px-3 py-2 text-start font-semibold text-ink">
                          {c[lang]}
                        </th>
                      );
                    }
                    const dir = sort?.key === c.key ? sort.dir : null;
                    const filtered = !!filters[c.key];
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}
                        className="border-b border-line px-3 py-2 text-start font-semibold text-ink"
                      >
                        <span className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => cycleSort(c.key)}
                            title={lang === 'he' ? 'מיון' : 'Sort'}
                            className="whitespace-nowrap font-semibold hover:text-primary"
                          >
                            {c[lang]}{dir && <span aria-hidden="true"> {dir === 'asc' ? '▲' : '▼'}</span>}
                          </button>
                          <button
                            type="button"
                            onClick={() => setFiltering(c)}
                            title={lang === 'he' ? 'סינון' : 'Filter'}
                            aria-label={lang === 'he' ? `סינון: ${c.he}${filtered ? ' (פעיל)' : ''}` : `Filter: ${c.en}${filtered ? ' (on)' : ''}`}
                            className={`rounded-md border p-1 ${
                              filtered ? 'border-primary bg-primary text-white' : 'border-line text-muted hover:border-primary hover:text-primary'
                            }`}
                          >
                            <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3" fill="currentColor">
                              <path d="M1 2h14l-5.5 6.5V14l-3-1.5v-4z" />
                            </svg>
                          </button>
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr className="bg-surface">
                    <td colSpan={columns.length + 1} className="px-3 py-6 text-center text-muted">
                      {lang === 'he' ? 'אין שורות שמתאימות לסינון' : 'No rows match the filters'}
                    </td>
                  </tr>
                ) : (
                  shown.map((row, idx) => (
                    <tr key={idx} className={checked.has(row) ? 'bg-danger-bg/40' : 'bg-surface even:bg-paper/40'}>
                      <td className="border-b border-line px-3 py-2">
                        <input
                          type="checkbox"
                          checked={checked.has(row)}
                          onChange={() => toggleChecked(row)}
                          aria-label={lang === 'he' ? 'סמן/י להסרה' : 'Check to remove'}
                          className="h-4 w-4 accent-[var(--primary)]"
                        />
                      </td>
                      {columns.map((c) => (
                        <td key={c.key} className="border-b border-line px-3 py-2 text-ink">
                          {c.key === 'studentName' && typeof row.studentId === 'string' && row.studentId ? (
                            // Same page, so the report stays as it is behind it.
                            <Link href={`/reports?student=${encodeURIComponent(row.studentId)}`} className="font-semibold text-primary hover:underline">
                              {cellText(c, row, lang)}
                            </Link>
                          ) : cellText(c, row, lang)}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {filtering && (
        <ColumnFilterDialog
          lang={lang}
          column={filtering}
          rows={rows}
          current={filters[filtering.key]}
          onApply={(filter) => {
            setFilter(filtering.key, filter);
            setFiltering(null);
          }}
          onClose={() => setFiltering(null)}
        />
      )}
    </>
  );
}
