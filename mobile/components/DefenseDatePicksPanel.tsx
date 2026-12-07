// components/DefenseDatePicksPanel.tsx
// Supervisor side of the coordinator-picks defense (Electrical M.Sc. project
// "סמינר, מצגת הפרויקט וההגנה" — server services/defenseScheduling.ts): pick
// exactly 3 available dates alongside the examiners; the administrative
// coordinator then sets the date and time. Mobile counterpart of web
// app/supervisor/dashboard/DefenseDatePicksPanel.tsx. Self-contained; renders
// nothing when there's nothing to pick.
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import { AvailabilityCalendar } from '@/components/AvailabilityCalendar';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import type { Lang } from '@/components/i18n';

interface PickItem {
  milestoneId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  milestoneNameHe: string;
  milestoneNameEn: string;
  studentNames: string[];
  examinerNames: string[];
  status: 'awaiting_defense_date' | 'defense_date_coordinator';
  requiredDates: number;
  windowStart: string | null;
  windowEnd: string | null;
  myDates: string[] | null;
}

function formatDay(iso: string, lang: Lang): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function PickCard({ item, lang, onSent }: { item: PickItem; lang: Lang; onSent: () => void }) {
  const he = lang === 'he';
  const align = { textAlign: (he ? 'right' : 'left') as 'right' | 'left' };
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const n = item.requiredDates;

  const send = async () => {
    if (picked.length !== n) {
      setMessage(he ? `יש לבחור בדיוק ${n} תאריכים` : `Pick exactly ${n} dates`);
      return;
    }
    setSending(true);
    setMessage('');
    try {
      await apiClient.post(`/api/supervisor/milestones/${encodeURIComponent(item.milestoneId)}/defense-dates`, { candidateDates: picked });
      onSent();
    } catch (err: any) {
      setMessage(err?.response?.data?.message ?? (he ? 'שליחת התאריכים נכשלה' : 'Failed to send the dates'));
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={{ borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 12, padding: 12, backgroundColor: '#fff', marginBottom: 10 }}>
      <Text style={[{ fontSize: 14, fontWeight: '700', color: '#111827' }, align]}>{he ? item.projectTitleHe || item.projectTitleEn : item.projectTitleEn || item.projectTitleHe}</Text>
      <Text style={[{ fontSize: 12, color: '#6B7280', marginTop: 2 }, align]}>
        {he ? item.milestoneNameHe : item.milestoneNameEn || item.milestoneNameHe}
        {item.studentNames.length > 0 ? ` · 👤 ${item.studentNames.join(', ')}` : ''}
      </Text>
      {item.examinerNames.length > 0 && (
        <Text style={[{ fontSize: 12, color: '#6B7280', marginTop: 2 }, align]}>🔬 {he ? 'בוחנים:' : 'Examiners:'} {item.examinerNames.join(', ')}</Text>
      )}
      <View style={{ marginTop: 10, padding: 10, borderRadius: 10, backgroundColor: '#FFFBEB' }}>
        {item.myDates ? (
          <>
            <Text style={[{ fontSize: 13, fontWeight: '700', color: '#B45309' }, align]}>
              ✅ {item.status === 'defense_date_coordinator'
                ? (he ? 'כל המשתתפים בחרו — הרכזת האדמיניסטרטיבית קובעת את המועד והשעה' : 'Everyone picked — the administrative coordinator is setting the date and time')
                : (he ? 'התאריכים נשלחו — ממתין לבוחנים' : 'Dates sent — waiting for the examiners')}
            </Text>
            <Text style={[{ fontSize: 12, color: '#92400E', marginTop: 4 }, align]}>
              {he ? 'התאריכים שבחרת:' : 'Your dates:'} {item.myDates.map((d) => formatDay(d, lang)).join(' · ')}
            </Text>
          </>
        ) : (
          <>
            <Text style={[{ fontSize: 13, fontWeight: '700', color: '#B45309', marginBottom: 4 }, align]}>
              📅 {he ? `בחר/י ${n} תאריכים שבהם את/ה פנוי/ה להגנה` : `Pick ${n} dates you are available for the defense`}
            </Text>
            <Text style={[{ fontSize: 12, color: '#92400E', marginBottom: 6 }, align]}>
              {he
                ? `גם הבוחנים בוחרים ${n} תאריכים. אם כולם יבחרו באותו תאריך הוא ייקבע אוטומטית והרכזת האדמיניסטרטיבית תקבע שעה ומקום; אחרת היא תקבע את המועד מתוך הבחירות של כולם.`
                : `The examiners pick ${n} dates too. If everyone picks the same date it is set automatically and the administrative coordinator sets the time and place; otherwise she sets the date from everyone's picks.`}
            </Text>
            <AvailabilityCalendar
              lang={lang}
              windowStart={item.windowStart}
              windowEnd={item.windowEnd}
              selected={picked}
              onChange={(dates) => { setPicked(dates); setMessage(''); }}
              maxSelected={n}
            />
            {!!message && <Text style={[{ fontSize: 12, color: '#B91C1C', marginBottom: 6 }, align]} accessibilityLiveRegion="polite">{message}</Text>}
            <Pressable
              onPress={send}
              disabled={sending || picked.length !== n}
              accessibilityRole="button"
              style={{ backgroundColor: '#F59E0B', borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: sending || picked.length !== n ? 0.6 : 1 }}
            >
              {sending ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{he ? 'שליחת התאריכים' : 'Send dates'}</Text>}
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

export function DefenseDatePicksPanel({ lang }: { lang: Lang }) {
  const [items, setItems] = useState<PickItem[]>([]);
  const load = useCallback(async () => {
    try {
      const res = await apiClient.get('/api/supervisor/defense-date-picks');
      setItems(res.data?.items ?? []);
    } catch {
      // Not critical to the dashboard — keep whatever is on screen.
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot load on mount; setState happens after the awaited call
    void load();
  }, [load]);
  useDefenseScheduleLiveRefresh(load);

  if (items.length === 0) return null;
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ fontSize: 15, fontWeight: '700', color: '#111827', marginBottom: 8, textAlign: lang === 'he' ? 'right' : 'left' }}>
        📅 {lang === 'he' ? 'בחירת מועדים להגנה' : 'Defense date picks'}
      </Text>
      {items.map((item) => <PickCard key={item.milestoneId} item={item} lang={lang} onSent={load} />)}
    </View>
  );
}
