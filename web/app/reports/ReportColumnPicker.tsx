'use client';

// app/reports/ReportColumnPicker.tsx
// Which columns the chosen report will have, on screen and in Excel.

import type { ReportColumn, ReportLang } from './reportTable';

interface ReportColumnPickerProps {
  lang: ReportLang;
  columns: ReportColumn[];
  selected: string[];
  defaults: string[];
  onChange: (keys: string[]) => void;
}

export function ReportColumnPicker({ lang, columns, selected, defaults, onChange }: ReportColumnPickerProps) {
  const toggle = (key: string) =>
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  return (
    <div className="mb-6 rounded-[var(--radius)] border border-line bg-surface p-3.5">
      <div className="mb-3 flex flex-wrap gap-3 text-xs font-semibold">
        <button type="button" onClick={() => onChange(columns.map((c) => c.key))} className="text-primary hover:underline">
          {lang === 'he' ? 'בחר/י הכול' : 'Select all'}
        </button>
        <button type="button" onClick={() => onChange(defaults)} className="text-primary hover:underline">
          {lang === 'he' ? 'ברירת מחדל' : 'Default columns'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {columns.map((c) => {
          const checked = selected.includes(c.key);
          return (
            <label
              key={c.key}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                checked ? 'border-primary bg-primary/5 text-primary' : 'border-line text-ink hover:border-primary/40'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(c.key)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              {c[lang]}
            </label>
          );
        })}
      </div>
      {selected.length === 0 && (
        <p className="mt-3 text-xs text-danger" role="alert">
          {lang === 'he' ? 'יש לבחור לפחות עמודה אחת' : 'Choose at least one column'}
        </p>
      )}
    </div>
  );
}
