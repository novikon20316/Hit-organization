// app/administrative_coordinator/signup-requests.tsx
// Students who signed up without being on the approved-students list, and
// staff who signed up —
// mirrors web's app/administrative_coordinator/signup-requests/page.tsx.
// The server returns only requests in the caller's own scope, and no account
// exists until one is approved. system_admin also chooses here which
// faculties accept requests.
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, TextInput, RefreshControl, Switch } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '@/src/api/apiClient';
import type { SignupRequestItem, StaffRequestItem, StudentRequestItem } from '@/src/api/signupRequests';
import { STAFF_RANK_LABELS, STAFF_TITLE_LABELS } from '@/constants/staffRank';
import { FACULTY_LABELS, facultyLabel, type FacultyId, type Lang } from '@/components/i18n';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import { majorsForFaculty } from '@/constants/permissions';
import { ap } from '@/constants/theme';
import { ScreenTopBar } from '@/components/ScreenTopBar';
import { useScreenLang } from '@/hooks/useScreenLang';

type ViewKind = 'pending' | 'decided';
const FACULTY_IDS = (Object.keys(FACULTY_LABELS) as FacultyId[]).filter((id) => id !== 'all');

const STATUS_LABEL: Record<SignupRequestItem['status'], Record<Lang, string>> = {
  pending: { he: 'ממתינה', en: 'Waiting' },
  approved: { he: 'אושרה', en: 'Approved' },
  rejected: { he: 'נדחתה', en: 'Rejected' },
  expired: { he: 'פג תוקפה', en: 'Expired' },
};
const DEGREE: Record<StudentRequestItem['degreeType'], Record<Lang, string>> = {
  bachelors: { he: 'תואר ראשון', en: "Bachelor's" },
  masters: { he: 'תואר שני', en: "Master's" },
};

const majorLabel = (facultyId: string, slug: string, lang: Lang) =>
  majorsForFaculty(facultyId).find((m) => m.slug === slug)?.label[lang] ?? slug;

function staffWarnings(r: StaffRequestItem, lang: Lang): string[] {
  const f = r.flags;
  if (!f) return [];
  const he = lang === 'he';
  return [
    f.alreadyRegistered && (he ? 'כבר קיים חשבון עם כתובת הדוא"ל הזו, ולכן אי אפשר לאשר.' : 'An account with this email already exists, so this can’t be approved.'),
    f.sameNameEmails.length > 0 && (he ? `כבר קיים חשבון סגל באותו שם: ${f.sameNameEmails.join(', ')}. ייתכן שזה אותו אדם.` : `A staff account with this name already exists: ${f.sameNameEmails.join(', ')}. It may be the same person.`),
    f.noThesis && (he ? 'בדרגה הזו לא ניתן להנחות תזה בהנדסת חשמל, רק פרויקטים.' : 'With this rank they can’t supervise a thesis in Electrical Engineering, only projects.'),
    f.listedTheses > 0 && (he ? `ברשימת הסטודנטים הם רשומים כמנחים של ${f.listedTheses} תזות. התזות לא ישויכו אליהם, ויש לבחור להן מנחה אחר/ת.` : `The student list names them as supervisor of ${f.listedTheses} thesis(es). Those won’t be linked to them and need another supervisor.`),
  ].filter((w): w is string => typeof w === 'string');
}

function warnings(r: SignupRequestItem, lang: Lang): string[] {
  if (r.kind === 'staff') return staffWarnings(r, lang);
  const f = r.flags;
  if (!f) return [];
  const he = lang === 'he';
  return [
    f.alreadyRegistered && (he ? 'כבר קיים חשבון עם תעודת הזהות הזו, ולכן אי אפשר לאשר.' : 'An account with this ID number already exists, so this can’t be approved.'),
    f.invalidIdNumber && (he ? 'מספר תעודת הזהות אינו תקין (ספרת ביקורת שגויה).' : 'The ID number isn’t valid (wrong check digit).'),
    f.listName && (he ? `תעודת הזהות ברשימה תחת שם אחר: ${f.listName}` : `This ID number is on the list under another name: ${f.listName}`),
    f.listMajor && (he ? `תעודת הזהות ברשימה בתוכנית אחרת: ${majorLabel(r.facultyId, f.listMajor, lang)}` : `This ID number is on the list for another program: ${majorLabel(r.facultyId, f.listMajor, lang)}`),
    f.onListElsewhere && (he ? 'תעודת הזהות ברשימה של פקולטה או תואר אחרים.' : 'This ID number is on the list of another faculty or degree.'),
    f.otherRequestsSameId > 0 && (he ? `יש עוד ${f.otherRequestsSameId} בקשות ממתינות עם אותה תעודת זהות.` : `${f.otherRequestsSameId} more waiting request(s) use the same ID number.`),
  ].filter((w): w is string => typeof w === 'string');
}

const formatDate = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export default function SignupRequestsScreen() {
  const [lang, setLang] = useScreenLang();
  const { roles } = useActiveRole();
  const he = lang === 'he';
  const textAlign = he ? 'right' : 'left';
  const [view, setView] = useState<ViewKind>('pending');
  const [items, setItems] = useState<SignupRequestItem[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get('/api/signup-requests', { params: { view, staff: '1' } });
      setItems(res.data.requests ?? []);
      setError('');
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'טעינת הבקשות נכשלה' : 'Failed to load requests'));
    }
  }, [view, he]);

  useEffect(() => { void load(); }, [load]);

  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ap.surface }}>
      <ScreenTopBar lang={lang} onToggleLang={() => setLang(he ? 'en' : 'he')} />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        <Text style={{ fontSize: 20, fontWeight: '700', color: ap.onSurface, textAlign }}>🆕 {he ? 'בקשות הרשמה' : 'Signup Requests'}</Text>
        <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, marginTop: 4, textAlign }}>
          {he
            ? 'אנשי סגל שנרשמו, וסטודנטים שנרשמו ואינם ברשימת הסטודנטים המאושרים. הם לא יכולים להיכנס למערכת עד לאישור.'
            : 'Staff who signed up, and students who signed up without being on the approved students list. They can’t get into the system until approved.'}
        </Text>

        {roles.includes('system_admin') && <FacultySwitches lang={lang} />}

        <View style={{ flexDirection: he ? 'row-reverse' : 'row', gap: 8, marginTop: 12 }}>
          {(['pending', 'decided'] as ViewKind[]).map((v) => {
            const on = v === view;
            return (
              <Pressable
                key={v}
                onPress={() => { if (!on) { setItems(null); setNotice(''); setView(v); } }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={{ flex: 1, borderRadius: 10, borderWidth: 1, borderColor: on ? ap.primary : ap.outlineVariant, backgroundColor: on ? ap.primary : 'transparent', paddingVertical: 10, alignItems: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: on ? '#fff' : ap.onSurface }}>
                  {v === 'pending' ? (he ? 'ממתינות' : 'Waiting') : (he ? 'הוחלטו (30 יום)' : 'Decided (30 days)')}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {!!notice && (
          <View style={{ marginTop: 12, backgroundColor: '#ECFDF5', borderRadius: 10, padding: 12 }}>
            <Text style={{ color: '#047857', fontSize: 13, textAlign }}>{notice}</Text>
          </View>
        )}
        {!!error && (
          <View style={{ marginTop: 12, backgroundColor: '#FEF2F2', borderRadius: 10, padding: 12 }}>
            <Text style={{ color: '#A8433A', fontSize: 13, textAlign }}>{error}</Text>
          </View>
        )}
        {items === null && !error && <ActivityIndicator size="large" color={ap.primary} style={{ marginTop: 30 }} />}
        {items?.length === 0 && (
          <Text style={{ marginTop: 20, fontSize: 13, color: ap.onSurfaceVariant, textAlign }}>
            {view === 'pending' ? (he ? 'אין בקשות ממתינות.' : 'No requests are waiting.') : (he ? 'אין בקשות להצגה.' : 'Nothing to show.')}
          </Text>
        )}

        {(items ?? []).map((r) => (
          <RequestCard key={r.id} r={r} lang={lang} onDecided={(m) => { setNotice(m); void load(); }} />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

function FacultySwitches({ lang }: { lang: Lang }) {
  const he = lang === 'he';
  const textAlign = he ? 'right' : 'left';
  const [on, setOn] = useState<string[] | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setOn((await apiClient.get('/api/signup-requests/settings')).data.facultyIds ?? []);
      setError('');
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'טעינת ההגדרות נכשלה' : 'Failed to load settings'));
    }
  }, [he]);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (id: string, enable: boolean) => {
    setSavingId(id);
    setError('');
    try {
      // From the latest saved list, so a change made elsewhere isn't undone.
      const latest: string[] = (await apiClient.get('/api/signup-requests/settings')).data.facultyIds ?? [];
      const next = enable ? [...new Set([...latest, id])] : latest.filter((f) => f !== id);
      setOn((await apiClient.put('/api/signup-requests/settings', { facultyIds: next })).data.facultyIds);
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSavingId(null);
    }
  };

  return (
    <View style={{ marginTop: 12, backgroundColor: ap.surfaceContainerLowest, borderRadius: 12, borderWidth: 1, borderColor: ap.outlineVariant, padding: 12 }}>
      <Text style={{ fontSize: 14, fontWeight: '700', color: ap.onSurface, textAlign }}>{he ? 'פקולטות שמקבלות בקשות מסטודנטים' : 'Faculties that accept student requests'}</Text>
      <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, marginTop: 4, textAlign }}>
        {he
          ? 'בפקולטה כבויה, רק סטודנטים מהרשימה יכולים להירשם. ללא רכז/ת מנהלי/ת מתאים/ה, הבקשות מגיעות למנהלי המערכת. בקשות סגל מתקבלות תמיד.'
          : 'In a faculty that is off, only students on the list can sign up. Where no administrative coordinator fits, requests go to the system admins. Staff requests are always accepted.'}
      </Text>
      {on === null && !error && <ActivityIndicator color={ap.primary} style={{ marginTop: 12 }} />}
      {on !== null && FACULTY_IDS.map((id) => (
        <View key={id} style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', gap: 10, marginTop: 8 }}>
          <Text style={{ flex: 1, fontSize: 13, color: ap.onSurface, textAlign }}>{facultyLabel(id, lang)}</Text>
          <Switch
            value={on.includes(id)}
            disabled={savingId !== null}
            onValueChange={(v) => void toggle(id, v)}
            trackColor={{ true: ap.primary }}
            accessibilityLabel={facultyLabel(id, lang)}
          />
        </View>
      ))}
      {!!error && (
        <Pressable onPress={() => void load()} accessibilityRole="button" style={{ marginTop: 10 }}>
          <Text style={{ fontSize: 12, color: '#A8433A', textAlign }}>{error} · {he ? 'רענון' : 'Refresh'}</Text>
        </Pressable>
      )}
    </View>
  );
}

function RequestCard({ r, lang, onDecided }: { r: SignupRequestItem; lang: Lang; onDecided: (message: string) => void }) {
  const he = lang === 'he';
  const textAlign = he ? 'right' : 'left';
  const row = he ? 'row-reverse' : 'row';
  const [checked, setChecked] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const notes = warnings(r, lang);
  const blocked = !!r.flags?.alreadyRegistered;

  const decide = async (kind: 'approve' | 'reject') => {
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post(`/api/signup-requests/${r.id}/${kind}`, kind === 'approve' ? { identityChecked: true } : { reason: reason.trim() });
      const done = kind === 'approve'
        ? (he ? `ההרשמה של ${r.displayName} אושרה.` : `${r.displayName} was approved.`)
        : (he ? `הבקשה של ${r.displayName} נדחתה.` : `${r.displayName}'s request was rejected.`);
      onDecided(res.data.emailSent ? done : `${done} ${he ? 'שליחת הדוא"ל נכשלה, יש לעדכן אותם ישירות.' : 'The email could not be sent, so please tell them yourself.'}`);
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'הפעולה נכשלה' : 'Action failed'));
      setBusy(false);
    }
  };

  const button = (label: string, onPress: () => void, opts: { disabled?: boolean; tone: 'primary' | 'danger' | 'plain' }) => {
    const color = opts.tone === 'primary' ? ap.primary : opts.tone === 'danger' ? '#A8433A' : ap.outlineVariant;
    return (
      <Pressable
        onPress={onPress}
        disabled={busy || opts.disabled}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy || !!opts.disabled }}
        style={{ flex: 1, borderWidth: 1, borderColor: color, backgroundColor: opts.tone === 'primary' ? ap.primary : 'transparent', borderRadius: 10, paddingVertical: 10, alignItems: 'center', opacity: busy || opts.disabled ? 0.6 : 1 }}
      >
        <Text style={{ fontSize: 14, fontWeight: '700', color: opts.tone === 'primary' ? '#fff' : opts.tone === 'danger' ? '#A8433A' : ap.onSurfaceVariant }}>{busy ? '…' : label}</Text>
      </Pressable>
    );
  };

  const details: Array<[string, string]> = r.kind === 'staff' ? [
    [he ? 'תואר' : 'Title', STAFF_TITLE_LABELS[r.academicTitle][lang]],
    [he ? 'דרגה' : 'Rank', STAFF_RANK_LABELS[r.academicRank][lang]],
    [he ? 'דוא"ל' : 'Email', r.email],
    [he ? 'נשלחה' : 'Sent', formatDate(r.requestedAt)],
  ] : [
    [he ? 'תעודת זהות' : 'ID number', r.studentId],
    [he ? 'דוא"ל' : 'Email', r.email],
    [he ? 'טלפון' : 'Phone', r.phoneNumber ?? '—'],
    [he ? 'שנת לימודים' : 'Year of study', r.yearOfStudy ? String(r.yearOfStudy) : '—'],
    [he ? 'נשלחה' : 'Sent', formatDate(r.requestedAt)],
  ];

  return (
    <View style={{ marginTop: 12, backgroundColor: ap.surfaceContainerLowest, borderRadius: 12, borderWidth: 1, borderColor: ap.outlineVariant, padding: 12 }}>
      <Text style={{ fontSize: 15, fontWeight: '700', color: ap.onSurface, textAlign }}>{r.displayName}</Text>
      <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign }}>
        {r.kind === 'staff' ? (he ? 'סגל' : 'Staff') : `${majorLabel(r.facultyId, r.major, lang)} · ${DEGREE[r.degreeType][lang]}`} · {facultyLabel(r.facultyId as FacultyId, lang)}
      </Text>
      {(r.status !== 'pending' || r.attempts > 1) && (
        <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface, marginTop: 4, textAlign }}>
          {r.status !== 'pending' ? STATUS_LABEL[r.status][lang] : he ? `ניסיון ${r.attempts} מתוך 3` : `Attempt ${r.attempts} of 3`}
        </Text>
      )}

      <View style={{ marginTop: 8, gap: 2 }}>
        {details.map(([label, value]) => (
          <View key={label} style={{ flexDirection: row, gap: 6 }}>
            <Text style={{ fontSize: 13, color: ap.onSurfaceVariant }}>{label}:</Text>
            <Text selectable style={{ fontSize: 13, color: ap.onSurface, flexShrink: 1 }}>{value}</Text>
          </View>
        ))}
      </View>

      {r.kind === 'student' && r.flags?.onListMatching && (
        <View style={{ marginTop: 10, backgroundColor: '#ECFDF5', borderRadius: 8, padding: 10 }}>
          <Text style={{ fontSize: 12, color: '#047857', textAlign }}>
            {he ? 'הסטודנט/ית נמצא/ת כעת ברשימה וכל הפרטים תואמים.' : 'This student is on the list now, and all details match.'}
          </Text>
        </View>
      )}
      {notes.length > 0 && (
        <View style={{ marginTop: 10, backgroundColor: '#FEF2F2', borderRadius: 8, padding: 10, gap: 4 }}>
          {notes.map((n) => <Text key={n} style={{ fontSize: 12, color: '#A8433A', textAlign }}>⚠️ {n}</Text>)}
        </View>
      )}

      {r.status !== 'pending' && (
        <Text style={{ marginTop: 8, fontSize: 12, color: ap.onSurfaceVariant, textAlign }}>
          {[r.decidedAt ? formatDate(r.decidedAt) : '', r.decidedByName ?? '', r.rejectionReason ? `${he ? 'סיבה' : 'Reason'}: ${r.rejectionReason}` : ''].filter(Boolean).join(' · ')}
        </Text>
      )}

      {r.status === 'pending' && (
        <View style={{ marginTop: 12, gap: 10 }}>
          {!blocked && !rejecting && (
            <Pressable
              onPress={() => setChecked((c) => !c)}
              disabled={busy}
              accessibilityRole="checkbox"
              accessibilityState={{ checked, disabled: busy }}
              style={{ flexDirection: row, alignItems: 'center', gap: 10 }}
            >
              <View style={{ width: 20, height: 20, borderRadius: 4, borderWidth: 2, borderColor: checked ? ap.primary : ap.outline, backgroundColor: checked ? ap.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {checked && <Text style={{ color: '#fff', fontSize: 12, fontWeight: '800' }}>✓</Text>}
              </View>
              <Text style={{ flex: 1, fontSize: 13, color: ap.onSurface, textAlign }}>
                {r.kind === 'staff'
                  ? (he ? 'בדקתי ברשומות של HIT שזה איש/אשת סגל ושהשם, הפקולטה, התואר והדרגה נכונים.' : 'I checked in HIT’s records that this is a staff member and that the name, faculty, title and rank are correct.')
                  : he ? 'בדקתי ברשומות של HIT שהשם, תעודת הזהות והתוכנית נכונים.' : 'I checked in HIT’s records that the name, ID number and program are correct.'}
              </Text>
            </Pressable>
          )}
          {rejecting && (
            <TextInput
              value={reason}
              onChangeText={setReason}
              editable={!busy}
              multiline
              maxLength={500}
              placeholder={he ? 'סיבת הדחייה (תישלח בדוא"ל)' : 'Reason (emailed to them)'}
              placeholderTextColor={ap.outline}
              accessibilityLabel={he ? 'סיבת הדחייה' : 'Reason for rejecting'}
              style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, padding: 10, minHeight: 70, fontSize: 14, color: ap.onSurface, textAlign, textAlignVertical: 'top' }}
            />
          )}
          {!!error && <Text style={{ fontSize: 12, color: '#A8433A', textAlign }}>{error}</Text>}
          <View style={{ flexDirection: row, gap: 8 }}>
            {rejecting ? (
              <>
                {button(he ? 'דחיית הבקשה' : 'Reject request', () => void decide('reject'), { tone: 'danger', disabled: reason.trim().length < 3 })}
                {button(he ? 'ביטול' : 'Cancel', () => setRejecting(false), { tone: 'plain' })}
              </>
            ) : (
              <>
                {!blocked && button(he ? 'אישור' : 'Approve', () => void decide('approve'), { tone: 'primary', disabled: !checked })}
                {button(he ? 'דחייה' : 'Reject', () => { setError(''); setRejecting(true); }, { tone: 'danger' })}
              </>
            )}
          </View>
        </View>
      )}
    </View>
  );
}
