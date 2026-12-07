'use client';

// app/supervisor/dashboard/DefenseDatePicksPanel.tsx
// Coordinator-picks defenses (Electrical M.Sc. project "סמינר, מצגת הפרויקט
// וההגנה" — server services/defenseScheduling.ts): the supervisor picks
// exactly 3 available dates alongside the examiners, then the administrative
// coordinator sets the date and time. Self-contained: loads its own list and
// renders nothing when there's nothing to pick.

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type SupervisorDefenseDatePick } from '@/lib/apiClient';
import { AvailabilityCalendar } from '@/components/AvailabilityCalendar';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';

function formatDay(iso: string, lang: 'he' | 'en'): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function PickCard({ item, onSent }: { item: SupervisorDefenseDatePick; onSent: () => void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const title = he ? item.projectTitleHe || item.projectTitleEn : item.projectTitleEn || item.projectTitleHe;
  const n = item.requiredDates;

  const send = async () => {
    if (picked.length !== n) {
      setMessage(he ? `יש לבחור בדיוק ${n} תאריכים` : `Pick exactly ${n} dates`);
      return;
    }
    setSending(true);
    setMessage('');
    try {
      await apiClient.submitSupervisorDefenseDates(item.milestoneId, picked);
      onSent();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : he ? 'שליחת התאריכים נכשלה' : 'Failed to send the dates');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-supervisor border border-supervisor-outline-variant bg-supervisor-surface-container-lowest p-4">
      <p className="text-sm font-semibold text-supervisor-on-surface">{title}</p>
      <p className="mt-0.5 text-xs text-supervisor-on-surface-variant">
        {he ? item.milestoneNameHe : item.milestoneNameEn || item.milestoneNameHe}
        {item.studentNames.length > 0 ? ` · 👤 ${item.studentNames.join(', ')}` : ''}
      </p>
      {item.examinerNames.length > 0 && (
        <p className="mt-0.5 text-xs text-supervisor-on-surface-variant">🔬 {he ? 'בוחנים:' : 'Examiners:'} {item.examinerNames.join(', ')}</p>
      )}

      {item.myDates ? (
        <div className="mt-3 rounded-lg bg-[#FBF3E3] p-3 text-xs text-accent">
          <p className="font-semibold">
            ✅ {item.status === 'defense_date_coordinator'
              ? (he ? 'כל המשתתפים בחרו — הרכזת האדמיניסטרטיבית קובעת את המועד והשעה' : 'Everyone picked — the administrative coordinator is setting the date and time')
              : (he ? 'התאריכים נשלחו — ממתין לבוחנים' : 'Dates sent — waiting for the examiners')}
          </p>
          <p className="mt-1">{he ? 'התאריכים שבחרת:' : 'Your dates:'} {item.myDates.map((d) => formatDay(d, lang)).join(' · ')}</p>
        </div>
      ) : (
        <div className="mt-3 rounded-lg bg-[#FBF3E3] p-3">
          <p className="text-xs font-semibold text-accent">📅 {he ? `בחר/י ${n} תאריכים שבהם את/ה פנוי/ה להגנה` : `Pick ${n} dates you are available for the defense`}</p>
          <p className="mt-1 text-xs text-accent">
            {he
              ? `גם הבוחנים בוחרים ${n} תאריכים. אם כולם יבחרו באותו תאריך הוא ייקבע אוטומטית והרכזת האדמיניסטרטיבית תקבע שעה ומקום; אחרת היא תקבע את המועד מתוך הבחירות של כולם.`
              : `The examiners pick ${n} dates too. If everyone picks the same date it is set automatically and the administrative coordinator sets the time and place; otherwise she sets the date from everyone's picks.`}
          </p>
          <div className="mt-2">
            <AvailabilityCalendar
              lang={lang}
              windowStart={item.windowStart}
              windowEnd={item.windowEnd}
              selected={picked}
              onChange={(dates) => { setPicked(dates); setMessage(''); }}
              maxSelected={n}
            />
          </div>
          {message && <p className="mt-1.5 text-xs text-danger" role="alert">{message}</p>}
          <button
            type="button"
            onClick={send}
            disabled={sending || picked.length !== n}
            className="mt-2 w-full rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-accent-ink hover:opacity-90 disabled:opacity-60"
          >
            {sending ? '…' : he ? 'שליחת התאריכים' : 'Send dates'}
          </button>
        </div>
      )}
    </div>
  );
}

export function DefenseDatePicksPanel() {
  const { lang } = useLanguage();
  const [items, setItems] = useState<SupervisorDefenseDatePick[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.getSupervisorDefenseDatePicks();
      setItems(res.items ?? []);
    } catch {
      // Not critical to the dashboard — keep whatever is on screen.
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot load on mount; setState happens after the awaited call
    load();
  }, [load]);
  useDefenseScheduleLiveRefresh(load);

  if (items.length === 0) return null;
  return (
    <div className="mb-4 grid gap-3">
      <p className="text-sm font-semibold text-supervisor-on-surface">📅 {lang === 'he' ? 'בחירת מועדים להגנה' : 'Defense date picks'}</p>
      {items.map((item) => <PickCard key={item.milestoneId} item={item} onSent={load} />)}
    </div>
  );
}
