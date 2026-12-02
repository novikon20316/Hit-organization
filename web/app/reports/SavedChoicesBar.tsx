'use client';

// app/reports/SavedChoicesBar.tsx
// The Reports screen's named saved choices: each one is a set of filters,
// report type and columns. Clicking one applies it all at once, so only the
// projects are left to pick. "Save current choices" keeps what's on screen
// under a name. Stored with the rest of the screen's choices
// (server/src/services/reportPreferences.ts). mobile/components/reports/
// SavedChoicesBar.tsx is the mobile counterpart.

import { useState } from 'react';
import {
  MAX_SAVED_CHOICES, MAX_SAVED_CHOICE_NAME, REPORTS,
  type ReportFilterValues, type ReportType, type SavedReportChoice,
} from './types';

interface SavedChoicesBarProps {
  lang: 'he' | 'en';
  saved: SavedReportChoice[];
  /** What's on screen now — what "Save" keeps, and what marks a choice as
   *  the one in use. */
  current: { filters: ReportFilterValues; reportType: ReportType | null; columns: string[] };
  onApply: (choice: SavedReportChoice) => void;
  onChange: (saved: SavedReportChoice[]) => void;
}

const sameChoice = (a: SavedReportChoice, b: SavedChoicesBarProps['current']) =>
  a.reportType === b.reportType
  && JSON.stringify(a.filters) === JSON.stringify(b.filters)
  && JSON.stringify(a.columns) === JSON.stringify(b.columns);

export function SavedChoicesBar({ lang, saved, current, onApply, onChange }: SavedChoicesBarProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const he = lang === 'he';
  const full = saved.length >= MAX_SAVED_CHOICES;
  const reportName = (type: ReportType) => {
    const def = REPORTS.find((r) => r.key === type);
    return def ? (he ? def.he : def.en) : type;
  };

  const save = () => {
    const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, MAX_SAVED_CHOICE_NAME);
    if (!trimmed || !current.reportType || full) return;
    const choice: SavedReportChoice = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name: trimmed,
      filters: current.filters,
      reportType: current.reportType,
      columns: current.columns,
    };
    // A name already in use is replaced rather than listed twice.
    onChange([...saved.filter((s) => s.name !== trimmed), choice]);
    setNaming(false);
    setName('');
  };

  const remove = (choice: SavedReportChoice) => {
    if (!window.confirm(he ? `למחוק את הבחירה השמורה "${choice.name}"?` : `Delete the saved choice "${choice.name}"?`)) return;
    onChange(saved.filter((s) => s.id !== choice.id));
  };

  return (
    <section className="mb-6 rounded-[var(--radius)] border border-line bg-surface p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">⭐ {he ? 'בחירות שמורות' : 'Saved choices'}</p>
        {!naming && (
          <button
            type="button"
            onClick={() => setNaming(true)}
            disabled={!current.reportType || full}
            title={!current.reportType
              ? (he ? 'יש לבחור סוג דוח קודם' : 'Pick a report type first')
              : full ? (he ? `אפשר לשמור עד ${MAX_SAVED_CHOICES} בחירות` : `Up to ${MAX_SAVED_CHOICES} saved choices`) : undefined}
            className="rounded-lg border border-primary px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-50"
          >
            💾 {he ? 'שמור את הבחירות הנוכחיות' : 'Save current choices'}
          </button>
        )}
      </div>

      {naming && (
        <form
          className="mb-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => { e.preventDefault(); save(); }}
        >
          <input
            autoFocus
            value={name}
            maxLength={MAX_SAVED_CHOICE_NAME}
            onChange={(e) => setName(e.target.value)}
            placeholder={he ? 'שם לבחירה, למשל: סטטוס מלא – תואר שני' : 'Name, e.g. Full status – Masters'}
            aria-label={he ? 'שם לבחירה השמורה' : 'Saved choice name'}
            className="w-full max-w-xs rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none"
          />
          <button type="submit" disabled={!name.trim()} className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
            {he ? 'שמור' : 'Save'}
          </button>
          <button type="button" onClick={() => { setNaming(false); setName(''); }} className="px-2 py-1.5 text-xs text-muted hover:text-ink">
            {he ? 'ביטול' : 'Cancel'}
          </button>
        </form>
      )}

      {saved.length === 0 ? (
        <p className="text-xs text-muted">
          {he
            ? 'בחר/י סינון, סוג דוח ועמודות, ושמור/י אותם בשם. בפעם הבאה לחיצה אחת תחזיר אותם, ונשאר רק לבחור פרויקטים.'
            : 'Pick filters, a report type and columns, then save them under a name. Next time one click brings them back — only the projects are left to pick.'}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {saved.map((choice) => {
            const active = sameChoice(choice, current);
            return (
              <span
                key={choice.id}
                className={`inline-flex items-center rounded-full border text-sm transition-colors ${
                  active ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-surface text-ink hover:border-primary/40'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onApply(choice)}
                  aria-pressed={active}
                  title={reportName(choice.reportType)}
                  className="py-1.5 ps-3 pe-1 font-medium"
                >
                  {choice.name}
                  <span className="ms-1.5 text-xs font-normal text-muted">· {reportName(choice.reportType)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => remove(choice)}
                  aria-label={he ? `מחיקת ${choice.name}` : `Delete ${choice.name}`}
                  className="rounded-full px-2 py-1.5 text-xs text-muted hover:text-danger"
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
