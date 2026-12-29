// components/StaffFields.tsx
// Faculty, title and rank of a staff signup — shared by (auth)/signup.tsx and
// (auth)/completeProfile.tsx. Mirrors web's components/StaffFields.tsx.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { HIT_FACULTIES } from '@/constants/faculties';
import {
  hasThesisRankRule, STAFF_RANK_LABELS, STAFF_TITLE_LABELS, THESIS_RANK_NOTE, type StaffRank, type StaffTitle,
} from '@/constants/staffRank';
import type { Lang } from '@/components/i18n';

export interface StaffDetails { facultyId: string; academicTitle: StaffTitle | ''; academicRank: StaffRank | '' }
export const EMPTY_STAFF_DETAILS: StaffDetails = { facultyId: '', academicTitle: '', academicRank: '' };

export function StaffFields({ value, onChange, lang, showMissing }: {
  value: StaffDetails; onChange: (next: StaffDetails) => void; lang: Lang; showMissing: boolean;
}) {
  const he = lang === 'he';
  const group = (label: string, selected: string, options: Array<[string, string]>, pick: (key: string) => void) => (
    <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={[styles.label, he && styles.right]}>{label}<Text style={styles.danger}> *</Text></Text>
      <View style={[styles.options, he && styles.reverse]}>
        {options.map(([key, text]) => {
          const on = selected === key;
          return (
            <Pressable key={key} onPress={() => pick(key)} accessibilityRole="radio" accessibilityState={{ checked: on }} style={[styles.option, on && styles.optionOn]}>
              <Text style={[styles.optionText, on && styles.optionTextOn]}>{text}</Text>
            </Pressable>
          );
        })}
      </View>
      {showMissing && !selected && <Text style={[styles.danger, styles.small, he && styles.right]}>{he ? 'שדה חובה' : 'Required field'}</Text>}
    </View>
  );
  const labels = (map: Record<string, Record<Lang, string>>) => Object.entries(map).map(([key, l]): [string, string] => [key, l[lang]]);
  return (
    <>
      {group(he ? 'פקולטה' : 'Faculty', value.facultyId, HIT_FACULTIES.map((f): [string, string] => [f.key, f.label[lang]]), (key) => onChange({ ...value, facultyId: key }))}
      {group(he ? 'תואר המנחה' : 'Supervisor’s title', value.academicTitle, labels(STAFF_TITLE_LABELS), (key) => onChange({ ...value, academicTitle: key as StaffTitle }))}
      {group(he ? 'דרגת המנחה' : 'Supervisor’s rank', value.academicRank, labels(STAFF_RANK_LABELS), (key) => onChange({ ...value, academicRank: key as StaffRank }))}
      {hasThesisRankRule(value.facultyId) && <Text style={[styles.note, he && styles.right]}>⚠️ {THESIS_RANK_NOTE[lang]}</Text>}
    </>
  );
}

const styles = StyleSheet.create({
  field: { marginBottom: 14 },
  label: { fontSize: 13, fontWeight: '500', color: '#1c2333', marginBottom: 6 },
  right: { textAlign: 'right' },
  danger: { color: '#a8433a' },
  small: { fontSize: 12, marginTop: 4 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  reverse: { flexDirection: 'row-reverse' },
  option: { borderWidth: 1, borderColor: '#e4e1d8', backgroundColor: '#ffffff', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12 },
  optionOn: { borderColor: '#1e3a5f', backgroundColor: 'rgba(30,58,95,0.08)' },
  optionText: { fontSize: 14, color: '#1c2333' },
  optionTextOn: { fontWeight: '700', color: '#1e3a5f' },
  note: { fontSize: 12, lineHeight: 18, color: '#1c2333', borderWidth: 1, borderColor: '#e4e1d8', backgroundColor: '#f7f6f2', borderRadius: 8, padding: 10, marginBottom: 14 },
});
