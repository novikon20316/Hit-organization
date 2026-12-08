'use client';

// components/EmailsSection.tsx
// A user's emails: the login email, extra emails, and which one gets the
// notification emails (server: services/userEmails.ts).
//   • self  — adding an email sends a 6-digit code TO that address; it is
//             added only after the code is entered (proves ownership).
//   • admin — system_admin adds it directly (EditUserModal).
// Every email counts as this person when the system matches people by email
// (e.g. a supervisor named on the student roster by another address).

import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type UserEmails } from '@/lib/apiClient';

interface Props {
  /** Omit for the signed-in user's own emails. */
  adminUserId?: string;
}

const inputBase = 'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none';

export function EmailsSection({ adminUserId }: Props) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const isAdmin = !!adminUserId;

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
    (isAdmin ? apiClient.getUserEmailsAdmin(adminUserId!) : apiClient.getMyEmails())
      .then((res) => !cancelled && setEmails(res))
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : he ? 'טעינת כתובות האימייל נכשלה' : 'Failed to load emails'));
    return () => {
      cancelled = true;
    };
  }, [adminUserId, isAdmin, he]);

  const run = async (fn: () => Promise<UserEmails | void>, okMessage: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await fn();
      if (res) setEmails(res);
      setMessage(okMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'הפעולה נכשלה' : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const addEmail = () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    if (isAdmin) {
      void run(async () => {
        const res = await apiClient.addUserEmailAdmin(adminUserId!, email);
        setNewEmail('');
        return res;
      }, he ? 'הכתובת נוספה' : 'Email added');
    } else {
      void run(async () => {
        await apiClient.requestMyEmailCode(email);
        setCodeSentTo(email);
        setCode('');
      }, he ? `קוד אימות נשלח אל ${email}` : `A verification code was sent to ${email}`);
    }
  };

  const verify = () => {
    if (!codeSentTo || !code.trim()) return;
    void run(async () => {
      const res = await apiClient.verifyMyEmailCode(codeSentTo, code.trim());
      setCodeSentTo(null);
      setNewEmail('');
      setCode('');
      return res;
    }, he ? 'הכתובת אומתה ונוספה' : 'Email verified and added');
  };

  const remove = (email: string) => {
    if (!window.confirm(he ? `להסיר את ${email}?` : `Remove ${email}?`)) return;
    void run(() => (isAdmin ? apiClient.removeUserEmailAdmin(adminUserId!, email) : apiClient.removeMyEmail(email)), he ? 'הכתובת הוסרה' : 'Email removed');
  };

  const setNotify = (email: string) =>
    void run(
      () => (isAdmin ? apiClient.setUserNotificationEmailAdmin(adminUserId!, email) : apiClient.setMyNotificationEmail(email)),
      he ? `ההתראות יישלחו אל ${email}` : `Notifications will go to ${email}`,
    );

  const all = emails ? [emails.loginEmail, ...emails.extraEmails] : [];

  return (
    <section className="mt-5 border-t border-line pt-4" aria-labelledby="emails-section-title">
      <h3 id="emails-section-title" className="text-sm font-semibold text-ink">{he ? 'כתובות אימייל' : 'Emails'}</h3>
      <p className="mt-1 text-xs text-muted">
        {he
          ? 'כל הכתובות מזוהות כשלך — למשל כשמנחה רשום ברשימת סטודנטים בכתובת אחרת. רק כתובת אחת מקבלת התראות; הודעות אבטחה (סיסמה, אימות) נשלחות תמיד לכתובת הכניסה.'
          : "Every address counts as you — e.g. when a supervisor is listed on a student roster under another address. Only one gets notifications; security emails (password, verification) always go to the login email."}
      </p>

      {loadError ? (
        <p className="mt-3 text-sm text-danger" role="alert">{loadError}</p>
      ) : !emails ? (
        <p className="mt-3 text-sm text-muted">{he ? 'טוען…' : 'Loading…'}</p>
      ) : (
        <>
          <fieldset className="mt-3 grid gap-2" disabled={busy}>
            <legend className="sr-only">{he ? 'כתובת לקבלת התראות' : 'Email for notifications'}</legend>
            {all.map((email, i) => (
              <div key={email} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
                <input
                  type="radio"
                  name={`notify-email-${adminUserId ?? 'me'}`}
                  checked={emails.notificationEmail === email}
                  onChange={() => setNotify(email)}
                  aria-label={he ? `שליחת התראות אל ${email}` : `Send notifications to ${email}`}
                />
                <span dir="ltr" className="min-w-0 flex-1 truncate text-sm text-ink">{email}</span>
                {i === 0 ? (
                  <span className="rounded-full bg-paper px-2 text-[10px] font-semibold text-muted">{he ? 'כניסה' : 'login'}</span>
                ) : (
                  <button type="button" onClick={() => remove(email)} className="text-xs font-medium text-danger hover:underline">
                    {he ? 'הסרה' : 'Remove'}
                  </button>
                )}
              </div>
            ))}
            <p className="text-xs text-muted">{he ? 'הכתובת המסומנת מקבלת את ההתראות.' : 'The selected address gets the notifications.'}</p>
          </fieldset>

          {codeSentTo ? (
            <div className="mt-3 grid gap-2">
              <label className="block text-sm font-medium text-ink">
                {he ? `קוד האימות שנשלח אל ${codeSentTo}` : `Code sent to ${codeSentTo}`}
                <input
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className={`${inputBase} mt-1.5 tracking-[0.3em]`}
                />
              </label>
              <div className="flex gap-2">
                <button type="button" disabled={busy || code.length !== 6} onClick={verify} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-ink disabled:opacity-50">
                  {he ? 'אימות והוספה' : 'Verify and add'}
                </button>
                <button type="button" disabled={busy} onClick={() => { setCodeSentTo(null); setCode(''); setMessage(''); }} className="rounded-lg border border-line px-4 py-2 text-sm font-medium text-ink">
                  {he ? 'ביטול' : 'Cancel'}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex gap-2">
              <input
                dir="ltr"
                type="email"
                placeholder={he ? 'כתובת נוספת' : 'Another email'}
                aria-label={he ? 'כתובת אימייל נוספת' : 'Another email address'}
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addEmail()}
                className={inputBase}
              />
              <button type="button" disabled={busy || !newEmail.trim()} onClick={addEmail} className="shrink-0 rounded-lg border border-primary px-3 py-2 text-sm font-medium text-primary disabled:opacity-50">
                {isAdmin ? (he ? 'הוספה' : 'Add') : he ? 'שליחת קוד' : 'Send code'}
              </button>
            </div>
          )}
        </>
      )}

      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
      {message && !error && <p className="mt-2 text-sm text-success" role="status">{message}</p>}
    </section>
  );
}
