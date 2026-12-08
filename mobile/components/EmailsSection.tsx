// components/EmailsSection.tsx
//
// A user's emails: the login email, extra emails, and which one gets the
// notification emails. Mobile port of web/components/EmailsSection.tsx
// (server: services/userEmails.ts).
//   • self  — adding an email sends a 6-digit code TO that address; it is
//             added only after the code is entered (proves ownership).
//   • admin — system_admin adds it directly (AdminProfileDetailsModal).

import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, Alert } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import { ap, palette } from '@/constants/theme';

interface UserEmails {
  loginEmail: string;
  extraEmails: string[];
  notificationEmail: string | null;
}

interface Props {
  /** Omit for the signed-in user's own emails. */
  adminUserId?: string | null;
  lang: 'he' | 'en';
  isRtl: boolean;
}

const errText = (err: any, fallback: string) => err?.response?.data?.error || err?.response?.data?.message || fallback;

export function EmailsSection({ adminUserId, lang, isRtl }: Props) {
  const he = lang === 'he';
  const isAdmin = !!adminUserId;
  const align = isRtl ? 'right' : 'left';
  const base = isAdmin ? `/api/admin/users/${encodeURIComponent(adminUserId!)}` : '/api/users/me';

  const [emails, setEmails] = useState<UserEmails | null>(null);
  const [loadError, setLoadError] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<UserEmails>(`${base}/emails`)
      .then((res) => !cancelled && setEmails(res.data))
      .catch((err) => !cancelled && setLoadError(errText(err, he ? 'טעינת כתובות האימייל נכשלה' : 'Failed to load emails')));
    return () => {
      cancelled = true;
    };
  }, [base, he]);

  const run = async (fn: () => Promise<UserEmails | void>, ok: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await fn();
      if (res) setEmails(res);
      setMessage(ok);
    } catch (err) {
      setError(errText(err, he ? 'הפעולה נכשלה' : 'Something went wrong'));
    } finally {
      setBusy(false);
    }
  };

  const addEmail = () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    if (isAdmin) {
      void run(async () => {
        const res = await apiClient.post<UserEmails>(`${base}/emails`, { email });
        setNewEmail('');
        return res.data;
      }, he ? 'הכתובת נוספה' : 'Email added');
    } else {
      void run(async () => {
        await apiClient.post(`${base}/emails/request-code`, { email });
        setCodeSentTo(email);
        setCode('');
      }, he ? `קוד אימות נשלח אל ${email}` : `A verification code was sent to ${email}`);
    }
  };

  const verify = () => {
    if (!codeSentTo || code.length !== 6) return;
    void run(async () => {
      const res = await apiClient.post<UserEmails>(`${base}/emails/verify`, { email: codeSentTo, code });
      setCodeSentTo(null);
      setNewEmail('');
      setCode('');
      return res.data;
    }, he ? 'הכתובת אומתה ונוספה' : 'Email verified and added');
  };

  const remove = (email: string) =>
    Alert.alert(he ? 'הסרת כתובת' : 'Remove email', he ? `להסיר את ${email}?` : `Remove ${email}?`, [
      { text: he ? 'ביטול' : 'Cancel', style: 'cancel' },
      {
        text: he ? 'הסרה' : 'Remove',
        style: 'destructive',
        onPress: () => void run(async () => (await apiClient.post<UserEmails>(`${base}/emails/remove`, { email })).data, he ? 'הכתובת הוסרה' : 'Email removed'),
      },
    ]);

  const setNotify = (email: string) =>
    void run(async () => (await apiClient.put<UserEmails>(`${base}/notification-email`, { email })).data, he ? `ההתראות יישלחו אל ${email}` : `Notifications will go to ${email}`);

  const all = emails ? [emails.loginEmail, ...emails.extraEmails] : [];
  const input = {
    borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10,
    fontSize: 15, color: ap.onSurface, backgroundColor: '#fff', textAlign: 'left' as const, writingDirection: 'ltr' as const,
  };
  const row = isRtl ? 'row-reverse' : 'row';

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: ap.outlineVariant, paddingTop: 14, gap: 10 }}>
      <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '700', color: ap.onSurface, textAlign: align }}>{he ? 'כתובות אימייל' : 'Emails'}</Text>
      <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>
        {he
          ? 'כל הכתובות מזוהות כשלך. רק כתובת אחת מקבלת התראות; הודעות אבטחה נשלחות תמיד לכתובת הכניסה.'
          : 'Every address counts as you. Only one gets notifications; security emails always go to the login email.'}
      </Text>

      {loadError ? (
        <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{loadError}</Text>
      ) : !emails ? (
        <Text style={{ color: ap.onSurfaceVariant, textAlign: align }}>{he ? 'טוען…' : 'Loading…'}</Text>
      ) : (
        <>
          {all.map((email, i) => {
            const selected = emails.notificationEmail === email;
            return (
              <View key={email} style={{ flexDirection: row, alignItems: 'center', gap: 8, borderWidth: 1, borderColor: selected ? ap.primary : ap.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 }}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected, disabled: busy }}
                  accessibilityLabel={he ? `שליחת התראות אל ${email}` : `Send notifications to ${email}`}
                  disabled={busy || selected}
                  onPress={() => setNotify(email)}
                  hitSlop={8}
                  style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: ap.primary, alignItems: 'center', justifyContent: 'center' }}
                >
                  {selected && <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ap.primary }} />}
                </Pressable>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: ap.onSurface, writingDirection: 'ltr', textAlign: align }}>{email}</Text>
                {i === 0 ? (
                  <Text style={{ fontSize: 11, color: ap.onSurfaceVariant }}>{he ? 'כניסה' : 'login'}</Text>
                ) : (
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => remove(email)} hitSlop={8}>
                    <Text style={{ fontSize: 12, color: ap.error, fontWeight: '600' }}>{he ? 'הסרה' : 'Remove'}</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
          <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align }}>{he ? 'הכתובת המסומנת מקבלת את ההתראות.' : 'The selected address gets the notifications.'}</Text>

          {codeSentTo ? (
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 13, color: ap.onSurface, textAlign: align }}>{he ? `קוד האימות שנשלח אל ${codeSentTo}` : `Code sent to ${codeSentTo}`}</Text>
              <TextInput
                accessibilityLabel={he ? 'קוד אימות' : 'Verification code'}
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                maxLength={6}
                style={{ ...input, letterSpacing: 6, textAlign: 'center' }}
              />
              <View style={{ flexDirection: row, gap: 8 }}>
                <Pressable accessibilityRole="button" disabled={busy || code.length !== 6} onPress={verify} style={{ flex: 1, backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: busy || code.length !== 6 ? 0.5 : 1 }}>
                  <Text style={{ color: ap.onPrimary, fontWeight: '700' }}>{he ? 'אימות והוספה' : 'Verify and add'}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setCodeSentTo(null); setCode(''); setMessage(''); }} style={{ flex: 1, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 10, alignItems: 'center' }}>
                  <Text style={{ color: ap.onSurface }}>{he ? 'ביטול' : 'Cancel'}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: row, gap: 8 }}>
              <TextInput
                accessibilityLabel={he ? 'כתובת אימייל נוספת' : 'Another email address'}
                placeholder={he ? 'כתובת נוספת' : 'Another email'}
                value={newEmail}
                onChangeText={setNewEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                style={{ ...input, flex: 1 }}
              />
              <Pressable accessibilityRole="button" disabled={busy || !newEmail.trim()} onPress={addEmail} style={{ borderWidth: 1, borderColor: ap.primary, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center', opacity: busy || !newEmail.trim() ? 0.5 : 1 }}>
                <Text style={{ color: ap.primary, fontWeight: '600' }}>{isAdmin ? (he ? 'הוספה' : 'Add') : he ? 'שליחת קוד' : 'Send code'}</Text>
              </Pressable>
            </View>
          )}
        </>
      )}

      {!!error && <Text accessibilityRole="alert" style={{ color: ap.error, textAlign: align }}>{error}</Text>}
      {!!message && !error && <Text style={{ color: palette.success ?? '#15803D', textAlign: align }}>{message}</Text>}
    </View>
  );
}
