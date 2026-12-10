// app/thesis-closing-form.tsx
// "טופס מעקב בסיום תזה" — Electrical M.Sc. thesis closing form (server:
// services/thesisClosingForm.ts; web: app/thesis-closing-form). The
// supervisor fills and signs it once the thesis's final grade got its final
// approval; the administrative coordinator and system admins read it.
//   ?projectId=…  the form   (no projectId) staff: list of submitted forms.
// If ONLY "לא" is ticked for the publication question, the article fields
// and "other outputs" are skipped; otherwise the three article fields are
// required. The server enforces every rule; this screen only follows it.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ActivityIndicator, Pressable, ScrollView, TextInput, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  apiClient,
  type ThesisClosingAnswers,
  type ThesisClosingFormView,
  type ThesisClosingPublicationOutcome,
} from '@/src/api/apiClient';
import type { Lang } from '@/components/i18n';

const OUTCOMES: Array<{ key: ThesisClosingPublicationOutcome; he: string; en: string }> = [
  { key: 'published', he: 'כן, מאמר שפורסם', en: 'Yes, a published article' },
  { key: 'accepted', he: 'כן, מאמר התקבל לפרסום', en: 'Yes, an article accepted for publication' },
  { key: 'under_review', he: 'כן, מאמר הוגש ונמצא בתהליך שיפוט', en: 'Yes, an article submitted and under review' },
  { key: 'other_output', he: 'כן, תוצר אחר', en: 'Yes, another output' },
  { key: 'none', he: 'לא', en: 'No' },
];

const EMPTY: ThesisClosingAnswers = {
  workSteps: ['', '', '', ''],
  publicationOutcomes: [],
  articleTitle: '',
  journalOrConference: '',
  publicationStatus: '',
  otherOutputs: '',
  generalImpression: '',
  confirmed: false,
};

const C = { ink: '#1A2233', muted: '#6B7A99', line: '#D0D7E5', paper: '#F5F7FB', primary: '#2E86FF', danger: '#C0392B', success: '#2E7D4F' };

function formatDate(iso: string | null | undefined, he: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString(he ? 'he-IL' : 'en-GB');
}

function errorMessage(err: any, fallback: string): string {
  return err?.response?.data?.message || err?.message || fallback;
}

export default function ThesisClosingFormScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ lang?: string; projectId?: string }>();
  const [lang, setLang] = useState<Lang>(params.lang === 'en' ? 'en' : 'he');
  const he = lang === 'he';
  const projectId = typeof params.projectId === 'string' && params.projectId ? params.projectId : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
      <View style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderColor: C.line }}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={he ? 'חזרה' : 'Back'}>
          <Text style={{ fontSize: 18, color: C.primary }}>{he ? '→' : '←'}</Text>
        </Pressable>
        <Text style={{ fontSize: 17, fontWeight: '700', color: C.ink }}>{he ? 'טופס מעקב בסיום תזה' : 'Thesis Closing Form'}</Text>
        <Pressable onPress={() => setLang(he ? 'en' : 'he')} accessibilityRole="button">
          <Text style={{ fontSize: 13, color: '#8899BB' }}>{he ? 'EN' : 'עב'}</Text>
        </Pressable>
      </View>
      {projectId ? <FormLoader projectId={projectId} he={he} /> : <StaffList he={he} lang={lang} />}
    </SafeAreaView>
  );
}

function StaffList({ he, lang }: { he: boolean; lang: Lang }) {
  const router = useRouter();
  const [forms, setForms] = useState<Awaited<ReturnType<typeof apiClient.listThesisClosingForms>>['forms'] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiClient.listThesisClosingForms().then((r) => setForms(r.forms)).catch((e) => setError(errorMessage(e, he ? 'הטעינה נכשלה' : 'Failed to load')));
  }, [he]);
  if (error) return <Text style={{ margin: 16, color: C.danger, textAlign: he ? 'right' : 'left' }}>{error}</Text>;
  if (!forms) return <ActivityIndicator style={{ marginTop: 24 }} />;
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
      {forms.length === 0 && <Text style={{ color: C.muted, textAlign: he ? 'right' : 'left' }}>{he ? 'אין טפסי מעקב בסיום תזה שהוגשו.' : 'No thesis closing forms have been submitted.'}</Text>}
      {forms.map((f) => (
        <Pressable
          key={f.projectId}
          onPress={() => router.push(`/thesis-closing-form?projectId=${encodeURIComponent(f.projectId)}&lang=${lang}` as any)}
          accessibilityRole="button"
          style={{ borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 12 }}
        >
          <Text style={{ fontWeight: '700', color: C.ink, textAlign: he ? 'right' : 'left' }}>{f.thesisTitle || '—'}</Text>
          <Text style={{ fontSize: 12, color: C.muted, textAlign: he ? 'right' : 'left' }}>
            {f.studentNames.join(', ')} · {he ? 'מנחה' : 'Supervisor'}: {f.supervisorNames.join(', ')}
            {f.submittedAt ? ` · ${formatDate(f.submittedAt, he)}` : ''}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function FormLoader({ projectId, he }: { projectId: string; he: boolean }) {
  const [view, setView] = useState<ThesisClosingFormView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setView(await apiClient.getThesisClosingForm(projectId));
      setError('');
    } catch (e) {
      setError(errorMessage(e, he ? 'הטעינה נכשלה' : 'Failed to load'));
    }
  }, [projectId, he]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <Text style={{ margin: 16, color: C.danger, textAlign: he ? 'right' : 'left' }}>{error}</Text>;
  if (!view) return <ActivityIndicator style={{ marginTop: 24 }} />;
  if (view.status === 'not_available') {
    return (
      <Text style={{ margin: 16, color: C.muted, textAlign: he ? 'right' : 'left' }}>
        {he ? 'הטופס ייפתח לאחר שהרכזת האדמיניסטרטיבית תיתן את האישור הסופי לציון התזה.' : "The form opens once the administrative coordinator gives the thesis's final grade its final approval."}
      </Text>
    );
  }
  return <FormBody view={view} he={he} onSubmitted={load} />;
}

function FormBody({ view, he, onSubmitted }: { view: ThesisClosingFormView; he: boolean; onSubmitted: () => Promise<void> }) {
  const editable = view.status === 'open' && view.canSubmit;
  const auto = view.autoFill;
  const [a, setA] = useState<ThesisClosingAnswers>(view.answers ?? EMPTY);
  const [submitting, setSubmitting] = useState(false);
  const set = <K extends keyof ThesisClosingAnswers>(k: K, v: ThesisClosingAnswers[K]) => setA((x) => ({ ...x, [k]: v }));
  const skipped = a.publicationOutcomes.length === 1 && a.publicationOutcomes[0] === 'none';
  const align = { textAlign: (he ? 'right' : 'left') as 'right' | 'left' };

  const missing = useMemo(() => {
    const m: string[] = [];
    if (!a.workSteps.some((s) => s.trim())) m.push(he ? 'תיאור מהלך העבודה' : 'Course of the work');
    if (a.publicationOutcomes.length === 0) m.push(he ? 'שאלת הפרסום המדעי' : 'The publication question');
    if (a.publicationOutcomes.length > 0 && !skipped) {
      if (!a.articleTitle.trim()) m.push(he ? 'שם המאמר' : 'Article title');
      if (!a.journalOrConference.trim()) m.push(he ? 'שם כתב העת / הכנס' : 'Journal / conference');
      if (!a.publicationStatus.trim()) m.push(he ? 'סטטוס הפרסום' : 'Publication status');
    }
    if (!a.generalImpression.trim()) m.push(he ? 'התרשמות כללית' : 'General impression');
    if (!a.confirmed) m.push(he ? 'אישור המנחה' : "Supervisor's confirmation");
    return m;
  }, [a, skipped, he]);

  const toggle = (k: ThesisClosingPublicationOutcome) =>
    set('publicationOutcomes', a.publicationOutcomes.includes(k) ? a.publicationOutcomes.filter((x) => x !== k) : [...a.publicationOutcomes, k]);

  const doSubmit = async () => {
    setSubmitting(true);
    try {
      await apiClient.submitThesisClosingForm(view.projectId, { ...a, workSteps: a.workSteps.map((s) => s.trim()).filter(Boolean) });
      await onSubmitted();
    } catch (e) {
      Alert.alert(he ? 'שגיאה' : 'Error', errorMessage(e, he ? 'ההגשה נכשלה' : 'Submission failed'));
    } finally {
      setSubmitting(false);
    }
  };
  const submit = () => Alert.alert(
    he ? 'הגשה וחתימה' : 'Submit and sign',
    he ? 'להגיש ולחתום על הטופס? לאחר ההגשה לא ניתן לשנות אותו.' : "Submit and sign the form? It can't be changed afterwards.",
    [{ text: he ? 'ביטול' : 'Cancel', style: 'cancel' }, { text: he ? 'הגשה וחתימה' : 'Submit and sign', onPress: () => void doSubmit() }],
  );

  const input = (value: string, onChange: (v: string) => void, multiline = false, label?: string) => (
    <TextInput
      value={value}
      onChangeText={onChange}
      editable={editable}
      multiline={multiline}
      maxLength={multiline ? 5000 : 500}
      accessibilityLabel={label}
      style={[{ borderWidth: 1, borderColor: C.line, borderRadius: 8, padding: 10, color: C.ink, backgroundColor: editable ? '#fff' : C.paper, minHeight: multiline ? 72 : undefined, textAlignVertical: multiline ? 'top' : 'center' }, align]}
    />
  );
  const Read = ({ label, value }: { label: string; value: string }) => (
    <View style={{ gap: 2 }}>
      <Text style={[{ fontSize: 12, fontWeight: '700', color: C.muted }, align]}>{label}</Text>
      <Text style={[{ backgroundColor: C.paper, borderRadius: 8, padding: 10, color: C.ink }, align]}>{value}</Text>
    </View>
  );
  const Label = ({ text, required }: { text: string; required?: boolean }) => (
    <Text style={[{ fontWeight: '700', color: C.ink }, align]}>{text}{required && editable ? <Text style={{ color: C.danger }}> *</Text> : null}</Text>
  );
  const Heading = ({ n, text }: { n: number; text: string }) => (
    <Text style={[{ fontSize: 16, fontWeight: '800', color: C.ink, marginTop: 12 }, align]}>{n}. {text}</Text>
  );
  const Check = ({ checked, onPress, text }: { checked: boolean; onPress: () => void; text: string }) => (
    <Pressable onPress={editable ? onPress : undefined} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: !editable }}
      style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
      <Text style={{ fontSize: 18, color: checked ? C.primary : C.muted }}>{checked ? '☑' : '☐'}</Text>
      <Text style={[{ color: C.ink, flexShrink: 1 }, align]}>{text}</Text>
    </Pressable>
  );

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      <Text style={[{ fontSize: 17, fontWeight: '800', color: C.ink }, align]}>{he ? 'טופס סיכום וסגירת עבודת תזה' : 'Thesis Summary and Closing Form'}</Text>
      <Text style={[{ color: C.muted, fontSize: 13 }, align]}>
        {he ? 'הנחיה למנחה: עם סיום עבודת התזה, יש למלא את הפרטים הבאים ולהעבירם למזכירות הפקולטה לצורך תיעוד וסיכום העבודה.' : "Supervisor's instructions: once the thesis is complete, fill in the following details for the faculty secretariat."}
      </Text>
      {view.status === 'submitted' && <Text style={[{ color: C.success, fontWeight: '700' }, align]}>{he ? '✓ הוגש ונחתם' : '✓ Submitted and signed'}</Text>}

      <Heading n={1} text={he ? 'פרטי התזה' : 'Thesis details'} />
      <Read label={he ? 'שם הסטודנט/ית' : 'Student name'} value={auto?.studentNames.join(', ') || '—'} />
      <Read label={he ? 'שם מנחה התזה' : 'Thesis supervisor'} value={auto?.supervisorNames.join(', ') || '—'} />
      <Read label={he ? 'נושא התזה' : 'Thesis subject'} value={auto?.thesisTitle || '—'} />
      <Read label={he ? 'תאריך סיום התזה' : 'Thesis completion date'} value={formatDate(auto?.completionDate, he)} />
      <Read label={he ? 'שמות הבוחנים מהמוסד האקדמי ממנו הגיעו' : 'Examiners and their academic institution'}
        value={auto?.examiners.length ? auto.examiners.map((e) => `${e.name} - ${e.institution || (he ? 'מוסד לא צוין' : 'institution not given')}`).join('\n') : '—'} />

      <Heading n={2} text={he ? 'תיאור קצר של מהלך העבודה' : 'Short description of the course of the work'} />
      <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'נא לתאר בנקודות את עיקרי העבודה, שלבי המחקר המרכזיים והפעולות שבוצעו במסגרת התזה.' : 'Describe in points the main work, the key research stages and the actions taken.'}</Text>
      {editable ? (
        <>
          {a.workSteps.map((s, i) => (
            <View key={i} style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'flex-start', gap: 6 }}>
              <Text style={{ marginTop: 10, color: C.ink }}>•</Text>
              <View style={{ flex: 1 }}>{input(s, (v) => set('workSteps', a.workSteps.map((x, j) => (j === i ? v : x))), true, he ? `נקודה ${i + 1}` : `Point ${i + 1}`)}</View>
              {a.workSteps.length > 1 && (
                <Pressable onPress={() => set('workSteps', a.workSteps.filter((_, j) => j !== i))} accessibilityRole="button" accessibilityLabel={he ? 'הסרת נקודה' : 'Remove point'}>
                  <Text style={{ marginTop: 10, color: C.danger }}>✕</Text>
                </Pressable>
              )}
            </View>
          ))}
          {a.workSteps.length < 20 && (
            <Pressable onPress={() => set('workSteps', [...a.workSteps, ''])} accessibilityRole="button">
              <Text style={[{ color: C.primary, fontWeight: '700' }, align]}>+ {he ? 'הוספת נקודה' : 'Add a point'}</Text>
            </Pressable>
          )}
        </>
      ) : (
        <Text style={[{ backgroundColor: C.paper, borderRadius: 8, padding: 10, color: C.ink }, align]}>{a.workSteps.map((s) => `• ${s}`).join('\n')}</Text>
      )}

      <Heading n={3} text={he ? 'תוצרי התזה' : 'Thesis outputs'} />
      <Label text={he ? 'האם העבודה הניבה פרסום מדעי או תוצר מחקרי אחר?' : 'Did the work produce a scientific publication or another research output?'} required />
      <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'ניתן לסמן יותר מתשובה אחת.' : 'You can tick more than one answer.'}</Text>
      {OUTCOMES.map((o) => <Check key={o.key} checked={a.publicationOutcomes.includes(o.key)} onPress={() => toggle(o.key)} text={he ? o.he : o.en} />)}
      {skipped ? (
        <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'סומן "לא" בלבד — שדות הפרסום והתוצרים הנוספים אינם נדרשים.' : 'Only "No" is ticked — the publication fields are skipped.'}</Text>
      ) : a.publicationOutcomes.length > 0 && (
        <>
          <Text style={[{ fontWeight: '700', color: C.ink }, align]}>{he ? 'במקרה של פרסום או הגשת מאמר:' : 'For a published or submitted article:'}</Text>
          <Label text={he ? 'שם המאמר' : 'Article title'} required />
          {input(a.articleTitle, (v) => set('articleTitle', v), false, he ? 'שם המאמר' : 'Article title')}
          <Label text={he ? 'שם כתב העת - "דירוג JCR\\SCIMAGO" / הכנס' : 'Journal - "JCR\\SCImago ranking" / conference'} required />
          {input(a.journalOrConference, (v) => set('journalOrConference', v), false, he ? 'שם כתב העת / הכנס' : 'Journal / conference')}
          <Label text={he ? 'סטטוס הפרסום' : 'Publication status'} required />
          {input(a.publicationStatus, (v) => set('publicationStatus', v), false, he ? 'סטטוס הפרסום' : 'Publication status')}
          <Label text={he ? 'תוצרים נוספים, ככל שישנם' : 'Other outputs, if any'} />
          <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? '(למשל פטנט, אב־טיפוס, פיתוח טכנולוגי או שיתוף פעולה מחקרי)' : '(e.g. a patent, prototype, technological development or research collaboration)'}</Text>
          {input(a.otherOutputs, (v) => set('otherOutputs', v), true, he ? 'תוצרים נוספים' : 'Other outputs')}
        </>
      )}

      <Heading n={4} text={he ? 'ציון סופי והתרשמות המנחה' : "Final grade and the supervisor's impression"} />
      <Read label={he ? 'ציון סופי לתזה' : 'Final thesis grade'} value={auto?.finalGrade != null ? String(auto.finalGrade) : '—'} />
      <Label text={he ? 'התרשמות כללית מעבודת התזה' : 'General impression of the thesis'} required />
      <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'נא להתייחס בקצרה לאיכות העבודה, לרמת המחקר, לעצמאות הסטודנט/ית, לתרומה המקצועית או המחקרית ולתוצאות המרכזיות.' : "Briefly address the quality, research level, the student's independence, the contribution and the main results."}</Text>
      {input(a.generalImpression, (v) => set('generalImpression', v), true, he ? 'התרשמות כללית' : 'General impression')}

      <Heading n={5} text={he ? 'אישור המנחה' : "Supervisor's approval"} />
      <Check checked={a.confirmed} onPress={() => set('confirmed', !a.confirmed)} text={he ? 'אני מאשר/ת כי הפרטים המפורטים בטופס זה משקפים את עבודת התזה ואת תוצריה.' : 'I confirm that the details in this form reflect the thesis and its outputs.'} />
      <Read label={he ? 'שם המנחה' : "Supervisor's name"} value={view.signature?.signerName ?? auto?.supervisorNames[0] ?? '—'} />
      {view.signature ? (
        <View style={{ backgroundColor: C.paper, borderRadius: 8, padding: 10, gap: 2 }}>
          <Text style={[{ color: C.ink }, align]}>✍️ {he ? `נחתם דיגיטלית על ידי ${view.signature.signerName}` : `Digitally signed by ${view.signature.signerName}`}</Text>
          <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? view.signature.positionHe : view.signature.positionEn} · {he ? view.signature.facultyNameHe : view.signature.facultyNameEn} · {view.signature.code}</Text>
          <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'תאריך' : 'Date'}: {formatDate(view.signature.signedAt, he)}</Text>
          {view.signatureValid === false && <Text style={[{ color: C.danger, fontWeight: '700', fontSize: 12 }, align]}>{he ? '⚠️ החתימה אינה תקפה — תוכן הטופס שונה לאחר החתימה.' : '⚠️ Signature invalid — the form changed after signing.'}</Text>}
        </View>
      ) : (
        <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'הטופס ייחתם דיגיטלית בשמך בעת ההגשה.' : 'The form is digitally signed in your name when you submit it.'}</Text>
      )}

      {editable && (
        <View style={{ gap: 6, marginTop: 8 }}>
          {missing.length > 0 && <Text style={[{ color: C.muted, fontSize: 12 }, align]}>{he ? 'חסר: ' : 'Missing: '}{missing.join(' · ')}</Text>}
          <Pressable
            onPress={submit}
            disabled={missing.length > 0 || submitting}
            accessibilityRole="button"
            style={{ backgroundColor: C.primary, opacity: missing.length > 0 || submitting ? 0.5 : 1, borderRadius: 8, paddingVertical: 12, alignItems: 'center' }}
          >
            <Text style={{ color: '#fff', fontWeight: '700' }}>{submitting ? '…' : `✍️ ${he ? 'הגשה וחתימה' : 'Submit and sign'}`}</Text>
          </Pressable>
        </View>
      )}
    </ScrollView>
  );
}
