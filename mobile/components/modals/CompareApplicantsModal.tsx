// components/modals/CompareApplicantsModal.tsx
// Mobile counterpart of web's app/supervisor/dashboard/CompareApplicantsModal.tsx:
// the still-open applications to one project, compared point by point —
// laid out as one card per point with every applicant's answer under it,
// which reads better on a phone than a wide table. Read-only, built only
// from what the application cards already show.
import React, { useState } from 'react';
import { Modal, View, Text, ScrollView, Pressable } from 'react-native';
import { ap } from '../../constants/theme';
import { reasonMark, suggestionLook } from '../AiSuggestionBox';
import type { Lang } from '../i18n';
import type { Application } from '@/types';
// L8: CV/transcript links are fetched on tap (access-checked server-side).
import { openApplicationDocument } from '@/src/api/applicationDocuments';

export const OPEN_APPLICATION_STATUSES = new Set(['applied', 'meeting_requested', 'meeting_proposed', 'meeting_confirmed']);

export function comparableProjects(applications: Application[]) {
  const byProject = new Map<string, Application[]>();
  for (const a of applications) {
    if (!OPEN_APPLICATION_STATUSES.has(a.status)) continue;
    (byProject.get(a.projectId) ?? byProject.set(a.projectId, []).get(a.projectId)!).push(a);
  }
  return [...byProject.entries()]
    .filter(([, apps]) => apps.length >= 2)
    .map(([projectId, apps]) => ({ projectId, titleHe: apps[0]!.projectTitleHe, titleEn: apps[0]!.projectTitleEn, apps }));
}

type Align = 'right' | 'left';

function Section({ title, align, children }: { title: string; align: Align; children: React.ReactNode }) {
  return (
    <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 12, marginTop: 10 }}>
      <Text style={{ fontSize: 13, fontWeight: '700', color: ap.onSurfaceVariant, textAlign: align, marginBottom: 6 }}>{title}</Text>
      {children}
    </View>
  );
}

function Line({ name, align, children }: { name: string; align: Align; children: React.ReactNode }) {
  return (
    <View style={{ paddingVertical: 5, borderTopWidth: 1, borderTopColor: ap.surfaceVariant }}>
      <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface, textAlign: align }}>{name}</Text>
      {children}
    </View>
  );
}

export default function CompareApplicantsModal({ visible, lang, applications, onClose }: { visible: boolean; lang: Lang; applications: Application[]; onClose: () => void }) {
  const he = lang === 'he';
  const align: Align = he ? 'right' : 'left';
  const projects = comparableProjects(applications);
  const [projectId, setProjectId] = useState(projects[0]?.projectId ?? '');
  const current = projects.find((p) => p.projectId === projectId) ?? projects[0];

  // One row per requirement. Applicants can have been checked against
  // different versions of the project's requirements, so take the union.
  const reasonIds = [...new Set((current?.apps ?? []).flatMap((a) => a.aiSuggestion?.reasons.map((r) => r.id) ?? []))];
  const reasonTitle = (id: string) =>
    id === 'min_credit_points' ? (he ? 'נקודות זכות' : 'Credit points')
      : id === 'min_average_grade' ? (he ? 'ממוצע' : 'Average')
        : `${id.startsWith('skill') ? (he ? 'כישור נדרש' : 'Required skill') : (he ? 'דרישת קדם' : 'Prerequisite')} ${id.split('_')[1]}`;

  const small = { fontSize: 12, color: ap.onSurfaceVariant, textAlign: align } as const;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <ScrollView style={{ flex: 1, backgroundColor: ap.surfaceContainerLow }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <View style={{ flexDirection: he ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: ap.onSurface }}>⚖️ {he ? 'השוואת מועמדים' : 'Compare applicants'}</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={he ? 'סגור' : 'Close'} hitSlop={10}>
            <Text style={{ fontSize: 20, color: ap.outline }}>✕</Text>
          </Pressable>
        </View>

        {projects.length > 1 && (
          <View style={{ flexDirection: he ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
            {projects.map((p) => (
              <Pressable
                key={p.projectId}
                onPress={() => setProjectId(p.projectId)}
                accessibilityRole="radio"
                accessibilityState={{ selected: current?.projectId === p.projectId }}
                style={{ borderWidth: 1, borderColor: current?.projectId === p.projectId ? ap.primary : ap.outlineVariant, backgroundColor: current?.projectId === p.projectId ? ap.primary : '#fff', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5 }}
              >
                <Text style={{ fontSize: 12, fontWeight: '600', color: current?.projectId === p.projectId ? ap.onPrimary : ap.onSurface }}>{he ? p.titleHe : p.titleEn}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {!current ? (
          <Text style={[small, { marginTop: 16 }]}>{he ? 'אין פרויקט עם שתי מועמדויות פתוחות או יותר.' : 'No project has two or more open applications.'}</Text>
        ) : (
          <>
            <Section align={align} title={he ? 'המלצת AI' : 'AI suggestion'}>
              {current.apps.map((a) => {
                const look = suggestionLook(a.aiSuggestion?.suggestion ?? null);
                return (
                  <Line align={align} key={a.id} name={a.studentName}>
                    <Text style={[small, a.aiSuggestion && { fontWeight: '600', color: look.color }]}>
                      {a.aiSuggestion ? `${look[lang]} — ${a.aiSuggestion.summary[lang]}` : '—'}
                    </Text>
                  </Line>
                );
              })}
            </Section>
            {reasonIds.map((id) => (
              <Section align={align} key={id} title={reasonTitle(id)}>
                {current.apps.map((a) => {
                  const r = a.aiSuggestion?.reasons.find((x) => x.id === id);
                  return (
                    <Line align={align} key={a.id} name={a.studentName}>
                      <Text style={small}>{r ? `${reasonMark(r.passed)} ${r.text[lang]}` : '—'}</Text>
                    </Line>
                  );
                })}
              </Section>
            ))}
            <Section align={align} title={he ? 'מקורות החיים' : 'From the CV'}>
              {current.apps.map((a) => (
                <Line align={align} key={a.id} name={a.studentName}>
                  <Text style={small}>{a.aiSuggestion?.cvSummary?.[lang] ?? '—'}</Text>
                </Line>
              ))}
            </Section>
            <Section align={align} title={he ? 'מכתב פנייה וקבצים' : 'Cover note & files'}>
              {current.apps.map((a) => (
                <Line align={align} key={a.id} name={a.studentName}>
                  <Text style={small}>{a.coverNote || '—'}</Text>
                  <View style={{ flexDirection: he ? 'row-reverse' : 'row', gap: 12, marginTop: 4 }}>
                    {a.transcriptUrl ? (
                      <Pressable onPress={() => openApplicationDocument(a.id, 'transcript').catch(() => {})} accessibilityRole="link">
                        <Text style={{ fontSize: 12, color: ap.primary, fontWeight: '600' }}>📄 {he ? 'גיליון ציונים' : 'Transcript'}</Text>
                      </Pressable>
                    ) : null}
                    {a.cvUrl ? (
                      <Pressable onPress={() => openApplicationDocument(a.id, 'cv').catch(() => {})} accessibilityRole="link">
                        <Text style={{ fontSize: 12, color: ap.primary, fontWeight: '600' }}>📄 {he ? 'קורות חיים' : 'CV'}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </Line>
              ))}
            </Section>
          </>
        )}
      </ScrollView>
    </Modal>
  );
}
