'use client';

// components/dashboard/NumberDetailsModal.tsx
// The list behind a number card on a staff dashboard: click "Overdue 5", get
// those five. The caller builds the rows from the same data the number was
// counted from, one row per thing counted, so the two always agree. Mobile
// counterpart: mobile/components/NumberDetailsModal.tsx.

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { useModalA11y } from '@/hooks/useModalA11y';
import { compareByLastName, nameMatches } from '@/lib/personName';

export interface NumberDetailRow {
  key: string;
  students: Array<{ id: string; name: string }>;
  topic: string;
  supervisor: string;
  milestone: string;
  daysInStage: number | null;
  /** What this card is about: the late milestones, the defense date... */
  extra?: string;
  /** Sorts by this first (smallest first); by last name without it. */
  order?: number;
}

export function NumberDetailsModal({ title, rows, extraLabel, studentHref, onClose }: {
  title: string;
  rows: NumberDetailRow[];
  /** Heading of the `extra` column; no column without it. */
  extraLabel?: string;
  /** Omit for a role that may not open the student page: plain names. */
  studentHref?: (studentId: string) => string;
  onClose: () => void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [search, setSearch] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);

  const shown = useMemo(() => {
    const q = search.trim();
    const name = (r: NumberDetailRow) => r.students[0]?.name ?? '';
    return rows
      .filter((r) => !q || r.students.some((s) => nameMatches(s.name, q)) || nameMatches(r.supervisor, q) || nameMatches(r.topic, q))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)
        || Number(!name(a)) - Number(!name(b)) || compareByLastName(name(a), name(b)));
  }, [rows, search]);

  const headers = [
    he ? 'סטודנט/ית' : 'Student', he ? 'נושא' : 'Topic', he ? 'מנחה' : 'Supervisor',
    he ? 'שלב נוכחי' : 'Current stage', he ? 'ימים בשלב' : 'Days in stage', ...(extraLabel ? [extraLabel] : []),
  ];
  const td = 'border-b border-line px-3 py-2 align-top text-ink';

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="number-details-title"
        className="w-full max-w-5xl rounded-[var(--radius)] bg-surface p-5 shadow-lg outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="number-details-title" className="text-base font-semibold text-ink">{title} · {rows.length}</h2>
          <button type="button" onClick={onClose} aria-label={he ? 'סגור' : 'Close'} className="text-muted hover:text-ink">✕</button>
        </div>
        {rows.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={he ? 'חיפוש סטודנט, מנחה או נושא...' : 'Search student, supervisor or topic...'}
              aria-label={he ? 'חיפוש סטודנט, מנחה או נושא' : 'Search student, supervisor or topic'}
              className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
            />
            {search.trim() && <span className="text-xs text-muted" role="status">{he ? `מוצגים ${shown.length} מתוך ${rows.length}` : `Showing ${shown.length} of ${rows.length}`}</span>}
          </div>
        )}
        <div className="mt-3 max-h-[65vh] overflow-auto rounded-[var(--radius)] border border-line">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="bg-paper">
                {headers.map((h) => <th key={h} scope="col" className="whitespace-nowrap border-b border-line px-3 py-2 text-start font-semibold text-ink">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={headers.length} className="px-3 py-6 text-center text-muted">📭 {he ? 'אין מה להציג' : 'Nothing to show'}</td></tr>
              )}
              {shown.map((r) => (
                <tr key={r.key} className="hover:bg-paper">
                  <td className={td}>
                    {r.students.length === 0
                      ? <span className="text-muted">{he ? 'אין סטודנטים רשומים' : 'No enrolled students'}</span>
                      : r.students.map((s) => (studentHref
                        ? <Link key={s.id} href={studentHref(s.id)} className="block font-semibold text-primary hover:underline">{s.name || '—'}</Link>
                        : <span key={s.id} className="block font-semibold">{s.name || '—'}</span>
                      ))}
                  </td>
                  <td className={td}>{r.topic || '—'}</td>
                  <td className={td}>{r.supervisor || '—'}</td>
                  <td className={td}>{r.milestone || '—'}</td>
                  <td className={td}>{r.daysInStage ?? '—'}</td>
                  {extraLabel && <td className={td}>{r.extra || '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
