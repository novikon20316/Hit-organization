'use client';

// app/reports/ReportColumnPicker.tsx
// Which columns the chosen report will have, on screen and in Excel. The one
// text box both searches the system's columns and adds a column the user
// writes: a name the system knows selects its column, anything else becomes
// an empty column to fill in once the report is in Excel.

import { useState, type FormEvent } from 'react';
import {
  columnKeyFor, customHeader, groupColumns, isCustomKey, MAX_CUSTOM_COLUMNS, MAX_CUSTOM_HEADER,
  type ReportColumn, type ReportLang,
} from './reportTable';

interface ReportColumnPickerProps {
  lang: ReportLang;
  columns: ReportColumn[];
  selected: string[];
  defaults: string[];
  onChange: (keys: string[]) => void;
}

export function ReportColumnPicker({ lang, columns, selected, defaults, onChange }: ReportColumnPickerProps) {
  const [text, setText] = useState('');
  const customKeys = selected.filter(isCustomKey);
  const groups = groupColumns(columns, text, lang);

  const typedKey = text.trim() ? columnKeyFor(text, columns, selected) : null;
  const addsCustom = !!typedKey && isCustomKey(typedKey) && !selected.includes(typedKey);
  const full = addsCustom && customKeys.length >= MAX_CUSTOM_COLUMNS;

  const toggle = (key: string) =>
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!typedKey || full) return;
    if (!selected.includes(typedKey)) onChange([...selected, typedKey]);
    setText('');
  };

  return (
    <div className="mb-6 rounded-[var(--radius)] border border-line bg-surface p-3.5">
      <form onSubmit={add} className="flex flex-wrap gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_CUSTOM_HEADER}
          placeholder={lang === 'he' ? 'חיפוש עמודה או כתיבת עמודה חדשה...' : 'Search for a column or write a new one...'}
          aria-label={lang === 'he' ? 'חיפוש עמודה או כתיבת עמודה חדשה' : 'Search for a column or write a new one'}
          className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none sm:max-w-sm"
        />
        <button
          type="submit"
          disabled={!typedKey || full}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {lang === 'he' ? '+ הוספת עמודה' : '+ Add column'}
        </button>
      </form>
      <p className="mt-2 text-xs text-muted" aria-live="polite">
        {full
          ? (lang === 'he' ? `אפשר להוסיף עד ${MAX_CUSTOM_COLUMNS} עמודות משלך` : `You can add up to ${MAX_CUSTOM_COLUMNS} columns of your own`)
          : addsCustom
            ? (lang === 'he' ? 'אין במערכת עמודה בשם הזה – תתווסף עמודה ריקה למילוי באקסל' : 'The system has no column by this name – an empty one will be added, to fill in in Excel')
            : (lang === 'he' ? 'עמודה שאינה קיימת במערכת תתווסף ריקה, למילוי באקסל' : 'A column the system doesn’t have is added empty, to fill in in Excel')}
      </p>

      <div className="my-3 flex flex-wrap gap-3 text-xs font-semibold">
        <button type="button" onClick={() => onChange([...columns.map((c) => c.key), ...customKeys])} className="text-primary hover:underline">
          {lang === 'he' ? 'בחר/י הכול' : 'Select all'}
        </button>
        <button type="button" onClick={() => onChange([...defaults, ...customKeys])} className="text-primary hover:underline">
          {lang === 'he' ? 'ברירת מחדל' : 'Default columns'}
        </button>
      </div>

      {customKeys.length > 0 && (
        <div className="mb-4">
          <p className="mb-1.5 text-xs font-semibold text-muted">{lang === 'he' ? 'עמודות שהוספתי' : 'My columns'}</p>
          <div className="flex flex-wrap gap-2">
            {customKeys.map((key) => (
              <span key={key} className="flex items-center gap-2 rounded-lg border border-primary bg-primary/5 px-3 py-1.5 text-sm text-primary">
                <span className="break-all">{customHeader(key)}</span>
                <button
                  type="button"
                  onClick={() => toggle(key)}
                  aria-label={lang === 'he' ? `הסרת העמודה ${customHeader(key)}` : `Remove column ${customHeader(key)}`}
                  className="hover:text-danger"
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Scrolls on its own so the buttons below stay within reach. */}
      <div className="max-h-96 space-y-4 overflow-y-auto">
        {groups.map((group) => (
          <fieldset key={group.title}>
            <legend className="mb-1.5 text-xs font-semibold text-muted">{group.title}</legend>
            <div className="flex flex-wrap gap-2">
              {group.columns.map((c) => {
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
          </fieldset>
        ))}
      </div>

      {selected.length === 0 && (
        <p className="mt-3 text-xs text-danger" role="alert">
          {lang === 'he' ? 'יש לבחור לפחות עמודה אחת' : 'Choose at least one column'}
        </p>
      )}
    </div>
  );
}
