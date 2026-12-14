// components/ideas/SupervisorIdeasPanel.tsx
// Mobile mirror of web/components/ideas/SupervisorIdeasPanel.tsx — the
// supervisor's "Student ideas" list on the Applications tab: accept / reject
// / send to another staff member. Server: controllers/ideaController.ts.

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, TextInput, ActivityIndicator, Linking } from 'react-native';
import { apiClient } from '@/src/api/apiClient';
import { IdeaStatusBadge, ideaTypeLabel, errMessage, type StudentIdea, type IdeaSupervisorOption } from './SubmitIdeaSection';

interface Props { lang: string; isRtl: boolean; onProjectCreated?: () => void }

export function SupervisorIdeasPanel({ lang, isRtl, onProjectCreated }: Props) {
  const he = lang === 'he';
  const align = isRtl ? 'right' : 'left';
  const [ideas, setIdeas] = useState<StudentIdea[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [showHandled, setShowHandled] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<{ ideas: StudentIdea[] }>('/api/ideas/inbox');
      setIdeas(res.data.ideas ?? []);
      setError('');
    } catch (e) {
      setError(errMessage(e, he ? 'טעינת הרעיונות נכשלה' : 'Failed to load ideas'));
    } finally {
      setLoaded(true);
    }
  }, [he]);
  useEffect(() => { void load(); }, [load]);

  if (!loaded || (ideas.length === 0 && !error)) return null;
  const actionable = ideas.filter((i) => i.canDecide);
  const handled = ideas.filter((i) => !i.canDecide);

  return (
    <View style={{ marginBottom: 16 }}>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: '700', color: '#1A2B4A' }}>
          💡 {he ? 'רעיונות של סטודנטים' : 'Student ideas'}{actionable.length > 0 ? ` (${actionable.length})` : ''}
        </Text>
        {handled.length > 0 && (
          <Pressable onPress={() => setShowHandled((v) => !v)} accessibilityRole="button">
            <Text style={{ fontSize: 12, color: '#2E86FF', fontWeight: '600' }}>
              {showHandled ? (he ? 'הסתרת שטופלו' : 'Hide handled') : (he ? `שטופלו (${handled.length})` : `Handled (${handled.length})`)}
            </Text>
          </Pressable>
        )}
      </View>
      {!!error && <Text style={{ color: '#B91C1C', fontSize: 12, marginBottom: 6, textAlign: align }}>{error}</Text>}
      {actionable.length === 0 && !showHandled && (
        <Text style={{ fontSize: 12, color: '#8899BB', textAlign: align }}>{he ? 'אין רעיונות שממתינים להחלטתך.' : 'No ideas waiting for your decision.'}</Text>
      )}
      {[...actionable, ...(showHandled ? handled : [])].map((idea) => (
        <IdeaCard key={idea.id} idea={idea} lang={lang} isRtl={isRtl} onChanged={load} onProjectCreated={onProjectCreated} />
      ))}
    </View>
  );
}

function IdeaCard({ idea, lang, isRtl, onChanged, onProjectCreated }: { idea: StudentIdea; lang: string; isRtl: boolean; onChanged: () => Promise<void>; onProjectCreated?: () => void }) {
  const he = lang === 'he';
  const row = isRtl ? 'row-reverse' : 'row';
  const align = isRtl ? 'right' : 'left';
  const [mode, setMode] = useState<'none' | 'accept' | 'reject' | 'forward'>('none');
  const [note, setNote] = useState('');
  const [candidates, setCandidates] = useState<IdeaSupervisorOption[] | null>(null);
  const [forwardToId, setForwardToId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const openFile = async () => {
    try {
      const res = await apiClient.get<{ url: string }>(`/api/ideas/${encodeURIComponent(idea.id)}/file-url`);
      if (res.data.url) await Linking.openURL(res.data.url);
    } catch (e) {
      setError(errMessage(e, he ? 'פתיחת הקובץ נכשלה' : 'Failed to open the file'));
    }
  };

  const startForward = async () => {
    setMode('forward'); setError('');
    if (candidates) return;
    try {
      const res = await apiClient.get<{ supervisors: IdeaSupervisorOption[] }>(`/api/ideas/${encodeURIComponent(idea.id)}/forward-candidates`);
      setCandidates(res.data.supervisors ?? []);
    } catch (e) {
      setError(errMessage(e, he ? 'טעינת רשימת המנחים נכשלה' : 'Failed to load supervisors'));
    }
  };

  const decide = async () => {
    if (mode === 'none') return;
    if (mode === 'forward' && !forwardToId) { setError(he ? 'יש לבחור למי להעביר.' : 'Choose who to send it to.'); return; }
    setBusy(true); setError('');
    try {
      await apiClient.post(`/api/ideas/${encodeURIComponent(idea.id)}/decision`, {
        decision: mode,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(mode === 'forward' ? { forwardToId } : {}),
      });
      const wasAccept = mode === 'accept';
      setMode('none'); setNote('');
      await onChanged();
      if (wasAccept) onProjectCreated?.();
    } catch (e) {
      setError(errMessage(e, he ? 'שמירת ההחלטה נכשלה' : 'The decision could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  const forwardedFrom = [...idea.history].reverse().find((h) => h.action === 'forwarded' && h.toId === idea.currentReviewerId);
  const btn = { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 };
  const autoName = `${ideaTypeLabel(idea.projectType, lang)} ${he ? 'של' : 'of'} ${idea.studentName}`;

  return (
    <View style={{ backgroundColor: '#fff', borderWidth: 1, borderColor: '#E3E8F2', borderRadius: 12, padding: 12, marginBottom: 10 }}>
      <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '700', color: '#1A2B4A', textAlign: align }}>{idea.studentName}</Text>
          {!!idea.studentEmail && <Text style={{ fontSize: 11, color: '#8899BB', textAlign: align }}>{idea.studentEmail}</Text>}
        </View>
        <IdeaStatusBadge status={idea.status} lang={lang} />
      </View>
      <Text style={{ marginTop: 6, color: '#1A2B4A', textAlign: align }}>
        {idea.title || (he ? '(ללא שם — ייקרא לפי שם הסטודנט/ית)' : '(no name — will be named after the student)')} · {ideaTypeLabel(idea.projectType, lang)}
      </Text>
      {idea.canDecide && forwardedFrom && (
        <Text style={{ marginTop: 4, fontSize: 11, color: '#6B7A99', textAlign: align }}>
          {he ? `הועבר אליך על ידי ${forwardedFrom.byName}` : `Forwarded to you by ${forwardedFrom.byName}`}{forwardedFrom.note ? ` — "${forwardedFrom.note}"` : ''}
        </Text>
      )}
      {!!idea.explanation && <Text style={{ marginTop: 6, fontSize: 13, color: '#4A5875', textAlign: align }}>{idea.explanation}</Text>}
      {idea.hasFile && (
        <Pressable onPress={openFile} accessibilityRole="button" style={{ marginTop: 6, alignSelf: isRtl ? 'flex-end' : 'flex-start' }}>
          <Text style={{ color: '#2E86FF', fontSize: 12, fontWeight: '600' }}>📄 {idea.fileName || (he ? 'קובץ הרעיון' : 'Idea document')}</Text>
        </Pressable>
      )}
      {!idea.canDecide && idea.status === 'pending' && (
        <Text style={{ marginTop: 6, fontSize: 11, color: '#8899BB', textAlign: align }}>{he ? `כעת אצל ${idea.currentReviewerName}` : `Now with ${idea.currentReviewerName}`}</Text>
      )}
      {!!error && <Text style={{ marginTop: 6, color: '#B91C1C', fontSize: 12, textAlign: align }}>{error}</Text>}

      {idea.canDecide && mode === 'none' && (
        <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          <Pressable onPress={() => { setMode('accept'); setError(''); }} accessibilityRole="button" style={{ ...btn, backgroundColor: '#10B981' }}>
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>{he ? 'קבלת הרעיון' : 'Accept idea'}</Text>
          </Pressable>
          <Pressable onPress={() => { setMode('reject'); setError(''); }} accessibilityRole="button" style={{ ...btn, borderWidth: 1, borderColor: '#FCA5A5' }}>
            <Text style={{ color: '#B91C1C', fontWeight: '700', fontSize: 12 }}>{he ? 'דחיית הרעיון' : 'Reject idea'}</Text>
          </Pressable>
          <Pressable onPress={startForward} accessibilityRole="button" style={{ ...btn, borderWidth: 1, borderColor: '#D6DEEB' }}>
            <Text style={{ color: '#1A2B4A', fontWeight: '700', fontSize: 12 }}>{he ? 'העברה לאיש סגל אחר' : 'Send to another staff member'}</Text>
          </Pressable>
        </View>
      )}

      {idea.canDecide && mode !== 'none' && (
        <View style={{ marginTop: 10, backgroundColor: '#F5F7FB', borderRadius: 10, padding: 10 }}>
          {mode === 'accept' && (
            <Text style={{ fontSize: 12, color: '#1A2B4A', textAlign: align }}>
              {he
                ? `ייפתח/תיפתח ${ideaTypeLabel(idea.projectType, lang)} בשם "${idea.title || autoName}", הסטודנט/ית יירשם/תירשם מיד ואת/ה תהיה/י המנחה.`
                : `A new ${ideaTypeLabel(idea.projectType, lang)} "${idea.title || autoName}" will be created and the student enrolled right away, with you as supervisor.`}
            </Text>
          )}
          {mode === 'forward' && (
            <View>
              <Text style={{ fontSize: 12, fontWeight: '600', textAlign: align }}>{he ? 'להעביר אל' : 'Send to'}</Text>
              {!candidates && <ActivityIndicator style={{ marginTop: 6 }} />}
              {candidates?.length === 0 && <Text style={{ fontSize: 12, color: '#8899BB', marginTop: 4, textAlign: align }}>{he ? 'אין מנחים נוספים בפקולטה ובמגמה.' : 'No other supervisors in this faculty and major.'}</Text>}
              {(candidates ?? []).map((c) => (
                <Pressable
                  key={c.id}
                  onPress={() => setForwardToId(c.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: forwardToId === c.id }}
                  style={{ flexDirection: row, alignItems: 'center', gap: 6, marginTop: 6 }}
                >
                  <Text>{forwardToId === c.id ? '◉' : '○'}</Text>
                  <Text>{he ? c.nameHe || c.name : c.nameEn || c.name}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <Text style={{ fontSize: 12, fontWeight: '600', marginTop: 8, textAlign: align }}>
            {mode === 'reject' ? (he ? 'הערה לסטודנט/ית (לא חובה)' : 'Note to the student (optional)')
              : mode === 'forward' ? (he ? 'הערה למנחה (לא חובה)' : 'Note to the supervisor (optional)')
              : (he ? 'הערה (לא חובה)' : 'Note (optional)')}
          </Text>
          <TextInput
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={2000}
            style={{ borderWidth: 1, borderColor: '#D6DEEB', borderRadius: 8, padding: 8, marginTop: 4, minHeight: 50, backgroundColor: '#fff', textAlign: align, textAlignVertical: 'top' }}
          />
          <View style={{ flexDirection: row, justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <Pressable onPress={() => { setMode('none'); setError(''); }} disabled={busy} accessibilityRole="button" style={{ ...btn, borderWidth: 1, borderColor: '#D6DEEB' }}>
              <Text style={{ fontSize: 12 }}>{he ? 'ביטול' : 'Cancel'}</Text>
            </Pressable>
            <Pressable onPress={decide} disabled={busy} accessibilityRole="button" style={{ ...btn, backgroundColor: mode === 'reject' ? '#EF4444' : '#2E86FF', opacity: busy ? 0.6 : 1 }}>
              {busy ? <ActivityIndicator color="#fff" size="small" /> : (
                <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>
                  {mode === 'accept' ? (he ? 'אישור וקבלה' : 'Confirm & accept') : mode === 'reject' ? (he ? 'דחייה' : 'Reject') : (he ? 'העברה' : 'Send')}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
