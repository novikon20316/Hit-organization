'use client';

// app/administrative_coordinator/signup-requests/page.tsx
// Students who signed up without being on the approved-students list, and
// staff who signed up. Each one waits here for the administrative coordinator
// of their program, or for staff of their faculty (the
// server returns only requests in the caller's own scope); no account exists
// until it's approved. system_admin sees every request and chooses which
// faculties accept them.

import { useCallback, useEffect, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { HIT_FACULTIES } from '@/lib/faculties';
import type { AppRole } from '@/lib/roles';
import type { SignupRequestItem, StaffRequestItem, StudentRequestItem } from '@/lib/signupRequests';
import { STAFF_RANK_LABELS, STAFF_TITLE_LABELS } from '@/lib/staffRank';

const ALLOWED_ROLES: AppRole[] = ['administrative_secretary', 'system_admin'];
type Lang = 'he' | 'en';
type View = 'pending' | 'decided';

const STATUS_LABEL: Record<SignupRequestItem['status'], Record<Lang, string>> = {
  pending: { he: 'ממתינה', en: 'Waiting' },
  approved: { he: 'אושרה', en: 'Approved' },
  rejected: { he: 'נדחתה', en: 'Rejected' },
  expired: { he: 'פג תוקפה', en: 'Expired' },
};

function programLabel(r: StudentRequestItem, lang: Lang): string {
  const p = HIT_FACULTIES.find((f) => f.key === r.facultyId)?.programs.find((x) => x.slug === r.major && x.level === r.degreeType);
  return p?.label[lang] ?? r.programLabelHe;
}

function majorLabel(facultyId: string, slug: string, lang: Lang): string {
  return HIT_FACULTIES.find((f) => f.key === facultyId)?.programs.find((x) => x.slug === slug)?.label[lang] ?? slug;
}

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

export default function SignupRequestsPage() {
  const { isAllowed } = useRequireRole(ALLOWED_ROLES);
  const { roles } = useAuth();
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [view, setView] = useState<View>('pending');
  const [items, setItems] = useState<SignupRequestItem[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiClient.getSignupRequests(view);
      setItems(res.requests);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'טעינת הבקשות נכשלה' : 'Failed to load requests');
    }
  }, [view, he]);

  useEffect(() => {
    if (!isAllowed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the list for the chosen view
    void load();
  }, [isAllowed, load]);

  if (!isAllowed) return null;

  const switchView = (next: View) => {
    if (next === view) return;
    setItems(null);
    setNotice('');
    setView(next);
  };

  return (
    <DashboardShell title={he ? 'בקשות הרשמה' : 'Signup Requests'}>
      <p className="mb-4 text-sm text-muted">
        {he
          ? 'אנשי סגל שנרשמו, וסטודנטים שנרשמו ואינם ברשימת הסטודנטים המאושרים. הם לא יכולים להיכנס למערכת עד לאישור.'
          : 'Staff who signed up, and students who signed up without being on the approved students list. They can’t get into the system until approved.'}
      </p>

      {roles.includes('system_admin') && <FacultySwitches lang={lang} />}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['pending', 'decided'] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => switchView(v)}
            className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${view === v ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'}`}
          >
            {v === 'pending' ? (he ? 'ממתינות' : 'Waiting') : (he ? 'הוחלטו ב-30 הימים האחרונים' : 'Decided in the last 30 days')}
          </button>
        ))}
        <button type="button" onClick={() => void load()} className="ms-auto text-sm text-primary hover:underline">
          {he ? 'רענון' : 'Refresh'}
        </button>
      </div>

      {notice && <p role="status" className="mb-4 rounded-md bg-success-bg px-3 py-2 text-sm text-success">{notice}</p>}
      {error && <p role="alert" className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">{error}</p>}
      {items === null && !error && <p className="text-sm text-muted">…</p>}
      {items?.length === 0 && (
        <p className="rounded-lg border border-line bg-surface p-6 text-center text-sm text-muted">
          {view === 'pending' ? (he ? 'אין בקשות ממתינות.' : 'No requests are waiting.') : (he ? 'אין בקשות להצגה.' : 'Nothing to show.')}
        </p>
      )}

      <ul className="grid gap-3">
        {(items ?? []).map((r) => (
          <RequestCard
            key={r.id}
            r={r}
            lang={lang}
            onDecided={(message) => { setNotice(message); void load(); }}
          />
        ))}
      </ul>
    </DashboardShell>
  );
}

function RequestCard({ r, lang, onDecided }: { r: SignupRequestItem; lang: Lang; onDecided: (message: string) => void }) {
  const he = lang === 'he';
  const [checked, setChecked] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const notes = warnings(r, lang);
  const blocked = !!r.flags?.alreadyRegistered;
  const date = (ms: number) => new Date(ms).toLocaleString(he ? 'he-IL' : 'en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Jerusalem' });

  const decide = async (kind: 'approve' | 'reject') => {
    setBusy(true);
    setError('');
    try {
      const res = kind === 'approve' ? await apiClient.approveSignupRequest(r.id) : await apiClient.rejectSignupRequest(r.id, reason.trim());
      const done = kind === 'approve'
        ? (he ? `ההרשמה של ${r.displayName} אושרה.` : `${r.displayName} was approved.`)
        : (he ? `הבקשה של ${r.displayName} נדחתה.` : `${r.displayName}'s request was rejected.`);
      onDecided(res.emailSent ? done : `${done} ${he ? 'שליחת הדוא"ל נכשלה, יש לעדכן אותם ישירות.' : 'The email could not be sent, so please tell them yourself.'}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'הפעולה נכשלה' : 'Action failed');
      setBusy(false);
    }
  };

  const details: Array<[string, string]> = r.kind === 'staff' ? [
    [he ? 'תואר' : 'Title', STAFF_TITLE_LABELS[r.academicTitle][lang]],
    [he ? 'דרגה' : 'Rank', STAFF_RANK_LABELS[r.academicRank][lang]],
    [he ? 'דוא"ל' : 'Email', r.email],
    [he ? 'נשלחה' : 'Sent', date(r.requestedAt)],
  ] : [
    [he ? 'תעודת זהות' : 'ID number', r.studentId],
    [he ? 'דוא"ל' : 'Email', r.email],
    [he ? 'טלפון' : 'Phone', r.phoneNumber ?? '—'],
    [he ? 'שנת לימודים' : 'Year of study', r.yearOfStudy ? String(r.yearOfStudy) : '—'],
    [he ? 'נשלחה' : 'Sent', date(r.requestedAt)],
  ];

  return (
    <li className="rounded-[var(--radius)] border border-line bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-ink">{r.displayName}</h2>
          <p className="text-sm text-muted">{r.kind === 'staff' ? (he ? 'סגל' : 'Staff') : programLabel(r, lang)} · {facultyLabel(r.facultyId as FacultyId, lang)}</p>
        </div>
        {r.status !== 'pending' && <span className="rounded-full border border-line px-2 py-0.5 text-xs font-semibold text-ink">{STATUS_LABEL[r.status][lang]}</span>}
        {r.status === 'pending' && r.attempts > 1 && <span className="text-xs text-muted">{he ? `ניסיון ${r.attempts} מתוך 3` : `Attempt ${r.attempts} of 3`}</span>}
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {details.map(([label, value]) => (
          <div key={label} className="flex gap-2">
            <dt className="text-muted">{label}:</dt>
            <dd className="break-all text-ink"><bdi>{value}</bdi></dd>
          </div>
        ))}
      </dl>

      {r.kind === 'student' && r.flags?.onListMatching && (
        <p className="mt-3 rounded-md bg-success-bg px-3 py-2 text-sm text-success">
          {he ? 'הסטודנט/ית נמצא/ת כעת ברשימה וכל הפרטים תואמים.' : 'This student is on the list now, and all details match.'}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="mt-3 grid gap-1 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">
          {notes.map((n) => <li key={n}>⚠️ {n}</li>)}
        </ul>
      )}

      {r.status !== 'pending' && (
        <p className="mt-3 text-sm text-muted">
          {r.decidedAt ? date(r.decidedAt) : ''}{r.decidedByName ? ` · ${r.decidedByName}` : ''}
          {r.rejectionReason ? ` · ${he ? 'סיבה' : 'Reason'}: ${r.rejectionReason}` : ''}
        </p>
      )}

      {r.status === 'pending' && (
        <div className="mt-4 border-t border-line pt-3">
          {!blocked && !rejecting && (
            <label className="mb-3 flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-1" checked={checked} disabled={busy} onChange={(e) => setChecked(e.target.checked)} />
              {r.kind === 'staff'
                ? (he ? 'בדקתי ברשומות של HIT שזה איש/אשת סגל ושהשם, הפקולטה, התואר והדרגה נכונים.' : 'I checked in HIT’s records that this is a staff member and that the name, faculty, title and rank are correct.')
                : he ? 'בדקתי ברשומות של HIT שהשם, תעודת הזהות והתוכנית נכונים.' : 'I checked in HIT’s records that the name, ID number and program are correct.'}
            </label>
          )}
          {rejecting && (
            <label className="mb-3 block text-sm text-ink">
              {he ? 'סיבת הדחייה (תישלח בדוא"ל)' : 'Reason (emailed to them)'}
              <textarea
                value={reason}
                maxLength={500}
                rows={3}
                disabled={busy}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
              />
            </label>
          )}
          {error && <p role="alert" className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {rejecting ? (
              <>
                <button type="button" disabled={busy || reason.trim().length < 3} onClick={() => void decide('reject')} className="rounded-lg border border-danger px-4 py-2 text-sm font-semibold text-danger disabled:opacity-60">
                  {busy ? '…' : he ? 'דחיית הבקשה' : 'Reject request'}
                </button>
                <button type="button" disabled={busy} onClick={() => setRejecting(false)} className="rounded-lg border border-line px-4 py-2 text-sm text-ink">
                  {he ? 'ביטול' : 'Cancel'}
                </button>
              </>
            ) : (
              <>
                {!blocked && (
                  <button type="button" disabled={busy || !checked} onClick={() => void decide('approve')} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60">
                    {busy ? '…' : he ? 'אישור' : 'Approve'}
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => { setError(''); setRejecting(true); }} className="rounded-lg border border-danger px-4 py-2 text-sm font-semibold text-danger disabled:opacity-60">
                  {he ? 'דחייה' : 'Reject'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function FacultySwitches({ lang }: { lang: Lang }) {
  const he = lang === 'he';
  const [on, setOn] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiClient.getSignupRequestSettings().then((s) => setOn(s.facultyIds)).catch(() => setError(he ? 'טעינת ההגדרות נכשלה' : 'Failed to load settings'));
  }, [he]);

  const toggle = async (facultyId: string) => {
    if (!on) return;
    setSaving(true);
    setError('');
    try {
      // From the latest saved list, so a change made elsewhere isn't undone.
      const latest = (await apiClient.getSignupRequestSettings()).facultyIds;
      const next = on.includes(facultyId) ? latest.filter((f) => f !== facultyId) : [...new Set([...latest, facultyId])];
      setOn((await apiClient.setSignupRequestSettings(next)).facultyIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset className="mb-5 rounded-[var(--radius)] border border-line bg-surface p-4" disabled={saving || on === null}>
      <legend className="px-1 text-sm font-semibold text-ink">{he ? 'פקולטות שמקבלות בקשות מסטודנטים' : 'Faculties that accept student requests'}</legend>
      <p className="mb-3 text-xs text-muted">
        {he
          ? 'בפקולטה שאינה מסומנת, רק סטודנטים מהרשימה יכולים להירשם. ללא רכז/ת מנהלי/ת מתאים/ה, הבקשות מגיעות למנהלי המערכת. בקשות סגל מתקבלות תמיד.'
          : 'In an unchecked faculty, only students on the list can sign up. Where no administrative coordinator fits, requests go to the system admins. Staff requests are always accepted.'}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {HIT_FACULTIES.map((f) => (
          <label key={f.key} className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={!!on?.includes(f.key)} onChange={() => void toggle(f.key)} />
            {f.label[lang]}
          </label>
        ))}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </fieldset>
  );
}
