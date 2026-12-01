// components/reports/ReportView.tsx
// An open report — mirrors web's ReportView.tsx, with one card per row
// instead of a table: search, a filter and sorting on every column, and an
// Excel export of exactly what's on screen.

import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, FlatList, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { exportReportView, type ReportType } from '../../src/api/reports';
import ColumnFilterModal from './ColumnFilterModal';
import {
  cellText, isCustomKey, visibleRows,
  type ColumnFilters, type ReportColumn, type ReportLang, type ReportRow, type ReportSort,
} from './reportTable';

export interface OpenReport {
  type: ReportType;
  title: { he: string; en: string };
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Stuck-students only: the day count that makes a student "stuck". */
  threshold?: number;
}

interface Props {
  lang: ReportLang;
  report: OpenReport;
  onBack: () => void;
}

function Chip({ label, active, onPress, accessibilityLabel }: {
  label: string; active: boolean; onPress: () => void; accessibilityLabel: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        borderWidth: 1.5, borderColor: active ? '#2E86FF' : '#D0DEFF', backgroundColor: active ? '#2E86FF' : '#fff',
        borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, marginRight: 6,
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
    >
      <Text style={{ color: active ? '#fff' : '#2E86FF', fontWeight: '600', fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

export default function ReportView({ lang, report, onBack }: Props) {
  const isRtl = lang === 'he';
  const textAlign = isRtl ? 'right' : 'left';
  const row = isRtl ? 'row-reverse' : 'row';
  const { columns, rows, threshold } = report;
  // A custom column's cells are all empty: nothing to filter or sort.
  const dataColumns = columns.filter((c) => !isCustomKey(c.key));

  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [sort, setSort] = useState<ReportSort | null>(null);
  const [filtering, setFiltering] = useState<ReportColumn | null>(null);
  const [exporting, setExporting] = useState(false);

  // Android's back button returns to the selection, not out of Reports. Only
  // while focused: tab screens stay mounted behind the other tabs.
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]));

  const shown = useMemo(
    () => visibleRows(rows, columns, { search, filters, sort }, lang),
    [rows, columns, search, filters, sort, lang]
  );

  // Ascending → descending → the report's own order.
  const cycleSort = (key: string) => {
    setSort((prev) => (prev?.key !== key ? { key, dir: 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : null));
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportReportView(report.type, columns, shown, lang);
    } catch {
      Alert.alert(isRtl ? 'שגיאה' : 'Error', isRtl ? 'הייצוא נכשל' : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const canExport = !exporting && shown.length > 0;
  const sectionLabel = { fontSize: 12, fontWeight: '700', color: '#445', textAlign, marginTop: 12, marginBottom: 6 } as const;

  const header = (
    <View style={{ paddingBottom: 12 }}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 10 }}>
        <Pressable
          onPress={onBack}
          style={{ borderWidth: 1.5, borderColor: '#D0DEFF', backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }}
          accessibilityRole="button"
          accessibilityLabel={isRtl ? 'חזרה לבחירה' : 'Back to selection'}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: '#2E86FF' }}>{isRtl ? '→ חזרה' : '← Back'}</Text>
        </Pressable>
        <Text style={{ flex: 1, fontSize: 15, fontWeight: '700', color: '#111', textAlign }} accessibilityRole="header">
          {report.title[lang]}
        </Text>
      </View>

      {threshold != null && (
        <Text style={{ fontSize: 12, color: '#5B6B8C', marginTop: 8, textAlign }}>
          {isRtl ? `סף "תקוע": ${threshold} ימים` : `"Stuck" threshold: ${threshold} days`}
        </Text>
      )}

      {rows.length > 0 && (
        <>
          <TextInput
            style={{
              marginTop: 12, borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, backgroundColor: '#fff',
              paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: '#111', textAlign,
            }}
            value={search}
            onChangeText={setSearch}
            placeholder={isRtl ? 'חיפוש בדוח...' : 'Search in the report...'}
            accessibilityLabel={isRtl ? 'חיפוש בדוח' : 'Search in the report'}
          />

          <Text style={sectionLabel}>{isRtl ? 'סינון לפי עמודה' : 'Filter by column'}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {dataColumns.map((c) => (
              <Chip
                key={c.key}
                label={c[lang]}
                active={!!filters[c.key]}
                onPress={() => setFiltering(c)}
                accessibilityLabel={isRtl ? `סינון: ${c.he}` : `Filter: ${c.en}`}
              />
            ))}
          </ScrollView>

          <Text style={sectionLabel}>{isRtl ? 'מיון לפי עמודה' : 'Sort by column'}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {dataColumns.map((c) => {
              const dir = sort?.key === c.key ? sort.dir : null;
              const dirText = dir === 'asc' ? (isRtl ? ', סדר עולה' : ', ascending') : dir === 'desc' ? (isRtl ? ', סדר יורד' : ', descending') : '';
              return (
                <Chip
                  key={c.key}
                  label={`${c[lang]}${dir === 'asc' ? ' ▲' : dir === 'desc' ? ' ▼' : ''}`}
                  active={!!dir}
                  onPress={() => cycleSort(c.key)}
                  accessibilityLabel={`${isRtl ? 'מיון' : 'Sort'}: ${c[lang]}${dirText}`}
                />
              );
            })}
          </ScrollView>

          <View style={{ flexDirection: row, alignItems: 'center', gap: 12, marginTop: 12 }}>
            <Text style={{ fontSize: 12, color: '#5B6B8C' }} accessibilityLiveRegion="polite">
              {isRtl ? `${shown.length} מתוך ${rows.length} שורות` : `${shown.length} of ${rows.length} rows`}
            </Text>
            {Object.keys(filters).length > 0 && (
              <Pressable onPress={() => setFilters({})} accessibilityRole="button" hitSlop={8}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF' }}>{isRtl ? 'נקה סינון' : 'Clear filters'}</Text>
              </Pressable>
            )}
          </View>

          <Pressable
            onPress={handleExport}
            disabled={!canExport}
            style={{ backgroundColor: '#10B981', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 12, opacity: canExport ? 1 : 0.5 }}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canExport }}
          >
            {exporting
              ? <ActivityIndicator color="#fff" />
              : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>📤 {isRtl ? 'ייצוא לאקסל' : 'Export to Excel'}</Text>}
          </Pressable>
        </>
      )}
    </View>
  );

  return (
    <>
      <FlatList
        data={shown}
        keyExtractor={(_, idx) => String(idx)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 60 }}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <View style={{ alignItems: 'center', paddingVertical: 30 }}>
            <Text style={{ fontSize: 36, marginBottom: 8 }}>📭</Text>
            <Text style={{ fontSize: 13, color: '#5B6B8C' }}>
              {rows.length === 0
                ? (isRtl ? 'אין נתונים' : 'No data')
                : (isRtl ? 'אין שורות שמתאימות לסינון' : 'No rows match the filters')}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E0E8FF' }}>
            {columns.map((c) => (
              <View key={c.key} style={{ flexDirection: row, justifyContent: 'space-between', gap: 12, paddingVertical: 3 }}>
                <Text style={{ fontSize: 12, color: '#5B6B8C' }}>{c[lang]}</Text>
                <Text style={{ fontSize: 13, color: '#111', fontWeight: '600', flexShrink: 1, textAlign: isRtl ? 'left' : 'right' }}>
                  {cellText(c, item, lang)}
                </Text>
              </View>
            ))}
          </View>
        )}
      />

      {filtering && (
        <ColumnFilterModal
          key={filtering.key}
          lang={lang}
          column={filtering}
          rows={rows}
          current={filters[filtering.key]}
          onApply={(filter) => {
            setFilters((prev) => {
              const next = { ...prev };
              if (filter) next[filtering.key] = filter; else delete next[filtering.key];
              return next;
            });
            setFiltering(null);
          }}
          onClose={() => setFiltering(null)}
        />
      )}
    </>
  );
}
