// components/DatePicksSummary.tsx
// Who picked which dates on a coordinator-picks defense — mobile counterpart
// of web app/coordinator/home/DatePicksSummary.tsx (utils/defenseDatePicks.ts).
import React from 'react';
import { View, Text } from 'react-native';
import type { Lang } from './i18n';
import { formatPickDay, type DatePickParticipant } from '../utils/defenseDatePicks';

export function DatePicksSummary({ participants, lang, highlight = [] }: { participants: DatePickParticipant[]; lang: Lang; highlight?: string[] }) {
  const he = lang === 'he';
  const align = { textAlign: (he ? 'right' : 'left') as 'right' | 'left' };
  return (
    <View style={{ marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: '#F9FAFB', gap: 4 }}>
      {participants.map((p) => (
        <Text key={p.key} style={[{ fontSize: 12, color: '#111827' }, align]}>
          <Text style={{ fontWeight: '700' }}>
            {p.role === 'supervisor' ? '👨‍🏫' : '🔬'} {p.name} ({p.role === 'supervisor' ? (he ? 'מנחה' : 'supervisor') : (he ? 'בוחן/ת' : 'examiner')}):{' '}
          </Text>
          {p.dates === null
            ? <Text style={{ color: '#6B7280' }}>⏳ {he ? 'טרם בחר/ה' : 'not picked yet'}</Text>
            : p.dates.map((d, i) => (
              <Text key={d} style={highlight.includes(d) ? { color: '#047857', fontWeight: '700' } : undefined}>
                {i > 0 ? ' · ' : ''}{formatPickDay(d, lang)}
              </Text>
            ))}
        </Text>
      ))}
    </View>
  );
}
