// components/reports/SavedChoicesBar.tsx
// The Reports screen's saved choices: every "Show Report" and "Export to
// Excel" keeps the filters, report type and columns it ran with
// (rememberChoice), and tapping one here applies them all at once, so only
// the projects are left to pick. Stored per user and role on the server and
// shared with web (web/app/reports/SavedChoicesBar.tsx is the web counterpart).

import { Alert, Pressable, Text, View } from 'react-native';
import {
  MAX_SAVED_CHOICES, MAX_SAVED_CHOICE_NAME, NO_FILTERS,
  type ReportFilterValues, type ReportType, type SavedReportChoice,
} from '../../src/api/reports';

export interface CurrentChoices {
  filters: ReportFilterValues;
  reportType: ReportType | null;
  columns: string[];
}

const sameChoice = (a: SavedReportChoice, b: CurrentChoices) =>
  a.reportType === b.reportType
  && JSON.stringify({ ...NO_FILTERS, ...a.filters }) === JSON.stringify({ ...NO_FILTERS, ...b.filters })
  && JSON.stringify(a.columns) === JSON.stringify(b.columns);

/** The saved list after a report ran with `current`: the same choices move to
 *  the top instead of being listed twice, and past the limit the oldest go. */
export function rememberChoice(saved: SavedReportChoice[], current: CurrentChoices, name: string): SavedReportChoice[] {
  if (!current.reportType) return saved;
  const existing = saved.find((s) => sameChoice(s, current));
  const choice: SavedReportChoice = existing ?? {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    // Shown only where a label can't be rebuilt; the list labels itself live.
    name: name.slice(0, MAX_SAVED_CHOICE_NAME),
    filters: current.filters,
    reportType: current.reportType,
    columns: current.columns,
  };
  return [...saved.filter((s) => s !== existing), choice].slice(-MAX_SAVED_CHOICES);
}

interface SavedChoicesBarProps {
  lang: 'he' | 'en';
  saved: SavedReportChoice[];
  /** What's on screen now — marks the choice in use. */
  current: CurrentChoices;
  /** The filters in use, as short readable labels. */
  describeFilters: (filters: ReportFilterValues) => string[];
  /** A report type's display name, in the current language. */
  reportName: (type: ReportType) => string;
  onApply: (choice: SavedReportChoice) => void;
  onChange: (saved: SavedReportChoice[]) => void;
}

export function SavedChoicesBar({ lang, saved, current, describeFilters, reportName, onApply, onChange }: SavedChoicesBarProps) {
  const he = lang === 'he';

  const remove = (choice: SavedReportChoice) => {
    Alert.alert(
      he ? 'הסרת בחירה שמורה' : 'Remove saved choice',
      he ? 'להסיר את הבחירה השמורה?' : 'Remove this saved choice?',
      [
        { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
        { text: he ? 'הסר' : 'Remove', style: 'destructive', onPress: () => onChange(saved.filter((s) => s.id !== choice.id)) },
      ],
    );
  };

  return (
    <View style={{ marginHorizontal: 16, marginTop: 12, borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 14, padding: 12, backgroundColor: '#fff' }}>
      <Text style={{ fontSize: 13, fontWeight: '700', color: '#111' }}>⭐ {he ? 'בחירות שמורות' : 'Saved choices'}</Text>
      {saved.length === 0 ? (
        <Text style={{ marginTop: 8, fontSize: 11, color: '#8899BB' }}>
          {he
            ? 'כל "הצג דוח" או ייצוא לאקסל נשמר כאן עם הסינון, סוג הדוח והעמודות. בפעם הבאה לחיצה אחת תחזיר אותם, ונשאר רק לבחור פרויקטים.'
            : 'Every "Show Report" or Excel export is saved here with its filters, report type and columns. Next time one tap brings them back — only the projects are left to pick.'}
        </Text>
      ) : (
        <View style={{ gap: 8, marginTop: 10 }}>
          {/* Newest first. */}
          {[...saved].reverse().map((choice) => {
            const active = sameChoice(choice, current);
            const filters = describeFilters({ ...NO_FILTERS, ...choice.filters });
            const detail = [
              filters.length > 0 ? filters.join(' · ') : (he ? 'ללא סינון' : 'No filters'),
              he ? `${choice.columns.length} עמודות` : `${choice.columns.length} columns`,
            ].join(' · ');
            return (
              <View
                key={choice.id}
                style={{
                  flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: 1.5,
                  borderColor: active ? '#2E86FF' : '#D0DEFF', backgroundColor: active ? '#EAF2FF' : '#fff',
                }}
              >
                <Pressable
                  onPress={() => onApply(choice)}
                  style={{ flex: 1, paddingVertical: 8, paddingStart: 12, paddingEnd: 4 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${reportName(choice.reportType)}, ${detail}`}
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: active ? '#2E86FF' : '#111' }}>{reportName(choice.reportType)}</Text>
                  <Text style={{ fontSize: 11, color: '#8899BB', marginTop: 2 }}>{detail}</Text>
                </Pressable>
                <Pressable
                  onPress={() => remove(choice)}
                  hitSlop={8}
                  style={{ paddingVertical: 8, paddingHorizontal: 12 }}
                  accessibilityRole="button"
                  accessibilityLabel={he ? `הסרת ${reportName(choice.reportType)} (${detail})` : `Remove ${reportName(choice.reportType)} (${detail})`}
                >
                  <Text style={{ fontSize: 12, color: '#8899BB' }}>✕</Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
