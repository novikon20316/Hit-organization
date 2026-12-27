// components/AiSuggestionBox.tsx
// Mobile counterpart of web's app/supervisor/dashboard/AiSuggestionBox.tsx:
// the AI suggestion on an application — YES / NO, the reasons and what the CV
// shows — in the language the supervisor is using. Built by the server's
// applicationSuggestionModel.ts. Advice only.
import React, { useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import type { AiSuggestion } from '@/types';
import type { Lang } from './i18n';

export function suggestionLook(suggestion: AiSuggestion['suggestion']) {
  if (suggestion === 'yes') return { he: 'כן', en: 'YES', bg: '#ECFDF5', color: '#15803D' };
  if (suggestion === 'no') return { he: 'לא', en: 'NO', bg: '#FEF2F2', color: '#B91C1C' };
  return { he: 'לא ניתן לקבוע', en: 'Could not determine', bg: '#F1F5F9', color: '#475569' };
}

export const reasonMark = (passed: boolean | null) => (passed === true ? '✅' : passed === false ? '❌' : '❓');

interface Props {
  applicationId: string;
  suggestion?: AiSuggestion;
  lang: Lang;
  /** Only while a decision is still open is there a reason to run it again. */
  canRefresh: boolean;
}

export default function AiSuggestionBox({ applicationId, suggestion, lang, canRefresh }: Props) {
  const he = lang === 'he';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  if (!suggestion && !canRefresh) return null;
  const look = suggestionLook(suggestion?.suggestion ?? null);
  const body = { fontSize: 13, lineHeight: 19, color: '#1F2937', textAlign: he ? 'right' : 'left', writingDirection: he ? 'rtl' : 'ltr' } as const;

  const refresh = async () => {
    setBusy(true);
    setMessage('');
    try {
      // The new suggestion reaches the card through the dashboard's live
      // listener on the application.
      await apiClient.post(`/api/applications/${encodeURIComponent(applicationId)}/ai-suggestion`, {}, { timeout: 60_000 });
    } catch (e: any) {
      const status = e?.response?.status;
      setMessage(status && status < 502 && e.response.data?.message
        ? e.response.data.message
        : he ? 'הבדיקה נמשכת יותר מהרגיל. התוצאה תופיע כאן כשתהיה מוכנה.' : 'The check is taking longer than usual. The result will appear here when it is ready.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ backgroundColor: look.bg, borderRadius: 10, padding: 12, marginBottom: 10 }}>
      {suggestion ? (
        <>
          <Text style={[body, { fontSize: 15, fontWeight: '700', color: look.color }]}>
            🤖 {he ? 'המלצת AI:' : 'AI suggestion:'} {look[lang]}
          </Text>
          <Text style={[body, { fontWeight: '700', marginTop: 6 }]}>{he ? 'נימוקים:' : 'Reasons:'}</Text>
          <Text style={body}>{suggestion.summary[lang]}</Text>
          {suggestion.reasons.map((r) => (
            <Text key={r.id} style={[body, { marginTop: 3 }]}>{reasonMark(r.passed)} {r.text[lang]}</Text>
          ))}
          {suggestion.cvSummary && (
            <Text style={[body, { marginTop: 6 }]}>
              <Text style={{ fontWeight: '700' }}>{he ? 'מקורות החיים:' : 'From the CV:'}</Text> {suggestion.cvSummary[lang]}
            </Text>
          )}
          <Text style={[body, { fontSize: 12, color: '#475569', marginTop: 6 }]}>
            {he ? 'זו המלצה בלבד. ההחלטה הסופית היא של המנחה.' : 'This is only a suggestion. The final decision is the supervisor\'s.'}
          </Text>
        </>
      ) : (
        <Text style={[body, { color: '#475569' }]}>🤖 {he ? 'עדיין אין המלצת AI לבקשה זו.' : 'There is no AI suggestion for this application yet.'}</Text>
      )}
      {canRefresh && (
        <Pressable
          onPress={(e) => { e.stopPropagation?.(); void refresh(); }}
          disabled={busy}
          hitSlop={8}
          accessibilityRole="button"
          style={{ alignSelf: he ? 'flex-end' : 'flex-start', marginTop: 8, opacity: busy ? 0.6 : 1 }}
        >
          <Text style={[body, { fontWeight: '700', textDecorationLine: 'underline' }]}>
            {busy
              ? he ? 'בודק את המסמכים…' : 'Checking the documents…'
              : suggestion ? (he ? '↻ בדיקה חוזרת' : '↻ Check again') : he ? 'הפקת המלצה' : 'Get a suggestion'}
          </Text>
        </Pressable>
      )}
      {message ? <Text style={[body, { marginTop: 4 }]}>{message}</Text> : null}
    </View>
  );
}
