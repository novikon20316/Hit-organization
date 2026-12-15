// components/SemesterEndPicker.tsx
// "End of semester" due date — mirrors web's
// app/workflow-templates/SemesterEndPicker.tsx.

import React, { useEffect, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { apiClient } from '../src/api/apiClient';
import type { Lang } from './i18n';
import {
  SEMESTER_CHOICES, SEMESTER_COUNTS, semesterEndExample, semesterEndHelp,
  type SemesterEndOptions, type SemesterEndSpec,
} from '@/constants/semesterEnd';

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={{ borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1.5, borderColor: selected ? '#7C3AED' : '#DDD6FE', backgroundColor: selected ? '#7C3AED' : '#fff' }}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
    >
      <Text style={{ fontSize: 12, fontWeight: '600', color: selected ? '#fff' : '#374151' }}>{label}</Text>
    </Pressable>
  );
}

export function SemesterEndPicker({ value, onChange, lang }: { value: SemesterEndSpec; onChange: (v: SemesterEndSpec) => void; lang: Lang }) {
  const he = lang === 'he';
  const [data, setData] = useState<SemesterEndOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    // The example date is only a help text — the choice works without it.
    apiClient.get('/api/workflow-templates/semester-ends').then((res) => { if (!cancelled) setData(res.data); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 } as const;
  return (
    <View style={{ marginBottom: 12 }}>
      <View style={row}>
        {SEMESTER_CHOICES.map((c) => (
          <Chip key={c.key} label={c[lang]} selected={value.semester === c.key} onPress={() => onChange({ ...value, semester: c.key })} />
        ))}
      </View>
      <Text style={{ fontSize: 12, color: '#374151', marginBottom: 6 }}>{he ? 'איזה סמסטר כזה מתחילת הפרויקט?' : 'Which one after the project starts?'}</Text>
      <View style={row}>
        {SEMESTER_COUNTS.map((c, i) => (
          <Chip key={i} label={c[lang]} selected={value.count === i + 1} onPress={() => onChange({ ...value, count: i + 1 })} />
        ))}
      </View>
      {data && <Text style={{ fontSize: 12, fontWeight: '600', color: '#1F1235', marginBottom: 4 }}>{semesterEndExample(value, data, lang)}</Text>}
      <Text style={{ fontSize: 11, color: '#8899BB' }}>{semesterEndHelp(lang)}</Text>
    </View>
  );
}
