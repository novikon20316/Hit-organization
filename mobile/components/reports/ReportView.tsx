// components/reports/ReportView.tsx
// An open report — mirrors web's ReportView.tsx, as a table that scrolls
// sideways: every project/thesis the role may see, with search, a filter and
// sorting on every column, adding/removing columns, removing rows (a whole
// project/thesis at a time), and an Excel export of exactly what's on screen.

import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { exportReportView, type ReportType } from '../../src/api/reports';
import ColumnFilterModal from './ColumnFilterModal';
import ReportColumnPicker from './ReportColumnPicker';
import DataTable, { Cell } from '../ui/DataTable';
import {
  cellText, chosenColumns, isCustomKey, visibleRows,
  type ColumnFilters, type ReportColumn, type ReportLang, type ReportRow, type ReportSort,
} from './reportTable';

export interface OpenReport {
  type: ReportType;
  title: { he: string; en: string };
  rows: ReportRow[];
  /** Stuck-students only: the day count that makes a student "stuck". */
  threshold?: number;
}

interface Props {
  lang: ReportLang;
  report: OpenReport;
  /** Every column this report type has, and the ones on screen now. */
  allColumns: ReportColumn[];
  columnKeys: string[];
  defaultColumnKeys: string[];
  onColumnsChange: (keys: string[]) => void;
  onBack: () => void;
}

/** The project/thesis a row belongs to; '' when it has none. */
function rowProjectId(row: ReportRow): string {
  return typeof row.projectId === 'string' ? row.projectId : '';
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

export default function ReportView({ lang, report, allColumns, columnKeys, defaultColumnKeys, onColumnsChange, onBack }: Props) {
  const router = useRouter();
  const isRtl = lang === 'he';
  const textAlign = isRtl ? 'right' : 'left';
  const row = isRtl ? 'row-reverse' : 'row';
  const { rows: allRows, threshold } = report;
  const columns = useMemo(() => chosenColumns(allColumns, columnKeys), [allColumns, columnKeys]);
  // Rows taken out of the report (by identity), and rows checked for removal.
  const [removed, setRemoved] = useState<Set<ReportRow>>(new Set());
  const [checked, setChecked] = useState<Set<ReportRow>>(new Set());
  const [showColumns, setShowColumns] = useState(false);
  const rows = useMemo(() => allRows.filter((r) => !removed.has(r)), [allRows, removed]);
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

  const toggleChecked = (r: ReportRow) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(r)) next.delete(r); else next.add(r);
      return next;
    });
  };
  const allShownChecked = shown.length > 0 && shown.every((r) => checked.has(r));
  const toggleCheckAllShown = () => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (allShownChecked) shown.forEach((r) => next.delete(r));
      else shown.forEach((r) => next.add(r));
      return next;
    });
  };
  // Removing a row removes its whole project/thesis — every student row of it.
  const removeChecked = () => {
    const pids = new Set([...checked].map(rowProjectId).filter(Boolean));
    setRemoved((prev) => {
      const next = new Set(prev);
      for (const r of allRows) {
        if (checked.has(r) || (pids.size > 0 && pids.has(rowProjectId(r)))) next.add(r);
      }
      return next;
    });
    setChecked(new Set());
  };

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
          accessibilityLabel={isRtl ? 'חזרה לסוגי הדוחות' : 'Back to report types'}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: '#2E86FF' }}>{isRtl ? '→ חזרה' : '← Back'}</Text>
        </Pressable>
        <Text style={{ flex: 1, fontSize: 15, fontWeight: '700', color: '#111', textAlign }} accessibilityRole="header">
          {report.title[lang]}
        </Text>
        <Pressable
          onPress={() => setShowColumns((v) => !v)}
          style={{ borderWidth: 1.5, borderColor: showColumns ? '#2E86FF' : '#D0DEFF', backgroundColor: showColumns ? '#EAF2FF' : '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }}
          accessibilityRole="button"
          accessibilityState={{ expanded: showColumns }}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: '#2E86FF' }}>🧩 {isRtl ? `עמודות (${columnKeys.length})` : `Columns (${columnKeys.length})`}</Text>
        </Pressable>
      </View>

      {showColumns && (
        <ReportColumnPicker
          key={report.type}
          lang={lang}
          columns={allColumns}
          selected={columnKeys}
          defaults={defaultColumnKeys}
          onChange={onColumnsChange}
        />
      )}

      {removed.size > 0 && (
        <View style={{ flexDirection: row, alignItems: 'center', gap: 12, marginTop: 10 }}>
          <Text style={{ fontSize: 12, color: '#5B6B8C' }}>
            {isRtl ? `${removed.size} שורות הוסרו מהדוח` : `${removed.size} row(s) removed from the report`}
          </Text>
          <Pressable onPress={() => setRemoved(new Set())} accessibilityRole="button" hitSlop={8}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF' }}>{isRtl ? 'החזר/י את כולן' : 'Restore all'}</Text>
          </Pressable>
        </View>
      )}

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

          {checked.size > 0 && (
            <Pressable
              onPress={removeChecked}
              style={{ borderWidth: 1.5, borderColor: '#DC2626', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 12 }}
              accessibilityRole="button"
              accessibilityHint={isRtl ? 'כל השורות של הפרויקט/התזה יוסרו' : 'All rows of the project/thesis are removed'}
            >
              <Text style={{ color: '#DC2626', fontWeight: '700', fontSize: 13 }}>
                🗑 {isRtl ? `הסר/י מהדוח (${checked.size})` : `Remove from report (${checked.size})`}
              </Text>
            </Pressable>
          )}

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
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
        {header}
        {shown.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: 30 }}>
            <Text style={{ fontSize: 36, marginBottom: 8 }}>📭</Text>
            <Text style={{ fontSize: 13, color: '#5B6B8C' }}>
              {rows.length === 0
                ? (isRtl ? 'אין נתונים' : 'No data')
                : (isRtl ? 'אין שורות שמתאימות לסינון' : 'No rows match the filters')}
            </Text>
          </View>
        ) : (
          <DataTable<{ item: ReportRow; idx: number }>
            isRtl={isRtl}
            rows={shown.map((item, idx) => ({ item, idx }))}
            keyOf={(r) => String(r.idx)}
            checkbox={{
              checked: (r) => checked.has(r.item),
              onToggle: (r) => toggleChecked(r.item),
              allChecked: allShownChecked,
              onToggleAll: toggleCheckAllShown,
            }}
            columns={columns.map((c) => ({
              key: c.key,
              title: c[lang],
              width: c.type === 'boolean' || c.type === 'number' ? 90 : c.type === 'date' ? 100 : 150,
              render: (r) => {
                const studentId = c.key === 'studentName' && typeof r.item.studentId === 'string' ? r.item.studentId : '';
                if (!studentId) return <Cell isRtl={isRtl}>{cellText(c, r.item, lang)}</Cell>;
                // The student's personal page, on top of the report (which stays as it is).
                return (
                  <Pressable
                    onPress={() => router.push({ pathname: '/administrative_coordinator/students/[studentId]', params: { studentId, lang } } as any)}
                    accessibilityRole="link"
                    hitSlop={6}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF', textDecorationLine: 'underline', textAlign }}>
                      {cellText(c, r.item, lang)}
                    </Text>
                  </Pressable>
                );
              },
            }))}
          />
        )}
      </ScrollView>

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
