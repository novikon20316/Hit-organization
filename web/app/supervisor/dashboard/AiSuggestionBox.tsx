'use client';

// app/supervisor/dashboard/AiSuggestionBox.tsx
// The AI suggestion on an application: YES / NO, the reasons (one line per
// requirement) and what the CV shows — in the language the supervisor is
// using. Built by server/src/services/applicationSuggestionModel.ts. Advice
// only; the decision buttons on the card are what counts.

import { useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import type { AiSuggestion } from './types';

export function suggestionLook(suggestion: AiSuggestion['suggestion']) {
  if (suggestion === 'yes') return { he: 'כן', en: 'YES', bg: 'var(--success-bg)', text: 'var(--success)' };
  if (suggestion === 'no') return { he: 'לא', en: 'NO', bg: 'var(--danger-bg)', text: 'var(--danger)' };
  return { he: 'לא ניתן לקבוע', en: 'Could not determine', bg: '#F1F0EC', text: '#6B7280' };
}

export const reasonMark = (passed: boolean | null) => (passed === true ? '✅' : passed === false ? '❌' : '❓');

interface AiSuggestionBoxProps {
  applicationId: string;
  suggestion?: AiSuggestion;
  /** Only while a decision is still open is there a reason to run it again. */
  canRefresh: boolean;
  onRefreshed: () => void;
}

export function AiSuggestionBox({ applicationId, suggestion, canRefresh, onRefreshed }: AiSuggestionBoxProps) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  if (!suggestion && !canRefresh) return null;
  const look = suggestionLook(suggestion?.suggestion ?? null);

  const refresh = async () => {
    setBusy(true);
    setMessage('');
    try {
      await apiClient.refreshApplicationSuggestion(applicationId);
      onRefreshed();
    } catch (err) {
      // Anything but the server's own answer means we stopped waiting (the
      // hosting layer cuts a request at 60 seconds); the check still
      // finishes on the server and is saved on the application.
      setMessage(err instanceof ApiError && err.status < 502
        ? err.message
        : he ? 'הבדיקה נמשכת יותר מהרגיל. יש לרענן את הדף בעוד דקה.' : 'The check is taking longer than usual. Refresh the page in a minute.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg p-2.5" style={{ backgroundColor: look.bg }}>
      {suggestion ? (
        <>
          <p className="text-sm font-semibold" style={{ color: look.text }}>
            🤖 {he ? 'המלצת AI:' : 'AI suggestion:'} {look[lang]}
          </p>
          <p className="mt-1.5 text-xs font-semibold text-[#1F2937]">{he ? 'נימוקים:' : 'Reasons:'}</p>
          <p className="text-xs text-[#1F2937]">{suggestion.summary[lang]}</p>
          {suggestion.reasons.length > 0 && (
            <ul className="mt-1 grid gap-1">
              {suggestion.reasons.map((r) => (
                <li key={r.id} className="text-xs text-[#1F2937]">{reasonMark(r.passed)} {r.text[lang]}</li>
              ))}
            </ul>
          )}
          {suggestion.cvSummary && (
            <p className="mt-1.5 text-xs text-[#1F2937]">
              <span className="font-semibold">{he ? 'מקורות החיים:' : 'From the CV:'}</span> {suggestion.cvSummary[lang]}
            </p>
          )}
          <p className="mt-1.5 text-[11px] text-[#4B5563]">{he ? 'זו המלצה בלבד. ההחלטה הסופית היא של המנחה.' : 'This is only a suggestion. The final decision is the supervisor\'s.'}</p>
        </>
      ) : (
        <p className="text-xs text-[#4B5563]">🤖 {he ? 'עדיין אין המלצת AI לבקשה זו.' : 'There is no AI suggestion for this application yet.'}</p>
      )}
      {canRefresh && (
        <button type="button" onClick={refresh} disabled={busy} className="mt-1.5 text-xs font-semibold text-[#1F2937] underline disabled:opacity-60">
          {busy
            ? he ? 'בודק את המסמכים…' : 'Checking the documents…'
            : suggestion ? (he ? '↻ בדיקה חוזרת' : '↻ Check again') : he ? 'הפקת המלצה' : 'Get a suggestion'}
        </button>
      )}
      {message && <p className="mt-1 text-xs text-[#1F2937]" role="status">{message}</p>}
    </div>
  );
}
