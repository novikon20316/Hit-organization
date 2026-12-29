// components/ideas/SubmitIdeaSection.tsx
// Mobile mirror of web/components/ideas/SubmitIdeaSection.tsx — "Submit new
// idea" for a student with no project yet, plus the status of their ideas.
// Server: controllers/ideaController.ts.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, Modal, ScrollView, TextInput, ActivityIndicator, Alert } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { apiClient } from '@/src/api/apiClient';

export type IdeaStatus = 'pending' | 'processing' | 'accepted' | 'rejected' | 'withdrawn' | 'closed';
export interface IdeaSupervisorOption { id: string; name: string; nameHe: string; nameEn: string; /** false = may not supervise a thesis. */ thesis?: boolean }
export interface StudentIdea {
  id: string;
  studentName: string;
  studentEmail: string;
  title: string;
  projectType: 'project' | 'thesis';
  hasFile: boolean;
  fileName: string | null;
  explanation: string;
  status: IdeaStatus;
  requestedSupervisorId: string;
  requestedSupervisorName: string;
  currentReviewerId: string | null;
  currentReviewerName: string;
  history: Array<{ action: string; byId: string; byName: string; toId?: string; toName?: string; note?: string; at: string }>;
  canDecide?: boolean;
}

const WORD_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function ideaTypeLabel(type: string, lang: string): string {
  if (type === 'thesis') return lang === 'he' ? 'תזה' : 'Thesis';
  return lang === 'he' ? 'פרויקט גמר' : 'Final Project';
}

export function errMessage(e: any, fallback: string): string {
  return e?.response?.data?.message ?? fallback;
}

const STATUS_STYLE: Record<IdeaStatus, { he: string; en: string; color: string; bg: string }> = {
  pending: { he: 'ממתין להחלטה', en: 'Waiting for decision', color: '#92400E', bg: '#FEF3C7' },
  processing: { he: 'בטיפול', en: 'Processing', color: '#92400E', bg: '#FEF3C7' },
  accepted: { he: 'התקבל', en: 'Accepted', color: '#166534', bg: '#DCFCE7' },
  rejected: { he: 'נדחה', en: 'Rejected', color: '#B91C1C', bg: '#FEE2E2' },
  withdrawn: { he: 'בוטל', en: 'Withdrawn', color: '#374151', bg: '#F3F4F6' },
  closed: { he: 'נסגר', en: 'Closed', color: '#374151', bg: '#F3F4F6' },
};

export function IdeaStatusBadge({ status, lang }: { status: IdeaStatus; lang: string }) {
  const s = STATUS_STYLE[status];
  return (
    <View style={{ backgroundColor: s.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text style={{ color: s.color, fontSize: 11, fontWeight: '700' }}>{lang === 'he' ? s.he : s.en}</Text>
    </View>
  );
}

interface Props { lang: string; isRtl: boolean }

export function SubmitIdeaSection({ lang, isRtl }: Props) {
  const he = lang === 'he';
  const row = isRtl ? 'row-reverse' : 'row';
  const align = isRtl ? 'right' : 'left';

  const [ideas, setIdeas] = useState<StudentIdea[]>([]);
  const [listError, setListError] = useState('');
  const loadIdeas = useCallback(async () => {
    try {
      const res = await apiClient.get<{ ideas: StudentIdea[] }>('/api/ideas/mine');
      setIdeas(res.data.ideas ?? []);
      setListError('');
    } catch (e) {
      setListError(errMessage(e, he ? 'טעינת הרעיונות נכשלה' : 'Failed to load your ideas'));
    }
  }, [he]);
  useEffect(() => { void loadIdeas(); }, [loadIdeas]);

  const openIdea = ideas.find((i) => i.status === 'pending' || i.status === 'processing') ?? null;
  const visibleIdeas = useMemo(() => {
    const decided = ideas.filter((i) => i.status === 'rejected' || i.status === 'accepted').slice(0, 1);
    return [...(openIdea ? [openIdea] : []), ...decided];
  }, [ideas, openIdea]);

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [supervisors, setSupervisors] = useState<IdeaSupervisorOption[]>([]);
  const [allowedTypes, setAllowedTypes] = useState<Array<'project' | 'thesis'>>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [title, setTitle] = useState('');
  const [projectType, setProjectType] = useState<'project' | 'thesis' | ''>('');
  const [file, setFile] = useState<{ uri: string; name: string; mimeType: string } | null>(null);
  const [explanation, setExplanation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const startWizard = async () => {
    setOpen(true); setStep(1); setSupervisorId(''); setTitle(''); setFile(null);
    setExplanation(''); setSearch(''); setFormError(''); setSuccessMessage('');
    setOptionsLoading(true);
    try {
      const res = await apiClient.get<{ supervisors: IdeaSupervisorOption[]; allowedTypes: Array<'project' | 'thesis'> }>('/api/ideas/options');
      setSupervisors(res.data.supervisors ?? []);
      setAllowedTypes(res.data.allowedTypes ?? []);
      setProjectType(res.data.allowedTypes?.length === 1 ? res.data.allowedTypes[0]! : '');
    } catch (e) {
      setFormError(errMessage(e, he ? 'טעינת רשימת המנחים נכשלה' : 'Failed to load supervisors'));
    } finally {
      setOptionsLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    // On a thesis-only track, only those who may supervise one.
    const able = allowedTypes.includes('project') ? supervisors : supervisors.filter((s) => s.thesis !== false);
    if (!q) return able;
    return able.filter((s) => [s.name, s.nameHe, s.nameEn].some((n) => (n ?? '').toLowerCase().includes(q)));
  }, [supervisors, allowedTypes, search]);
  const chosen = supervisors.find((s) => s.id === supervisorId);
  const noThesis = chosen?.thesis === false;
  const chosenName = chosen ? (he ? chosen.nameHe || chosen.name : chosen.nameEn || chosen.name) : '';

  const pickFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: Object.values(WORD_TYPES) });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0]!;
    const ext = (asset.name ?? '').split('.').pop()?.toLowerCase() ?? '';
    const mimeType = WORD_TYPES[ext] ?? asset.mimeType ?? '';
    if (!Object.values(WORD_TYPES).includes(mimeType)) {
      setFormError(he ? 'ניתן להעלות קובצי PDF או Word בלבד.' : 'Only PDF or Word files can be uploaded.');
      return;
    }
    if ((asset.size ?? 0) > 10 * 1024 * 1024) {
      setFormError(he ? 'הקובץ גדול מהמותר — עד 10MB.' : 'File too large — the limit is 10MB.');
      return;
    }
    setFormError('');
    setFile({ uri: asset.uri, name: asset.name ?? `idea.${ext || 'pdf'}`, mimeType });
  };

  const submit = async () => {
    setFormError('');
    if (!projectType) { setFormError(he ? 'יש לבחור פרויקט גמר או תזה.' : 'Please choose Final Project or Thesis.'); return; }
    if (!file && !explanation.trim()) { setFormError(he ? 'יש להעלות קובץ או לכתוב הסבר על הרעיון.' : 'Upload a file or write an explanation of your idea.'); return; }
    setSubmitting(true);
    try {
      let uploaded: { url: string; fileName: string } | null = null;
      if (file) {
        const formData = new FormData();
        formData.append('file', { uri: file.uri, type: file.mimeType, name: file.name } as any);
        const up = await apiClient.post<{ url: string; fileName: string }>('/api/ideas/upload-file', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          transformRequest: (data: any) => data,
          timeout: 30000,
        });
        uploaded = up.data;
      }
      await apiClient.post('/api/ideas', {
        supervisorId,
        title: title.trim(),
        projectType,
        fileUrl: uploaded?.url ?? null,
        fileName: uploaded?.fileName ?? null,
        explanation: explanation.trim(),
      });
      setOpen(false);
      setSuccessMessage(he ? `הרעיון נשלח אל ${chosenName}. תקבל/י הודעה כשתתקבל החלטה.` : `Your idea was sent to ${chosenName}. You'll be notified when a decision is made.`);
      await loadIdeas();
    } catch (e) {
      setFormError(errMessage(e, he ? 'הגשת הרעיון נכשלה' : 'Failed to submit your idea'));
    } finally {
      setSubmitting(false);
    }
  };

  const withdraw = (ideaId: string) => {
    Alert.alert(he ? 'ביטול הרעיון' : 'Withdraw idea', he ? 'לבטל את הרעיון שהגשת?' : 'Withdraw the idea you submitted?', [
      { text: he ? 'לא' : 'No', style: 'cancel' },
      {
        text: he ? 'כן, לבטל' : 'Yes, withdraw', style: 'destructive', onPress: async () => {
          try { await apiClient.post(`/api/ideas/${encodeURIComponent(ideaId)}/withdraw`); await loadIdeas(); }
          catch (e) { setListError(errMessage(e, he ? 'הביטול נכשל' : 'Failed to withdraw')); }
        },
      },
    ]);
  };

  const inputStyle = { borderWidth: 1, borderColor: '#D6DEEB', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, textAlign: align as any, marginTop: 4 };
  const label = { fontSize: 13, fontWeight: '600' as const, marginTop: 14, textAlign: align as any, color: '#1A2B4A' };
  const hint = { fontSize: 11, color: '#8899BB', marginTop: 3, textAlign: align as any };

  return (
    <View style={{ backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#E3E8F2', padding: 14, marginHorizontal: 16, marginBottom: 14 }}>
      <Text style={{ fontSize: 15, fontWeight: '700', color: '#1A2B4A', textAlign: align }}>{he ? 'יש לך רעיון משלך?' : 'Have an idea of your own?'}</Text>
      <Text style={{ fontSize: 12, color: '#6B7A99', marginTop: 3, textAlign: align }}>
        {he
          ? 'הציעו נושא לפרויקט או לתזה למנחה שתבחרו. המנחה יוכל לקבל, לדחות או להעביר לאיש סגל אחר.'
          : 'Propose your own project or thesis topic to a supervisor you choose. They can accept it, reject it, or pass it to another staff member.'}
      </Text>
      <Pressable
        onPress={startWizard}
        disabled={!!openIdea}
        accessibilityRole="button"
        style={{ marginTop: 10, backgroundColor: '#2E86FF', opacity: openIdea ? 0.5 : 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' }}
      >
        <Text style={{ color: '#fff', fontWeight: '700' }}>💡 {he ? 'הגשת רעיון חדש' : 'Submit new idea'}</Text>
      </Pressable>
      {openIdea && <Text style={hint}>{he ? 'כבר יש לך רעיון שממתין להחלטה.' : 'You already have an idea waiting for a decision.'}</Text>}

      {!!successMessage && <Text style={{ marginTop: 8, color: '#166534', fontSize: 12, textAlign: align }}>{successMessage}</Text>}
      {!!listError && <Text style={{ marginTop: 8, color: '#B91C1C', fontSize: 12, textAlign: align }}>{listError}</Text>}

      {visibleIdeas.map((idea) => {
        const lastRejected = [...idea.history].reverse().find((h) => h.action === 'rejected');
        return (
          <View key={idea.id} style={{ marginTop: 10, borderWidth: 1, borderColor: '#E3E8F2', borderRadius: 10, padding: 10 }}>
            <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <Text style={{ flex: 1, fontWeight: '600', color: '#1A2B4A', textAlign: align }}>
                {idea.title || (he ? '(ללא שם)' : '(no name)')} · {ideaTypeLabel(idea.projectType, lang)}
              </Text>
              <IdeaStatusBadge status={idea.status} lang={lang} />
            </View>
            {(idea.status === 'pending' || idea.status === 'processing') && (
              <>
                <Text style={{ marginTop: 4, fontSize: 12, color: '#6B7A99', textAlign: align }}>
                  {he ? `ממתין להחלטה של ${idea.currentReviewerName}` : `Waiting for ${idea.currentReviewerName} to decide`}
                  {idea.currentReviewerId !== idea.requestedSupervisorId ? (he ? ` (הועבר מ־${idea.requestedSupervisorName})` : ` (passed on from ${idea.requestedSupervisorName})`) : ''}
                </Text>
                {idea.status === 'pending' && (
                  <Pressable onPress={() => withdraw(idea.id)} accessibilityRole="button" style={{ marginTop: 6, alignSelf: isRtl ? 'flex-end' : 'flex-start' }}>
                    <Text style={{ color: '#B91C1C', fontSize: 12, fontWeight: '700' }}>{he ? 'ביטול הרעיון' : 'Withdraw'}</Text>
                  </Pressable>
                )}
              </>
            )}
            {idea.status === 'rejected' && (
              <Text style={{ marginTop: 4, fontSize: 12, color: '#6B7A99', textAlign: align }}>
                {he ? `נדחה על ידי ${lastRejected?.byName ?? ''}.` : `Rejected by ${lastRejected?.byName ?? ''}.`}
                {lastRejected?.note ? ` ${he ? 'הערה' : 'Note'}: ${lastRejected.note}` : ''}
              </Text>
            )}
          </View>
        );
      })}

      <Modal visible={open} animationType="slide" transparent onRequestClose={() => !submitting && setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 20, maxHeight: '90%' }}>
            <View style={{ flexDirection: row, justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '700' }}>{he ? 'הגשת רעיון חדש' : 'Submit new idea'} ({step}/2)</Text>
              <Pressable onPress={() => !submitting && setOpen(false)} accessibilityRole="button" accessibilityLabel={he ? 'סגור' : 'Close'}>
                <Text style={{ fontSize: 16 }}>✕</Text>
              </Pressable>
            </View>

            <ScrollView keyboardShouldPersistTaps="handled">
              {step === 1 && (
                <>
                  <Text style={{ ...hint, fontSize: 13, marginTop: 6 }}>
                    {he ? 'לאיזה מנחה להביא את הרעיון? אם יקבל אותו, הוא יהיה המנחה שלך.' : 'Which supervisor do you want to bring your idea to? If they accept it, they become your supervisor.'}
                  </Text>
                  <TextInput
                    value={search}
                    onChangeText={setSearch}
                    placeholder={he ? 'חיפוש מנחה…' : 'Search supervisors…'}
                    accessibilityLabel={he ? 'חיפוש מנחה' : 'Search supervisors'}
                    style={{ ...inputStyle, marginTop: 10 }}
                  />
                  {optionsLoading && <ActivityIndicator style={{ marginTop: 12 }} />}
                  {!optionsLoading && filtered.length === 0 && (
                    <Text style={{ ...hint, marginTop: 10 }}>{he ? 'לא נמצאו מנחים בפקולטה ובמגמה שלך.' : 'No supervisors found for your faculty and major.'}</Text>
                  )}
                  {filtered.map((s) => (
                    <Pressable
                      key={s.id}
                      onPress={() => { setSupervisorId(s.id); if (s.thesis === false && projectType === 'thesis') setProjectType(''); }}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: supervisorId === s.id }}
                      style={{ flexDirection: row, alignItems: 'center', gap: 8, marginTop: 6, borderWidth: 1, borderRadius: 10, padding: 10, borderColor: supervisorId === s.id ? '#2E86FF' : '#E3E8F2', backgroundColor: supervisorId === s.id ? '#EFF6FF' : '#fff' }}
                    >
                      <Text>{supervisorId === s.id ? '◉' : '○'}</Text>
                      <Text style={{ color: '#1A2B4A' }}>{he ? s.nameHe || s.name : s.nameEn || s.name}</Text>
                    </Pressable>
                  ))}
                </>
              )}

              {step === 2 && (
                <>
                  <Text style={{ ...hint, fontSize: 13, marginTop: 6 }}>{he ? `נשלח אל: ${chosenName}` : `Sending to: ${chosenName}`}</Text>

                  <Text style={label}>{he ? 'שם הפרויקט' : 'Project name'}</Text>
                  <TextInput value={title} onChangeText={setTitle} maxLength={200} style={inputStyle} accessibilityLabel={he ? 'שם הפרויקט' : 'Project name'} />
                  <Text style={hint}>
                    {he ? 'אפשר להשאיר ריק — אז השם יהיה "פרויקט גמר של <שמך>" או "תזה של <שמך>".' : 'You can leave it blank — it will then be named "Final Project of <your name>" or "Thesis of <your name>".'}
                  </Text>

                  <Text style={label}>{he ? 'פרויקט גמר / תזה *' : 'Final Project / Thesis *'}</Text>
                  <View style={{ flexDirection: row, gap: 16, marginTop: 6 }}>
                    {(['project', 'thesis'] as const).map((tp) => {
                      const disabled = !allowedTypes.includes(tp) || (tp === 'thesis' && noThesis);
                      return (
                        <Pressable key={tp} disabled={disabled} onPress={() => setProjectType(tp)} accessibilityRole="radio" accessibilityState={{ checked: projectType === tp, disabled }} style={{ flexDirection: row, alignItems: 'center', gap: 4, opacity: disabled ? 0.4 : 1 }}>
                          <Text>{projectType === tp ? '◉' : '○'}</Text>
                          <Text>{ideaTypeLabel(tp, lang)}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {allowedTypes.length === 1 && <Text style={hint}>{he ? 'המסלול שלך מאפשר רק אפשרות זו.' : 'Your track allows only this option.'}</Text>}

                  {noThesis && allowedTypes.includes('thesis') && <Text style={hint}>{he ? 'המנחה שנבחר/ה אינו/ה מנחה תזות.' : 'This supervisor does not supervise theses.'}</Text>}

                  <Text style={label}>{he ? 'קובץ הרעיון (לא חובה)' : 'Idea document (optional)'}</Text>
                  <View style={{ flexDirection: row, alignItems: 'center', gap: 8, marginTop: 6 }}>
                    <Pressable onPress={pickFile} accessibilityRole="button" style={{ borderWidth: 1, borderColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 }}>
                      <Text style={{ color: '#2E86FF', fontWeight: '600' }}>{file ? (he ? 'החלפת קובץ' : 'Change file') : (he ? 'בחירת קובץ' : 'Choose file')}</Text>
                    </Pressable>
                    {file && (
                      <Pressable onPress={() => setFile(null)} accessibilityRole="button" accessibilityLabel={he ? 'הסרת הקובץ' : 'Remove file'}>
                        <Text style={{ fontSize: 12, color: '#1A2B4A' }} numberOfLines={1}>📄 {file.name}  ✕</Text>
                      </Pressable>
                    )}
                  </View>
                  <Text style={hint}>PDF / Word, {he ? 'עד' : 'up to'} 10MB</Text>

                  <Text style={label}>{he ? 'הסבר על הרעיון' : 'Explanation'}{!file ? ' *' : ''}</Text>
                  <TextInput
                    value={explanation}
                    onChangeText={setExplanation}
                    multiline
                    maxLength={5000}
                    style={{ ...inputStyle, minHeight: 100, textAlignVertical: 'top' }}
                    accessibilityLabel={he ? 'הסבר על הרעיון' : 'Explanation'}
                  />
                  <Text style={hint}>{he ? 'חובה אם לא צירפת קובץ.' : 'Required if you did not attach a file.'}</Text>
                </>
              )}

              {!!formError && <Text style={{ marginTop: 10, color: '#B91C1C', fontSize: 12, textAlign: align }}>{formError}</Text>}

              <View style={{ flexDirection: row, justifyContent: 'space-between', gap: 10, marginTop: 16, marginBottom: 8 }}>
                <Pressable
                  onPress={() => (step === 1 ? setOpen(false) : setStep(1))}
                  disabled={submitting}
                  accessibilityRole="button"
                  style={{ flex: 1, borderWidth: 1, borderColor: '#D6DEEB', borderRadius: 10, paddingVertical: 10, alignItems: 'center' }}
                >
                  <Text style={{ fontWeight: '600' }}>{step === 1 ? (he ? 'ביטול' : 'Cancel') : (he ? 'חזרה' : 'Back')}</Text>
                </Pressable>
                <Pressable
                  onPress={() => (step === 1 ? (setFormError(''), setStep(2)) : submit())}
                  disabled={(step === 1 && !supervisorId) || submitting}
                  accessibilityRole="button"
                  style={{ flex: 1, backgroundColor: '#2E86FF', opacity: (step === 1 && !supervisorId) || submitting ? 0.5 : 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' }}
                >
                  {submitting ? <ActivityIndicator color="#fff" /> : (
                    <Text style={{ color: '#fff', fontWeight: '700' }}>{step === 1 ? (he ? 'הבא' : 'Next') : (he ? 'שליחה' : 'Submit')}</Text>
                  )}
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
