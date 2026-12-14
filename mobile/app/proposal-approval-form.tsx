// app/proposal-approval-form.tsx
// "טופס אישור הצעת מחקר לתואר שני עם תיזה" — the Electrical M.Sc. thesis
// milestone "אישור סופי של הצעת המחקר" (server: services/proposalApprovalForm.ts;
// web: app/proposal-approval-form, which also has the printable layout).
//   ?milestoneId=…  the form, section by section; the current signer's own
//                   section is editable. Supervisor → program chair → grad
//                   school head sign in turn; coordinator-tier staff read it.
// Signing is the chain approval of the current stage; "return" is the chain
// rejection. The server enforces who may read or sign.

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, Pressable, ScrollView, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { apiClient, type ProposalApprovalFormView, type ProposalApprovalSignature } from '@/src/api/apiClient';
import { examinerSignatureStyle } from '@/utils/examinerSignature';
import type { Lang } from '@/components/i18n';

const C = { ink: '#1A2233', muted: '#6B7A99', line: '#D0D7E5', paper: '#F5F7FB', primary: '#2E86FF', danger: '#C0392B', success: '#2E7D4F' };
const OWN_INSTITUTION_HE = 'מכון טכנולוגי חולון (HIT)';

const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('he-IL') : '—');
const errorMessage = (err: any, fallback: string): string => err?.response?.data?.message || err?.message || fallback;

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
}

export default function ProposalApprovalFormScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ lang?: string; milestoneId?: string }>();
  const [lang, setLang] = useState<Lang>(params.lang === 'en' ? 'en' : 'he');
  const he = lang === 'he';
  const milestoneId = typeof params.milestoneId === 'string' && params.milestoneId ? params.milestoneId : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
      <View style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderColor: C.line }}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={he ? 'חזרה' : 'Back'}>
          <Text style={{ fontSize: 18, color: C.primary }}>{he ? '→' : '←'}</Text>
        </Pressable>
        <Text style={{ fontSize: 16, fontWeight: '700', color: C.ink }}>{he ? 'טופס אישור הצעת מחקר' : 'Proposal Approval Form'}</Text>
        <Pressable onPress={() => setLang(he ? 'en' : 'he')} accessibilityRole="button">
          <Text style={{ fontSize: 13, color: '#8899BB' }}>{he ? 'EN' : 'עב'}</Text>
        </Pressable>
      </View>
      {milestoneId
        ? <FormLoader milestoneId={milestoneId} he={he} />
        : <Text style={{ padding: 16, color: C.muted, textAlign: 'center' }}>{he ? 'חסר מזהה אבן דרך.' : 'Missing milestone id.'}</Text>}
    </SafeAreaView>
  );
}

function FormLoader({ milestoneId, he }: { milestoneId: string; he: boolean }) {
  const [view, setView] = useState<ProposalApprovalFormView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setView(await apiClient.getProposalApprovalForm(milestoneId));
      setError('');
    } catch (err) {
      setError(errorMessage(err, he ? 'הטעינה נכשלה' : 'Failed to load'));
    }
  }, [milestoneId, he]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <Text style={{ margin: 16, padding: 10, borderRadius: 8, backgroundColor: '#FDECEA', color: C.danger }}>{error}</Text>;
  if (!view) return <ActivityIndicator style={{ marginTop: 32 }} color={C.primary} />;
  return <FormBody key={`${view.currentRole}-${view.status}`} view={view} he={he} onChanged={load} />;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 16, borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 12 }}>
      <Text style={{ fontSize: 14, fontWeight: '700', color: C.ink, textAlign: 'right', marginBottom: 6 }}>{title}</Text>
      {children}
    </View>
  );
}

function Row({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <View style={{ flexDirection: 'row-reverse', justifyContent: 'space-between', gap: 8, paddingVertical: 4 }}>
      <Text style={{ fontSize: 13, color: C.muted }}>{label}</Text>
      <Text style={{ fontSize: 13, color: C.ink, flexShrink: 1, textAlign: 'left' }}>{value || '—'}</Text>
    </View>
  );
}

function Signature({ sig, valid }: { sig?: ProposalApprovalSignature; valid?: boolean }) {
  if (!sig) return <Text style={{ fontSize: 12, color: C.muted, textAlign: 'right', marginTop: 6 }}>טרם נחתם</Text>;
  const style = examinerSignatureStyle(sig.signerName, sig.facultyId, sig.role, null);
  return (
    <View style={{ marginTop: 8, alignItems: 'flex-end' }}>
      <Text style={{ fontSize: 18, color: style.color, fontFamily: style.fontFamily, fontStyle: 'italic' }}>{sig.signerName}</Text>
      <Text style={{ fontSize: 11, color: C.muted }}>{fmtDate(sig.signedAt)} · {sig.code}</Text>
      {valid === false && <Text style={{ fontSize: 11, color: C.danger, fontWeight: '700' }}>⚠️ החתימה אינה תקפה — הנתונים שונו לאחר החתימה</Text>}
    </View>
  );
}

function Check({ checked, onPress, label, disabled }: { checked: boolean; onPress?: () => void; label: string; disabled?: boolean }) {
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      style={{ flexDirection: 'row-reverse', alignItems: 'flex-start', gap: 8, marginTop: 6 }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
    >
      <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1, borderColor: C.muted, backgroundColor: checked ? C.success : '#fff', alignItems: 'center', justifyContent: 'center' }}>
        {checked && <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>✓</Text>}
      </View>
      <Text style={{ fontSize: 13, color: C.ink, flex: 1, textAlign: 'right' }}>{label}</Text>
    </Pressable>
  );
}

const inputStyle = { borderWidth: 1, borderColor: C.line, borderRadius: 8, padding: 8, fontSize: 13, color: C.ink, textAlign: 'right' as const, marginTop: 4 };

function FormBody({ view, he, onChanged }: { view: ProposalApprovalFormView; he: boolean; onChanged: () => Promise<void> }) {
  const a = view.autoFill;
  const sup = view.sections.supervisor;
  const ph = view.sections.program_head;
  const gsh = view.sections.grad_school_head;
  const editing = view.canSign ? view.currentRole : null;

  const [rank, setRank] = useState(sup?.answers.rank ?? '');
  const [affiliation, setAffiliation] = useState(sup?.answers.affiliation || OWN_INSTITUTION_HE);
  const [coRank, setCoRank] = useState(sup?.answers.coSupervisorRank ?? '');
  const [coAffiliation, setCoAffiliation] = useState(sup?.answers.coSupervisorAffiliation || (a.coSupervisorName ? OWN_INSTITUTION_HE : ''));
  const [agreed, setAgreed] = useState(false);
  const [revised, setRevised] = useState(ph?.answers.revisedPerReviewers ?? false);
  const [comments, setComments] = useState(gsh?.answers.comments ?? '');
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const supName = splitName(a.supervisorName);

  const sign = async () => {
    setError('');
    if (editing === 'supervisor') {
      if (!rank.trim()) return setError(he ? 'יש למלא את הדרגה של המנחה.' : "Enter the supervisor's rank.");
      if (!affiliation.trim()) return setError(he ? 'יש למלא את ההשתייכות של המנחה.' : "Enter the supervisor's affiliation.");
      if (!agreed) return setError(he ? 'יש לאשר את הצהרת המנחה.' : "Confirm the supervisor's statement.");
    }
    const section = editing === 'supervisor'
      ? { rank, affiliation, coSupervisorRank: coRank, coSupervisorAffiliation: coAffiliation, agreed: true }
      : editing === 'program_head' ? { revisedPerReviewers: revised } : { comments };
    setBusy(true);
    try {
      await apiClient.signProposalApprovalForm(view.milestoneId, section);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, he ? 'החתימה נכשלה' : 'Signing failed'));
    } finally {
      setBusy(false);
    }
  };

  const sendBack = async () => {
    if (!reason.trim()) return setError(he ? 'יש לכתוב את סיבת ההחזרה.' : 'Write the reason for returning it.');
    setBusy(true);
    setError('');
    try {
      await apiClient.returnProposalApprovalForm(view.milestoneId, reason.trim());
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, he ? 'ההחזרה נכשלה' : 'Returning failed'));
    } finally {
      setBusy(false);
    }
  };

  const status = view.approved
    ? (he ? '✅ הטופס נחתם במלואו ואושר.' : '✅ The form is fully signed and approved.')
    : view.currentRole === null
      ? (he ? 'הסטודנט/ית טרם שלח/ה את אבן הדרך.' : "The student hasn't sent the milestone yet.")
      : view.canSign
        ? (he ? '✍️ ממתין לחתימתך — מלא/י את החלק שלך וחתום/י.' : '✍️ Awaiting your signature.')
        : (he ? 'ממתין לחתימה של בעל/ת התפקיד הבא/ה.' : 'Awaiting the next signer.');

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
      <Text style={{ fontSize: 13, color: C.ink, backgroundColor: C.paper, padding: 10, borderRadius: 8, textAlign: he ? 'right' : 'left' }}>{status}</Text>
      {view.lastReturn && view.currentRole === 'supervisor' && (
        <Text style={{ marginTop: 8, fontSize: 13, color: C.danger, backgroundColor: '#FDECEA', padding: 10, borderRadius: 8, textAlign: 'right' }}>
          ↩️ הוחזר לתיקון על ידי {view.lastReturn.byName} ({fmtDate(view.lastReturn.at)}): {view.lastReturn.reason}
        </Text>
      )}
      <Text style={{ marginTop: 12, fontSize: 15, fontWeight: '700', color: C.ink, textAlign: 'center' }}>טופס אישור הצעת מחקר לתואר שני עם תיזה</Text>
      <Text style={{ fontSize: 12, color: C.muted, textAlign: 'center', marginTop: 2 }}>תאריך: {view.finalApprovalDate ? fmtDate(view.finalApprovalDate) : '—'}</Text>

      <Section title="א. פרטי הסטודנט/ית">
        <Row label="שם פרטי" value={a.studentFirstName} />
        <Row label="שם המשפחה" value={a.studentLastName} />
        <Row label='ת"ז' value={a.studentIdNumber} />
        <Row label="יחידה אקדמית" value={a.academicUnitHe} />
      </Section>

      <Section title="ב. פרטי עבודת המחקר">
        <Row label="נושא המחקר (בעברית)" value={a.titleHe} />
        <Row label="נושא המחקר (באנגלית)" value={a.titleEn} />
        <Row label="סוג העבודה" value="☒ מחקר (תזה)" />
      </Section>

      <Section title="ג. פרטי המנחה/ים">
        <Text style={{ fontSize: 13, fontWeight: '700', color: C.ink, textAlign: 'right' }}>מנחה אחראי/ת: {supName.first} {supName.last}</Text>
        {editing === 'supervisor' ? (
          <>
            <TextInput accessibilityLabel="דרגה" value={rank} onChangeText={setRank} placeholder="דרגה *" style={inputStyle} />
            <TextInput accessibilityLabel="השתייכות" value={affiliation} onChangeText={setAffiliation} placeholder="השתייכות *" style={inputStyle} />
          </>
        ) : (
          <>
            <Row label="דרגה" value={sup?.answers.rank} />
            <Row label="השתייכות" value={sup?.answers.affiliation} />
          </>
        )}
        {a.coSupervisorName && (
          <View style={{ marginTop: 10 }}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: C.ink, textAlign: 'right' }}>מנחה שותף/ה: {a.coSupervisorName}</Text>
            {editing === 'supervisor' ? (
              <>
                <TextInput accessibilityLabel="דרגת המנחה השותף/ה" value={coRank} onChangeText={setCoRank} placeholder="דרגה" style={inputStyle} />
                <TextInput accessibilityLabel="השתייכות המנחה השותף/ה" value={coAffiliation} onChangeText={setCoAffiliation} placeholder="השתייכות" style={inputStyle} />
              </>
            ) : (
              <>
                <Row label="דרגה" value={sup?.answers.coSupervisorRank} />
                <Row label="השתייכות" value={sup?.answers.coSupervisorAffiliation} />
              </>
            )}
          </View>
        )}
        <Text style={{ marginTop: 10, fontSize: 13, fontWeight: '700', color: C.ink, textAlign: 'right' }}>הצהרת המנחה האחראי/ת:</Text>
        <Check
          checked={editing === 'supervisor' ? agreed : !!sup}
          onPress={() => setAgreed((v) => !v)}
          disabled={editing !== 'supervisor'}
          label="הנני מסכים כי הצעת מחקר זו תבוצע בהדרכתי."
        />
        <Signature sig={sup?.signature} valid={view.validity.supervisor} />
      </Section>

      <Section title='ד. אישור יו"ר התכנית הפקולטית לתואר שני'>
        <Text style={{ fontSize: 13, color: C.ink, textAlign: 'right' }}>אני מאשר/ת את ההצעה וממליץ/ה לראש מערך לימודי מוסמכים לאשר אותה.</Text>
        <Check
          checked={editing === 'program_head' ? revised : !!ph?.answers.revisedPerReviewers}
          onPress={() => setRevised((v) => !v)}
          disabled={editing !== 'program_head'}
          label="ההצעה תוקנה לאור הערות הבודקים (אם רלוונטי)."
        />
        <Signature sig={ph?.signature} valid={view.validity.program_head} />
      </Section>

      <Section title='ה. אישור ראש ביה"ס ללמודי מוסמכים'>
        {editing === 'grad_school_head' ? (
          <TextInput accessibilityLabel="הערות" value={comments} onChangeText={setComments} placeholder="הערות" multiline style={[inputStyle, { minHeight: 70, textAlignVertical: 'top' }]} />
        ) : (
          <Row label="הערות" value={gsh?.answers.comments} />
        )}
        <Signature sig={gsh?.signature} valid={view.validity.grad_school_head} />
      </Section>

      {editing && (
        <View style={{ marginTop: 16, gap: 8 }}>
          {!!error && <Text style={{ fontSize: 13, color: C.danger, backgroundColor: '#FDECEA', padding: 10, borderRadius: 8 }}>{error}</Text>}
          {returning && (
            <TextInput
              accessibilityLabel={he ? 'סיבת ההחזרה' : 'Reason for returning it'}
              value={reason}
              onChangeText={setReason}
              placeholder={he ? 'סיבת ההחזרה *' : 'Reason *'}
              multiline
              style={[inputStyle, { minHeight: 60, textAlignVertical: 'top' }]}
            />
          )}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              onPress={() => (returning ? sendBack() : setReturning(true))}
              disabled={busy}
              style={{ flex: 1, borderWidth: 1, borderColor: C.danger, borderRadius: 8, padding: 12, alignItems: 'center', opacity: busy ? 0.6 : 1 }}
              accessibilityRole="button"
            >
              <Text style={{ color: C.danger, fontWeight: '700', fontSize: 13 }}>
                {returning
                  ? (he ? 'שליחת ההחזרה' : 'Send it back')
                  : editing === 'supervisor'
                    ? (he ? '↩️ החזרה לסטודנט/ית' : '↩️ Return to student')
                    : (he ? '↩️ החזרה למנחה' : '↩️ Return to supervisor')}
              </Text>
            </Pressable>
            {returning ? (
              <Pressable onPress={() => { setReturning(false); setReason(''); }} style={{ flex: 1, borderWidth: 1, borderColor: C.line, borderRadius: 8, padding: 12, alignItems: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.ink, fontSize: 13 }}>{he ? 'ביטול' : 'Cancel'}</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={sign}
                disabled={busy}
                style={{ flex: 1, backgroundColor: C.success, borderRadius: 8, padding: 12, alignItems: 'center', opacity: busy ? 0.6 : 1 }}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>✍️ {he ? 'אישור וחתימה' : 'Approve and sign'}</Text>}
              </Pressable>
            )}
          </View>
        </View>
      )}
      <Text style={{ marginTop: 16, fontSize: 11, color: C.muted, textAlign: 'center' }}>
        {he ? 'להדפסה / שמירה כ-PDF פתח/י את הטופס באתר.' : 'To print or save as PDF, open the form on the website.'}
      </Text>
    </ScrollView>
  );
}
