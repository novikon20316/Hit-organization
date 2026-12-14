// components/ConfirmDetailsOverlay.tsx
//
// Mobile port of web/components/ConfirmDetailsGate.tsx. A user record made
// before the person ever signed in — from the student roster upload (server
// services/placeholderUsers.ts) — has isValidated: false. On first sign-in
// this full-screen modal shows the details it was made with and asks the
// person to confirm them (POST /api/users/me/confirm-details → isValidated:
// true). Mounted once in app/_layout.tsx; waits until the person is past
// sign-in / 2FA / password-change screens.

import React, { useEffect, useState } from 'react';
import { Modal, View, Text, TextInput, Pressable, ScrollView, ActivityIndicator, StyleSheet } from 'react-native';
import { usePathname } from 'expo-router';
import { onAuthStateChanged } from 'firebase/auth';
import { apiClient } from '@/src/api/apiClient';
import { auth } from '@/src/firebase/firebase';
import { logoutUser } from '@/firebase/authService';
import { roleLabel, type AppRole } from './i18n';

interface ConfirmDetails {
  needsConfirmation: boolean;
  language: 'he' | 'en';
  isStaff: boolean;
  displayNameHe: string;
  displayNameEn: string;
  editableNames: boolean;
  email: string;
  studentId: string | null;
  facultyLabelHe: string | null;
  degreeType: string | null;
  programLabelHe: string | null;
  roles: string[];
  projects: Array<{ id: string; titleHe: string; titleEn: string; projectType: string | null; supervisorName: string | null; role: 'student' | 'supervisor' | 'secondary_supervisor' }>;
}

const HIDDEN_SEGMENTS = ['login', 'signup', 'verify2fa', 'setup2fa', 'changePassword', 'completeProfile', 'forgotPassword'];

export function ConfirmDetailsOverlay() {
  const pathname = usePathname() ?? '';
  const [uid, setUid] = useState<string | null>(auth.currentUser?.uid ?? null);
  const [details, setDetails] = useState<{ uid: string; data: ConfirmDetails } | null>(null);
  const [nameHe, setNameHe] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);

  useEffect(() => onAuthStateChanged(auth, (u) => setUid(u?.uid ?? null)), []);

  const hiddenHere = !pathname || pathname === '/' || HIDDEN_SEGMENTS.some((s) => pathname.includes(s));

  useEffect(() => {
    if (!uid || hiddenHere) return;
    if (details?.uid === uid) return;
    let cancelled = false;
    apiClient
      .get<ConfirmDetails>('/api/users/me/confirm-details')
      .then((res) => {
        if (cancelled || auth.currentUser?.uid !== uid) return;
        setDetails({ uid, data: res.data });
        setNameHe(res.data.displayNameHe);
        setNameEn(res.data.displayNameEn);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [uid, hiddenHere, details?.uid]);

  const d = details && details.uid === uid ? details.data : null;
  const visible = !!d && d.needsConfirmation && !hiddenHere;
  if (!visible || !d) return null;

  const he = d.language !== 'en';
  const confirm = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiClient.post('/api/users/me/confirm-details', d.editableNames ? { displayNameHe: nameHe, displayNameEn: nameEn } : {});
      setDetails({ uid: uid!, data: { ...d, needsConfirmation: false } });
    } catch (err: any) {
      setError(err?.response?.data?.error || (he ? 'האישור נכשל. נסו שוב.' : 'Could not confirm. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const align = { textAlign: he ? 'right' : 'left' } as const;
  const row = (label: string, value: string | null | undefined) => value ? (
    <View style={[styles.row, { flexDirection: he ? 'row-reverse' : 'row' }]} key={label}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, align]}>{value}</Text>
    </View>
  ) : null;
  const degreeLabel = d.degreeType === 'masters' ? (he ? 'תואר שני' : "Master's") : d.degreeType === 'bachelors' ? (he ? 'תואר ראשון' : "Bachelor's") : null;
  const kindLabel = (t: string | null) => t === 'thesis' ? (he ? 'תזה' : 'Thesis') : (he ? 'פרויקט' : 'Project');

  return (
    <Modal visible animationType="slide" onRequestClose={() => undefined}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.title, align]}>{he ? 'אישור פרטים' : 'Confirm your details'}</Text>
        <Text style={[styles.subtitle, align]}>
          {he
            ? 'החשבון שלך נוצר במערכת עוד לפני שנכנסת אליה, לפי הרשימות של המכללה. נא לבדוק שהפרטים נכונים ולאשר.'
            : 'Your account was set up before you first signed in, from the college lists. Please check these details are right and confirm.'}
        </Text>

        <View style={styles.card}>
          {d.editableNames ? (
            <>
              <Text style={[styles.label, align]}>{he ? 'שם מלא בעברית' : 'Full name (Hebrew)'}</Text>
              <TextInput value={nameHe} onChangeText={setNameHe} editable={!d.displayNameHe} style={[styles.input, align]} accessibilityLabel={he ? 'שם מלא בעברית' : 'Full name (Hebrew)'} />
              <Text style={[styles.label, align]}>{he ? 'שם מלא באנגלית' : 'Full name (English)'}</Text>
              <TextInput value={nameEn} onChangeText={setNameEn} editable={!d.displayNameEn} style={styles.input} accessibilityLabel={he ? 'שם מלא באנגלית' : 'Full name (English)'} />
            </>
          ) : row(he ? 'שם' : 'Name', he ? d.displayNameHe : (d.displayNameEn || d.displayNameHe))}
          {row(he ? 'אימייל' : 'Email', d.email)}
          {row(he ? 'תעודת זהות' : 'ID number', d.studentId)}
          {row(he ? 'פקולטה' : 'Faculty', d.facultyLabelHe)}
          {row(he ? 'תואר' : 'Degree', d.programLabelHe ?? degreeLabel)}
          {d.isStaff ? row(he ? 'תפקיד' : 'Role', d.roles.filter((r) => r !== 'student').map((r) => roleLabel(r as AppRole, he ? 'he' : 'en')).join(', ')) : null}
        </View>

        {d.projects.length > 0 && (
          <View style={styles.card}>
            <Text style={[styles.sectionTitle, align]}>{he ? 'פרויקטים / תזות' : 'Projects / theses'}</Text>
            {d.projects.map((p) => (
              <View key={p.id} style={styles.project}>
                <Text style={[styles.value, align]}>{kindLabel(p.projectType)}: {he ? (p.titleHe || p.titleEn) : (p.titleEn || p.titleHe)}</Text>
                {p.supervisorName ? <Text style={[styles.label, align]}>{he ? 'מנחה' : 'Supervisor'}: {p.supervisorName}</Text> : null}
                {p.role !== 'student' ? (
                  <Text style={[styles.label, align]}>
                    {he ? 'התפקיד שלך: ' : 'Your role: '}
                    {p.role === 'supervisor' ? (he ? 'מנחה' : 'Supervisor') : (he ? 'מנחה שני/ה' : 'Second supervisor')}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        )}

        {wrong && (
          <Text style={[styles.notice, align]}>
            {he
              ? 'אם משהו בפרטים אינו נכון, נא לפנות לרכז/ת הפקולטה כדי שיתקנו אותו. אפשר לאשר אחרי התיקון.'
              : "If anything here is wrong, please contact your faculty coordinator to correct it. You can confirm once it's fixed."}
          </Text>
        )}
        {error ? <Text style={[styles.error, align]} accessibilityRole="alert">{error}</Text> : null}

        <Pressable onPress={confirm} disabled={saving} style={[styles.primary, saving && { opacity: 0.6 }]} accessibilityRole="button">
          {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{he ? 'הפרטים נכונים — אישור' : 'These details are correct'}</Text>}
        </Pressable>
        <Pressable onPress={() => setWrong(true)} style={styles.secondary} accessibilityRole="button">
          <Text style={styles.secondaryText}>{he ? 'יש טעות בפרטים' : 'Something is wrong'}</Text>
        </Pressable>
        <Pressable onPress={() => logoutUser()} style={styles.secondary} accessibilityRole="button">
          <Text style={styles.secondaryText}>{he ? 'התנתקות' : 'Sign out'}</Text>
        </Pressable>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, backgroundColor: '#F0F4FF', flexGrow: 1 },
  title: { fontSize: 22, fontWeight: '700', color: '#1A2B4C' },
  subtitle: { marginTop: 6, fontSize: 14, color: '#5B6B88' },
  card: { marginTop: 16, backgroundColor: '#fff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E1E7F5' },
  row: { justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#EEF1F8', gap: 12 },
  label: { fontSize: 13, color: '#5B6B88', marginTop: 4 },
  value: { fontSize: 14, fontWeight: '600', color: '#1A2B4C', flexShrink: 1 },
  input: { borderWidth: 1, borderColor: '#D5DCEB', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginTop: 4, marginBottom: 8, color: '#1A2B4C', backgroundColor: '#FAFBFF' },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#1A2B4C', marginBottom: 6 },
  project: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#EEF1F8' },
  notice: { marginTop: 16, padding: 12, borderRadius: 8, backgroundColor: '#FFF7E6', color: '#5B4300', fontSize: 14 },
  error: { marginTop: 12, color: '#C62828', fontSize: 14 },
  primary: { marginTop: 20, backgroundColor: '#2E86FF', borderRadius: 24, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  secondary: { marginTop: 10, borderRadius: 24, paddingVertical: 12, alignItems: 'center', borderWidth: 1, borderColor: '#D5DCEB' },
  secondaryText: { color: '#5B6B88', fontWeight: '600', fontSize: 14 },
});
