'use client';

// app/coordinator/home/DatePicksSummary.tsx
// Who picked which dates, on a coordinator-picks defense (lib/defenseDatePicks.ts).

import { useLanguage } from '@/contexts/LanguageContext';
import { formatPickDay, type DatePickParticipant } from '@/lib/defenseDatePicks';

export function DatePicksSummary({ participants, highlight = [] }: { participants: DatePickParticipant[]; highlight?: string[] }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  return (
    <ul className="mt-2 grid gap-1 rounded-lg bg-paper p-2 text-xs">
      {participants.map((p) => (
        <li key={p.key} className="flex flex-wrap items-center gap-1">
          <span className="font-semibold text-ink">
            {p.role === 'supervisor' ? '👨‍🏫' : '🔬'} {p.name}
            <span className="font-normal text-muted"> ({p.role === 'supervisor' ? (he ? 'מנחה' : 'supervisor') : (he ? 'בוחן/ת' : 'examiner')})</span>:
          </span>
          {p.dates === null ? (
            <span className="text-muted">⏳ {he ? 'טרם בחר/ה' : 'not picked yet'}</span>
          ) : (
            p.dates.map((d) => (
              <span key={d} className={`rounded-full px-2 py-0.5 ${highlight.includes(d) ? 'bg-success-bg font-semibold text-success' : 'bg-surface text-ink'}`}>
                {formatPickDay(d, lang)}
              </span>
            ))
          )}
        </li>
      ))}
    </ul>
  );
}
