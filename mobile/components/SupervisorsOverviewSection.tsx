// components/SupervisorsOverviewSection.tsx
// "Supervisors" tab (grad school head, program head): every supervisor in
// scope, how many students now and before, and who — mirrors web's
// components/staff/SupervisorsOverviewTab.tsx (server
// supervisorsOverviewController.ts). Tapping a student opens the student page.

import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { apiClient } from '../src/api/apiClient';
import { compareByLastName, nameMatches, contactMatches } from '../utils/personName';
import { ap } from '../constants/theme';

interface SupervisedStudent {
  id: string; name: string; projectId: string; projectTitleHe: string; projectTitleEn: string;
  kind: 'thesis' | 'project'; supervisorRole: 'primary' | 'secondary'; current: boolean;
  left: 'withdrew' | 'stopped_studies' | null;
}
interface Supervisor {
  id: string; name: string; email: string; isActive: boolean;
  currentCount: number; pastCount: number; students: SupervisedStudent[];
}

export default function SupervisorsOverviewSection({ lang, isRtl }: { lang: 'he' | 'en'; isRtl: boolean }) {
  const router = useRouter();
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [supervisors, setSupervisors] = useState<Supervisor[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/api/project-coordinator/supervisors-overview')
      .then((res: any) => { if (!cancelled) setSupervisors(res.data?.supervisors ?? []); })
      .catch((err: any) => { if (!cancelled) setError(err?.response?.data?.message || (he ? 'טעינת המנחים נכשלה' : 'Failed to load supervisors')); });
    return () => { cancelled = true; };
  }, [he]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (supervisors ?? [])
      .filter((s) => !onlyCurrent || s.currentCount > 0)
      .filter((s) => !q || nameMatches(s.name, q) || contactMatches(q, s.email) || s.students.some((st) => nameMatches(st.name, q)))
      .sort((a, b) => compareByLastName(a.name, b.name));
  }, [supervisors, search, onlyCurrent]);

  if (error) return <Text style={{ color: '#EF4444', fontSize: 13 }}>{error}</Text>;
  if (!supervisors) return <ActivityIndicator style={{ marginTop: 16 }} />;

  const leftLabel = (left: string | null) =>
    left === 'withdrew' ? (he ? 'פרש/ה' : 'withdrew') : left === 'stopped_studies' ? (he ? 'הפסיק/ה לימודים' : 'stopped studies') : '';

  return (
    <View>
      <TextInput
        accessibilityLabel={he ? 'חיפוש מנחה או סטודנט...' : 'Search supervisor or student...'}
        placeholder={he ? 'חיפוש מנחה או סטודנט...' : 'Search supervisor or student...'}
        value={search}
        onChangeText={setSearch}
        textAlign={isRtl ? 'right' : 'left'}
        style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, backgroundColor: '#fff', marginBottom: 8 }}
      />
      <Pressable
        onPress={() => setOnlyCurrent((v) => !v)}
        style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5, marginBottom: 10, borderColor: onlyCurrent ? ap.primary : ap.outlineVariant, backgroundColor: onlyCurrent ? ap.primary : 'transparent' }}
        accessibilityRole="button"
        accessibilityState={{ selected: onlyCurrent }}
      >
        <Text style={{ fontSize: 12, fontWeight: '600', color: onlyCurrent ? '#fff' : ap.onSurface }}>{he ? 'מנחים כעת בלבד' : 'Supervising now only'}</Text>
      </Pressable>
      {shown.length === 0 ? (
        <Text style={[{ fontSize: 13, color: ap.onSurfaceVariant }, align]}>{he ? 'אין מנחים להצגה' : 'No supervisors to show'}</Text>
      ) : shown.map((sv) => {
        const expanded = open === sv.id;
        return (
          <View key={sv.id} style={{ backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: ap.outlineVariant, padding: 12, marginBottom: 8 }}>
            <Pressable onPress={() => setOpen(expanded ? null : sv.id)} accessibilityRole="button" accessibilityState={{ expanded }}>
              <Text style={[{ fontSize: 14, fontWeight: '700', color: ap.onSurface }, align]}>
                👨‍🏫 {sv.name}{!sv.isActive ? (he ? '  (מושבת)' : '  (inactive)') : ''}
              </Text>
              <Text style={[{ fontSize: 12, color: ap.onSurfaceVariant, marginTop: 2 }, align]}>
                {he ? `מנחה כעת: ${sv.currentCount} · הנחה בעבר: ${sv.pastCount}` : `Now: ${sv.currentCount} · Before: ${sv.pastCount}`}
                {'  '}{expanded ? '▲' : '▼'}
              </Text>
            </Pressable>
            {expanded && sv.students.map((st) => (
              <Pressable
                key={`${st.projectId}-${st.id}`}
                onPress={() => router.push(`/administrative_coordinator/students/${st.id}` as any)}
                style={{ paddingVertical: 6, borderTopWidth: 1, borderTopColor: ap.outlineVariant, marginTop: 6 }}
                accessibilityRole="button"
              >
                <Text style={[{ fontSize: 13, fontWeight: '600', color: ap.primary }, align]}>{st.name}</Text>
                <Text style={[{ fontSize: 11, color: ap.onSurfaceVariant }, align]}>
                  {st.kind === 'thesis' ? (he ? 'תזה' : 'Thesis') : (he ? 'פרויקט' : 'Project')}
                  {' · '}{st.current ? (he ? 'כעת' : 'now') : (he ? 'בעבר' : 'before')}
                  {st.supervisorRole === 'secondary' ? (he ? ' · מנחה משני/ה' : ' · co-supervisor') : ''}
                  {leftLabel(st.left) ? ` · ${leftLabel(st.left)}` : ''}
                </Text>
              </Pressable>
            ))}
          </View>
        );
      })}
    </View>
  );
}
