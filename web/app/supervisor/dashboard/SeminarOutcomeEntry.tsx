'use client';

// app/supervisor/dashboard/SeminarOutcomeEntry.tsx
// A seminar milestone (seminarScheduling — server/src/services/seminarScheduling.ts)
// has no submission and no supervisor approval: the administrative
// coordinator sets the date, and once the booked time has passed either she
// or the supervisor records whether the talk took place. Saves via
// POST /api/milestones/:id/seminar-outcome.
import { useState } from 'react';
import { apiClient } from '@/lib/apiClient';
import { seminarHasStarted } from '@/lib/seminar';

interface SeminarOutcomeEntryProps {
  milestoneId: string;
  status: string;
  schedule: { date: string; time: string; location?: string } | null;
  lang: 'he' | 'en';
  onSaved: () => void;
}

export function SeminarOutcomeEntry({ milestoneId, status, schedule, lang, onSaved }: SeminarOutcomeEntryProps) {
  const he = lang === 'he';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (status === 'seminar_awaiting_date' || !schedule) {
    return <p className="mt-1 text-xs text-supervisor-on-surface-variant">🗓️ {he ? 'ממתין לקביעת מועד הסמינר על ידי הרכזת' : 'Waiting for the coordinator to set the seminar date'}</p>;
  }
  const [y, mo, d] = schedule.date.split('-');
  const when = `${d}/${mo}/${y} ${schedule.time}${schedule.location ? ` · ${schedule.location}` : ''}`;
  const started = seminarHasStarted(schedule, Date.now());

  const record = async (performed: boolean) => {
    if (!performed && !window.confirm(he ? 'לסמן שהסמינר לא התקיים? הרכזת תקבע מועד חדש.' : 'Mark the seminar as not performed? The coordinator will set a new date.')) return;
    setSaving(true);
    setError('');
    try {
      await apiClient.recordSeminarOutcomeAsSupervisor(milestoneId, performed);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-1 text-xs">
      <p className="text-supervisor-on-surface">🗓️ {he ? `מועד הסמינר: ${when}` : `Seminar: ${when}`}</p>
      {started ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className="text-supervisor-on-surface-variant">{he ? 'האם הסמינר התקיים?' : 'Did the seminar take place?'}</span>
          <button type="button" disabled={saving} onClick={() => record(true)} className="rounded-full bg-success px-3 py-1 font-semibold text-white disabled:opacity-60">
            {he ? 'בוצע' : 'Performed'}
          </button>
          <button type="button" disabled={saving} onClick={() => record(false)} className="rounded-full border border-danger px-3 py-1 font-semibold text-danger disabled:opacity-60">
            {he ? 'לא בוצע' : 'Not performed'}
          </button>
        </div>
      ) : (
        <p className="mt-0.5 text-supervisor-on-surface-variant">{he ? 'אישור הביצוע ייפתח במועד הסמינר' : 'Confirming it opens at the seminar time'}</p>
      )}
      {error && <p className="mt-1 text-danger" role="alert">{error}</p>}
    </div>
  );
}
