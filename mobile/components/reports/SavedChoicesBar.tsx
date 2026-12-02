// components/reports/SavedChoicesBar.tsx
// The Reports screen's named saved choices: each one is a set of filters,
// report type and columns. Tapping one applies it all at once, so only the
// projects are left to pick. "Save current choices" keeps what's on screen
// under a name. Stored with the rest of the screen's choices, shared with web
// (web/app/reports/SavedChoicesBar.tsx is the web counterpart).

import { useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import {
  MAX_SAVED_CHOICES, MAX_SAVED_CHOICE_NAME,
  type ReportFilterValues, type ReportType, type SavedReportChoice,
} from '../../src/api/reports';

interface SavedChoicesBarProps {
  lang: 'he' | 'en';
  saved: SavedReportChoice[];
  /** What's on screen now — what "Save" keeps, and what marks a choice as
   *  the one in use. */
  current: { filters: ReportFilterValues; reportType: ReportType | null; columns: string[] };
  onApply: (choice: SavedReportChoice) => void;
  onChange: (saved: SavedReportChoice[]) => void;
  /** A report type's display name, in the current language. */
  reportName: (type: ReportType) => string;
}

const sameChoice = (a: SavedReportChoice, b: SavedChoicesBarProps['current']) =>
  a.reportType === b.reportType
  && JSON.stringify(a.filters) === JSON.stringify(b.filters)
  && JSON.stringify(a.columns) === JSON.stringify(b.columns);

export function SavedChoicesBar({ lang, saved, current, onApply, onChange, reportName }: SavedChoicesBarProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const he = lang === 'he';
  const full = saved.length >= MAX_SAVED_CHOICES;
  const canSave = !!current.reportType && !full;

  const save = () => {
    const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, MAX_SAVED_CHOICE_NAME);
    if (!trimmed || !current.reportType || full) return;
    const choice: SavedReportChoice = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name: trimmed,
      filters: current.filters,
      reportType: current.reportType,
      columns: current.columns,
    };
    // A name already in use is replaced rather than listed twice.
    onChange([...saved.filter((s) => s.name !== trimmed), choice]);
    setNaming(false);
    setName('');
  };

  const remove = (choice: SavedReportChoice) => {
    Alert.alert(
      he ? 'מחיקת בחירה שמורה' : 'Delete saved choice',
      he ? `למחוק את "${choice.name}"?` : `Delete "${choice.name}"?`,
      [
        { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
        { text: he ? 'מחק' : 'Delete', style: 'destructive', onPress: () => onChange(saved.filter((s) => s.id !== choice.id)) },
      ],
    );
  };

  return (
    <View style={{ marginHorizontal: 16, marginTop: 12, borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 14, padding: 12, backgroundColor: '#fff' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontSize: 13, fontWeight: '700', color: '#111' }}>⭐ {he ? 'בחירות שמורות' : 'Saved choices'}</Text>
        {!naming && (
          <Pressable
            onPress={() => setNaming(true)}
            disabled={!canSave}
            style={{ borderWidth: 1.5, borderColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, opacity: canSave ? 1 : 0.5 }}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSave }}
            accessibilityHint={!current.reportType ? (he ? 'יש לבחור סוג דוח קודם' : 'Pick a report type first') : undefined}
          >
            <Text style={{ color: '#2E86FF', fontWeight: '700', fontSize: 12 }}>💾 {he ? 'שמור בחירות' : 'Save choices'}</Text>
          </Pressable>
        )}
      </View>

      {naming && (
        <View style={{ marginTop: 10, gap: 8 }}>
          <TextInput
            autoFocus
            value={name}
            maxLength={MAX_SAVED_CHOICE_NAME}
            onChangeText={setName}
            onSubmitEditing={save}
            placeholder={he ? 'שם לבחירה, למשל: סטטוס מלא – תואר שני' : 'Name, e.g. Full status – Masters'}
            accessibilityLabel={he ? 'שם לבחירה השמורה' : 'Saved choice name'}
            style={{ borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff', textAlign: he ? 'right' : 'left' }}
          />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              onPress={save}
              disabled={!name.trim()}
              style={{ backgroundColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, opacity: name.trim() ? 1 : 0.5 }}
              accessibilityRole="button"
            >
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>{he ? 'שמור' : 'Save'}</Text>
            </Pressable>
            <Pressable onPress={() => { setNaming(false); setName(''); }} style={{ paddingHorizontal: 10, paddingVertical: 8 }} accessibilityRole="button">
              <Text style={{ color: '#8899BB', fontSize: 12 }}>{he ? 'ביטול' : 'Cancel'}</Text>
            </Pressable>
          </View>
        </View>
      )}

      {saved.length === 0 ? (
        <Text style={{ marginTop: 8, fontSize: 11, color: '#8899BB' }}>
          {he
            ? 'בחר/י סינון, סוג דוח ועמודות, ושמור/י אותם בשם. בפעם הבאה לחיצה אחת תחזיר אותם, ונשאר רק לבחור פרויקטים.'
            : 'Pick filters, a report type and columns, then save them under a name. Next time one tap brings them back — only the projects are left to pick.'}
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          {saved.map((choice) => {
            const active = sameChoice(choice, current);
            return (
              <View
                key={choice.id}
                style={{
                  flexDirection: 'row', alignItems: 'center', borderRadius: 999, borderWidth: 1.5,
                  borderColor: active ? '#2E86FF' : '#D0DEFF', backgroundColor: active ? '#EAF2FF' : '#fff',
                }}
              >
                <Pressable
                  onPress={() => onApply(choice)}
                  style={{ paddingVertical: 7, paddingStart: 12, paddingEnd: 4 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${choice.name}, ${reportName(choice.reportType)}`}
                >
                  <Text style={{ fontSize: 13, fontWeight: '600', color: active ? '#2E86FF' : '#111' }}>
                    {choice.name}
                    <Text style={{ fontSize: 11, fontWeight: '400', color: '#8899BB' }}> · {reportName(choice.reportType)}</Text>
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => remove(choice)}
                  hitSlop={8}
                  style={{ paddingVertical: 7, paddingHorizontal: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel={he ? `מחיקת ${choice.name}` : `Delete ${choice.name}`}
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
