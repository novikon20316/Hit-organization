// components/NumberDetailsModal.tsx
// The list behind a number card on a staff dashboard. The caller builds the
// rows from the same data the number was counted from, one row per thing
// counted, so the two always agree. Mirrors web's
// components/dashboard/NumberDetailsModal.tsx.

import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ap } from '../constants/theme';
import { compareByLastName, nameMatches } from '../utils/personName';
import type { Lang } from './i18n';
import DataTable, { Cell } from './ui/DataTable';

export interface NumberDetailRow {
  key: string;
  students: Array<{ id: string; name: string }>;
  topic: string;
  supervisor: string;
  milestone: string;
  daysInStage: number | null;
  /** What this card is about: the late milestones, the defense date... */
  extra?: string;
  /** Sorts by this first (smallest first); by last name without it. */
  order?: number;
}

export default function NumberDetailsModal({ title, rows, extraLabel, lang, onOpenStudent, onClose }: {
  title: string;
  rows: NumberDetailRow[];
  /** Heading of the `extra` column; no column without it. */
  extraLabel?: string;
  lang: Lang;
  /** Omit for a role that may not open the student page: plain names. */
  onOpenStudent?: (studentId: string) => void;
  onClose: () => void;
}) {
  const isRtl = lang === 'he';
  const [search, setSearch] = useState('');
  const shown = useMemo(() => {
    const q = search.trim();
    const name = (r: NumberDetailRow) => r.students[0]?.name ?? '';
    return rows
      .filter((r) => !q || r.students.some((s) => nameMatches(s.name, q)) || nameMatches(r.supervisor, q) || nameMatches(r.topic, q))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)
        || Number(!name(a)) - Number(!name(b)) || compareByLastName(name(a), name(b)));
  }, [rows, search]);
  const placeholder = isRtl ? 'חיפוש סטודנט, מנחה או נושא...' : 'Search student, supervisor or topic...';
  const text = (key: string, heTitle: string, enTitle: string, width: number, value: (r: NumberDetailRow) => string | number | null | undefined) => ({
    key, title: isRtl ? heTitle : enTitle, width,
    render: (r: NumberDetailRow) => <Cell isRtl={isRtl}>{value(r) ?? '—'}</Cell>,
  });

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: ap.surface }}>
        <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 }}>
          <Text accessibilityRole="header" style={{ flex: 1, fontSize: 17, fontWeight: '700', color: ap.onSurface, textAlign: isRtl ? 'right' : 'left' }}>{title} · {rows.length}</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={isRtl ? 'סגור' : 'Close'} hitSlop={12}>
            <Text style={{ fontSize: 20, color: ap.onSurfaceVariant }}>✕</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {rows.length > 0 && (
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={placeholder}
              accessibilityLabel={placeholder}
              style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 12, fontSize: 14, color: ap.onSurface, textAlign: isRtl ? 'right' : 'left' }}
            />
          )}
          <DataTable<NumberDetailRow>
            isRtl={isRtl}
            rows={shown}
            keyOf={(r) => r.key}
            emptyText={isRtl ? '📭 אין מה להציג' : '📭 Nothing to show'}
            columns={[
              {
                key: 'students', title: isRtl ? 'סטודנט/ית' : 'Student', width: 150,
                render: (r) => (r.students.length === 0
                  ? <Cell isRtl={isRtl} muted>{isRtl ? 'אין סטודנטים רשומים' : 'No enrolled students'}</Cell>
                  : (
                    <>
                      {r.students.map((s) => (!onOpenStudent ? <Cell key={s.id} isRtl={isRtl} bold>{s.name || '—'}</Cell> : (
                        <Pressable key={s.id} onPress={() => onOpenStudent(s.id)} accessibilityRole="link" hitSlop={4}>
                          <Text style={{ fontSize: 13, fontWeight: '700', color: ap.primary, textAlign: isRtl ? 'right' : 'left' }}>{s.name || '—'}</Text>
                        </Pressable>
                      )))}
                    </>
                  )),
              },
              // What the card is about comes early: the rest needs a sideways scroll.
              ...(extraLabel ? [text('extra', extraLabel, extraLabel, 170, (r) => r.extra || null)] : []),
              text('milestone', 'שלב נוכחי', 'Current stage', 130, (r) => r.milestone || null),
              text('daysInStage', 'ימים בשלב', 'Days in stage', 90, (r) => r.daysInStage),
              text('supervisor', 'מנחה', 'Supervisor', 125, (r) => r.supervisor || null),
              text('topic', 'נושא', 'Topic', 190, (r) => r.topic || null),
            ]}
          />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
