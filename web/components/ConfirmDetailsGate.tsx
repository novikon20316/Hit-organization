'use client';

// components/ConfirmDetailsGate.tsx
// Mounted once in app/layout.tsx. A user record created before the person
// ever signed in — from the student roster upload (server
// services/placeholderUsers.ts) — has isValidated: false. On their first
// sign-in this full-screen dialog shows the details the record was made
// with (name, ID, faculty, program, project/thesis and supervisor) and asks
// "Is this you?". Confirming sets isValidated: true; until then it blocks
// the app. If something is wrong they're told to contact their coordinator
// (or can sign out).

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type MyConfirmDetails } from '@/lib/apiClient';
import { roleLabel } from '@/lib/i18n';
import type { AppRole } from '@/lib/roles';

// Mid-flow pages (sign-in, 2FA, forced password change): the dialog waits
// until the person is actually inside the app.
const HIDDEN_PREFIXES = ['/login', '/signup', '/complete-profile', '/setup-2fa', '/verify-2fa', '/change-password', '/forgot-password', '/verify-email', '/maintenance', '/privacy-policy', '/account-deletion-pending', '/exam-sign', '/examiner-access', '/defense-access'];

export function ConfirmDetailsGate() {
  const { firebaseUser, userData, logout } = useAuth();
  const { lang } = useLanguage();
  const he = lang === 'he';
  const pathname = usePathname() ?? '';
  const uid = firebaseUser?.uid;
  const needs = !!uid && userData?.isValidated === false;

  const [details, setDetails] = useState<{ uid: string; data: MyConfirmDetails } | null>(null);
  const [nameHe, setNameHe] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);

  useEffect(() => {
    if (!needs || !uid) return;
    let cancelled = false;
    apiClient.getMyConfirmDetails()
      .then((data) => {
        if (cancelled) return;
        setDetails({ uid, data });
        setNameHe(data.displayNameHe);
        setNameEn(data.displayNameEn);
      })
      .catch(() => { /* retried on next render of a page */ });
    return () => { cancelled = true; };
  }, [needs, uid]);

  const hiddenHere = HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`)) || pathname === '/';
  const d = details && details.uid === uid ? details.data : null;
  if (!needs || hiddenHere || userData?.mustChangePassword || !d || !d.needsConfirmation) return null;

  const confirm = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiClient.confirmMyDetails(d.editableNames ? { displayNameHe: nameHe, displayNameEn: nameEn } : {});
      // userData updates live (Firestore snapshot) → the dialog closes.
    } catch (err: any) {
      setError(err?.message || (he ? 'האישור נכשל. נסו שוב.' : 'Could not confirm. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const row = (label: string, value: string | null | undefined) => value ? (
    <div className="flex justify-between gap-4 border-b border-line py-2 text-sm last:border-b-0">
      <span className="text-muted">{label}</span>
      <span className="text-end font-medium text-ink">{value}</span>
    </div>
  ) : null;

  const degreeLabel = d.degreeType === 'masters' ? (he ? 'תואר שני' : "Master's") : d.degreeType === 'bachelors' ? (he ? 'תואר ראשון' : "Bachelor's") : null;
  const kindLabel = (t: string | null) => t === 'thesis' ? (he ? 'תזה' : 'Thesis') : (he ? 'פרויקט' : 'Project');
  const projectRoleLabel = (r: string) => r === 'supervisor' ? (he ? 'מנחה' : 'Supervisor') : r === 'secondary_supervisor' ? (he ? 'מנחה שני/ה' : 'Second supervisor') : '';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-details-title" dir={he ? 'rtl' : 'ltr'}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[var(--radius)] border border-line bg-surface p-6 shadow-xl">
        <h2 id="confirm-details-title" className="text-lg font-semibold text-ink">
          {he ? 'אישור פרטים' : 'Confirm your details'}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {he
            ? 'החשבון שלך נוצר במערכת עוד לפני שנכנסת אליה, לפי הרשימות של המכללה. נא לבדוק שהפרטים נכונים ולאשר.'
            : 'Your account was set up before you first signed in, from the college lists. Please check these details are right and confirm.'}
        </p>

        <div className="mt-4">
          {d.editableNames ? (
            <div className="space-y-3 pb-2">
              <label className="block text-sm">
                <span className="text-muted">{he ? 'שם מלא בעברית' : 'Full name (Hebrew)'}</span>
                <input value={nameHe} onChange={(e) => setNameHe(e.target.value)} disabled={!!d.displayNameHe} className="mt-1 w-full rounded-md border border-line bg-paper px-3 py-2 text-ink disabled:opacity-70" />
              </label>
              <label className="block text-sm">
                <span className="text-muted">{he ? 'שם מלא באנגלית' : 'Full name (English)'}</span>
                <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} disabled={!!d.displayNameEn} dir="ltr" className="mt-1 w-full rounded-md border border-line bg-paper px-3 py-2 text-ink disabled:opacity-70" />
              </label>
            </div>
          ) : row(he ? 'שם' : 'Name', he ? d.displayNameHe : (d.displayNameEn || d.displayNameHe))}
          {row(he ? 'אימייל' : 'Email', d.email)}
          {row(he ? 'תעודת זהות' : 'ID number', d.studentId)}
          {row(he ? 'פקולטה' : 'Faculty', d.facultyLabelHe)}
          {row(he ? 'תואר' : 'Degree', d.programLabelHe ?? degreeLabel)}
          {d.isStaff && row(he ? 'תפקיד' : 'Role', d.roles.filter((r) => r !== 'student').map((r) => roleLabel(r as AppRole, lang)).join(', '))}
        </div>

        {d.projects.length > 0 && (
          <div className="mt-4">
            <p className="text-sm font-semibold text-ink">{he ? 'פרויקטים / תזות' : 'Projects / theses'}</p>
            <ul className="mt-2 space-y-2">
              {d.projects.map((p) => (
                <li key={p.id} className="rounded-md border border-line p-3 text-sm">
                  <p className="font-medium text-ink">{kindLabel(p.projectType)}: {he ? (p.titleHe || p.titleEn) : (p.titleEn || p.titleHe)}</p>
                  {p.supervisorName && <p className="text-muted">{he ? 'מנחה' : 'Supervisor'}: {p.supervisorName}</p>}
                  {p.role !== 'student' && <p className="text-muted">{he ? 'התפקיד שלך' : 'Your role'}: {projectRoleLabel(p.role)}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {wrong && (
          <p className="mt-4 rounded-md border border-line bg-paper p-3 text-sm text-ink">
            {he
              ? 'אם משהו בפרטים אינו נכון, נא לפנות לרכז/ת הפקולטה כדי שיתקנו אותו. אפשר לאשר אחרי התיקון.'
              : "If anything here is wrong, please contact your faculty coordinator to correct it. You can confirm once it's fixed."}
          </p>
        )}
        {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}

        <div className="mt-5 flex flex-wrap gap-2">
          <button type="button" onClick={confirm} disabled={saving} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60">
            {saving ? (he ? 'שומר…' : 'Saving…') : (he ? 'הפרטים נכונים — אישור' : 'These details are correct')}
          </button>
          <button type="button" onClick={() => setWrong(true)} className="rounded-full border border-line px-4 py-2 text-sm font-medium text-muted hover:text-ink">
            {he ? 'יש טעות בפרטים' : 'Something is wrong'}
          </button>
          <button type="button" onClick={() => logout()} className="ms-auto rounded-full px-3 py-2 text-sm text-muted hover:text-ink">
            {he ? 'התנתקות' : 'Sign out'}
          </button>
        </div>
      </div>
    </div>
  );
}
