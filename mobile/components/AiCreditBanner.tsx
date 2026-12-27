// components/AiCreditBanner.tsx
// On the system_admin screens (app/admin/overview.tsx, panel.tsx) while the
// AI account is out of prepaid credit, with the link to add more. Shows
// nothing otherwise. Counterpart of web's components/AiCreditBanner.tsx;
// server: services/aiCredit.ts.

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, Linking, StyleSheet } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import type { Lang } from './i18n';

interface AiCreditStatus {
  out: boolean;
  url: string;
  /** Only after a check: whether the AI answered just now. */
  works: boolean | null;
}

const REFRESH_MS = 5 * 60_000;

export function AiCreditBanner({ lang }: { lang: Lang }) {
  const he = lang === 'he';
  const [status, setStatus] = useState<AiCreditStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    apiClient.get('/api/admin/ai-credit')
      .then((res) => setStatus(res.data as AiCreditStatus))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const check = async () => {
    setChecking(true);
    setMessage('');
    try {
      const next = (await apiClient.post('/api/admin/ai-credit/check')).data as AiCreditStatus;
      setStatus(next);
      if (next.out) setMessage(he ? 'עדיין אין קרדיט. לאחר תשלום ייתכן שיידרשו כמה דקות.' : 'Still no credit. It can take a few minutes after paying.');
      else if (!next.works) setMessage(he ? 'ה-AI לא ענה. אפשר לנסות שוב בעוד רגע.' : 'The AI did not answer. Try again in a moment.');
    } catch {
      setMessage(he ? 'הבדיקה נכשלה. אפשר לנסות שוב.' : 'The check failed. Please try again.');
    } finally {
      setChecking(false);
    }
  };

  if (!status?.out) return null;

  const text = { textAlign: he ? 'right' : 'left', writingDirection: he ? 'rtl' : 'ltr' } as const;

  return (
    <View style={styles.box} accessibilityRole="alert">
      <Text style={[styles.title, text]}>💳 {he ? 'נגמר הקרדיט של ה-AI' : 'AI credit has run out'}</Text>
      <Text style={[styles.body, text]}>
        {he
          ? 'המלצות ה-AI למנחים, עוזר ה-AI וניתוח התקלות אינם פועלים עד להוספת קרדיט. שאר המערכת פועלת כרגיל.'
          : 'AI suggestions for supervisors, the AI assistant and error analysis are off until credit is added. The rest of the system works as usual.'}
      </Text>
      <View style={[styles.row, he && { flexDirection: 'row-reverse' }]}>
        <Pressable style={[styles.btn, styles.btnMain]} onPress={() => { Linking.openURL(status.url).catch(() => {}); }} accessibilityRole="link">
          <Text style={[styles.btnText, { color: '#fff' }]}>{he ? 'הוספת קרדיט' : 'Add credit'}</Text>
        </Pressable>
        <Pressable style={[styles.btn, checking && { opacity: 0.5 }]} onPress={check} disabled={checking} accessibilityRole="button">
          <Text style={styles.btnText}>
            {checking ? (he ? 'בודק…' : 'Checking…') : he ? 'הוספתי, בדיקה עכשיו' : 'I added it, check now'}
          </Text>
        </Pressable>
      </View>
      <Text selectable style={[styles.url, { textAlign: he ? 'right' : 'left' }]}>{status.url}</Text>
      {message ? <Text style={[styles.body, text]}>{message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: '#FFFBEB', borderColor: '#FCD34D', borderWidth: 1, borderRadius: 8, padding: 14, gap: 8 },
  title: { fontSize: 15, fontWeight: '700', color: '#78350F' },
  body: { fontSize: 13, color: '#78350F' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { borderWidth: 1, borderColor: '#78350F', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8 },
  btnMain: { backgroundColor: '#78350F' },
  btnText: { fontSize: 13, fontWeight: '700', color: '#78350F' },
  url: { fontSize: 11, color: '#78350F' },
});
