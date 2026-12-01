// components/reports/ReportColumnPicker.tsx
// Which columns the chosen report will have — mirrors web's
// ReportColumnPicker.tsx. The one text box both searches the system's columns
// and adds a column the user writes: a name the system knows selects its
// column, anything else becomes an empty column to fill in in Excel.

import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import {
  columnKeyFor, customHeader, groupColumns, isCustomKey, MAX_CUSTOM_COLUMNS, MAX_CUSTOM_HEADER,
  type ReportColumn, type ReportLang,
} from './reportTable';

interface Props {
  lang: ReportLang;
  columns: ReportColumn[];
  selected: string[];
  defaults: string[];
  onChange: (keys: string[]) => void;
}

export default function ReportColumnPicker({ lang, columns, selected, defaults, onChange }: Props) {
  const isRtl = lang === 'he';
  const textAlign = isRtl ? 'right' : 'left';
  const row = isRtl ? 'row-reverse' : 'row';

  const [text, setText] = useState('');
  const customKeys = selected.filter(isCustomKey);
  const groups = groupColumns(columns, text, lang);

  const typedKey = text.trim() ? columnKeyFor(text, columns, selected) : null;
  const addsCustom = !!typedKey && isCustomKey(typedKey) && !selected.includes(typedKey);
  const full = addsCustom && customKeys.length >= MAX_CUSTOM_COLUMNS;
  const canAdd = !!typedKey && !full;

  const toggle = (key: string) =>
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  const add = () => {
    if (!typedKey || full) return;
    if (!selected.includes(typedKey)) onChange([...selected, typedKey]);
    setText('');
  };

  const groupTitle = { fontSize: 12, fontWeight: '700', color: '#5B6B8C', textAlign, marginTop: 12, marginBottom: 6 } as const;
  const chip = (on: boolean) => ({
    borderWidth: 1.5, borderColor: on ? '#2E86FF' : '#D0DEFF', backgroundColor: on ? '#EAF2FF' : '#fff',
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
  });
  const chipText = (on: boolean) => ({ fontSize: 12, fontWeight: '600', color: on ? '#2E86FF' : '#445' } as const);

  return (
    <View style={{ marginTop: 8 }}>
      <View style={{ flexDirection: row, gap: 8 }}>
        <TextInput
          style={{
            flex: 1, borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, backgroundColor: '#fff',
            paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: '#111', textAlign,
          }}
          value={text}
          onChangeText={setText}
          onSubmitEditing={add}
          maxLength={MAX_CUSTOM_HEADER}
          returnKeyType="done"
          placeholder={isRtl ? 'חיפוש או כתיבת עמודה...' : 'Search or write a column...'}
          accessibilityLabel={isRtl ? 'חיפוש עמודה או כתיבת עמודה חדשה' : 'Search for a column or write a new one'}
        />
        <Pressable
          onPress={add}
          disabled={!canAdd}
          style={{ backgroundColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center', opacity: canAdd ? 1 : 0.5 }}
          accessibilityRole="button"
          accessibilityLabel={isRtl ? 'הוספת עמודה' : 'Add column'}
          accessibilityState={{ disabled: !canAdd }}
        >
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{isRtl ? '+ הוספה' : '+ Add'}</Text>
        </Pressable>
      </View>
      <Text style={{ fontSize: 11, color: '#5B6B8C', textAlign, marginTop: 6 }} accessibilityLiveRegion="polite">
        {full
          ? (isRtl ? `אפשר להוסיף עד ${MAX_CUSTOM_COLUMNS} עמודות משלך` : `You can add up to ${MAX_CUSTOM_COLUMNS} columns of your own`)
          : addsCustom
            ? (isRtl ? 'אין במערכת עמודה בשם הזה – תתווסף עמודה ריקה למילוי באקסל' : 'The system has no column by this name – an empty one will be added, to fill in in Excel')
            : (isRtl ? 'עמודה שאינה קיימת במערכת תתווסף ריקה, למילוי באקסל' : 'A column the system doesn’t have is added empty, to fill in in Excel')}
      </Text>

      <View style={{ flexDirection: row, gap: 16, marginTop: 10 }}>
        <Pressable onPress={() => onChange([...columns.map((c) => c.key), ...customKeys])} accessibilityRole="button" hitSlop={8}>
          <Text style={{ fontSize: 12, fontWeight: '600', color: '#2E86FF' }}>{isRtl ? 'בחר/י הכול' : 'Select all'}</Text>
        </Pressable>
        <Pressable onPress={() => onChange([...defaults, ...customKeys])} accessibilityRole="button" hitSlop={8}>
          <Text style={{ fontSize: 12, fontWeight: '600', color: '#2E86FF' }}>{isRtl ? 'ברירת מחדל' : 'Default columns'}</Text>
        </Pressable>
      </View>

      {customKeys.length > 0 && (
        <>
          <Text style={groupTitle}>{isRtl ? 'עמודות שהוספתי' : 'My columns'}</Text>
          <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
            {customKeys.map((key) => (
              <Pressable
                key={key}
                onPress={() => toggle(key)}
                style={chip(true)}
                accessibilityRole="button"
                accessibilityLabel={isRtl ? `הסרת העמודה ${customHeader(key)}` : `Remove column ${customHeader(key)}`}
              >
                <Text style={chipText(true)}>{customHeader(key)}  ✕</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}

      {groups.map((group) => (
        <View key={group.title}>
          <Text style={groupTitle} accessibilityRole="header">{group.title}</Text>
          <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
            {group.columns.map((c) => {
              const checked = selected.includes(c.key);
              return (
                <Pressable
                  key={c.key}
                  onPress={() => toggle(c.key)}
                  style={chip(checked)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                >
                  <Text style={chipText(checked)}>{checked ? '✓ ' : ''}{c[lang]}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}

      {selected.length === 0 && (
        <Text style={{ fontSize: 12, color: '#DC2626', textAlign, marginTop: 8 }} accessibilityRole="alert">
          {isRtl ? 'יש לבחור לפחות עמודה אחת' : 'Choose at least one column'}
        </Text>
      )}
    </View>
  );
}
