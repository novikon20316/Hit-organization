'use client';

// app/reports/SavedChoicesBar.tsx
// The Reports screen's saved choices: every "Show Report" and "Export to
// Excel" keeps the filters, report type and columns it ran with
// (rememberChoice), and clicking one here applies them all at once, so only
// the projects are left to pick. Stored per user and role with the rest of
// the screen's choices (server/src/services/reportPreferences.ts).
// mobile/components/reports/SavedChoicesBar.tsx is the mobile counterpart.

import {
  MAX_SAVED_CHOICES, MAX_SAVED_CHOICE_NAME, NO_FILTERS, REPORTS,
  type ReportFilterValues, type ReportType, type SavedReportChoice,
} from './types';

export interface CurrentChoices {
  filters: ReportFilterValues;
  reportType: ReportType | null;
  columns: string[];
}

const sameChoice = (a: SavedReportChoice, b: CurrentChoices) =>
  a.reportType === b.reportType
  && JSON.stringify({ ...NO_FILTERS, ...a.filters }) === JSON.stringify({ ...NO_FILTERS, ...b.filters })
  && JSON.stringify(a.columns) === JSON.stringify(b.columns);

const reportName = (type: ReportType, lang: 'he' | 'en') => {
  const def = REPORTS.find((r) => r.key === type);
  return def ? def[lang] : type;
};

/** The saved list after a report ran with `current`: the same choices move to
 *  the top instead of being listed twice, and past the limit the oldest go. */
export function rememberChoice(
  saved: SavedReportChoice[], current: CurrentChoices, lang: 'he' | 'en',
): SavedReportChoice[] {
  if (!current.reportType) return saved;
  const existing = saved.find((s) => sameChoice(s, current));
  const choice: SavedReportChoice = existing ?? {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    // Shown only where a label can't be rebuilt; the list labels itself live.
    name: reportName(current.reportType, lang).slice(0, MAX_SAVED_CHOICE_NAME),
    filters: current.filters,
    reportType: current.reportType,
    columns: current.columns,
  };
  return [...saved.filter((s) => s !== existing), choice].slice(-MAX_SAVED_CHOICES);
}

interface SavedChoicesBarProps {
  lang: 'he' | 'en';
  saved: SavedReportChoice[];
  /** What's on screen now — marks the choice in use. */
  current: CurrentChoices;
  /** The filters in use, as short readable labels. */
  describeFilters: (filters: ReportFilterValues) => string[];
  onApply: (choice: SavedReportChoice) => void;
  onChange: (saved: SavedReportChoice[]) => void;
}

export function SavedChoicesBar({ lang, saved, current, describeFilters, onApply, onChange }: SavedChoicesBarProps) {
  const he = lang === 'he';

  const remove = (choice: SavedReportChoice) => {
    if (!window.confirm(he ? 'להסיר את הבחירה השמורה?' : 'Remove this saved choice?')) return;
    onChange(saved.filter((s) => s.id !== choice.id));
  };

  return (
    <section className="mb-6 rounded-[var(--radius)] border border-line bg-surface p-3.5">
      <p className="mb-2 text-sm font-medium text-ink">⭐ {he ? 'בחירות שמורות' : 'Saved choices'}</p>
      {saved.length === 0 ? (
        <p className="text-xs text-muted">
          {he
            ? 'כל "הצג דוח" או ייצוא לאקסל נשמר כאן עם הסינון, סוג הדוח והעמודות. בפעם הבאה לחיצה אחת תחזיר אותם, ונשאר רק לבחור פרויקטים.'
            : 'Every "Show Report" or Excel export is saved here with its filters, report type and columns. Next time one click brings them back — only the projects are left to pick.'}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {/* Newest first. */}
          {[...saved].reverse().map((choice) => {
            const active = sameChoice(choice, current);
            const filters = describeFilters({ ...NO_FILTERS, ...choice.filters });
            const detail = [
              filters.length > 0 ? filters.join(' · ') : (he ? 'ללא סינון' : 'No filters'),
              he ? `${choice.columns.length} עמודות` : `${choice.columns.length} columns`,
            ].join(' · ');
            return (
              <span
                key={choice.id}
                className={`inline-flex items-center rounded-[var(--radius)] border text-sm transition-colors ${
                  active ? 'border-primary bg-primary/10' : 'border-line bg-surface hover:border-primary/40'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onApply(choice)}
                  aria-pressed={active}
                  className="py-1.5 ps-3 pe-1 text-start"
                >
                  <span className={`block font-semibold ${active ? 'text-primary' : 'text-ink'}`}>{reportName(choice.reportType, lang)}</span>
                  <span className="block text-xs text-muted">{detail}</span>
                </button>
                <button
                  type="button"
                  onClick={() => remove(choice)}
                  aria-label={he ? `הסרת ${reportName(choice.reportType, lang)} (${detail})` : `Remove ${reportName(choice.reportType, lang)} (${detail})`}
                  className="self-stretch px-2 text-xs text-muted hover:text-danger"
                >
                  ✕
                </button>
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
}
