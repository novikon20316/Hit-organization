// components/reports/ColumnFilterModal.tsx
// One column's filter inside an open report — mirrors web's
// ColumnFilterDialog.tsx: a from/to range for numbers and dates, otherwise a
// searchable checklist of the column's values. Mount it only while open, so
// it always starts from the column's current filter.

import React, { useMemo, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, Text, TextInput, View } from 'react-native';
import {
  columnOptions, isActiveFilter, usesRange,
  type ColumnFilter, type ReportColumn, type ReportLang, type ReportRow,
} from './reportTable';

interface Props {
  lang: ReportLang;
  column: ReportColumn;
  rows: ReportRow[];
  current: ColumnFilter | undefined;
  /** undefined = no filter on this column. */
  onApply: (filter: ColumnFilter | undefined) => void;
  onClose: () => void;
}

const inputStyle = {
  borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10,
  paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff', color: '#111',
} as const;

function isValidEnd(value: string, isDate: boolean): boolean {
  if (value === '') return true;
  if (!isDate) return !Number.isNaN(Number(value));
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
}

export default function ColumnFilterModal({ lang, column, rows, current, onApply, onClose }: Props) {
  const isRtl = lang === 'he';
  const row = isRtl ? 'row-reverse' : 'row';
  const textAlign = isRtl ? 'right' : 'left';

  const range = usesRange(column);
  const isDate = column.type === 'date';
  const options = useMemo(() => (range ? [] : columnOptions(column, rows, lang)), [range, column, rows, lang]);
  const [from, setFrom] = useState(current?.kind === 'range' ? current.from : '');
  const [to, setTo] = useState(current?.kind === 'range' ? current.to : '');
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(current?.kind === 'values' ? current.values : options.map((o) => o.key))
  );
  const [search, setSearch] = useState('');

  const q = search.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const canApply = range ? isValidEnd(from, isDate) && isValidEnd(to, isDate) : checked.size > 0;

  const setMany = (keys: string[], on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
      return next;
    });
  };

  const apply = () => {
    if (range) {
      const filter: ColumnFilter = { kind: 'range', from, to };
      onApply(isActiveFilter(filter) ? filter : undefined);
    } else {
      const values = options.filter((o) => checked.has(o.key)).map((o) => o.key);
      onApply(values.length === options.length ? undefined : { kind: 'values', values });
    }
  };

  const rangeInput = (label: string, value: string, onChange: (v: string) => void) => (
    <View style={{ flex: 1 }}>
      <Text style={{ fontSize: 12, color: '#5B6B8C', marginBottom: 4, textAlign }}>{label}</Text>
      <TextInput
        style={[inputStyle, !isValidEnd(value, isDate) && { borderColor: '#DC2626' }]}
        value={value}
        onChangeText={(v) => onChange(v.trim())}
        keyboardType={isDate ? 'numbers-and-punctuation' : 'numeric'}
        placeholder={isDate ? 'YYYY-MM-DD' : ''}
        accessibilityLabel={`${column[lang]} — ${label}`}
      />
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.4)' }}
      >
        <View style={{ maxHeight: '85%', backgroundColor: '#fff', borderRadius: 16, padding: 16 }} accessibilityViewIsModal>
          <Text style={{ fontSize: 15, fontWeight: '700', color: '#111', textAlign, marginBottom: 12 }} accessibilityRole="header">
            {isRtl ? `סינון: ${column.he}` : `Filter: ${column.en}`}
          </Text>

          {range ? (
            <View style={{ flexDirection: row, gap: 10 }}>
              {rangeInput(isRtl ? 'מ-' : 'From', from, setFrom)}
              {rangeInput(isRtl ? 'עד' : 'To', to, setTo)}
            </View>
          ) : (
            <>
              <TextInput
                style={[inputStyle, { textAlign }]}
                value={search}
                onChangeText={setSearch}
                placeholder={isRtl ? 'חיפוש ערך...' : 'Search values...'}
                accessibilityLabel={isRtl ? 'חיפוש ערך' : 'Search values'}
              />
              <View style={{ flexDirection: row, gap: 16, marginVertical: 10 }}>
                <Pressable onPress={() => setMany(shown.map((o) => o.key), true)} accessibilityRole="button" hitSlop={8}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF' }}>{isRtl ? 'סמן/י הכול' : 'Check all'}</Text>
                </Pressable>
                <Pressable onPress={() => setMany(shown.map((o) => o.key), false)} accessibilityRole="button" hitSlop={8}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF' }}>{isRtl ? 'נקה/י הכול' : 'Uncheck all'}</Text>
                </Pressable>
              </View>
              <FlatList
                data={shown}
                extraData={checked}
                keyExtractor={(o) => o.key}
                keyboardShouldPersistTaps="handled"
                style={{ flexShrink: 1 }}
                ListEmptyComponent={
                  <Text style={{ fontSize: 13, color: '#5B6B8C', textAlign }}>{isRtl ? 'לא נמצאו ערכים' : 'No values found'}</Text>
                }
                renderItem={({ item }) => {
                  const on = checked.has(item.key);
                  return (
                    <Pressable
                      onPress={() => setMany([item.key], !on)}
                      style={{ flexDirection: row, alignItems: 'center', gap: 10, paddingVertical: 8 }}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                    >
                      <View style={{
                        width: 20, height: 20, borderRadius: 5, borderWidth: 1.5,
                        borderColor: on ? '#2E86FF' : '#B9C6E8', backgroundColor: on ? '#2E86FF' : '#fff',
                        alignItems: 'center', justifyContent: 'center',
                      }}>
                        {on && <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>✓</Text>}
                      </View>
                      <Text style={{ flex: 1, fontSize: 13, color: '#111', textAlign }}>{item.label}</Text>
                      <Text style={{ fontSize: 12, color: '#5B6B8C' }}>{item.count}</Text>
                    </Pressable>
                  );
                }}
              />
            </>
          )}

          <View style={{ flexDirection: row, alignItems: 'center', gap: 10, marginTop: 16 }}>
            {current && (
              <Pressable onPress={() => onApply(undefined)} accessibilityRole="button" hitSlop={8}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: '#DC2626' }}>{isRtl ? 'הסר סינון' : 'Remove filter'}</Text>
              </Pressable>
            )}
            <View style={{ flex: 1 }} />
            <Pressable onPress={onClose} style={{ paddingHorizontal: 12, paddingVertical: 9 }} accessibilityRole="button">
              <Text style={{ fontSize: 13, fontWeight: '600', color: '#445' }}>{isRtl ? 'ביטול' : 'Cancel'}</Text>
            </Pressable>
            <Pressable
              onPress={apply}
              disabled={!canApply}
              style={{ backgroundColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 9, opacity: canApply ? 1 : 0.5 }}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canApply }}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#fff' }}>{isRtl ? 'החל' : 'Apply'}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
