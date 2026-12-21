// components/ui/DataTable.tsx
// A plain table for phones: a header row and one row per item, scrolling
// sideways when the columns don't fit. Used where staff asked for a table
// instead of cards (Reports, Staff, grad school head, Thesis Exam).
// Rendered inside the screen's own vertical scroll — no FlatList here.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

export interface DataTableColumn<T> {
  key: string;
  title: string;
  width: number;
  render: (item: T) => React.ReactNode;
  /** Tapping the header sorts by this column (needs the table's `sort`). */
  sortable?: boolean;
}

interface Props<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  keyOf: (item: T) => string;
  isRtl: boolean;
  onRowPress?: (item: T) => void;
  isRowSelected?: (item: T) => boolean;
  /** A checkbox column first (selection tables). */
  checkbox?: { checked: (item: T) => boolean; onToggle: (item: T) => void; allChecked: boolean; onToggleAll: () => void };
  emptyText?: string;
  /** Sortable headers: the current sort and what tapping a header does. */
  sort?: { key: string; dir: 'asc' | 'desc'; onPress: (key: string) => void };
}

const CELL = { paddingHorizontal: 10, paddingVertical: 9, justifyContent: 'center' as const };

function Box({ on }: { on: boolean }) {
  return (
    <View style={{
      width: 20, height: 20, borderRadius: 5, borderWidth: 1.5,
      borderColor: on ? '#2E86FF' : '#B9C6E8', backgroundColor: on ? '#2E86FF' : '#fff',
      alignItems: 'center', justifyContent: 'center',
    }}>
      {on && <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>✓</Text>}
    </View>
  );
}

/** Text in a cell — the common case for `render`. */
export function Cell({ children, bold, muted, isRtl }: { children: React.ReactNode; bold?: boolean; muted?: boolean; isRtl: boolean }) {
  return (
    <Text style={{ fontSize: 12, color: muted ? '#5B6B8C' : '#111', fontWeight: bold ? '700' : '400', textAlign: isRtl ? 'right' : 'left' }}>
      {children}
    </Text>
  );
}

export default function DataTable<T>({ columns, rows, keyOf, isRtl, onRowPress, isRowSelected, checkbox, emptyText, sort }: Props<T>) {
  const row = isRtl ? 'row-reverse' : 'row';
  if (rows.length === 0 && emptyText) {
    return <Text style={{ fontSize: 13, color: '#8899BB', paddingVertical: 16, textAlign: 'center' }}>{emptyText}</Text>;
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator style={{ flexGrow: 0 }} contentContainerStyle={{ flexGrow: 1 }}>
      <View style={{ borderWidth: 1, borderColor: '#E0E8FF', borderRadius: 10, overflow: 'hidden', backgroundColor: '#fff', minWidth: '100%' }}>
        <View style={{ flexDirection: row, backgroundColor: '#F4F7FF', borderBottomWidth: 1, borderColor: '#E0E8FF' }}>
          {checkbox && (
            <Pressable onPress={checkbox.onToggleAll} style={[CELL, { width: 44 }]} accessibilityRole="checkbox" accessibilityState={{ checked: checkbox.allChecked }} accessibilityLabel={isRtl ? 'בחר/י הכל' : 'Select all'}>
              <Box on={checkbox.allChecked} />
            </Pressable>
          )}
          {columns.map((c) => {
            if (!(sort && c.sortable)) {
              return (
                <View key={c.key} style={[CELL, { width: c.width }]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#111', textAlign: isRtl ? 'right' : 'left' }}>{c.title}</Text>
                </View>
              );
            }
            const active = sort.key === c.key;
            const arrow = active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕';
            return (
              <Pressable
                key={c.key}
                onPress={() => sort.onPress(c.key)}
                style={[CELL, { width: c.width }]}
                accessibilityRole="button"
                accessibilityLabel={`${c.title}${active ? (sort.dir === 'asc' ? (isRtl ? ', ממוין עולה' : ', sorted ascending') : (isRtl ? ', ממוין יורד' : ', sorted descending')) : ''}`}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#2E86FF' : '#111', textAlign: isRtl ? 'right' : 'left' }}>
                  {c.title}<Text style={{ color: active ? '#2E86FF' : '#B9C6E8' }}>{arrow}</Text>
                </Text>
              </Pressable>
            );
          })}
        </View>
        {rows.map((item, i) => {
          const selected = isRowSelected?.(item) ?? checkbox?.checked(item) ?? false;
          const press = onRowPress ?? checkbox?.onToggle;
          return (
            <Pressable
              key={keyOf(item)}
              onPress={press ? () => press(item) : undefined}
              disabled={!press}
              style={{
                flexDirection: row, borderBottomWidth: i === rows.length - 1 ? 0 : 1, borderColor: '#EEF2FB',
                backgroundColor: selected ? '#EAF2FF' : i % 2 ? '#FAFBFF' : '#fff',
              }}
              accessibilityRole={checkbox ? 'checkbox' : press ? 'button' : undefined}
              accessibilityState={checkbox ? { checked: selected } : undefined}
            >
              {checkbox && (
                <View style={[CELL, { width: 44 }]}>
                  <Box on={checkbox.checked(item)} />
                </View>
              )}
              {columns.map((c) => (
                <View key={c.key} style={[CELL, { width: c.width }]}>{c.render(item)}</View>
              ))}
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}
