'use client';

// app/reports/ColumnFilterDialog.tsx
// One column's filter inside an open report: a from/to range for numbers and
// dates, otherwise a searchable checklist of the column's values (as in
// Excel). Nothing changes in the report until "Apply".

import { useMemo, useRef, useState } from 'react';
import { useModalA11y } from '@/hooks/useModalA11y';
import {
  columnOptions, isActiveFilter, usesRange,
  type ColumnFilter, type ReportColumn, type ReportLang, type ReportRow,
} from './reportTable';

interface ColumnFilterDialogProps {
  lang: ReportLang;
  column: ReportColumn;
  rows: ReportRow[];
  current: ColumnFilter | undefined;
  /** undefined = no filter on this column. */
  onApply: (filter: ColumnFilter | undefined) => void;
  onClose: () => void;
}

const INPUT = 'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none';

export function ColumnFilterDialog({ lang, column, rows, current, onApply, onClose }: ColumnFilterDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);

  const range = usesRange(column);
  const options = useMemo(() => (range ? [] : columnOptions(column, rows, lang)), [range, column, rows, lang]);
  const [from, setFrom] = useState(current?.kind === 'range' ? current.from : '');
  const [to, setTo] = useState(current?.kind === 'range' ? current.to : '');
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(current?.kind === 'values' ? current.values : options.map((o) => o.key))
  );
  const [search, setSearch] = useState('');

  const q = search.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;

  const setMany = (keys: string[], on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
      return next;
    });
  };

  const apply = () => {
    if (range) {
      const filter: ColumnFilter = { kind: 'range', from, to };
      onApply(isActiveFilter(filter) ? filter : undefined);
    } else {
      const values = options.filter((o) => checked.has(o.key)).map((o) => o.key);
      onApply(values.length === options.length ? undefined : { kind: 'values', values });
    }
  };

  const inputType = column.type === 'date' ? 'date' : 'number';

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="column-filter-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-[var(--radius)] bg-surface p-5 shadow-lg outline-none"
      >
        <h2 id="column-filter-title" className="text-base font-semibold text-ink">
          {lang === 'he' ? `סינון: ${column.he}` : `Filter: ${column.en}`}
        </h2>

        {range ? (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="text-xs text-muted">
              {lang === 'he' ? 'מ-' : 'From'}
              <input type={inputType} step="any" value={from} onChange={(e) => setFrom(e.target.value)} className={`mt-1 ${INPUT}`} />
            </label>
            <label className="text-xs text-muted">
              {lang === 'he' ? 'עד' : 'To'}
              <input type={inputType} step="any" value={to} onChange={(e) => setTo(e.target.value)} className={`mt-1 ${INPUT}`} />
            </label>
          </div>
        ) : (
          <>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === 'he' ? 'חיפוש ערך...' : 'Search values...'}
              aria-label={lang === 'he' ? 'חיפוש ערך' : 'Search values'}
              className={`mt-4 ${INPUT}`}
            />
            <div className="mt-2 flex gap-3 text-xs font-semibold">
              <button type="button" onClick={() => setMany(shown.map((o) => o.key), true)} className="text-primary hover:underline">
                {lang === 'he' ? 'סמן/י הכול' : 'Check all'}
              </button>
              <button type="button" onClick={() => setMany(shown.map((o) => o.key), false)} className="text-primary hover:underline">
                {lang === 'he' ? 'נקה/י הכול' : 'Uncheck all'}
              </button>
            </div>
            <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-line">
              {shown.length === 0 ? (
                <p className="p-3 text-sm text-muted">{lang === 'he' ? 'לא נמצאו ערכים' : 'No values found'}</p>
              ) : (
                shown.map((o) => (
                  <label key={o.key} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm text-ink hover:bg-paper">
                    <input
                      type="checkbox"
                      checked={checked.has(o.key)}
                      onChange={(e) => setMany([o.key], e.target.checked)}
                      className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                    />
                    <span className="min-w-0 flex-1 break-words">{o.label}</span>
                    <span className="text-xs text-muted">{o.count}</span>
                  </label>
                ))
              )}
            </div>
          </>
        )}

        <div className="mt-5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onApply(undefined)}
            disabled={!current}
            className="me-auto text-sm font-medium text-danger hover:underline disabled:opacity-40"
          >
            {lang === 'he' ? 'הסר סינון' : 'Remove filter'}
          </button>
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-ink hover:bg-paper">
            {lang === 'he' ? 'ביטול' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={!range && checked.size === 0}
            className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
          >
            {lang === 'he' ? 'החל' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  );
}
