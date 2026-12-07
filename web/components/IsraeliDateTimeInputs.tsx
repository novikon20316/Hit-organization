'use client';

// components/IsraeliDateTimeInputs.tsx
// Date and time fields in Israeli order, whatever the browser's language:
// dates are typed and shown DD/MM/YYYY, times are 24-hour (00:00–23:59).
// A native <input type="date"/"time"> follows the browser's locale — on an
// en-US browser it shows MM/DD and AM/PM, and staff typing 07/12 for
// 7 December sent 12 July. These replace them with the same contract:
// `value` and `onChange(e)` carry the same strings the native inputs did
// ('YYYY-MM-DD', 'HH:mm', 'YYYY-MM-DDTHH:mm'; '' while incomplete), so a
// call site only swaps the tag.

import { useRef, useState, type CSSProperties } from 'react';

type ChangeLike = { target: { value: string } };

interface FieldProps {
  value: string;
  onChange: (e: ChangeLike) => void;
  min?: string;
  max?: string;
  className?: string;
  style?: CSSProperties;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  'aria-invalid'?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/** 'YYYY-MM-DD' → 'DD/MM/YYYY' ('' for anything else). */
export function isoToIsraeliDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** 'DD/MM/YYYY' → 'YYYY-MM-DD', or null unless it is a real calendar date. */
export function israeliDateToIso(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text ?? '');
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** 'HH:mm' when it is a real 24-hour time (00:00–23:59), else null. */
export function parseTime24(text: string): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(text ?? '');
  if (!m) return null;
  return Number(m[1]) <= 23 && Number(m[2]) <= 59 ? `${m[1]}:${m[2]}` : null;
}

/** Digits typed so far → 'DD/MM/YYYY' with the slashes put in. */
function maskDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Digits typed so far → 'HH:mm' with the colon put in. */
function maskTime(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

/** DD/MM/YYYY date field + a calendar button (the browser's own picker). */
export function IsraeliDateInput({ value, onChange, min, max, className, style, id, disabled, required, ...aria }: FieldProps) {
  const [text, setText] = useState(() => isoToIsraeliDate(value));
  // What `value` was when `text` was last in step with it — a new value
  // from outside (a quick-pick button, a reset) replaces what is typed;
  // our own '' while typing does not.
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    if (value !== (israeliDateToIso(text) ?? '')) setText(isoToIsraeliDate(value));
  }
  const pickerRef = useRef<HTMLInputElement>(null);

  const emit = (iso: string) => {
    setSyncedValue(iso);
    onChange({ target: { value: iso } });
  };
  const outOfRange = (() => {
    const iso = israeliDateToIso(text);
    return !!iso && ((min && iso < min) || (max && iso > max));
  })();
  const looksWrong = text.length === 10 && !israeliDateToIso(text);

  return (
    <span className="relative flex items-stretch gap-1">
      <input
        id={id}
        type="text"
        inputMode="numeric"
        dir="ltr"
        autoComplete="off"
        placeholder="DD/MM/YYYY"
        title="DD/MM/YYYY — יום/חודש/שנה"
        value={text}
        disabled={disabled}
        required={required}
        aria-invalid={aria['aria-invalid'] || looksWrong || outOfRange || undefined}
        aria-label={aria['aria-label']}
        aria-describedby={aria['aria-describedby']}
        onChange={(e) => {
          const next = maskDate(e.target.value);
          setText(next);
          emit(israeliDateToIso(next) ?? '');
        }}
        className={className}
        style={{ ...style, minWidth: 0, flex: 1, textAlign: 'left' }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          const el = pickerRef.current;
          if (!el) return;
          try { el.showPicker(); } catch { el.focus(); el.click(); }
        }}
        aria-label="לוח שנה / Calendar"
        title="לוח שנה / Calendar"
        className="shrink-0 rounded-lg border border-line px-2 text-sm hover:border-primary disabled:opacity-50"
      >
        📅
      </button>
      {/* The browser's calendar popup only — never shown as a field. */}
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={israeliDateToIso(text) ?? value ?? ''}
        min={min}
        max={max}
        onChange={(e) => {
          setText(isoToIsraeliDate(e.target.value));
          emit(e.target.value);
        }}
        style={{ position: 'absolute', insetInlineEnd: 0, bottom: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
      />
      {(looksWrong || outOfRange) && (
        <span role="alert" className="absolute -bottom-4 start-0 whitespace-nowrap text-[10px] text-danger">
          {looksWrong
            ? 'תאריך לא קיים (יום/חודש/שנה)'
            : min && (israeliDateToIso(text) ?? '') < min
              ? `מוקדם מ-${isoToIsraeliDate(min)}`
              : `מאוחר מ-${isoToIsraeliDate(max ?? '')}`}
        </span>
      )}
    </span>
  );
}

/** 24-hour HH:mm field (00:00–23:59). */
export function Time24Input({ value, onChange, className, style, id, disabled, required, ...aria }: Omit<FieldProps, 'min' | 'max'>) {
  const [text, setText] = useState(() => parseTime24(value) ?? '');
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    if (value !== (parseTime24(text) ?? '')) setText(parseTime24(value) ?? '');
  }
  const looksWrong = text.length === 5 && !parseTime24(text);
  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      dir="ltr"
      autoComplete="off"
      placeholder="HH:MM"
      title="24 שעות: 00:00–23:59"
      value={text}
      disabled={disabled}
      required={required}
      aria-invalid={aria['aria-invalid'] || looksWrong || undefined}
      aria-label={aria['aria-label']}
      aria-describedby={aria['aria-describedby']}
      onChange={(e) => {
        const next = maskTime(e.target.value);
        setText(next);
        const t = parseTime24(next) ?? '';
        setSyncedValue(t);
        onChange({ target: { value: t } });
      }}
      className={className}
      style={{ ...style, textAlign: 'left', ...(looksWrong ? { borderColor: '#dc2626' } : {}) }}
    />
  );
}

/** Date + 24-hour time; value 'YYYY-MM-DDTHH:mm' (what datetime-local gave). */
export function IsraeliDateTimeInput({ value, onChange, min, max, className, style, id, disabled, required, ...aria }: FieldProps) {
  const split = (v: string) => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(v ?? '');
    return m ? { date: m[1]!, time: m[2]! } : { date: '', time: '' };
  };
  const [parts, setParts] = useState(() => split(value));
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    const combinedNow = parts.date && parts.time ? `${parts.date}T${parts.time}` : '';
    if (value !== combinedNow) setParts(split(value));
  }
  const update = (next: { date: string; time: string }) => {
    setParts(next);
    const combined = next.date && next.time ? `${next.date}T${next.time}` : '';
    setSyncedValue(combined);
    onChange({ target: { value: combined } });
  };
  return (
    <span className="flex items-stretch gap-2">
      <span className="min-w-0 flex-[3]">
        <IsraeliDateInput
          id={id}
          value={parts.date}
          min={min?.slice(0, 10)}
          max={max?.slice(0, 10)}
          disabled={disabled}
          required={required}
          aria-invalid={aria['aria-invalid']}
          aria-label={aria['aria-label']}
          onChange={(e) => update({ ...parts, date: e.target.value })}
          className={className}
          style={style}
        />
      </span>
      <span className="min-w-0 flex-[2]">
        <Time24Input
          value={parts.time}
          disabled={disabled}
          required={required}
          aria-label={aria['aria-label'] ? `${aria['aria-label']} — שעה` : 'שעה'}
          onChange={(e) => update({ ...parts, time: e.target.value })}
          className={className}
          style={style}
        />
      </span>
    </span>
  );
}
