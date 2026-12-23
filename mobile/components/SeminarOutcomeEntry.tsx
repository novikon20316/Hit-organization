// components/SeminarOutcomeEntry.tsx
// Mobile port of web's app/supervisor/dashboard/SeminarOutcomeEntry.tsx — a
// seminar milestone has no submission and no supervisor approval: the
// administrative coordinator sets the date, and once the booked time has
// passed she or the supervisor records whether the talk took place.
// POST /api/milestones/:id/seminar-outcome.
import React, { useState } from 'react';
import { View, Text, Pressable, Alert } from 'react-native';
import { apiClient } from '../src/api/apiClient';
import { seminarHasStarted } from '../utils/seminar';
import type { Lang } from './i18n';

interface Props {
  milestoneId: string;
  status: string;
  schedule: { date: string; time: string; location?: string } | null;
  lang: Lang;
  onSaved: () => void;
}

export default function SeminarOutcomeEntry({ milestoneId, status, schedule, lang, onSaved }: Props) {
  const he = lang === 'he';
  const align = he ? 'right' : 'left';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (status === 'seminar_awaiting_date' || !schedule) {
    return <Text style={{ marginTop: 4, fontSize: 12, color: '#64748B', textAlign: align }}>🗓️ {he ? 'ממתין לקביעת מועד הסמינר על ידי הרכזת' : 'Waiting for the coordinator to set the seminar date'}</Text>;
  }
  const [y, mo, d] = schedule.date.split('-');
  const when = `${d}/${mo}/${y} ${schedule.time}${schedule.location ? ` · ${schedule.location}` : ''}`;
  const started = seminarHasStarted(schedule, Date.now());

  const save = async (performed: boolean) => {
    setSaving(true);
    setError('');
    try {
      await apiClient.post(`/api/milestones/${milestoneId}/seminar-outcome`, { performed });
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.message || (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };
  const record = (performed: boolean) => {
    if (performed) { void save(true); return; }
    Alert.alert(
      he ? 'הסמינר לא התקיים?' : 'Not performed?',
      he ? 'הרכזת תקבע מועד חדש.' : 'The coordinator will set a new date.',
      [
        { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
        { text: he ? 'לא בוצע' : 'Not performed', style: 'destructive', onPress: () => { void save(false); } },
      ],
    );
  };

  return (
    <View style={{ marginTop: 4 }}>
      <Text style={{ fontSize: 12, color: '#1E293B', textAlign: align }}>🗓️ {he ? `מועד הסמינר: ${when}` : `Seminar: ${when}`}</Text>
      {started ? (
        <View style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
          <Text style={{ fontSize: 12, color: '#64748B' }}>{he ? 'האם הסמינר התקיים?' : 'Did the seminar take place?'}</Text>
          <Pressable disabled={saving} onPress={() => record(true)} accessibilityRole="button"
            style={{ backgroundColor: '#10B981', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, opacity: saving ? 0.6 : 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#fff' }}>{he ? 'בוצע' : 'Performed'}</Text>
          </Pressable>
          <Pressable disabled={saving} onPress={() => record(false)} accessibilityRole="button"
            style={{ borderWidth: 1, borderColor: '#EF4444', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, opacity: saving ? 0.6 : 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>{he ? 'לא בוצע' : 'Not performed'}</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={{ marginTop: 2, fontSize: 12, color: '#64748B', textAlign: align }}>{he ? 'אישור הביצוע ייפתח במועד הסמינר' : 'Confirming it opens at the seminar time'}</Text>
      )}
      {!!error && <Text style={{ marginTop: 4, fontSize: 12, color: '#EF4444', textAlign: align }}>{error}</Text>}
    </View>
  );
}
