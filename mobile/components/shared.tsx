// components/shared.tsx
// Shared across Supervisor, Examiner, and Admin pages

import React, { useEffect, useState } from 'react';
import {
  View, Text, Pressable, Modal, TextInput,
  ActivityIndicator, Image, Alert, Linking
} from 'react-native';
import { signOut } from 'firebase/auth';
import { auth, db } from '../src/firebase/firebase';
import { doc, getDoc, Timestamp } from 'firebase/firestore';
import { useIsFocused, useLocalSearchParams, useRoute, useRouter } from 'expo-router';
import type { Lang } from './i18n';
import { apiClient } from '../src/api/apiClient';
import HeaderMenu, { type HeaderMenuItem } from './HeaderMenu';
import { findActive, isOnRoute, parseHref, roleNav, type NavLeaf } from './roleMenu';
import { GroupTabs } from './GroupTabs';
import { recordMenuClick } from '../utils/menuUsage';
import { TourTarget } from './onboarding/TourTarget';
import { ThesisExamAlert } from './ThesisExamAlert';
import { MyDetailsModal, MissingDetailsBanner, useMyProfileFields, fillableMissing, SHOW_MISSING_DETAILS_NOTICE } from './MyDetailsModal';
import { useNotifications } from '../src/context/NotificationsContext';
import { useActiveRole } from '../contexts/ActiveRoleContext';
import {
  TopBarStyles, HeaderMenuStyles, StatCardStyles, SectionHeaderStyles, FacultyBadgeStyles,
  StatusBadgeStyles, SecurityModalStyles,
} from '../constants/styles';
import {
  isBiometricHardwareReady, promptBiometricAuth, registerThisDevice, unregisterThisDevice,
} from '../src/auth/biometricAuth';
import { isBiometricEnabled } from '../src/auth/biometricStorage';

// #RRGGBB -> rgba(...) — used for tinted badge backgrounds. Mirrors
// web/lib/facultyColors.ts's helper of the same name, since both platforms
// now derive their tint the same way instead of hand-picking a pastel.
function withAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ─── Faculty / Department color palette ───────────────────────────────────────
// `primary` values are ported verbatim from web/lib/facultyColors.ts's
// FACULTY_COLORS so faculty color-coding reads identically on both
// platforms; `light` is derived (12% alpha, matching the tint web computes
// for its rail/badge backgrounds) rather than a separately hand-picked
// pastel. `default` has no web equivalent (web only has `all`) and stays a
// mobile-only fallback for an unrecognized facultyId.
export const FACULTY_COLORS: Record<string, {
  primary: string;
  light:   string;
  label:   { he: string; en: string };
}> = {
  sciences: {
    primary: '#3E6C8C',
    light:   withAlpha('#3E6C8C', 0.12),
    label:   { he: 'הפקולטה למדעים', en: 'Faculty of Sciences' },
  },
  electrical: {
    primary: '#8A6A3B',
    light:   withAlpha('#8A6A3B', 0.12),
    label:   { he: 'הפקולטה להנדסת חשמל ואלקטרוניקה', en: 'Faculty of Electrical & Electronics Engineering' },
  },
  industrial: {
    primary: '#736B8C',
    light:   withAlpha('#736B8C', 0.12),
    label:   { he: 'הפקולטה להנדסת תעשייה וניהול טכנולוגיה', en: 'Faculty of Industrial Engineering & Technology Management' },
  },
  learning_tech: {
    primary: '#3F7A73',
    light:   withAlpha('#3F7A73', 0.12),
    label:   { he: 'הפקולטה לטכנולוגיות למידה', en: 'Faculty of Learning Technologies' },
  },
  medical_tech: {
    primary: '#8C4F6B',
    light:   withAlpha('#8C4F6B', 0.12),
    label:   { he: 'הפקולטה לטכנולוגיות רפואיות', en: 'Faculty of Medical Technologies' },
  },
  design: {
    primary: '#6E5A99',
    light:   withAlpha('#6E5A99', 0.12),
    label:   { he: 'הפקולטה לעיצוב', en: 'Faculty of Design' },
  },
  data_science: {
    primary: '#5C7A3F',
    light:   withAlpha('#5C7A3F', 0.12),
    label:   { he: 'המחלקה למדעי הנתונים', en: 'Department of Data Science' },
  },
  all: {
    primary: '#5A6472',
    light:   withAlpha('#5A6472', 0.12),
    label:   { he: 'כל הפקולטות', en: 'All Faculties' },
  },
  default: {
    primary: '#64748B',
    light:   '#F1F5F9',
    label:   { he: 'פקולטה', en: 'Faculty' },
  },
};

export function getFacultyColor(facultyId: string) {
  return FACULTY_COLORS[facultyId] ?? FACULTY_COLORS.default;
}

// ─── Role accent colors ───────────────────────────────────────────────────────
// Every role gets its own hue so role badges/pickers are visually distinct at
// a glance — not just a single accent (e.g. red) toggled on/off per option.
// Explicit assignments per the user's spec: student=blue, coordinator=green,
// administrative_secretary=purple, system_admin=red, supervisor=grey. The
// remaining roles keep distinct hues that don't collide with these five.
export const ROLE_ACCENT = {
  student:              { bg: '#EFF6FF', text: '#2E86FF', label: { he: 'סטודנט',                 en: 'Student'                 } },
  supervisor:            { bg: '#F1F5F9', text: '#64748B', label: { he: 'מנחה',                    en: 'Supervisor'              } },
  secondary_supervisor:  { bg: '#EEF2FF', text: '#6366F1', label: { he: 'מנחה משני',                en: 'Secondary Supervisor'    } },
  examiner:              { bg: '#F5F3FF', text: '#8B5CF6', label: { he: 'בוחן',                    en: 'Examiner'                } },
  internal_examiner:     { bg: '#F5F3FF', text: '#8B5CF6', label: { he: 'בוחן פנימי',               en: 'Internal Examiner'       } },
  system_admin:          { bg: '#FEF2F2', text: '#EF4444', label: { he: 'מנהל מערכת',              en: 'System Admin'            } },
  coordinator:           { bg: '#ECFDF5', text: '#10B981', label: { he: 'רכז פרויקטים',            en: 'Coordinator'             } },
  faculty_admin:         { bg: '#ECFEFF', text: '#06B6D4', label: { he: 'מנהל פקולטה',              en: 'Faculty Admin'           } },
  grad_school_head:      { bg: '#F0FDFA', text: '#0D9488', label: { he: 'ראש בית ספר',              en: 'Grad School Head'        } },
  // Shares grad_school_head's accent — same seniority, narrower (major-scoped) reach.
  school_head:           { bg: '#F0FDFA', text: '#0D9488', label: { he: 'ראש בית ספר',              en: 'School Head'             } },
  program_head:          { bg: '#FFF7ED', text: '#F97316', label: { he: 'ראש תוכנית',              en: 'Program Head'            } },
  division_head:         { bg: '#ECFDF5', text: '#2E5C4E', label: { he: 'ראש תחום',                en: 'Head of Division'        } },
  dean:                  { bg: '#FEF2F2', text: '#7A2E2E', label: { he: 'דיקן הפקולטה',            en: 'Dean of the Faculty'     } },
  administrative_secretary: { bg: '#FAF5FF', text: '#9333EA', label: { he: 'רכזת אדמיניסטרטיבית', en: 'Administrative Coordinator'} },
};

const DEFAULT_ROLE_ACCENT = { bg: '#F1F5F9', text: '#64748B', label: { he: 'תפקיד', en: 'Role' } };

// Safe lookup for arbitrary/unknown role strings (e.g. admin user lists,
// role pickers) — falls back to a neutral gray instead of throwing/blank.
export function getRoleAccent(role: string): { bg: string; text: string; label: { he: string; en: string } } {
  return (ROLE_ACCENT as Record<string, typeof DEFAULT_ROLE_ACCENT>)[role] ?? DEFAULT_ROLE_ACCENT;
}

// ─── Student degree type / track accent colors ─────────────────────────────
// A second color dimension for student rows, alongside faculty color above —
// same {bg,text,label} shape as ROLE_ACCENT, ported verbatim (same hex) from
// web/lib/facultyColors.ts's DEGREE_TYPE_COLORS/TRACK_COLORS so this reads
// identically on both platforms. Deliberately distinct hues from both
// FACULTY_COLORS and ROLE_ACCENT so a degree/track badge never gets mistaken
// for a faculty or role tag sitting next to it on the same card.
export const DEGREE_TYPE_ACCENT = {
  bachelors: { bg: withAlpha('#0EA5E9', 0.12), text: '#0EA5E9', label: { he: 'תואר ראשון', en: "Bachelor's" } },
  masters:   { bg: withAlpha('#F97316', 0.12), text: '#F97316', label: { he: 'תואר שני',   en: "Master's"   } },
} as const;

export const TRACK_ACCENT = {
  thesis:  { bg: withAlpha('#9333EA', 0.12), text: '#9333EA', label: { he: 'תזה',      en: 'Thesis'  } },
  project: { bg: withAlpha('#0D9488', 0.12), text: '#0D9488', label: { he: 'פרויקט',   en: 'Project' } },
} as const;

export function getDegreeTypeAccent(degreeType: string | null | undefined) {
  return degreeType === 'bachelors' || degreeType === 'masters' ? DEGREE_TYPE_ACCENT[degreeType] : null;
}

export function getTrackAccent(track: string | null | undefined) {
  return track === 'thesis' || track === 'project' ? TRACK_ACCENT[track] : null;
}

// ─── 2FA Security Modal ───────────────────────────────────────────────────────
// Self-contained — handles setup and verify flows internally.
function SecurityModal({ visible, onClose, lang }: {
  visible: boolean;
  onClose: () => void;
  lang: Lang;
}) {
  // 'loading' | 'status' | 'setup' | 'confirm_setup' | biometric sub-steps
  const [screen, setScreen] = useState<
    'loading' | 'status' | 'setup' | 'confirm_setup' | 'biometric_email' | 'biometric_code'
  >('loading');
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [qrCode, setQrCode]         = useState<string | null>(null);
  const [otpauthUrl, setOtpauthUrl] = useState<string | null>(null);
  const [token, setToken]           = useState('');
  const [error, setError]           = useState('');
  const [busy, setBusy]             = useState(false);

  // Biometric login state — biometricSupported is the device's own hardware
  // + enrollment check (hasHardwareAsync + isEnrolledAsync), independent of
  // whether THIS account has turned it on; no point offering "Enable" on a
  // device with no Face ID/fingerprint set up at the OS level at all.
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [biometricEnabled, setBiometricEnabledState] = useState(false);
  const [biometricCode, setBiometricCode]           = useState('');

  const isRtl = lang === 'he';

  // Load 2FA + biometric status whenever modal opens
  useEffect(() => {
    if (!visible) return;
    setScreen('loading');
    setToken('');
    setBiometricCode('');
    setError('');
    setQrCode(null);

    const uid = auth.currentUser?.uid;
    if (!uid) { onClose(); return; }

    Promise.all([
      getDoc(doc(db, 'users', uid)).then(snap => snap.data()?.totp_enabled ?? false).catch(() => false),
      isBiometricHardwareReady().catch(() => false),
      isBiometricEnabled(uid).catch(() => false),
    ]).then(([totp, hwReady, bioEnabled]) => {
      setTotpEnabled(totp);
      setBiometricSupported(hwReady);
      setBiometricEnabledState(bioEnabled);
      setScreen('status');
    });
  }, [visible]);

  // Step 1: confirm the account's own email before a code is sent
  const handleStartBiometricSetup = () => {
    setError('');
    setScreen('biometric_email');
  };

  const handleSendBiometricCode = async () => {
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/api/auth/biometric/request-code');
      setScreen('biometric_code');
    } catch {
      setError(lang === 'he' ? 'שליחת הקוד נכשלה.' : 'Failed to send the code.');
    } finally {
      setBusy(false);
    }
  };

  // Step 2: OS Face ID/fingerprint prompt first (so a phone whose biometrics
  // don't work never gets registered), then the server checks the emailed
  // code and registers this phone — from then on the login screen can sign
  // this account in with biometrics alone (2FA still follows).
  const handleConfirmBiometricCode = async () => {
    if (biometricCode.length !== 6) {
      setError(lang === 'he' ? 'יש להזין 6 ספרות' : 'Enter the full 6-digit code.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const uid = auth.currentUser?.uid;
      if (!uid) { setScreen('status'); return; }

      const result = await promptBiometricAuth(lang);
      if (!result.success) {
        setError(lang === 'he' ? 'האימות הביומטרי נכשל. נסה שוב.' : 'Biometric verification failed. Please try again.');
        setBusy(false);
        return;
      }

      await registerThisDevice(biometricCode);
      setBiometricEnabledState(true);
      setScreen('status');
      Alert.alert(
        lang === 'he' ? '✅ הופעל בהצלחה' : '✅ Enabled',
        lang === 'he' ? 'כניסה ביומטרית הופעלה במכשיר זה.' : 'Biometric login is now active on this device.',
      );
    } catch (err: any) {
      setError(err?.response?.data?.error || (lang === 'he' ? 'קוד שגוי. נסה שנית.' : 'Invalid code. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDisableBiometric = async () => {
    setBusy(true);
    try {
      await unregisterThisDevice();
      setBiometricEnabledState(false);
    } finally {
      setBusy(false);
    }
  };

  // Step 1: fetch QR from backend
  const handleStartSetup = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post('/api/auth/2fa/setup');
      setQrCode(res.data.qrCode);
      setOtpauthUrl(res.data.otpauthUrl);
      setScreen('setup');
    } catch {
      setError(lang === 'he' ? 'שגיאה בהפקת קוד QR' : 'Failed to generate QR code.');
    } finally {
      setBusy(false);
    }
  };

  // Step 2: confirm the 6-digit code to activate 2FA
  // `code` is passed explicitly by the auto-submit in onChangeText, since
  // the token state hasn't updated yet at that point.
  const handleConfirmSetup = async (code: string = token) => {
    if (code.length !== 6) {
      setError(lang === 'he' ? 'יש להזין 6 ספרות' : 'Enter the full 6-digit code.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/api/auth/2fa/verify', { token: code });
      setTotpEnabled(true);
      setScreen('status');
      Alert.alert(
        lang === 'he' ? '✅ הופעל בהצלחה' : '✅ 2FA Activated',
        lang === 'he' ? 'האימות הדו-שלבי הופעל על החשבון שלך.' : '2FA is now active on your account.',
      );
    } catch {
      setError(lang === 'he' ? 'קוד שגוי. נסה שנית.' : 'Invalid code. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const txt = {
    title:        lang === 'he' ? '🔐 אבטחת חשבון' : '🔐 Account Security',
    enabled:      lang === 'he' ? 'אימות דו-שלבי פעיל ✅' : 'Two-Factor Auth is active ✅',
    enabledSub:   lang === 'he' ? 'החשבון שלך מוגן עם אפליקציית אימות.' : 'Your account is protected with an authenticator app.',
    disabled:     lang === 'he' ? 'אימות דו-שלבי כבוי' : '2FA is not enabled',
    disabledSub:  lang === 'he' ? 'הוסף שכבת אבטחה נוספת לחשבון.' : 'Add an extra layer of security to your account.',
    enableBtn:    lang === 'he' ? 'הפעל 2FA' : 'Enable 2FA',
    scanTitle:    lang === 'he' ? 'סרוק את קוד ה-QR' : 'Scan the QR Code',
    scanSub:      lang === 'he' ? 'פתח את Google Authenticator או Authy וסרוק את הקוד.' : 'Open Google Authenticator or Authy and scan this code.',
    codeLabel:    lang === 'he' ? 'הזן את הקוד בן 6 הספרות' : 'Enter the 6-digit code',
    activateBtn:  lang === 'he' ? 'אמת והפעל' : 'Verify & Activate',
    close:        lang === 'he' ? 'סגור' : 'Close',
    back:         lang === 'he' ? '← חזור' : '← Back',
    contactAdmin: lang === 'he' ? 'לביטול 2FA, פנה למנהל המערכת.' : 'To disable 2FA, contact your system administrator.',
    bioTitle:        lang === 'he' ? 'כניסה ביומטרית' : 'Biometric Login',
    bioEnabled:      lang === 'he' ? 'כניסה ביומטרית פעילה במכשיר זה ✅' : 'Biometric login is active on this device ✅',
    bioDisabled:     lang === 'he' ? 'כניסה ביומטרית כבויה' : 'Biometric login is not enabled',
    bioDisabledSub:  lang === 'he' ? 'התחבר עם זיהוי פנים או טביעת אצבע במקום הקלדת סיסמה.' : 'Sign in with Face ID or fingerprint instead of typing your password.',
    bioUnsupported:  lang === 'he' ? 'מכשיר זה אינו תומך בזיהוי ביומטרי, או שלא הוגדר במכשיר.' : "This device doesn't support biometrics, or none are set up on it.",
    bioEnableBtn:    lang === 'he' ? 'הפעל כניסה ביומטרית' : 'Enable Biometric Login',
    bioDisableBtn:   lang === 'he' ? 'בטל כניסה ביומטרית' : 'Disable Biometric Login',
    bioEmailTitle:   lang === 'he' ? 'אימות זהות' : 'Verify Your Identity',
    bioEmailSub:     lang === 'he' ? 'נשלח קוד אימות לכתובת הדוא"ל הרשומה בחשבונך, לפני הפעלת כניסה ביומטרית במכשיר זה.' : "We'll send a verification code to your account's email before enabling biometric login on this device.",
    bioSendCodeBtn:  lang === 'he' ? 'שלח קוד' : 'Send Code',
    bioCodeTitle:    lang === 'he' ? 'הזן את הקוד' : 'Enter the Code',
    bioCodeSub:      lang === 'he' ? 'הזן את הקוד בן 6 הספרות שנשלח למייל שלך. לאחר האימות תתבקש לאשר באמצעות זיהוי פנים/טביעת אצבע.' : "Enter the 6-digit code we emailed you. After verifying, you'll be asked to confirm with Face ID/fingerprint.",
    bioConfirmBtn:   lang === 'he' ? 'אמת והפעל' : 'Verify & Enable',
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="formSheet" onRequestClose={onClose}>
      <View style={sm.root}>

        {/* Header */}
        <View style={sm.header}>
          {(screen === 'setup' || screen === 'biometric_email' || screen === 'biometric_code') && (
            <Pressable onPress={() => setScreen('status')} style={sm.backBtn} accessibilityRole="button">
              <Text style={sm.backText}>{txt.back}</Text>
            </Pressable>
          )}
          <Text style={sm.title}>{txt.title}</Text>
          <Pressable
            onPress={onClose}
            style={sm.closeBtn}
            accessibilityRole="button"
            accessibilityLabel={txt.close}
          >
            <Text style={sm.closeText}>✕</Text>
          </Pressable>
        </View>

        {/* ── Loading ── */}
        {screen === 'loading' && (
          <View style={sm.centered}>
            <ActivityIndicator size="large" color="#2E86FF" />
          </View>
        )}

        {/* ── Status screen ── */}
        {screen === 'status' && (
          <View style={sm.body}>
            <View style={[sm.statusCard, totpEnabled ? sm.statusCardOn : sm.statusCardOff]}>
              <Text style={sm.statusIcon}>{totpEnabled ? '🛡️' : '⚠️'}</Text>
              <Text style={[sm.statusTitle, { color: totpEnabled ? '#10B981' : '#F59E0B' }]}>
                {totpEnabled ? txt.enabled : txt.disabled}
              </Text>
              <Text style={[sm.statusSub, isRtl && sm.textRight]}>
                {totpEnabled ? txt.enabledSub : txt.disabledSub}
              </Text>
            </View>

            {totpEnabled ? (
              <Text style={[sm.adminNote, isRtl && sm.textRight]}>{txt.contactAdmin}</Text>
            ) : (
              <Pressable
                style={[sm.primaryBtn, busy && sm.btnDisabled]}
                onPress={handleStartSetup}
                disabled={busy}
                accessibilityRole="button"
              >
                {busy
                  ? <ActivityIndicator color="#fff" />
                  : <Text style={sm.primaryBtnText}>{txt.enableBtn}</Text>
                }
              </Pressable>
            )}

            <Text style={[sm.setupTitle, isRtl && sm.textRight, { marginTop: 28 }]}>{txt.bioTitle}</Text>
            <View style={[sm.statusCard, biometricEnabled ? sm.statusCardOn : sm.statusCardOff]}>
              <Text style={sm.statusIcon}>{biometricEnabled ? '🛡️' : '🔓'}</Text>
              <Text style={[sm.statusTitle, { color: biometricEnabled ? '#10B981' : '#F59E0B' }]}>
                {biometricEnabled ? txt.bioEnabled : txt.bioDisabled}
              </Text>
              <Text style={[sm.statusSub, isRtl && sm.textRight]}>
                {biometricSupported ? txt.bioDisabledSub : txt.bioUnsupported}
              </Text>
            </View>

            {biometricEnabled ? (
              <Pressable
                style={sm.primaryBtn}
                onPress={handleDisableBiometric}
                accessibilityRole="button"
              >
                <Text style={sm.primaryBtnText}>{txt.bioDisableBtn}</Text>
              </Pressable>
            ) : biometricSupported ? (
              <Pressable
                style={sm.primaryBtn}
                onPress={handleStartBiometricSetup}
                accessibilityRole="button"
              >
                <Text style={sm.primaryBtnText}>{txt.bioEnableBtn}</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        {/* ── Biometric setup: confirm email, send code ── */}
        {screen === 'biometric_email' && (
          <View style={sm.body}>
            <Text style={[sm.setupTitle, isRtl && sm.textRight]}>{txt.bioEmailTitle}</Text>
            <Text style={[sm.setupSub, isRtl && sm.textRight]}>{txt.bioEmailSub}</Text>

            {error ? <Text style={sm.error}>{error}</Text> : null}

            <Pressable
              style={[sm.primaryBtn, busy && sm.btnDisabled]}
              onPress={handleSendBiometricCode}
              disabled={busy}
              accessibilityRole="button"
            >
              {busy
                ? <ActivityIndicator color="#fff" />
                : <Text style={sm.primaryBtnText}>{txt.bioSendCodeBtn}</Text>
              }
            </Pressable>
          </View>
        )}

        {/* ── Biometric setup: confirm emailed code, then native prompt ── */}
        {screen === 'biometric_code' && (
          <View style={sm.body}>
            <Text style={[sm.setupTitle, isRtl && sm.textRight]}>{txt.bioCodeTitle}</Text>
            <Text style={[sm.setupSub, isRtl && sm.textRight]}>{txt.bioCodeSub}</Text>

            <Text style={[sm.codeLabel, isRtl && sm.textRight]}>{txt.codeLabel}</Text>
            <TextInput accessibilityLabel={txt.codeLabel}
              style={sm.codeInput}
              value={biometricCode}
              onChangeText={t => { setBiometricCode(t); setError(''); }}
              keyboardType="number-pad"
              maxLength={6}
              placeholder="000000"
              placeholderTextColor="#9BA8C0"
              textAlign="center"
              autoFocus
            />

            {error ? <Text style={sm.error}>{error}</Text> : null}

            <Pressable
              style={[sm.primaryBtn, (busy || biometricCode.length !== 6) && sm.btnDisabled]}
              onPress={handleConfirmBiometricCode}
              disabled={busy || biometricCode.length !== 6}
              accessibilityRole="button"
            >
              {busy
                ? <ActivityIndicator color="#fff" />
                : <Text style={sm.primaryBtnText}>{txt.bioConfirmBtn}</Text>
              }
            </Pressable>
          </View>
        )}

        {/* ── Setup screen: show QR ── */}
        {screen === 'setup' && (
          <View style={sm.body}>
            <Text style={[sm.setupTitle, isRtl && sm.textRight]}>{txt.scanTitle}</Text>
            <Text style={[sm.setupSub, isRtl && sm.textRight]}>{txt.scanSub}</Text>

            {qrCode ? (
              <Image source={{ uri: qrCode }} style={sm.qr} />
            ) : (
              <View style={sm.qrPlaceholder}>
                <ActivityIndicator color="#2E86FF" />
              </View>
            )}

            {otpauthUrl && (
              <Pressable
                style={sm.openAuthBtn}
                onPress={() => Linking.openURL(otpauthUrl)}
                accessibilityRole="button"
              >
                <Text style={sm.openAuthText}>
                  {lang === 'he' ? '📱 פתח ב-Google Authenticator' : '📱 Open in Google Authenticator'}
                </Text>
              </Pressable>
            )}

            <Text style={[sm.codeLabel, isRtl && sm.textRight]}>{txt.codeLabel}</Text>
            <TextInput accessibilityLabel={txt.codeLabel}
              style={sm.codeInput}
              value={token}
              onChangeText={t => {
                const digits = t.replace(/\D/g, '');
                setToken(digits);
                setError('');
                // Auto-submit on the 6th digit (typed, pasted or autofilled).
                if (digits.length === 6 && !busy) handleConfirmSetup(digits);
              }}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              placeholderTextColor="#9BA8C0"
              textAlign="center"
              autoFocus
            />

            {error ? <Text style={sm.error}>{error}</Text> : null}

            <Pressable
              style={[sm.primaryBtn, (busy || token.length !== 6) && sm.btnDisabled]}
              onPress={() => handleConfirmSetup()}
              disabled={busy || token.length !== 6}
              accessibilityRole="button"
            >
              {busy
                ? <ActivityIndicator color="#fff" />
                : <Text style={sm.primaryBtnText}>{txt.activateBtn}</Text>
              }
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}

// ─── Shared TopBar component ──────────────────────────────────────────────────
// The right-hand action row used to be a lineup of individual icon buttons
// (lang, security, maintenance, delete-account, notification bell, sign out)
// — on screens with the most items (system_admin) that row was the tightest
// part of the header. Notifications and the language toggle are frequent,
// single-tap actions, so they stay as their own always-visible buttons; every
// other action (security, my details, sign-out) and the role's navigation are
// in the "☰" HeaderMenu, so the header stays a fixed, predictable width
// regardless of role. The navigation comes from components/roleMenu.ts; when
// the open screen belongs to an entry that covers several screens, the others
// show as a row of tabs under the bar (GroupTabs).
interface TopBarProps {
  name:      string;
  role:      keyof typeof ROLE_ACCENT;
  lang:      Lang;
  isRtl:     boolean;
  onToggleLang: () => void;
  onBeforeSignOut?: () => void | Promise<void>;
  /** Work waiting on a tab, by its key in roleMenu.ts — for screens that
   *  know the live number. Others fall back to unread notifications. */
  tabBadges?: Record<string, number>;
  /** Plain sizes by tab key (e.g. how many projects), shown in brackets. */
  tabCounts?: Record<string, number>;
  /** Hides the "← back" button — for a role's own home/dashboard screen,
   *  which is the bottom of its navigation stack right after login, so the
   *  button has nothing to go back to. Defaults to true (shown) everywhere
   *  else, unchanged from before this prop existed. */
  showBack?: boolean;
  /** Opens the hamburger as a full-screen slide-up sheet (see HeaderMenu)
   *  instead of the default small dropdown — for a role whose combined
   *  menu items (nav + account actions) are too long for a dropdown.
   *  Defaults to false, i.e. every other role's existing dropdown. */
  fullScreenMenu?: boolean;
  /** The role's own home/dashboard screen. Only there does the
   *  "your profile is missing details" banner show — it used to follow the
   *  user onto every screen. The ☰ menu's "My details" row (with its badge)
   *  still reaches the same form from anywhere. */
  isHome?: boolean;
}

export function TopBar({
  name, role, lang, isRtl, onToggleLang, onBeforeSignOut, tabBadges, tabCounts,
  showBack = true, fullScreenMenu = false, isHome = false,
}: TopBarProps) {
  const router = useRouter();
  // This bar's own screen, not the globally open one: a screen further down
  // the stack must keep its tab row while another slides over it.
  const route = useRoute();
  const isFocused = useIsFocused();
  const { tab: currentTab } = useLocalSearchParams<{ tab?: string }>();
  const accent = ROLE_ACCENT[role];
  const [securityModal, setSecurityModal] = useState(false);
  const [myDetailsModal, setMyDetailsModal] = useState(false);
  const myMissingFillable = fillableMissing(useMyProfileFields()).length;
  const myMissingCount = SHOW_MISSING_DETAILS_NOTICE ? myMissingFillable : 0;
  const { unreadCount, unreadByTargetScreen, isCommitteeSubstitute, hasThesisExams, markTabSeen } = useNotifications();
  const { roles, activeRole, coordinatorScopes } = useActiveRole();
  // SECURITY FIX: only student screens ever passed onBeforeSignOut wired up
  // to call POST /api/users/logout (which clears expoPushToken server-side)
  // — every other role's dashboard called signOut(auth) directly, so on a
  // shared/kiosk device that role's push token stayed live on their
  // Firestore user doc after logout, still receiving their notifications
  // (including grades/comments) for whoever signs in next this app session.
  // Made unconditional here instead of relying on each of ~19 screens to
  // opt in; onBeforeSignOut remains for screen-specific cleanup (e.g.
  // unsubscribing Firestore listeners) that only that screen knows about.
  const clearPushTokenOnLogout = async () => {
    try {
      await apiClient.post('/api/users/logout');
    } catch {}
  };

  const nav = roleNav(role, { roles, activeRole, isCommitteeSubstitute, hasThesisExams, coordinatorScopes });
  const current = findActive(nav, route.name, currentTab);
  const unreadFor = (leaf: NavLeaf) =>
    (leaf.badgeTargetScreens ?? []).reduce((sum, ts) => sum + (unreadByTargetScreen[ts] ?? 0), 0);
  const badgeFor = (leaf: NavLeaf) => tabBadges?.[leaf.key] ?? unreadFor(leaf);
  const navBadges = nav.map((entry) => entry.tabs.reduce((sum, leaf) => sum + unreadFor(leaf), 0));

  // Opening a screen clears only that screen's notifications, so new items
  // in its sibling tabs stay visible. A task still waiting keeps its badge.
  const currentScreens = current?.leaf.badgeTargetScreens;
  const currentUnread = current ? unreadFor(current.leaf) : 0;
  useEffect(() => {
    if (isFocused && currentUnread > 0 && currentScreens) markTabSeen(currentScreens);
  }, [isFocused, currentUnread, currentScreens, markTabSeen]);

  const homePath = nav.flatMap((entry) => entry.tabs).find((leaf) => leaf.isHome)?.href.split('?')[0];
  const openLeaf = (leaf: NavLeaf) => {
    const { path, params } = parseHref(leaf.href);
    if (isOnRoute(leaf.href, route.name)) {
      // Another section (or a pop-up) of the screen already open.
      if (Object.keys(params).length) router.setParams(params);
      return;
    }
    const href = { pathname: path, params: { ...params, lang } } as any;
    // Home is at the bottom of the stack — go back to it rather than opening
    // a second copy. Moving between two menu screens swaps them, so Back
    // always leads home instead of through every tab visited. From anywhere
    // else (an editor, a detail page) the current screen is kept.
    // The admin screens are a stack of their own with home inside it, so
    // swapping one for a screen outside would throw home away as well: that
    // one is opened on top, and coming back in returns to the same stack.
    const inAdmin = (p?: string) => !!p?.startsWith('/admin/');
    const from = current ? parseHref(current.leaf.href).path : undefined;
    if (from && (path === homePath || (inAdmin(path) && !inAdmin(from)))) router.dismissTo(href);
    else if (from && from !== homePath && inAdmin(path) === inAdmin(from)) router.replace(href);
    else router.push(href);
  };
  // Counts the click, then opens. Re-opening the screen already on display
  // isn't a use of it.
  const clickLeaf = (leaf: NavLeaf, key = leaf.key) => {
    if (leaf.key !== current?.leaf.key) recordMenuClick(role, activeRole, key);
    openLeaf(leaf);
  };
  const useFullScreenMenu = fullScreenMenu || role === 'system_admin';

  const handleSignOut = async () => {
    await clearPushTokenOnLogout();
    await onBeforeSignOut?.();
    await signOut(auth);
    setTimeout(() => router.replace('/(auth)/login'), 100);
  };

  const menuItems: HeaderMenuItem[] = [
    {
      key: 'my-details', icon: '👤',
      label: lang === 'he' ? 'הפרטים שלי' : 'My details',
      badge: myMissingCount,
      onPress: () => setMyDetailsModal(true),
      sectionTitle: useFullScreenMenu ? (lang === 'he' ? 'הגדרות' : 'Settings') : undefined,
    },
    {
      key: 'security', icon: '🔐',
      label: lang === 'he' ? 'אבטחה ואימות דו-שלבי' : 'Security & 2FA',
      onPress: () => setSecurityModal(true),
    },
    ...nav.map((entry, i): HeaderMenuItem => ({
      key: entry.key,
      icon: entry.icon,
      label: entry.label[lang],
      badge: navBadges[i],
      active: current?.entry.key === entry.key,
      dividerBefore: i === 0,
      sectionTitle: i === 0 && useFullScreenMenu ? (lang === 'he' ? 'ניווט' : 'Navigation') : undefined,
      onPress: () => clickLeaf(entry.tabs.find((t) => !t.isAction)!, entry.key),
    })),
    {
      key: 'sign-out', icon: '🚪', danger: true, dividerBefore: true,
      label: lang === 'he' ? 'יציאה' : 'Sign Out',
      onPress: handleSignOut,
    },
  ];

  return (
    <>
      <View style={[tb.bar, isRtl && tb.rowReverse]}>
        {/* Left: back + avatar + name — flexShrink so a long name/role list
            can never push the hamburger button off-screen */}
        <View style={[tb.left, isRtl && tb.rowReverse]}>
          {showBack && (
            <Pressable
              style={[tb.backBtn, { marginLeft: isRtl ? 10 : 0, marginRight: isRtl ? 0 : 10 }]}
              onPress={() => (router.canGoBack() ? router.back() : undefined)}
              accessibilityLabel={lang === 'he' ? 'חזרה' : 'Go back'}
              accessibilityRole="button"
            >
              <Text style={tb.backBtnText}>{isRtl ? '→' : '←'}</Text>
            </Pressable>
          )}
          <View style={[tb.avatar, { backgroundColor: accent.text }]}>
            <Text style={tb.avatarText}>{name?.charAt(0)?.toUpperCase() ?? '?'}</Text>
          </View>
          <View style={{ marginLeft: isRtl ? 0 : 10, marginRight: isRtl ? 10 : 0, flexShrink: 1, minWidth: 0 }}>
            <Text style={[tb.name, isRtl && tb.textRight]} numberOfLines={1} ellipsizeMode="tail">{name}</Text>
            <View style={[tb.roleBadge, { backgroundColor: accent.bg }]}>
              <Text style={[tb.roleText, { color: accent.text }]}>
                {accent.label[lang]}
              </Text>
            </View>
          </View>
        </View>

        {/* Right: notifications + language stay as their own always-visible
            buttons (they're the two most frequent, single-tap actions);
            everything else that used to live here — plus any page-specific
            extras — is inside the hamburger's dropdown. */}
        <View style={[tb.right, isRtl && tb.rowReverse]}>
          <Pressable
            style={[tb.iconBtn, { position: 'relative' }]}
            onPress={() => router.push('/(tabs)/notifications')}
            accessibilityLabel={lang === 'he' ? 'התראות' : 'Notifications'}
            accessibilityRole="button"
            hitSlop={{ top: 9, bottom: 9, left: 9, right: 9 }}
          >
            <Text style={tb.iconBtnText}>🔔</Text>
            {!!unreadCount && unreadCount > 0 && (
              <View style={hm.badgeDot}>
                <Text style={hm.badgeDotText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
              </View>
            )}
          </Pressable>
          <Pressable
            style={tb.langBtn}
            onPress={onToggleLang}
            accessibilityRole="button"
            accessibilityLabel={lang === 'he' ? 'החלף שפה לאנגלית' : 'Switch language to Hebrew'}
          >
            <Text style={tb.langText}>{lang === 'he' ? 'EN' : 'עב'}</Text>
          </Pressable>
          <TourTarget tourKey="menu">
            <HeaderMenu
              items={menuItems}
              isRtl={isRtl}
              triggerBadge={myMissingCount + navBadges.reduce((a, b) => a + b, 0)}
              fullScreen={useFullScreenMenu}
              title={lang === 'he' ? 'תפריט' : 'Menu'}
            />
          </TourTarget>
        </View>
      </View>

      {current && current.entry.tabs.length > 1 && (
        <GroupTabs
          entry={current.entry}
          activeKey={current.leaf.key}
          lang={lang}
          isRtl={isRtl}
          accent={accent.text}
          badgeFor={badgeFor}
          counts={tabCounts}
          onOpen={(leaf) => clickLeaf(leaf)}
        />
      )}

      {/* Thesis exam step waiting on this user — every screen with a TopBar. */}
      <ThesisExamAlert lang={lang} isRtl={isRtl} />

      {/* Own missing details (phone, names, gender) — home screen only. */}
      {isHome && <MissingDetailsBanner lang={lang} isRtl={isRtl} onOpen={() => setMyDetailsModal(true)} />}
      <MyDetailsModal visible={myDetailsModal} onClose={() => setMyDetailsModal(false)} lang={lang} isRtl={isRtl} displayName={name} />

      {/* 2FA Modal — rendered outside the bar so it overlays the whole screen */}
      <SecurityModal
        visible={securityModal}
        onClose={() => setSecurityModal(false)}
        lang={lang}
      />
    </>
  );
}

// ─── Shared stat card ─────────────────────────────────────────────────────────
export function StatCard({
  emoji, value, label, color = '#2E86FF', isRtl = false, onPress,
}: {
  emoji: string; value: string | number; label: string; color?: string; isRtl?: boolean;
  /** Optional quick-jump to wherever this stat's items actually live (e.g.
   *  the tab that lists them) — same "tap the metric, land on the right
   *  screen" convention already used by the coordinator overview's metric
   *  cards. Renders as a plain, non-interactive View when omitted, so every
   *  existing caller is unaffected. */
  onPress?: () => void;
}) {
  const content = (
    <>
      <Text style={sc.emoji}>{emoji}</Text>
      <Text style={[sc.value, { color }]}>{value}</Text>
      <Text style={[sc.label, isRtl && sc.labelRight]}>{label}</Text>
    </>
  );
  if (onPress) {
    return (
      <Pressable style={[sc.card, { borderTopColor: color }]} onPress={onPress} accessibilityRole="button">
        {content}
      </Pressable>
    );
  }
  return <View style={[sc.card, { borderTopColor: color }]}>{content}</View>;
}

export function SectionHeader({ title, isRtl }: { title: string; isRtl: boolean }) {
  return <Text style={[sh.title, isRtl && sh.right]}>{title}</Text>;
}

export function FacultyBadge({ facultyId, lang }: { facultyId: string; lang: Lang }) {
  const fc = getFacultyColor(facultyId);
  return (
    <View style={[fb.badge, { backgroundColor: fc.light, borderColor: fc.primary }]}>
      <View style={[fb.dot, { backgroundColor: fc.primary }]} />
      <Text style={[fb.text, { color: fc.primary }]}>{fc.label[lang]}</Text>
    </View>
  );
}

const STATUS_MAP = {
  active:               { bg: '#ECFDF5', color: '#10B981', he: 'פעיל',            en: 'Active' },
  pending:              { bg: '#F1F5F9', color: '#64748B', he: 'ממתין',           en: 'Pending' },
  submitted:            { bg: '#FFFBEB', color: '#F59E0B', he: 'הוגש',            en: 'Submitted' },
  supervisor_graded:    { bg: '#EFF6FF', color: '#2E86FF', he: 'נוקד ע"י מנחה',  en: 'Supervisor Graded' },
  coordinator_approved: { bg: '#ECFDF5', color: '#10B981', he: 'אושר ע"י רכז',   en: 'Coord. Approved' },
  completed:            { bg: '#ECFDF5', color: '#10B981', he: 'הושלם ✓',         en: 'Completed ✓' },
  approved:             { bg: '#ECFDF5', color: '#10B981', he: 'אושרה',           en: 'Approved' },
  rejected:             { bg: '#FEF2F2', color: '#EF4444', he: 'נדחתה',           en: 'Rejected' },
  meeting_requested:    { bg: '#FFF7ED', color: '#F97316', he: 'נדרשת פגישה',     en: 'Meeting Req.' },
  meeting_proposed:     { bg: '#FFF7ED', color: '#F97316', he: 'ממתין לבחירת מועד', en: 'Awaiting time pick' },
  meeting_confirmed:    { bg: '#ECFDF5', color: '#10B981', he: 'פגישה נקבעה',     en: 'Meeting Set' },
  in_progress:          { bg: '#EFF6FF', color: '#2E86FF', he: 'בתהליך',          en: 'In Progress' },
  published:            { bg: '#F0FDF4', color: '#16A34A', he: 'פורסם',           en: 'Published' },
  draft:                { bg: '#F8FAFC', color: '#94A3B8', he: 'טיוטה',           en: 'Draft' },
};

export function StatusBadge({ status, lang }: { status: string; lang: Lang }) {
  const cfg = STATUS_MAP[status as keyof typeof STATUS_MAP] ?? STATUS_MAP.pending;
  return (
    <View style={[stb.badge, { backgroundColor: cfg.bg }]}>
      <Text style={[stb.text, { color: cfg.color }]}>{cfg[lang]}</Text>
    </View>
  );
}

export const toDate = (val: Timestamp | string | null | undefined): Date | null => {
  if (!val) return null;
  if (typeof val === 'string') {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof (val as any).toDate === 'function') return (val as any).toDate();
  return null;
};

// ─── Styles ───────────────────────────────────────────────────────────────────
const tb = TopBarStyles;

const hm = HeaderMenuStyles;

const sc = StatCardStyles;

const sh = SectionHeaderStyles;

const fb = FacultyBadgeStyles;

const stb = StatusBadgeStyles;

// ─── Security Modal Styles ────────────────────────────────────────────────────
const sm = SecurityModalStyles;