// app/staff-ranks.tsx
// Shared by the administrative coordinator and every role above it: the
// academic title and rank of the supervisors in their faculties. Mirrors
// web's app/staff-ranks/page.tsx; the server (services/staffRankEdit.ts)
// decides who is listed and who may be edited.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '@/src/api/apiClient';
import { facultyLabel, type FacultyId, type Lang } from '@/components/i18n';
import {
  hasThesisRankRule, STAFF_RANK_LABELS, STAFF_TITLE_LABELS, THESIS_RANK_NOTE, type StaffRank, type StaffRankRow, type StaffTitle,
} from '@/constants/staffRank';
import { ScreenTopBar } from '@/components/ScreenTopBar';
import { useScreenLang } from '@/hooks/useScreenLang';

export default function StaffRanksScreen() {
  const [lang, setLang] = useScreenLang();
  const he = lang === 'he';
  const [rows, setRows] = useState<StaffRankRow[] | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get('/api/admin/staff-ranks');
      setRows(res.data?.staff ?? []);
      setError('');
    } catch (err: any) {
      setError(err?.response?.data?.message ?? (he ? 'הטעינה נכשלה' : 'Failed to load'));
    } finally {
      setRefreshing(false);
    }
  }, [he]);
  useEffect(() => { load(); }, [load]);

  const words = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => (!onlyMissing || !r.academicRank)
    && (!words || `${r.displayName} ${r.displayNameEn} ${r.email}`.toLowerCase().includes(words)));
  const align = he && styles.right;

  return (
    <SafeAreaView style={styles.screen}>
      <ScreenTopBar lang={lang} onToggleLang={() => setLang(he ? 'en' : 'he')} />
      <FlatList
        data={shown}
        keyExtractor={(r) => `${r.id}:${r.academicTitle}:${r.academicRank}`}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[styles.h1, align]}>{he ? 'תארים ודרגות סגל' : 'Staff Titles & Ranks'}</Text>
            <Text style={[styles.sub, align]}>{he ? 'התואר והדרגה של המנחים בפקולטה שלך' : 'The title and rank of the supervisors in your faculty'}</Text>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={he ? 'חיפוש לפי שם או דוא"ל' : 'Search by name or email'}
              placeholderTextColor="#6B7280"
              accessibilityLabel={he ? 'חיפוש לפי שם או דוא"ל' : 'Search by name or email'}
              autoCapitalize="none"
              style={[styles.search, align]}
            />
            <Pressable
              onPress={() => setOnlyMissing((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: onlyMissing }}
              style={[styles.option, onlyMissing && styles.optionOn, he ? styles.selfEnd : styles.selfStart]}
            >
              <Text style={[styles.optionText, onlyMissing && styles.optionTextOn]}>{onlyMissing ? '☑ ' : '☐ '}{he ? 'רק ללא דרגה רשומה' : 'Only without a recorded rank'}</Text>
            </Pressable>
            {(rows ?? []).some((r) => hasThesisRankRule(r.facultyId)) && (
              <Text style={[styles.note, align]}>⚠️ {THESIS_RANK_NOTE[lang]} {he ? 'מנחה ללא דרגה רשומה אינו/ה מוגבל/ת.' : 'A supervisor with no recorded rank is not limited.'}</Text>
            )}
            {!!error && <Text style={[styles.error, align]}>{error}</Text>}
          </View>
        }
        ListEmptyComponent={rows
          ? <Text style={styles.empty}>{he ? 'אין מנחים להצגה.' : 'No supervisors to show.'}</Text>
          : error ? null : <ActivityIndicator size="large" color="#2E86FF" />}
        renderItem={({ item }) => (
          <StaffRankItem
            row={item}
            lang={lang}
            onSaved={(saved) => setRows((prev) => prev?.map((x) => (x.id === item.id ? { ...x, ...saved } : x)) ?? null)}
          />
        )}
      />
    </SafeAreaView>
  );
}

function StaffRankItem({ row, lang, onSaved }: {
  row: StaffRankRow; lang: Lang; onSaved: (saved: { academicTitle: StaffTitle; academicRank: StaffRank }) => void;
}) {
  const he = lang === 'he';
  const [title, setTitle] = useState(row.academicTitle);
  const [rank, setRank] = useState(row.academicRank);
  const [saving, setSaving] = useState(false);
  const changed = title !== row.academicTitle || rank !== row.academicRank;
  const align = he && styles.right;
  const name = (he ? row.displayName : row.displayNameEn) || row.email;

  const save = async (confirm: boolean) => {
    setSaving(true);
    try {
      const res = await apiClient.put(`/api/admin/staff-ranks/${row.id}`, { academicTitle: title, academicRank: rank, confirm });
      onSaved(res.data);
    } catch (err: any) {
      const data = err?.response?.data;
      if (data?.code === 'THESES_AFFECTED') {
        Alert.alert(he ? 'שימו לב' : 'Notice', data.message, [
          { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
          { text: he ? 'לשמור בכל זאת' : 'Save anyway', onPress: () => save(true) },
        ]);
      } else Alert.alert(he ? 'שגיאה' : 'Error', data?.message ?? (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const options = <K extends string>(label: string, map: Record<K, Record<Lang, string>>, selected: K | null, pick: (key: K) => void) => (
    <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel={`${label} — ${name}`}>
      <Text style={[styles.label, align]}>{label}{selected ? '' : he ? ' · לא רשום' : ' · Not recorded'}</Text>
      <View style={[styles.options, he && styles.reverse]}>
        {(Object.keys(map) as K[]).map((key) => (
          <Pressable
            key={key}
            onPress={() => pick(key)}
            disabled={!row.canEdit || saving}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === key, disabled: !row.canEdit || saving }}
            style={[styles.option, selected === key && styles.optionOn, !row.canEdit && styles.dim]}
          >
            <Text style={[styles.optionText, selected === key && styles.optionTextOn]}>{map[key][lang]}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );

  return (
    <View style={styles.card}>
      <Text style={[styles.name, align]}>{name}</Text>
      <Text style={[styles.meta, align]}>{facultyLabel(row.facultyId as FacultyId, lang)} · {row.email}</Text>
      {options(he ? 'תואר' : 'Title', STAFF_TITLE_LABELS, title, setTitle)}
      {options(he ? 'דרגה' : 'Rank', STAFF_RANK_LABELS, rank, setRank)}
      {!row.canEdit && <Text style={[styles.meta, align]}>{he ? '🔒 רק מנהל/ת מערכת יכול/ה לשנות.' : '🔒 Only a system admin can change this.'}</Text>}
      {changed && (
        <Pressable onPress={() => save(false)} disabled={!title || !rank || saving} accessibilityRole="button" style={[styles.save, (!title || !rank || saving) && styles.dim]}>
          {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.saveText}>{he ? 'שמירה' : 'Save'}</Text>}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F7F8FA' },
  list: { padding: 16, gap: 10 },
  header: { gap: 8, marginBottom: 4 },
  h1: { fontSize: 20, fontWeight: '700', color: '#1A1F36' },
  sub: { fontSize: 13, color: '#6B7280' },
  search: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#1A1F36' },
  note: { fontSize: 12, lineHeight: 18, color: '#1A1F36', backgroundColor: '#fff', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 8, padding: 10 },
  error: { color: '#B91C1C', fontSize: 13 },
  empty: { textAlign: 'center', color: '#6B7280', marginTop: 24 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E5E7EB' },
  name: { fontSize: 15, fontWeight: '600', color: '#1A1F36' },
  meta: { fontSize: 12, color: '#6B7280', marginTop: 3 },
  field: { marginTop: 10 },
  label: { fontSize: 12, color: '#6B7280', marginBottom: 6 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  reverse: { flexDirection: 'row-reverse' },
  right: { textAlign: 'right' },
  selfStart: { alignSelf: 'flex-start' },
  selfEnd: { alignSelf: 'flex-end' },
  option: { borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  optionOn: { borderColor: '#1D4ED8', backgroundColor: '#EFF6FF' },
  optionText: { fontSize: 13, color: '#1A1F36' },
  optionTextOn: { fontWeight: '700', color: '#1D4ED8' },
  save: { marginTop: 12, backgroundColor: '#1D4ED8', borderRadius: 20, paddingVertical: 10, alignItems: 'center' },
  saveText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  dim: { opacity: 0.5 },
});
