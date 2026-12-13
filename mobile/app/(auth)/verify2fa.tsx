// app/(auth)/verify2fa.tsx
import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity,
  ActivityIndicator, Modal, ScrollView, Image, AppState, BackHandler, Alert,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { apiClient } from '../../src/api/apiClient';
import { signOut } from 'firebase/auth';
import { auth } from '@/src/firebase/firebase';
import { useMaintenanceCheck } from '@/hooks/useMaintenanceCheck'; // ← NEW
import { getHomeRoute } from '@/firebase/roles'; // ← single source of truth (covers all roles)
import { Verify2faStyles, Verify2faModalStyles } from '../../constants/styles';

// ─── Lost-authenticator recovery modal ─────────────────────────────────────────
// 3 steps: request an emailed code -> confirm that code -> scan a fresh QR
// and activate it (reuses the existing /api/auth/2fa/verify endpoint).
type RecoveryStep = 'request' | 'emailCode' | 'qr';

interface RecoveryModalProps {
  visible: boolean;
  onClose: () => void;
  // fresh 2FA confirmed — caller proceeds to dashboard, or back to login
  // when the server signed every session out (signInAgain, after a reset).
  onActivated: (signInAgain: boolean) => void;
}

function RecoveryModal({ visible, onClose, onActivated }: RecoveryModalProps) {
  const [step,        setStep]        = useState<RecoveryStep>('request');
  const [emailCode,   setEmailCode]   = useState('');
  const [qrCode,      setQrCode]      = useState<string | null>(null);
  const [newToken,    setNewToken]    = useState('');
  const [busy,        setBusy]        = useState(false);
  const [error,       setError]       = useState('');
  const [lang,        setLang]        = useState<'he' | 'en'>('he');
  const isRtl = lang === 'he';

  const reset = () => {
    setStep('request'); setEmailCode(''); setQrCode(null); setNewToken(''); setError('');
  };
  const handleClose = () => { reset(); onClose(); };

  const handleSendCode = async () => {
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/api/auth/2fa/recovery/request');
      setStep('emailCode');
    } catch (err: any) {
      setError(err.response?.data?.error || (lang === 'he' ? 'שליחת קוד השחזור נכשלה.' : 'Failed to send recovery code.'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEmailCode = async () => {
    if (emailCode.length !== 6) {
      setError(lang === 'he' ? 'יש להזין את הקוד בן 6 הספרות מהמייל.' : 'Please enter the full 6-digit code from your email.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post('/api/auth/2fa/recovery/verify', { code: emailCode });
      setQrCode(res.data.qrCode);
      setStep('qr');
    } catch (err: any) {
      setError(err.response?.data?.error || (lang === 'he' ? 'קוד שגוי או שפג תוקפו.' : 'Invalid or expired code.'));
    } finally {
      setBusy(false);
    }
  };

  const handleActivateNewAuthenticator = async () => {
    if (newToken.length !== 6) {
      setError(lang === 'he' ? 'יש להזין את הקוד בן 6 הספרות מאפליקציית האימות החדשה.' : 'Please enter the full 6-digit code from your new authenticator.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post('/api/auth/2fa/verify', { token: newToken });
      reset();
      onActivated(res.data?.signInAgain === true);
    } catch (err: any) {
      setError(err.response?.data?.error || (lang === 'he' ? 'קוד שגוי. נסה שנית.' : 'Invalid code. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}>
      <ScrollView style={m.modal} contentContainerStyle={m.content}>
        <View style={[m.langRow, isRtl && m.rowReverse]}>
          <TouchableOpacity
            style={m.langBtn}
            onPress={() => setLang(lang === 'he' ? 'en' : 'he')}
            accessibilityRole="button"
            accessibilityLabel={lang === 'he' ? 'החלף שפה לאנגלית' : 'Switch language to Hebrew'}
          >
            <Text style={m.langBtnText}>{lang === 'he' ? 'EN' : 'עב'}</Text>
          </TouchableOpacity>
        </View>

        <Text style={m.title}>🔑 {lang === 'he' ? 'שחזור חשבון' : 'Account Recovery'}</Text>

        {step === 'request' && (
          <>
            <Text style={[m.body, isRtl && m.textRight]}>
              {lang === 'he'
                ? 'איבדת גישה לאפליקציית האימות שלך? נשלח קוד שחזור לכתובת המייל הרשומה בחשבון שלך. הזן אותו כאן כדי להגדיר אפליקציית אימות חדשה.'
                : "Lost access to your authenticator app? We'll email a recovery code to the address on your account. Enter it here to set up a new authenticator."}
            </Text>
            {error ? <Text style={m.error}>{error}</Text> : null}
            <TouchableOpacity style={[m.button, busy && m.buttonDisabled]} onPress={handleSendCode} disabled={busy} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={m.buttonText}>{lang === 'he' ? 'שלח קוד שחזור' : 'Send Recovery Code'}</Text>}
            </TouchableOpacity>
          </>
        )}

        {step === 'emailCode' && (
          <>
            <Text style={[m.body, isRtl && m.textRight]}>
              {lang === 'he' ? 'הזן את הקוד בן 6 הספרות שנשלח למייל שלך.' : 'Enter the 6-digit code we emailed you.'}
            </Text>
            <TextInput
              style={m.input}
              placeholder="000000"
              keyboardType="number-pad"
              maxLength={6}
              value={emailCode}
              onChangeText={setEmailCode}
              autoFocus
              accessibilityLabel={lang === 'he' ? 'קוד בן 6 ספרות מהמייל' : '6-digit code from email'}
            />
            {error ? <Text style={m.error}>{error}</Text> : null}
            <TouchableOpacity style={[m.button, busy && m.buttonDisabled]} onPress={handleConfirmEmailCode} disabled={busy} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={m.buttonText}>{lang === 'he' ? 'אשר קוד' : 'Confirm Code'}</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={handleSendCode} disabled={busy} accessibilityRole="button">
              <Text style={m.link}>{lang === 'he' ? 'שלח קוד מחדש' : 'Resend code'}</Text>
            </TouchableOpacity>
          </>
        )}

        {step === 'qr' && (
          <>
            <Text style={[m.body, isRtl && m.textRight]}>
              {lang === 'he'
                ? 'סרוק את קוד ה-QR עם Google Authenticator או Authy, ולאחר מכן הזן את הקוד החדש למטה.'
                : 'Scan this QR code with Google Authenticator or Authy, then enter the new code below.'}
            </Text>
            {qrCode && <Image source={{ uri: qrCode }} style={m.qr} />}
            <TextInput
              style={m.input}
              placeholder="000000"
              keyboardType="number-pad"
              maxLength={6}
              value={newToken}
              onChangeText={setNewToken}
              autoFocus
              accessibilityLabel={lang === 'he' ? 'קוד בן 6 ספרות מאפליקציית האימות' : '6-digit code from authenticator app'}
            />
            {error ? <Text style={m.error}>{error}</Text> : null}
            <TouchableOpacity style={[m.button, busy && m.buttonDisabled]} onPress={handleActivateNewAuthenticator} disabled={busy} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={m.buttonText}>{lang === 'he' ? 'הפעל והמשך' : 'Activate & Continue'}</Text>}
            </TouchableOpacity>
          </>
        )}

        <TouchableOpacity onPress={handleClose} disabled={busy} accessibilityRole="button">
          <Text style={m.cancelLink}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </Modal>
  );
}

// Survives a remount of this screen (some navigation re-mounting it would
// otherwise wipe a half-typed code). Dropped after 60s — authenticator codes
// rotate every 30s, so anything older is useless — and on success/back.
let draft = { code: '', at: 0 };
const DRAFT_TTL_MS = 60_000;
const readDraft = () => (Date.now() - draft.at < DRAFT_TTL_MS && draft.code.length < 6 ? draft.code : '');
const saveDraft = (code: string) => { draft = { code, at: Date.now() }; };
const clearDraft = () => { draft = { code: '', at: 0 }; };

export default function Verify2FA() {
  const router = useRouter();
  const [token,   setToken]   = useState(readDraft);
  const [error,   setError]   = useState('');
  const [loading, setLoading] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);

  const checkMaintenance = useMaintenanceCheck(); // ← NEW

  // ── Clipboard auto-fill ──────────────────────────────────────────────────
  // No app can read Google Authenticator's codes directly (it exposes no API
  // and its storage is sandboxed). What it does do is copy a code when the
  // user taps it (long-press on Android) — so when the user comes back here
  // from the authenticator, read the clipboard and, if it holds a 6-digit
  // code, fill it in and submit. Not done on first mount, only on return
  // from the background, so iOS's paste prompt only appears when the user
  // actually went to fetch a code. `lastTriedRef` stops a rejected/stale
  // code from being resubmitted on every foreground.
  const loadingRef   = useRef(false);
  const lastTriedRef = useRef<string | null>(null);

  const extractCode = (text: string | null | undefined): string | null => {
    const digits = (text ?? '').replace(/[\s-]/g, '');
    return /^\d{6}$/.test(digits) ? digits : null;
  };

  const fillFromClipboard = async (manual: boolean) => {
    try {
      if (!manual && !(await Clipboard.hasStringAsync())) return;
      const code = extractCode(await Clipboard.getStringAsync());
      if (!code) {
        if (manual) setError('The clipboard does not contain a 6-digit code.');
        return;
      }
      if (!manual && code === lastTriedRef.current) return;
      setToken(code);
      if (!loadingRef.current) handleVerify(code);
    } catch {
      if (manual) setError('Could not read the clipboard.');
    }
  };

  // Leaving this screen means abandoning the sign-in: sign out and land on a
  // fresh login page. Used by the "Back to login" link and the Android
  // hardware back button — plain back navigation would pop to whatever is
  // underneath (possibly another verify2fa instance) while still signed in.
  const backToLogin = async () => {
    clearDraft();
    await signOut(auth).catch(() => {});
    if (router.canDismiss()) router.dismissAll();
    router.replace('/(auth)/login' as any);
  };

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      backToLogin();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let prev = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      if (prev !== 'active' && next === 'active') fillFromClipboard(false);
      prev = next;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Shared "2FA is now confirmed" continuation — used by both the normal
  // code-entry path and the recovery flow's final activation step.
  const completeLoginAfter2FA = async () => {
    const userRes = await apiClient.get('/api/users/me');
    const role    = userRes.data.role;

    const maintenance = await checkMaintenance(role);
    if (maintenance.blocked) {
      router.replace({
        pathname: '/maintenance',
        params: {
          title:  maintenance.title,
          endsAt: maintenance.endsAt ?? '',
        },
      } as any);
      return;
    }

    router.replace(getHomeRoute(role) as any);
  };

  // `code` is passed explicitly by the auto-submit in onChangeText, since
  // the token state hasn't updated yet at that point.
  const handleVerify = async (code: string = token) => {
    if (code.length !== 6) {
      setError('Please enter the full 6-digit code.');
      return;
    }

    try {
      lastTriedRef.current = code;
      loadingRef.current = true;
      setLoading(true);
      setError('');
      await apiClient.post('/api/auth/2fa/validate', { token: code });
      clearDraft();
      await completeLoginAfter2FA();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Invalid code. Please try again.');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Two-Factor Authentication</Text>
      <Text style={styles.subtitle}>
        Open your authenticator app and enter the 6-digit code
      </Text>
      <Text style={styles.subtitle}>
        Tip: tap the code in Google Authenticator to copy it (long-press on Android), then come back — it fills in automatically.
      </Text>

      <TextInput
        style={styles.input}
        placeholder="000000"
        keyboardType="number-pad"
        maxLength={6}
        value={token}
        onChangeText={(t) => {
          const digits = t.replace(/\D/g, '');
          setToken(digits);
          saveDraft(digits);
          // Auto-submit on the 6th digit (typed, pasted or autofilled).
          if (digits.length === 6 && !loading) handleVerify(digits);
        }}
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        autoFocus
        accessibilityLabel="6-digit authenticator code"
      />

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <TouchableOpacity
        style={[styles.button, loading && styles.buttonDisabled]}
        onPress={() => handleVerify()}
        disabled={loading}
        accessibilityRole="button"
      >
        {loading
          ? <ActivityIndicator color="#fff" />
          : <Text style={styles.buttonText}>Verify</Text>
        }
      </TouchableOpacity>

      <TouchableOpacity onPress={() => fillFromClipboard(true)} disabled={loading} accessibilityRole="button">
        <Text style={styles.recoveryLink}>📋 Paste code from clipboard</Text>
      </TouchableOpacity>

      <TouchableOpacity onPress={() => setShowRecovery(true)} accessibilityRole="button">
        <Text style={styles.recoveryLink}>Lost your authenticator app?</Text>
      </TouchableOpacity>

      <TouchableOpacity
        onPress={backToLogin}
        accessibilityRole="link"
      >
        <Text style={styles.backLink}>← Back to login</Text>
      </TouchableOpacity>

      <RecoveryModal
        visible={showRecovery}
        onClose={() => setShowRecovery(false)}
        onActivated={(signInAgain) => {
          setShowRecovery(false);
          if (signInAgain) {
            // The server revoked every session after the 2FA reset, this one
            // included — sign in again with the new authenticator.
            Alert.alert(
              'אימות דו-שלבי אופס / 2FA reset',
              'יש להתחבר מחדש עם אפליקציית האימות החדשה.\nPlease sign in again with your new authenticator.',
            );
            backToLogin();
            return;
          }
          completeLoginAfter2FA();
        }}
      />
    </View>
  );
}

const styles = Verify2faStyles;

const m = Verify2faModalStyles;
