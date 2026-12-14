'use client';

// app/proposal-approval-form/page.tsx
// "טופס אישור הצעת מחקר לתואר שני עם תיזה" — the Electrical M.Sc. thesis
// milestone "אישור סופי של הצעת המחקר" (server: services/proposalApprovalForm.ts).
//   ?milestoneId=…  the form, laid out like the faculty's paper form, with the
//                   current signer's section editable. The supervisor, the
//                   program chair and the graduate school head sign in turn;
//                   coordinator-tier staff read it. Never the student.
// Signing is the chain approval of the current stage; "return" is the chain
// rejection (heads → back to the supervisor; supervisor → the student).
// The server enforces who may read or sign; this page only follows it.
// Printable: the browser's print / save as PDF prints only the form.

import { useCallback, useEffect, useState } from 'react';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLanguage } from '@/contexts/LanguageContext';
import { LanguageToggle } from '@/components/LanguageToggle';
import {
  apiClient,
  type ProposalApprovalFormView,
  type ProposalApprovalSectionRole,
  type ProposalApprovalSignature,
} from '@/lib/apiClient';
import { VALID_ROLES } from '@/lib/roles';
import { examinerSignatureStyle } from '@/lib/examinerSignature';

const OWN_INSTITUTION_HE = 'מכון טכנולוגי חולון (HIT)';

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
}

const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('he-IL') : '');

export default function ProposalApprovalFormPage() {
  const { loading: guardLoading, isAllowed } = useRequireRole(VALID_ROLES);
  const { lang } = useLanguage();
  const he = lang === 'he';
  // Read once from window.location (no useSearchParams → no Suspense needed).
  const [milestoneId, setMilestoneId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot read of the URL
    setMilestoneId(new URLSearchParams(window.location.search).get('milestoneId'));
  }, []);

  if (guardLoading || !isAllowed || milestoneId === undefined) {
    return <div className="flex min-h-screen items-center justify-center bg-paper"><p className="text-sm text-muted">…</p></div>;
  }

  return (
    <div className="flex min-h-screen flex-col bg-paper print:min-h-0 print:bg-white">
      <header className="flex items-center justify-between gap-3 p-4 print:hidden">
        <button
          type="button"
          onClick={() => window.history.back()}
          className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface"
        >
          {he ? '→ חזרה' : '← Back'}
        </button>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
          >
            🖨️ {he ? 'הדפסה / שמירה כ-PDF' : 'Print / Save as PDF'}
          </button>
          <LanguageToggle />
        </div>
      </header>
      <main className="flex-1 px-4 pb-16 print:p-0">
        {milestoneId
          ? <FormLoader milestoneId={milestoneId} he={he} />
          : <p className="text-center text-sm text-muted">{he ? 'חסר מזהה אבן דרך בקישור.' : 'The link is missing the milestone id.'}</p>}
      </main>
    </div>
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
      setError(err instanceof Error ? err.message : he ? 'הטעינה נכשלה' : 'Failed to load');
    }
  }, [milestoneId, he]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
    void load();
  }, [load]);

  if (error) return <p className="mx-auto max-w-3xl rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  if (!view) return <p className="text-center text-sm text-muted">…</p>;
  return <ProposalApprovalForm view={view} he={he} onChanged={load} />;
}

// ── The form ──────────────────────────────────────────────────────────────

const cell = 'border border-ink/70 px-2 py-1.5 align-middle';
const headCell = `${cell} bg-surface font-semibold print:bg-white`;
const inputCls = 'w-full rounded border border-line bg-paper px-1.5 py-1 text-sm text-ink print:border-0 print:p-0';

function SignatureCell({ sig, valid }: { sig?: ProposalApprovalSignature; valid?: boolean }) {
  if (!sig) return <span className="text-muted">&nbsp;</span>;
  const style = examinerSignatureStyle(sig.signerName, sig.facultyId, sig.role, null);
  return (
    <div className="leading-tight">
      <span style={{ color: style.color, fontFamily: style.fontFamily }} className="text-lg">{sig.signerName}</span>
      <div className="font-mono text-[10px] text-muted" dir="ltr">{sig.code}</div>
      {valid === false && <div className="text-[10px] font-semibold text-danger">⚠️ החתימה אינה תקפה — הנתונים שונו לאחר החתימה</div>}
    </div>
  );
}

function SignTable({ name, sig, valid }: { name: string; sig?: ProposalApprovalSignature; valid?: boolean }) {
  return (
    <table className="mt-2 w-full border-collapse text-sm">
      <thead>
        <tr><th className={headCell}>שם</th><th className={headCell}>חתימה</th><th className={headCell}>תאריך</th></tr>
      </thead>
      <tbody>
        <tr>
          <td className={`${cell} h-12 w-1/3`}>{sig?.signerName ?? name}</td>
          <td className={`${cell} w-1/3`}><SignatureCell sig={sig} valid={valid} /></td>
          <td className={`${cell} w-1/3`}>{fmtDate(sig?.signedAt)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function ProposalApprovalForm({ view, he, onChanged }: { view: ProposalApprovalFormView; he: boolean; onChanged: () => Promise<void> }) {
  const a = view.autoFill;
  const sup = view.sections.supervisor;
  const ph = view.sections.program_head;
  const gsh = view.sections.grad_school_head;
  const editing: ProposalApprovalSectionRole | null = view.canSign ? view.currentRole : null;

  // The editing signer's answers — pre-filled from what they signed before
  // (a supervisor correcting a returned form starts from their last answers).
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
  const coName = splitName(a.coSupervisorName ?? '');

  const sign = async () => {
    setError('');
    if (editing === 'supervisor') {
      if (!rank.trim()) return setError(he ? 'יש למלא את הדרגה של המנחה.' : "Enter the supervisor's rank.");
      if (!affiliation.trim()) return setError(he ? 'יש למלא את ההשתייכות של המנחה.' : "Enter the supervisor's affiliation.");
      if (!agreed) return setError(he ? 'יש לאשר את הצהרת המנחה.' : "Confirm the supervisor's statement.");
    }
    const section = editing === 'supervisor'
      ? { rank, affiliation, coSupervisorRank: coRank, coSupervisorAffiliation: coAffiliation, agreed: true }
      : editing === 'program_head'
        ? { revisedPerReviewers: revised }
        : { comments };
    setBusy(true);
    try {
      await apiClient.signProposalApprovalForm(view.milestoneId, section);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'החתימה נכשלה' : 'Signing failed');
    } finally {
      setBusy(false);
    }
  };

  const sendBack = async () => {
    if (!reason.trim()) return setError(he ? 'יש לכתוב את סיבת ההחזרה.' : 'Write the reason for returning it.');
    setBusy(true);
    setError('');
    try {
      await apiClient.coordinatorRejectMilestone(view.milestoneId, reason.trim());
      setReturning(false);
      setReason('');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'ההחזרה נכשלה' : 'Returning failed');
    } finally {
      setBusy(false);
    }
  };

  const statusLine = view.approved
    ? (he ? '✅ הטופס נחתם במלואו ואושר.' : '✅ The form is fully signed and approved.')
    : view.currentRole === null
      ? (he ? 'הסטודנט/ית טרם שלח/ה את אבן הדרך — הטופס ייפתח לחתימה לאחר השליחה.' : "The student hasn't sent the milestone yet — the form opens for signing once they do.")
      : view.canSign
        ? (he ? '✍️ ממתין לחתימתך — מלא/י את החלק שלך וחתום/י.' : '✍️ Awaiting your signature — fill in your part and sign.')
        : (he
          ? `ממתין לחתימת ${view.currentRole === 'supervisor' ? 'המנחה' : view.currentRole === 'program_head' ? 'יו"ר התכנית' : 'ראש ביה"ס ללימודי מוסמכים'}.`
          : `Awaiting the ${view.currentRole === 'supervisor' ? 'supervisor' : view.currentRole === 'program_head' ? 'program chair' : 'graduate school head'}'s signature.`);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="mb-3 grid gap-2 print:hidden">
        <p className="rounded-md bg-surface px-3 py-2 text-sm text-ink">{statusLine}</p>
        {view.lastReturn && view.currentRole === 'supervisor' && (
          <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
            {he
              ? `↩️ הטופס הוחזר לתיקון על ידי ${view.lastReturn.byName} (${fmtDate(view.lastReturn.at)}): ${view.lastReturn.reason}`
              : `↩️ Returned for correction by ${view.lastReturn.byName} (${fmtDate(view.lastReturn.at)}): ${view.lastReturn.reason}`}
          </p>
        )}
      </div>

      <article dir="rtl" lang="he" className="rounded-[var(--radius)] border border-line bg-surface p-6 text-ink shadow-sm sm:p-10 print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <p className="text-sm">בס&quot;ד</p>
        <p className="mt-4 text-sm">תאריך: <span className="inline-block min-w-40 border-b border-ink/60 px-2">{fmtDate(view.finalApprovalDate)}</span></p>
        <div className="mt-4 text-sm leading-6">
          <p>לכבוד</p>
          <p>ראש ביה&quot;ס ללימודי מוסמכים</p>
          <p className="underline">המכון הטכנולוגי חולון (HIT)</p>
        </div>
        <h1 className="mt-6 text-center text-base font-bold underline">טופס אישור הצעת מחקר לתואר שני עם תיזה</h1>

        {/* א. פרטי הסטודנט/ית */}
        <h2 className="mt-6 text-sm">א. פרטי הסטודנט/ית</h2>
        <table className="mt-2 w-full border-collapse text-sm">
          <thead><tr>
            <th className={headCell}>שם פרטי</th><th className={headCell}>שם המשפחה</th><th className={headCell}>ת&quot;ז</th><th className={headCell}>יחידה אקדמית</th>
          </tr></thead>
          <tbody><tr>
            <td className={`${cell} h-10`}>{a.studentFirstName}</td>
            <td className={cell}>{a.studentLastName}</td>
            <td className={cell} dir="ltr">{a.studentIdNumber}</td>
            <td className={cell}>{a.academicUnitHe}</td>
          </tr></tbody>
        </table>

        {/* ב. פרטי עבודת המחקר */}
        <h2 className="mt-6 text-sm">ב. פרטי עבודת המחקר</h2>
        <table className="mt-2 w-full border-collapse text-sm">
          <thead><tr><th className={`${headCell} w-1/2`}>שדה</th><th className={headCell}>פרטי עבודת המחקר</th></tr></thead>
          <tbody>
            <tr><td className={`${cell} font-semibold`}>נושא המחקר (בעברית)</td><td className={cell}>{a.titleHe}</td></tr>
            <tr><td className={`${cell} font-semibold`}>נושא המחקר (באנגלית)</td><td className={cell} dir="ltr">{a.titleEn}</td></tr>
            <tr>
              <td className={`${cell} font-semibold`}>שפת החיבור (נא לסמן)</td>
              <td className={cell}>☒ מחקר (תזה) &nbsp; ☐ פרויקט גמר &nbsp; ☐ עבודת גמר<br /><span className="text-xs">(לפי הגדרות המכון)</span></td>
            </tr>
          </tbody>
        </table>

        {/* ג. פרטי המנחה/ים */}
        <h2 className="mt-6 text-sm">ג. פרטי המנחה/ים</h2>
        <table className="mt-2 w-full border-collapse text-sm">
          <thead><tr>
            <th className={headCell}>תפקיד</th><th className={headCell}>שם פרטי</th><th className={headCell}>שם המשפחה</th>
            <th className={headCell}>דרגה</th><th className={headCell}>השתייכות</th><th className={headCell}>חתימה</th><th className={headCell}>תאריך</th>
          </tr></thead>
          <tbody>
            <tr>
              <td className={`${cell} font-semibold`}>מנחה אחראי/ת</td>
              <td className={cell}>{supName.first}</td>
              <td className={cell}>{supName.last}</td>
              <td className={cell}>
                {editing === 'supervisor'
                  ? <input value={rank} onChange={(e) => setRank(e.target.value)} aria-label="דרגה" placeholder="דרגה *" className={inputCls} />
                  : sup?.answers.rank}
              </td>
              <td className={cell}>
                {editing === 'supervisor'
                  ? <input value={affiliation} onChange={(e) => setAffiliation(e.target.value)} aria-label="השתייכות" className={inputCls} />
                  : sup?.answers.affiliation}
              </td>
              <td className={cell}><SignatureCell sig={sup?.signature} valid={view.validity.supervisor} /></td>
              <td className={cell}>{fmtDate(sup?.signature.signedAt)}</td>
            </tr>
            <tr>
              <td className={`${cell} text-xs font-semibold`}>מנחה שותף/ה<br />(אם קיים)</td>
              <td className={`${cell} h-10`}>{coName.first}</td>
              <td className={cell}>{coName.last}</td>
              <td className={cell}>
                {editing === 'supervisor' && a.coSupervisorName
                  ? <input value={coRank} onChange={(e) => setCoRank(e.target.value)} aria-label="דרגת המנחה השותף/ה" placeholder="דרגה" className={inputCls} />
                  : sup?.answers.coSupervisorRank}
              </td>
              <td className={cell}>
                {editing === 'supervisor' && a.coSupervisorName
                  ? <input value={coAffiliation} onChange={(e) => setCoAffiliation(e.target.value)} aria-label="השתייכות המנחה השותף/ה" className={inputCls} />
                  : sup?.answers.coSupervisorAffiliation}
              </td>
              <td className={cell}>&nbsp;</td>
              <td className={cell}>&nbsp;</td>
            </tr>
          </tbody>
        </table>

        {/* הצהרת המנחה */}
        <h2 className="mt-8 text-sm font-bold">הצהרת המנחה האחראי/ת:</h2>
        {editing === 'supervisor' ? (
          <label className="mt-2 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
            <span>הנני מסכים כי הצעת מחקר זו תבוצע בהדרכתי.</span>
          </label>
        ) : (
          <p className="mt-2 text-sm">הנני מסכים כי הצעת מחקר זו תבוצע בהדרכתי.</p>
        )}
        <SignTable name={a.supervisorName} sig={sup?.signature} valid={view.validity.supervisor} />

        {/* ד. יו"ר התכנית */}
        <h2 className="mt-8 text-sm font-bold">ד. אישור יו&quot;ר התכנית הפקולטית לתואר שני:</h2>
        <p className="mt-2 text-sm">אני מאשר/ת את ההצעה וממליץ/ה לראש מערך לימודי מוסמכים לאשר אותה.</p>
        {editing === 'program_head' ? (
          <label className="mt-2 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={revised} onChange={(e) => setRevised(e.target.checked)} className="mt-1" />
            <span>ההצעה תוקנה לאור הערות הבודקים (אם רלוונטי).</span>
          </label>
        ) : (
          <p className="mt-2 text-sm">● {ph?.answers.revisedPerReviewers ? '☒' : '☐'} ההצעה תוקנה לאור הערות הבודקים (אם רלוונטי).</p>
        )}
        <SignTable name="" sig={ph?.signature} valid={view.validity.program_head} />

        {/* ה. ראש ביה"ס */}
        <h2 className="mt-8 text-sm font-bold">ה. אישור ראש ביה&quot;ס ללימודי מוסמכים:</h2>
        <SignTable name="" sig={gsh?.signature} valid={view.validity.grad_school_head} />
        <div className="mt-3 text-sm">
          <span className="font-bold">● הערות: </span>
          {editing === 'grad_school_head'
            ? <textarea value={comments} onChange={(e) => setComments(e.target.value)} rows={3} aria-label="הערות" className={`${inputCls} mt-1`} />
            : <span className="whitespace-pre-wrap">{gsh?.answers.comments || '________________________________'}</span>}
        </div>

        {/* הנחיות */}
        <h2 className="mt-8 text-sm">ה. הנחיות להגשת הצעת המחקר</h2>
        <ol className="mt-2 list-decimal ps-6 text-sm leading-6">
          <li><b>צירוף מסמכים:</b> לטופס זה יש לצרף תקציר מודפס של הצעת המחקר המלאה (בהיקף מירבי של 10 עמודים, לא כולל רשימה ביבליוגרפית).</li>
          <li><b>שינוי נושא:</b> אם בעתיד יחול שינוי בניסוח נושא המחקר, יש לקבל אישור מראש ביה&quot;ס ללימודי מוסמכים (בצירוף אישור המנחה ויו&quot;ר הוועדה המחלקתית).</li>
        </ol>
      </article>

      {editing && (
        <div className="mt-4 grid gap-2 print:hidden">
          {error && <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
          {returning && (
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              placeholder={he ? 'סיבת ההחזרה *' : 'Reason for returning it *'}
              aria-label={he ? 'סיבת ההחזרה' : 'Reason for returning it'}
              className="w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-ink"
            />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => (returning ? sendBack() : setReturning(true))}
              className="flex-1 rounded-lg border border-danger px-3 py-2 text-sm font-semibold text-danger disabled:opacity-60"
            >
              {returning
                ? (he ? 'שליחת ההחזרה' : 'Send it back')
                : editing === 'supervisor'
                  ? (he ? '↩️ החזרה לסטודנט/ית' : '↩️ Return to the student')
                  : (he ? '↩️ החזרה למנחה לתיקון' : '↩️ Return to the supervisor')}
            </button>
            {!returning && (
              <button
                type="button"
                disabled={busy}
                onClick={sign}
                className="flex-1 rounded-lg bg-success px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {busy ? (he ? 'חותם/ת…' : 'Signing…') : `✍️ ${he ? 'אישור וחתימה דיגיטלית' : 'Approve and sign digitally'}`}
              </button>
            )}
            {returning && (
              <button type="button" disabled={busy} onClick={() => { setReturning(false); setReason(''); }} className="rounded-lg border border-line px-3 py-2 text-sm text-ink">
                {he ? 'ביטול' : 'Cancel'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
