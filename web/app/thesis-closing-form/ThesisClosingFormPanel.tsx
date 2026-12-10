'use client';

// app/thesis-closing-form/ThesisClosingFormPanel.tsx
// The form itself, laid out like the faculty's Word form ("טופס סיכום וסגירת
// עבודת תזה"): 1. thesis details (auto-filled), 2. course of the work,
// 3. thesis outputs, 4. final grade + supervisor's impression, 5. the
// supervisor's approval and signature. Editable only for the supervisor
// before submission; read-only afterwards and for staff.
//
// Publication rule: if ONLY "לא" is ticked, everything from the question up
// to section 4 is skipped (hidden, not required). Otherwise the three article
// fields are required and "other outputs" stays optional ("ככל שישנם").

import { useEffect, useMemo, useState } from 'react';
import {
  apiClient,
  type ThesisClosingAnswers,
  type ThesisClosingFormView,
  type ThesisClosingPublicationOutcome,
} from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';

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

const draftKey = (projectId: string) => `thesisClosingDraft:${projectId}`;

function formatDate(iso: string | null | undefined, he: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString(he ? 'he-IL' : 'en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function ThesisClosingFormPanel({ view, lang, onSubmitted }: { view: ThesisClosingFormView; lang: 'he' | 'en'; onSubmitted: () => void | Promise<void> }) {
  const he = lang === 'he';
  const { userData } = useAuth();
  const editable = view.status === 'open' && view.canSubmit;
  const auto = view.autoFill;

  const [answers, setAnswers] = useState<ThesisClosingAnswers>(view.answers ?? EMPTY);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Unsent work survives a reload (local to this browser only).
  useEffect(() => {
    if (!editable) return;
    try {
      const saved = localStorage.getItem(draftKey(view.projectId));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore a local draft once
      if (saved) setAnswers({ ...EMPTY, ...JSON.parse(saved), confirmed: false });
    } catch { /* ignore a broken draft */ }
  }, [editable, view.projectId]);
  useEffect(() => {
    if (!editable) return;
    try { localStorage.setItem(draftKey(view.projectId), JSON.stringify(answers)); } catch { /* storage full/blocked */ }
  }, [answers, editable, view.projectId]);

  const skipped = answers.publicationOutcomes.length === 1 && answers.publicationOutcomes[0] === 'none';
  const set = <K extends keyof ThesisClosingAnswers>(key: K, value: ThesisClosingAnswers[K]) => setAnswers((a) => ({ ...a, [key]: value }));

  const missing = useMemo(() => {
    const m: string[] = [];
    if (!answers.workSteps.some((s) => s.trim())) m.push(he ? 'תיאור מהלך העבודה (לפחות נקודה אחת)' : 'Course of the work (at least one point)');
    if (answers.publicationOutcomes.length === 0) m.push(he ? 'שאלת הפרסום המדעי' : 'The publication question');
    if (answers.publicationOutcomes.length > 0 && !skipped) {
      if (!answers.articleTitle.trim()) m.push(he ? 'שם המאמר' : 'Article title');
      if (!answers.journalOrConference.trim()) m.push(he ? 'שם כתב העת / הכנס' : 'Journal / conference');
      if (!answers.publicationStatus.trim()) m.push(he ? 'סטטוס הפרסום' : 'Publication status');
    }
    if (!answers.generalImpression.trim()) m.push(he ? 'התרשמות כללית מעבודת התזה' : 'General impression');
    if (!answers.confirmed) m.push(he ? 'אישור המנחה' : "Supervisor's confirmation");
    return m;
  }, [answers, skipped, he]);

  const toggleOutcome = (key: ThesisClosingPublicationOutcome) => {
    const has = answers.publicationOutcomes.includes(key);
    set('publicationOutcomes', has ? answers.publicationOutcomes.filter((k) => k !== key) : [...answers.publicationOutcomes, key]);
  };

  const submit = async () => {
    setSubmitting(true);
    setError('');
    try {
      await apiClient.submitThesisClosingForm(view.projectId, {
        ...answers,
        workSteps: answers.workSteps.map((s) => s.trim()).filter(Boolean),
      });
      try { localStorage.removeItem(draftKey(view.projectId)); } catch { /* ignore */ }
      setConfirmOpen(false);
      await onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'ההגשה נכשלה' : 'Submission failed');
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls = 'w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-ink disabled:opacity-80';
  const readCls = 'whitespace-pre-wrap rounded-md bg-paper px-3 py-2 text-sm text-ink';
  const signerName = view.signature?.signerName ?? (editable ? userData?.displayName : null) ?? auto?.supervisorNames[0] ?? '—';

  return (
    <div className="mx-auto grid max-w-3xl gap-5 rounded-xl border border-line bg-surface p-5" dir={he ? 'rtl' : 'ltr'}>
      <header>
        <h2 className="text-lg font-bold text-ink">{he ? 'טופס סיכום וסגירת עבודת תזה' : 'Thesis Summary and Closing Form'}</h2>
        <p className="mt-1 text-sm text-muted">
          {he
            ? 'הנחיה למנחה: עם סיום עבודת התזה, יש למלא את הפרטים הבאים ולהעבירם למזכירות הפקולטה לצורך תיעוד וסיכום העבודה.'
            : "Supervisor's instructions: once the thesis is complete, fill in the following details; they go to the faculty secretariat to document and summarize the work."}
        </p>
        {!editable && view.status === 'submitted' && (
          <p className="mt-2 inline-block rounded-full bg-success-bg px-2.5 py-1 text-xs font-semibold text-success">{he ? 'הוגש ונחתם' : 'Submitted and signed'}</p>
        )}
      </header>

      {/* 1. Thesis details — auto-filled */}
      <Section n={1} title={he ? 'פרטי התזה' : 'Thesis details'}>
        <ReadRow label={he ? 'שם הסטודנט/ית' : 'Student name'} value={auto?.studentNames.join(', ') || '—'} />
        <ReadRow label={he ? 'שם מנחה התזה' : 'Thesis supervisor'} value={auto?.supervisorNames.join(', ') || '—'} />
        <ReadRow label={he ? 'נושא התזה' : 'Thesis subject'} value={auto?.thesisTitle || '—'} />
        <ReadRow label={he ? 'תאריך סיום התזה' : 'Thesis completion date'} value={formatDate(auto?.completionDate, he)} />
        <div>
          <p className="text-xs font-semibold text-muted">{he ? 'שמות הבוחנים מהמוסד האקדמי ממנו הגיעו' : 'Examiners and the academic institution they came from'}</p>
          {auto?.examiners.length ? (
            <ul className={`${readCls} mt-1 list-none`}>
              {auto.examiners.map((e, i) => <li key={i}>{e.name} - {e.institution || (he ? 'מוסד לא צוין' : 'institution not given')}</li>)}
            </ul>
          ) : <p className={`${readCls} mt-1`}>—</p>}
        </div>
      </Section>

      {/* 2. Course of the work */}
      <Section n={2} title={he ? 'תיאור קצר של מהלך העבודה' : 'Short description of the course of the work'} required={editable}>
        <p className="text-xs text-muted">{he ? 'נא לתאר בנקודות את עיקרי העבודה, שלבי המחקר המרכזיים והפעולות שבוצעו במסגרת התזה.' : 'Describe in points the main work, the key research stages and the actions taken in the thesis.'}</p>
        {editable ? (
          <div className="grid gap-2">
            {answers.workSteps.map((s, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className="mt-2 text-ink" aria-hidden>•</span>
                <textarea
                  value={s}
                  rows={2}
                  maxLength={5000}
                  onChange={(e) => set('workSteps', answers.workSteps.map((x, j) => (j === i ? e.target.value : x)))}
                  aria-label={he ? `נקודה ${i + 1}` : `Point ${i + 1}`}
                  className={inputCls}
                />
                {answers.workSteps.length > 1 && (
                  <button type="button" onClick={() => set('workSteps', answers.workSteps.filter((_, j) => j !== i))} className="mt-2 text-xs text-danger hover:underline" aria-label={he ? `הסרת נקודה ${i + 1}` : `Remove point ${i + 1}`}>✕</button>
                )}
              </div>
            ))}
            {answers.workSteps.length < 20 && (
              <button type="button" onClick={() => set('workSteps', [...answers.workSteps, ''])} className="justify-self-start text-xs font-semibold text-primary hover:underline">
                + {he ? 'הוספת נקודה' : 'Add a point'}
              </button>
            )}
          </div>
        ) : (
          <ul className={`${readCls} list-disc ps-6`}>{answers.workSteps.map((s, i) => <li key={i}>{s}</li>)}</ul>
        )}
      </Section>

      {/* 3. Thesis outputs */}
      <Section n={3} title={he ? 'תוצרי התזה' : 'Thesis outputs'}>
        <fieldset>
          <legend className="text-sm font-semibold text-ink">
            {he ? 'האם העבודה הניבה פרסום מדעי או תוצר מחקרי אחר?' : 'Did the work produce a scientific publication or another research output?'}
            {editable && <span className="text-danger"> *</span>}
          </legend>
          <p className="text-xs text-muted">{he ? 'ניתן לסמן יותר מתשובה אחת.' : 'You can tick more than one answer.'}</p>
          <div className="mt-1 grid gap-1">
            {OUTCOMES.map((o) => (
              <label key={o.key} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={answers.publicationOutcomes.includes(o.key)} disabled={!editable} onChange={() => toggleOutcome(o.key)} />
                {he ? o.he : o.en}
              </label>
            ))}
          </div>
        </fieldset>

        {skipped ? (
          <p className="text-xs text-muted">{he ? 'סומן "לא" בלבד — שדות הפרסום והתוצרים הנוספים אינם נדרשים.' : 'Only "No" is ticked — the publication and other-output fields are skipped.'}</p>
        ) : answers.publicationOutcomes.length > 0 && (
          <>
            <p className="text-sm font-semibold text-ink">{he ? 'במקרה של פרסום או הגשת מאמר:' : 'For a published or submitted article:'}</p>
            <Field label={he ? 'שם המאמר' : 'Article title'} required={editable}>
              <input type="text" maxLength={500} value={answers.articleTitle} disabled={!editable} onChange={(e) => set('articleTitle', e.target.value)} className={inputCls} />
            </Field>
            <Field label={he ? 'שם כתב העת - "דירוג JCR\\SCIMAGO" / הכנס' : 'Journal name - "JCR\\SCImago ranking" / conference'} required={editable}>
              <input type="text" maxLength={500} value={answers.journalOrConference} disabled={!editable} onChange={(e) => set('journalOrConference', e.target.value)} className={inputCls} />
            </Field>
            <Field label={he ? 'סטטוס הפרסום' : 'Publication status'} required={editable}>
              <input type="text" maxLength={500} value={answers.publicationStatus} disabled={!editable} onChange={(e) => set('publicationStatus', e.target.value)} className={inputCls} />
            </Field>
            <Field label={he ? 'תוצרים נוספים, ככל שישנם' : 'Other outputs, if any'} hint={he ? '(למשל פטנט, אב־טיפוס, פיתוח טכנולוגי או שיתוף פעולה מחקרי)' : '(e.g. a patent, prototype, technological development or research collaboration)'}>
              <textarea rows={3} maxLength={5000} value={answers.otherOutputs} disabled={!editable} onChange={(e) => set('otherOutputs', e.target.value)} className={inputCls} />
            </Field>
          </>
        )}
      </Section>

      {/* 4. Final grade + impression */}
      <Section n={4} title={he ? 'ציון סופי והתרשמות המנחה' : "Final grade and the supervisor's impression"}>
        <ReadRow label={he ? 'ציון סופי לתזה' : 'Final thesis grade'} value={auto?.finalGrade != null ? String(auto.finalGrade) : '—'} />
        <Field label={he ? 'התרשמות כללית מעבודת התזה' : 'General impression of the thesis'} required={editable}
          hint={he ? 'נא להתייחס בקצרה לאיכות העבודה, לרמת המחקר, לעצמאות הסטודנט/ית, לתרומה המקצועית או המחקרית ולתוצאות המרכזיות.' : "Briefly address the quality of the work, the research level, the student's independence, the professional or research contribution and the main results."}>
          {editable
            ? <textarea rows={5} maxLength={5000} value={answers.generalImpression} onChange={(e) => set('generalImpression', e.target.value)} className={inputCls} />
            : <p className={readCls}>{answers.generalImpression}</p>}
        </Field>
      </Section>

      {/* 5. Supervisor's approval */}
      <Section n={5} title={he ? 'אישור המנחה' : "Supervisor's approval"}>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-1" checked={answers.confirmed} disabled={!editable} onChange={(e) => set('confirmed', e.target.checked)} />
          <span>{he ? 'אני מאשר/ת כי הפרטים המפורטים בטופס זה משקפים את עבודת התזה ואת תוצריה.' : 'I confirm that the details in this form reflect the thesis and its outputs.'}{editable && <span className="text-danger"> *</span>}</span>
        </label>
        <ReadRow label={he ? 'שם המנחה' : "Supervisor's name"} value={signerName} />
        <div>
          <p className="text-xs font-semibold text-muted">{he ? 'חתימה' : 'Signature'}</p>
          {view.signature ? (
            <div className={`${readCls} mt-1`}>
              <p>✍️ {he ? `נחתם דיגיטלית על ידי ${view.signature.signerName}` : `Digitally signed by ${view.signature.signerName}`}</p>
              <p className="text-xs text-muted">
                {he ? view.signature.positionHe : view.signature.positionEn} · {he ? view.signature.facultyNameHe : view.signature.facultyNameEn} · {view.signature.code}
              </p>
              {view.signatureValid === false && (
                <p className="mt-1 text-xs font-semibold text-danger">{he ? '⚠️ החתימה אינה תקפה — תוכן הטופס שונה לאחר החתימה.' : '⚠️ Signature invalid — the form was changed after signing.'}</p>
              )}
            </div>
          ) : (
            <p className="mt-1 text-xs text-muted">{he ? 'הטופס ייחתם דיגיטלית בשמך בעת ההגשה.' : 'The form is digitally signed in your name when you submit it.'}</p>
          )}
        </div>
        <ReadRow label={he ? 'תאריך' : 'Date'} value={view.signature ? formatDate(view.signature.signedAt, he) : formatDate(new Date().toISOString(), he)} />
      </Section>

      {error && <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      {editable && (
        <div className="grid gap-2">
          {missing.length > 0 && (
            <p className="text-xs text-muted">{he ? 'חסר: ' : 'Missing: '}{missing.join(' · ')}</p>
          )}
          {confirmOpen ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-paper p-3">
              <p className="text-sm text-ink">{he ? 'להגיש ולחתום על הטופס? לאחר ההגשה לא ניתן לשנות אותו.' : "Submit and sign the form? It can't be changed afterwards."}</p>
              <button type="button" disabled={submitting} onClick={() => void submit()} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-ink disabled:opacity-60">
                {submitting ? '…' : he ? 'הגשה וחתימה' : 'Submit and sign'}
              </button>
              <button type="button" disabled={submitting} onClick={() => setConfirmOpen(false)} className="rounded-md border border-line px-4 py-2 text-sm text-ink">
                {he ? 'ביטול' : 'Cancel'}
              </button>
            </div>
          ) : (
            <button type="button" disabled={missing.length > 0} onClick={() => setConfirmOpen(true)} className="justify-self-start rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-ink disabled:opacity-50">
              ✍️ {he ? 'הגשה וחתימה' : 'Submit and sign'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ n, title, required, children }: { n: number; title: string; required?: boolean; children: React.ReactNode }) {
  return (
    <section className="grid gap-2 border-t border-line pt-4 first-of-type:border-t-0 first-of-type:pt-0">
      <h3 className="text-base font-bold text-ink">{n}. {title}{required && <span className="text-danger"> *</span>}</h3>
      {children}
    </section>
  );
}

function ReadRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className="mt-0.5 whitespace-pre-wrap rounded-md bg-paper px-3 py-2 text-sm text-ink">{value}</p>
    </div>
  );
}

function Field({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="grid gap-1">
      <span className="text-sm font-semibold text-ink">{label}{required && <span className="text-danger"> *</span>}</span>
      {hint && <span className="text-xs text-muted">{hint}</span>}
      {children}
    </label>
  );
}
