'use client';

// components/AiCreditBanner.tsx
// On every system_admin page (app/admin/layout.tsx) while the AI account is
// out of prepaid credit, with the link to add more. Shows nothing otherwise.
// Server: services/aiCredit.ts. Mobile: components/AiCreditBanner.tsx.

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type AiCreditStatus } from '@/lib/apiClient';

const REFRESH_MS = 5 * 60_000;

export function AiCreditBanner() {
  const { lang } = useLanguage();
  const { firebaseUser, roles } = useAuth();
  const he = lang === 'he';
  const isAdmin = !!firebaseUser && roles.includes('system_admin');
  const [status, setStatus] = useState<AiCreditStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    apiClient.getAiCredit().then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [isAdmin, load]);

  const check = async () => {
    setChecking(true);
    setMessage('');
    try {
      const next = await apiClient.checkAiCredit();
      setStatus(next);
      if (next.out) setMessage(he ? 'עדיין אין קרדיט. לאחר תשלום ייתכן שיידרשו כמה דקות.' : 'Still no credit. It can take a few minutes after paying.');
      else if (!next.works) setMessage(he ? 'ה-AI לא ענה. אפשר לנסות שוב בעוד רגע.' : 'The AI did not answer. Try again in a moment.');
    } catch {
      setMessage(he ? 'הבדיקה נכשלה. אפשר לנסות שוב.' : 'The check failed. Please try again.');
    } finally {
      setChecking(false);
    }
  };

  if (!isAdmin || !status?.out) return null;

  return (
    <div role="alert" dir={he ? 'rtl' : 'ltr'} className="mx-4 mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900">
      <p className="text-sm font-semibold">💳 {he ? 'נגמר הקרדיט של ה-AI' : 'AI credit has run out'}</p>
      <p className="mt-1 text-sm">
        {he
          ? 'המלצות ה-AI למנחים, עוזר ה-AI וניתוח התקלות אינם פועלים עד להוספת קרדיט. שאר המערכת פועלת כרגיל.'
          : 'AI suggestions for supervisors, the AI assistant and error analysis are off until credit is added. The rest of the system works as usual.'}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <a href={status.url} target="_blank" rel="noopener noreferrer" className="rounded-md bg-amber-900 px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90">
          {he ? 'הוספת קרדיט' : 'Add credit'}
        </a>
        <button type="button" onClick={check} disabled={checking} className="rounded-md border border-amber-900 px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
          {checking ? (he ? 'בודק…' : 'Checking…') : he ? 'הוספתי, בדיקה עכשיו' : 'I added it, check now'}
        </button>
        <span dir="ltr" className="break-all text-xs">{status.url}</span>
      </div>
      {message && <p role="status" className="mt-2 text-sm">{message}</p>}
    </div>
  );
}
