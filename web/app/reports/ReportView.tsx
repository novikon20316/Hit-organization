'use client';

// app/reports/ReportView.tsx
// An open report: the rows for the chosen projects under the chosen columns,
// with search, a filter on every column and sorting. "Export to Excel" here
// downloads exactly what's on screen.

import { useMemo, useState } from 'react';
import { ColumnFilterDialog } from './ColumnFilterDialog';
import { downloadReportView } from './downloadExport';
import {
  cellText, isCustomKey, visibleRows,
  type ColumnFilters, type ReportColumn, type ReportLang, type ReportRow, type ReportSort,
} from './reportTable';
import type { ReportDef } from './types';

export interface OpenReport {
  def: ReportDef;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Stuck-students only: the day count that makes a student "stuck". */
  threshold?: number;
}

interface ReportViewProps {
  lang: ReportLang;
  report: OpenReport;
  onBack: () => void;
}

export function ReportView({ lang, report, onBack }: ReportViewProps) {
  const { def, columns, rows, threshold } = report;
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
          {lang === 'he' ? '→ חזרה לבחירה' : '← Back to selection'}
        </button>
        <h2 className="text-base font-semibold text-ink">{def[lang]}</h2>
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting || shown.length === 0}
          className="ms-auto rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {exporting ? '…' : `📤 ${lang === 'he' ? 'ייצוא לאקסל' : 'Export to Excel'}`}
        </button>
      </div>

      {threshold != null && (
        <p className="mb-3 text-xs text-muted">{lang === 'he' ? `סף "תקוע": ${threshold} ימים` : `"Stuck" threshold: ${threshold} days`}</p>
      )}
      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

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
                    <td colSpan={columns.length} className="px-3 py-6 text-center text-muted">
                      {lang === 'he' ? 'אין שורות שמתאימות לסינון' : 'No rows match the filters'}
                    </td>
                  </tr>
                ) : (
                  shown.map((row, idx) => (
                    <tr key={idx} className="bg-surface even:bg-paper/40">
                      {columns.map((c) => (
                        <td key={c.key} className="border-b border-line px-3 py-2 text-ink">{cellText(c, row, lang)}</td>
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
