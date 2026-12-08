// components/modals/AdminProfileDetailsModal.tsx
//
// system_admin: fill in / correct a user's personal details (names, phone,
// gender, student ID) from the admin Users list, with what's missing
// highlighted. Mobile counterpart of web/app/admin/panel/ProfileDetailsSection.tsx.
// Loads/saves through /api/admin/users/:id/profile-fields — the phone lives
// server-only (users/{uid}/private/contact), never on the readable profile.
// Faculty/major/degree/year stay in EditUserModal (role-update).

import React, { useEffect, useState } from 'react';
import { Modal, View, Text, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import { EmailsSection } from '@/components/EmailsSection';
import { ap, palette } from '@/constants/theme';
import { profileFieldLabel, suggestNamesFromDisplayName, type ProfileField } from '@/constants/profileFields';
import type { Lang } from '../i18n';

type Form = { displayNameHe: string; displayNameEn: string; phoneNumber: string; gender: '' | 'male' | 'female'; studentId: string };

interface Props {
  userId: string | null;
  userLabel?: string;
  /** Prefills an empty Hebrew/English name (still saved explicitly). */
  displayName?: string;
  lang: Lang;
  isRtl: boolean;
  onClose: () => void;
  /** After a save, with the user's remaining missing fields. */
  onSaved?: (userId: string, missing: ProfileField[]) => void;
}

export function AdminProfileDetailsModal({ userId, userLabel, displayName, lang, isRtl, onClose, onSaved }: Props) {
  const he = lang === 'he';
  const align = isRtl ? 'right' : 'left';
  const [initial, setInitial] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [missing, setMissing] = useState<ProfileField[]>([]);
  const [isStudent, setIsStudent] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setInitial(null);
    setForm(null);
    setLoadError('');
    setError('');
    setSaved(false);
    apiClient
      .get(`/api/admin/users/${encodeURIComponent(userId)}/profile-fields`)
      .then((res) => {
        if (cancelled) return;
        const v = res.data.values;
        const f: Form = { displayNameHe: v.displayNameHe ?? '', displayNameEn: v.displayNameEn ?? '', phoneNumber: v.phoneNumber ?? '', gender: v.gender ?? '', studentId: v.studentId ?? '' };
        setInitial(f);
        const sug = suggestNamesFromDisplayName(displayName);
        setForm({ ...f, displayNameHe: f.displayNameHe || sug.he, displayNameEn: f.displayNameEn || sug.en });
        setMissing(res.data.missing ?? []);
        setIsStudent(!!res.data.isStudent);
      })
      .catch((err: any) => !cancelled && setLoadError(err?.response?.data?.message || (he ? 'טעינת הפרטים נכשלה' : 'Failed to load details')));
    return () => { cancelled = true; };
  }, [userId, he, displayName]);

  const dirty: Record<string, string> = {};
  if (form && initial) {
    (Object.keys(form) as (keyof Form)[]).forEach((k) => {
      if (!isStudent && (k === 'gender' || k === 'studentId')) return;
      const now = form[k].trim();
      if (now !== initial[k].trim()) {
        // Clearing is allowed for the phone only.
        if (now === '' && k !== 'phoneNumber') return;
        dirty[k] = now;
      }
    });
  }
  const hasChanges = Object.keys(dirty).length > 0;

  const save = async () => {
    if (!userId || !form) return;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await apiClient.put(`/api/admin/users/${encodeURIComponent(userId)}/profile-fields`, dirty);
      setMissing(res.data.missing ?? []);
      setInitial(form);
      setSaved(true);
      onSaved?.(userId, res.data.missing ?? []);
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const isMissing = (f: ProfileField) => missing.includes(f);
  const label = (f: ProfileField) => (
    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface }}>{profileFieldLabel(f, lang)}</Text>
      {isMissing(f) && <Text style={{ fontSize: 10, fontWeight: '700', color: '#92400E', backgroundColor: palette.warningBg, borderRadius: 8, paddingHorizontal: 6 }}>{he ? 'חסר' : 'missing'}</Text>}
    </View>
  );
  const input = (f: ProfileField, dir: 'rtl' | 'ltr') => ({
    borderWidth: 1, borderColor: isMissing(f) ? palette.warning : ap.outlineVariant, borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: ap.onSurface, backgroundColor: '#fff',
    textAlign: (dir === 'rtl' ? 'right' : 'left') as 'right' | 'left', writingDirection: dir,
  });
  const adminFormFields = missing.filter((f) => ['facultyId', 'major', 'degreeType', 'yearOfStudy'].includes(f));

  return (
    <Modal visible={!!userId} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '90%' }}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: ap.onSurface, textAlign: align }}>{he ? 'פרטים אישיים' : 'Personal details'}</Text>
            {!!userLabel && <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>{userLabel}</Text>}

            {loadError ? (
              <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{loadError}</Text>
            ) : !form ? (
              <Text style={{ color: ap.onSurfaceVariant, textAlign: align }}>{he ? 'טוען…' : 'Loading…'}</Text>
            ) : (
              <>
                <View>{label('displayNameHe')}<TextInput accessibilityLabel={profileFieldLabel('displayNameHe', lang)} value={form.displayNameHe} onChangeText={(v) => setForm({ ...form, displayNameHe: v })} style={input('displayNameHe', 'rtl')} /></View>
                <View>{label('displayNameEn')}<TextInput accessibilityLabel={profileFieldLabel('displayNameEn', lang)} value={form.displayNameEn} autoCapitalize="words" onChangeText={(v) => setForm({ ...form, displayNameEn: v })} style={input('displayNameEn', 'ltr')} /></View>
                <View>{label('phoneNumber')}<TextInput accessibilityLabel={profileFieldLabel('phoneNumber', lang)} value={form.phoneNumber} keyboardType="phone-pad" placeholder="050-1234567" onChangeText={(v) => setForm({ ...form, phoneNumber: v })} style={input('phoneNumber', 'ltr')} /></View>
                {isStudent && (
                  <View>{label('studentId')}<TextInput accessibilityLabel={profileFieldLabel('studentId', lang)} value={form.studentId} keyboardType="number-pad" onChangeText={(v) => setForm({ ...form, studentId: v })} style={input('studentId', 'ltr')} /></View>
                )}
                {isStudent && (
                  <View>
                    {label('gender')}
                    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8 }}>
                      {(['male', 'female'] as const).map((g) => {
                        const selected = form.gender === g;
                        return (
                          <Pressable key={g} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => setForm({ ...form, gender: g })}
                            style={{ flex: 1, borderWidth: 1, borderColor: selected ? ap.primary : isMissing('gender') ? palette.warning : ap.outlineVariant, backgroundColor: selected ? ap.primary : '#fff', borderRadius: 8, paddingVertical: 10, alignItems: 'center' }}>
                            <Text style={{ fontSize: 14, color: selected ? ap.onPrimary : ap.onSurface }}>{g === 'male' ? (he ? 'זכר' : 'Male') : (he ? 'נקבה' : 'Female')}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}
                {adminFormFields.length > 0 && (
                  <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>
                    {he ? 'חסרים גם: ' : 'Also missing: '}{adminFormFields.map((f) => profileFieldLabel(f, lang)).join(', ')}
                    {he ? ' — נקבעים בכפתור "ערוך".' : ' — set these with "Edit".'}
                  </Text>
                )}
              </>
            )}

            {!!error && <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{error}</Text>}
            {saved && !error && <Text style={{ color: palette.success, textAlign: align }}>{he ? 'הפרטים נשמרו' : 'Details saved'}</Text>}

            {!!userId && <EmailsSection adminUserId={userId} lang={lang} isRtl={isRtl} />}

            <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 10, marginTop: 6 }}>
              <Pressable accessibilityRole="button" onPress={save} disabled={!hasChanges || saving} style={{ flex: 1, backgroundColor: ap.primary, borderRadius: 10, paddingVertical: 12, alignItems: 'center', opacity: !hasChanges || saving ? 0.5 : 1 }}>
                <Text style={{ color: ap.onPrimary, fontWeight: '700' }}>{saving ? (he ? 'שומר…' : 'Saving…') : he ? 'שמור פרטים' : 'Save details'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={onClose} style={{ flex: 1, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, paddingVertical: 12, alignItems: 'center' }}>
                <Text style={{ color: ap.onSurface }}>{he ? 'סגירה' : 'Close'}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
