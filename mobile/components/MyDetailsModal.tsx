// components/MyDetailsModal.tsx
//
// The signed-in user's own personal details — fill in what's missing.
// Mobile port of web/components/MyDetailsModal.tsx + MissingDetailsPrompt.tsx.
// Server rules (server/src/services/profileFields.ts): phone and (students)
// gender the user may set/change; Hebrew/English name only while missing;
// student ID/faculty/major/degree/year are admin-only and only listed here.
// Saves through PUT /api/users/me/profile-fields (uid from the token) —
// except the phone: a new number is saved only after the user confirms it,
// gets a 5-digit SMS code and types it (POST /api/users/me/phone/*).
//
// useMyProfileFields() keeps one shared copy per signed-in user (module
// store), so every screen's TopBar can show the badge/banner without each
// refetching.

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Modal, View, Text, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform, Alert } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import { auth } from '@/src/firebase/firebase';
import { ap, palette } from '@/constants/theme';
import {
  profileFieldLabel, isSelfEditableField, suggestNamesFromDisplayName,
  type MyProfileFieldsResponse, type SelfEditableField, type ProfileField,
} from '@/constants/profileFields';
import type { Lang } from './i18n';
import { EmailsSection } from './EmailsSection';

// ── Shared store ────────────────────────────────────────────────────────────

let current: { uid: string; data: MyProfileFieldsResponse } | null = null;
let inFlight: string | null = null;
let bannerDismissed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function load(uid: string) {
  if (inFlight === uid || current?.uid === uid) return;
  inFlight = uid;
  apiClient
    .get<MyProfileFieldsResponse>('/api/users/me/profile-fields')
    .then((res) => {
      if (auth.currentUser?.uid === uid) {
        current = { uid, data: res.data };
        emit();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (inFlight === uid) inFlight = null;
    });
}

/** The caller's own profile-fields state (null until loaded / signed out). */
export function useMyProfileFields(): MyProfileFieldsResponse | null {
  const uid = auth.currentUser?.uid ?? null;
  useEffect(() => {
    if (uid) load(uid);
  }, [uid]);
  return useSyncExternalStore(subscribe, () => (current && current.uid === uid ? current.data : null));
}

/** Missing details the user can fill in themself. */
export function fillableMissing(data: MyProfileFieldsResponse | null): SelfEditableField[] {
  if (!data) return [];
  return data.missing.filter((f): f is SelfEditableField => isSelfEditableField(f) && data.editable.includes(f));
}

// ── Banner (under the TopBar) ───────────────────────────────────────────────

// TEMPORARY: the "missing details" banner and the count on the menu's
// My details item are off until users can actually fill everything (no SMS
// verification yet). My details still opens from the menu. Flip to restore.
export const SHOW_MISSING_DETAILS_NOTICE = false;

export function MissingDetailsBanner({ lang, isRtl, onOpen }: { lang: Lang; isRtl: boolean; onOpen: () => void }) {
  const he = lang === 'he';
  const data = useMyProfileFields();
  const dismissed = useSyncExternalStore(subscribe, () => bannerDismissed);
  const fillable = fillableMissing(data);
  if (!SHOW_MISSING_DETAILS_NOTICE || dismissed || fillable.length === 0) return null;
  const align = isRtl ? 'right' : 'left';
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel={he ? 'השלמת פרטים' : 'Complete your details'}
      style={{ marginHorizontal: 16, marginTop: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: palette.warningBorder, backgroundColor: palette.warningBg }}
    >
      <Text style={{ fontSize: 14, fontWeight: '700', color: ap.onSurface, textAlign: align }}>{he ? 'חסרים פרטים בפרופיל שלך' : 'Your profile is missing details'}</Text>
      <Text style={{ marginTop: 2, fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>{fillable.map((f) => profileFieldLabel(f, lang)).join(', ')}</Text>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginTop: 8 }}>
        <Pressable accessibilityRole="button" onPress={onOpen} style={{ backgroundColor: ap.primary, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
          <Text style={{ color: ap.onPrimary, fontSize: 13, fontWeight: '700' }}>{he ? 'השלמה עכשיו' : 'Complete now'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => { bannerDismissed = true; emit(); }} style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
          <Text style={{ color: ap.onSurfaceVariant, fontSize: 13 }}>{he ? 'מאוחר יותר' : 'Later'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ── Modal ───────────────────────────────────────────────────────────────────

type Form = { displayNameHe: string; displayNameEn: string; phoneNumber: string; gender: '' | 'male' | 'female' };

export function MyDetailsModal({ visible, onClose, lang, isRtl, displayName }: { visible: boolean; onClose: () => void; lang: Lang; isRtl: boolean; displayName?: string }) {
  const he = lang === 'he';
  const align = isRtl ? 'right' : 'left';
  const [state, setState] = useState<MyProfileFieldsResponse | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  // Phone confirmation: once the user says "yes, that's my number", a code
  // is sent and they type it here (phoneCodeFor = the number it was sent to).
  const [phoneCodeFor, setPhoneCodeFor] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [phoneSaved, setPhoneSaved] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setPhoneCodeFor(null);
    setCode('');
    setPhoneError('');
    setPhoneSaved(false);
    let cancelled = false;
    setLoadError('');
    setError('');
    setSaved(false);
    apiClient
      .get<MyProfileFieldsResponse>('/api/users/me/profile-fields')
      .then((res) => {
        if (cancelled) return;
        setState(res.data);
        // An empty, still-editable name starts from the display name.
        const v = res.data.values;
        const sug = suggestNamesFromDisplayName(displayName);
        setForm({
          ...v,
          displayNameHe: v.displayNameHe || (res.data.editable.includes('displayNameHe') ? sug.he : ''),
          displayNameEn: v.displayNameEn || (res.data.editable.includes('displayNameEn') ? sug.en : ''),
          gender: v.gender ?? '',
        });
      })
      .catch((err: any) => !cancelled && setLoadError(err?.response?.data?.message || (he ? 'טעינת הפרטים נכשלה' : 'Failed to load your details')));
    return () => { cancelled = true; };
  }, [visible, he, displayName]);

  const editable = new Set<SelfEditableField>(state?.editable ?? []);
  const missing = new Set<ProfileField>(state?.missing ?? []);
  const adminMissing = (state?.missing ?? []).filter((f) => !isSelfEditableField(f));

  const changes: Partial<Form> = {};
  if (state && form) {
    (['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender'] as const).forEach((k) => {
      if (!editable.has(k)) return;
      const now = form[k].trim();
      if (now && now !== (state.values[k] ?? '').toString().trim()) (changes as Record<string, string>)[k] = now;
    });
  }
  const hasChanges = Object.keys(changes).length > 0;
  // The phone never goes through the plain save — it needs the SMS code.
  const { phoneNumber: newPhone, ...otherChanges } = changes;

  const publish = (data: MyProfileFieldsResponse) => {
    const uid = auth.currentUser?.uid;
    if (uid) {
      current = { uid, data };
      emit();
    }
  };

  const sendCode = async (phone: string) => {
    setPhoneBusy(true);
    setPhoneError('');
    try {
      await apiClient.post('/api/users/me/phone/request-code', { phoneNumber: phone });
      setCode('');
      setPhoneCodeFor(phone);
    } catch (err: any) {
      setPhoneError(err?.response?.data?.message || (he ? 'שליחת הקוד נכשלה' : 'Failed to send the code'));
    } finally {
      setPhoneBusy(false);
    }
  };

  /** "Are you sure your number is …?" — Yes sends the code. */
  const askPhone = (phone: string) => {
    setPhoneSaved(false);
    setPhoneError('');
    Alert.alert(
      he ? 'אימות מספר טלפון' : 'Confirm your phone number',
      he
        ? `האם את/ה בטוח/ה שמספר הטלפון שלך הוא ${phone}?\nהמערכת תשלח אליך SMS עם קוד אימות בן 5 ספרות.`
        : `Are you sure your phone number is ${phone}?\nThe system will send you an SMS with a 5-digit confirmation code.`,
      [
        { text: he ? 'לא, ביטול' : 'No, cancel', style: 'cancel', onPress: () => cancelPhone() },
        { text: he ? 'כן, שלחו קוד' : 'Yes, send a code', onPress: () => { void sendCode(phone); } },
      ],
    );
  };

  const confirmCode = async () => {
    if (!phoneCodeFor) return;
    setPhoneBusy(true);
    setPhoneError('');
    try {
      const res = await apiClient.post<MyProfileFieldsResponse>('/api/users/me/phone/verify', { phoneNumber: phoneCodeFor, code: code.trim() });
      setState(res.data);
      setForm((f) => ({ ...(f ?? { displayNameHe: '', displayNameEn: '', gender: '' as const }), ...res.data.values, gender: res.data.values.gender ?? '' }));
      setPhoneCodeFor(null);
      setPhoneSaved(true);
      publish(res.data);
    } catch (err: any) {
      setPhoneError(err?.response?.data?.message || (he ? 'האימות נכשל' : 'Confirmation failed'));
    } finally {
      setPhoneBusy(false);
    }
  };

  const cancelPhone = () => {
    setPhoneCodeFor(null);
    setPhoneError('');
    // The unconfirmed number is not kept in the field.
    setForm((f) => (f && state ? { ...f, phoneNumber: state.values.phoneNumber ?? '' } : f));
  };

  const save = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      if (Object.keys(otherChanges).length > 0) {
        const res = await apiClient.put<MyProfileFieldsResponse>('/api/users/me/profile-fields', otherChanges);
        setState(res.data);
        setForm({ ...res.data.values, gender: res.data.values.gender ?? '', phoneNumber: newPhone ?? res.data.values.phoneNumber });
        setSaved(true);
        publish(res.data);
      }
      if (newPhone) askPhone(newPhone);
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const label = (f: ProfileField) => (
    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface }}>{profileFieldLabel(f, lang)}</Text>
      {missing.has(f) && (
        <Text style={{ fontSize: 10, fontWeight: '700', color: '#92400E', backgroundColor: palette.warningBg, borderRadius: 8, paddingHorizontal: 6 }}>{he ? 'חסר' : 'missing'}</Text>
      )}
    </View>
  );
  const inputStyle = (f: ProfileField, enabled: boolean, dir: 'rtl' | 'ltr') => ({
    borderWidth: 1,
    borderColor: missing.has(f) ? palette.warning : ap.outlineVariant,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: ap.onSurface,
    backgroundColor: enabled ? '#fff' : ap.surfaceContainerLow,
    textAlign: (dir === 'rtl' ? 'right' : 'left') as 'right' | 'left',
    writingDirection: dir,
  });

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '90%' }}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: ap.onSurface, textAlign: align }}>{he ? 'הפרטים האישיים שלי' : 'My details'}</Text>
            <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>
              {he ? 'משמשים לפנייה אליך (SMS/וואטסאפ) ולטפסים רשמיים. הטלפון גלוי רק למערכת.' : 'Used to contact you (SMS/WhatsApp) and on official forms. Your phone is kept private.'}
            </Text>

            {loadError ? (
              <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{loadError}</Text>
            ) : !state || !form ? (
              <Text style={{ color: ap.onSurfaceVariant, textAlign: align }}>{he ? 'טוען…' : 'Loading…'}</Text>
            ) : (
              <>
                <View>
                  {label('displayNameHe')}
                  <TextInput accessibilityLabel={profileFieldLabel('displayNameHe', lang)} value={form.displayNameHe} editable={editable.has('displayNameHe')} onChangeText={(v) => setForm({ ...form, displayNameHe: v })} style={inputStyle('displayNameHe', editable.has('displayNameHe'), 'rtl')} />
                </View>
                <View>
                  {label('displayNameEn')}
                  <TextInput accessibilityLabel={profileFieldLabel('displayNameEn', lang)} value={form.displayNameEn} editable={editable.has('displayNameEn')} autoCapitalize="words" onChangeText={(v) => setForm({ ...form, displayNameEn: v })} style={inputStyle('displayNameEn', editable.has('displayNameEn'), 'ltr')} />
                </View>
                {(!editable.has('displayNameHe') || !editable.has('displayNameEn')) && (
                  <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align, marginTop: -8 }}>{he ? 'לתיקון שם קיים יש לפנות למנהל המערכת.' : 'To correct an existing name, contact the system administrator.'}</Text>
                )}
                <View>
                  {label('phoneNumber')}
                  <TextInput accessibilityLabel={profileFieldLabel('phoneNumber', lang)} value={form.phoneNumber} editable={!phoneCodeFor} keyboardType="phone-pad" textContentType="telephoneNumber" autoComplete="tel" placeholder="050-1234567" onChangeText={(v) => setForm({ ...form, phoneNumber: v })} style={inputStyle('phoneNumber', !phoneCodeFor, 'ltr')} />
                  <Text style={{ marginTop: 4, fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>{he ? 'מספר חדש נשמר רק לאחר אישור קוד שיישלח אליו ב-SMS.' : 'A new number is saved only after confirming a code sent to it by SMS.'}</Text>
                </View>
                {state.values.phoneVerified === false && !!state.values.phoneNumber && !phoneCodeFor && (
                  <View style={{ marginTop: -6, padding: 10, borderRadius: 8, backgroundColor: palette.warningBg, gap: 6 }}>
                    <Text style={{ fontSize: 12, color: '#92400E', textAlign: align }}>{he ? 'מספר הטלפון הוזן על ידי מנהל המערכת ועדיין לא אומת.' : 'Your phone number was entered by the system administrator and is not confirmed yet.'}</Text>
                    <Pressable accessibilityRole="button" onPress={() => askPhone(state.values.phoneNumber)} disabled={phoneBusy} style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', borderWidth: 1, borderColor: '#92400E', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 4 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400E' }}>{he ? 'אימות ב-SMS' : 'Confirm by SMS'}</Text>
                    </Pressable>
                  </View>
                )}
                {!!phoneCodeFor && (
                  <View accessibilityLabel={he ? 'אימות מספר טלפון' : 'Phone confirmation'} style={{ marginTop: -6, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ap.primary, gap: 8 }}>
                    <Text style={{ fontSize: 14, color: ap.onSurface, textAlign: align }}>
                      {he ? `שלחנו קוד בן 5 ספרות ל-${phoneCodeFor}. יש להקליד אותו כאן:` : `We sent a 5-digit code to ${phoneCodeFor}. Type it here:`}
                    </Text>
                    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, alignItems: 'center' }}>
                      <TextInput
                        accessibilityLabel={he ? 'קוד אימות' : 'Confirmation code'}
                        value={code}
                        onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 5))}
                        keyboardType="number-pad"
                        textContentType="oneTimeCode"
                        autoComplete="sms-otp"
                        maxLength={5}
                        style={{ width: 110, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 8, fontSize: 18, letterSpacing: 4, textAlign: 'center', color: ap.onSurface, backgroundColor: '#fff' }}
                      />
                      <Pressable accessibilityRole="button" onPress={confirmCode} disabled={phoneBusy || code.length !== 5} style={{ backgroundColor: ap.primary, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10, opacity: phoneBusy || code.length !== 5 ? 0.5 : 1 }}>
                        <Text style={{ color: ap.onPrimary, fontWeight: '700' }}>{phoneBusy ? (he ? 'בודק…' : 'Checking…') : he ? 'אישור' : 'Confirm'}</Text>
                      </Pressable>
                    </View>
                    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 16 }}>
                      <Pressable accessibilityRole="button" onPress={() => sendCode(phoneCodeFor)} disabled={phoneBusy}>
                        <Text style={{ fontSize: 12, color: ap.primary, textDecorationLine: 'underline' }}>{he ? 'שליחת קוד חדש' : 'Send a new code'}</Text>
                      </Pressable>
                      <Pressable accessibilityRole="button" onPress={cancelPhone} disabled={phoneBusy}>
                        <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textDecorationLine: 'underline' }}>{he ? 'ביטול' : 'Cancel'}</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
                {!!phoneError && <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{phoneError}</Text>}
                {phoneSaved && <Text style={{ color: palette.success ?? '#15803D', textAlign: align }}>{he ? 'מספר הטלפון אומת ונשמר' : 'Your phone number was confirmed and saved'}</Text>}
                {editable.has('gender') && (
                  <View>
                    {label('gender')}
                    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8 }}>
                      {(['male', 'female'] as const).map((g) => {
                        const selected = form.gender === g;
                        return (
                          <Pressable key={g} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => setForm({ ...form, gender: g })}
                            style={{ flex: 1, borderWidth: 1, borderColor: selected ? ap.primary : missing.has('gender') ? palette.warning : ap.outlineVariant, backgroundColor: selected ? ap.primary : '#fff', borderRadius: 8, paddingVertical: 10, alignItems: 'center' }}>
                            <Text style={{ fontSize: 14, color: selected ? ap.onPrimary : ap.onSurface }}>{g === 'male' ? (he ? 'זכר' : 'Male') : (he ? 'נקבה' : 'Female')}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}
                {adminMissing.length > 0 && (
                  <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8 }}>
                    {he ? 'חסרים גם: ' : 'Also missing: '}
                    {adminMissing.map((f) => profileFieldLabel(f, lang)).join(', ')}
                    {he ? ' — אלה יושלמו על ידי מנהל המערכת.' : ' — these are added by the system administrator.'}
                  </Text>
                )}
              </>
            )}

            {!!error && <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{error}</Text>}
            {saved && !error && <Text style={{ color: palette.success ?? '#15803D', textAlign: align }}>{he ? 'הפרטים נשמרו' : 'Your details were saved'}</Text>}

            {visible && <EmailsSection lang={lang} isRtl={isRtl} />}

            <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 10, marginTop: 6 }}>
              <Pressable accessibilityRole="button" onPress={save} disabled={!hasChanges || saving || !!phoneCodeFor} style={{ flex: 1, backgroundColor: ap.primary, borderRadius: 10, paddingVertical: 12, alignItems: 'center', opacity: !hasChanges || saving || !!phoneCodeFor ? 0.5 : 1 }}>
                <Text style={{ color: ap.onPrimary, fontWeight: '700' }}>{saving ? (he ? 'שומר…' : 'Saving…') : he ? 'שמירה' : 'Save'}</Text>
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
