// app/admin/projectMilestones.tsx
// Reached from admin/panel.tsx's Milestones tab (tap a project card). Mirrors
// web's app/admin/projects/[projectId]/milestones/page.tsx: that page's own
// header comment explains this mobile screen used to call a broken endpoint
// (GET /api/projects/:projectId/milestones expecting a `.data.milestones`
// shape that endpoint never returns) — this now calls the real,
// system_admin-gated endpoint instead, GET /api/admin/milestones?projectId=
// (adminController.ts's getAdminProjectMilestones, a bare array of raw
// milestone docs), and renders it with the shared "Mobile Milestone Tracker
// with Files" component (components/MilestoneRoadmap.tsx). Project header
// info (title/faculty/supervisor/student count) comes from the same
// GET /api/admin/dashboard-summary call panel.tsx itself already uses,
// filtered down to this one project client-side — there's no dedicated
// "get one admin project" endpoint.

import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, ActivityIndicator, Pressable, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { apiClient } from '../../src/api/apiClient';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { MilestoneRoadmap, type RoadmapMilestone, type RoutingStage } from '@/components/MilestoneRoadmap';
import { milestonePalette as p, milestoneRadius as radius, milestoneSpacing as spacing } from '@/constants/milestoneTheme';
import { facultyLabel, type FacultyId } from '@/components/i18n';
import { supervisorsText, yearSemesterText } from '@/utils/projectCardInfo';
import { useActiveRole } from '@/contexts/ActiveRoleContext';

interface AdminProject {
  id: string;
  titleHe?: string;
  titleEn?: string;
  facultyId?: string;
  status?: string;
  supervisorName?: string;
  supervisorNames?: string[];
  academicYear?: string | null;
  semester?: string | null;
  enrolledStudentIds?: string[];
  descriptionHe?: string;
  descriptionEn?: string;
}

// Same `{ _seconds, _nanoseconds }` vs ISO-string vs client-Timestamp
// normalization web's page uses — required because, unlike GET
// /api/milestones, this admin endpoint doesn't convert Timestamps to ISO
// strings server-side.
function toISO(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'object') {
    const obj = value as { toDate?: () => Date; _seconds?: number };
    if (typeof obj.toDate === 'function') return obj.toDate().toISOString();
    if (typeof obj._seconds === 'number') return new Date(obj._seconds * 1000).toISOString();
  }
  return null;
}

const LEGACY_TYPE_ORDER: Record<string, number> = {
  research_proposal: 0,
  progress_report: 1,
  final_report: 2,
  defense: 3,
  poster: 4,
};

function resolveOrder(m: { type?: string; order?: unknown }): number {
  if (typeof m.order === 'number') return m.order;
  const idx = m.type ? LEGACY_TYPE_ORDER[m.type] : undefined;
  return idx ?? Number.MAX_SAFE_INTEGER;
}

function toRoadmapMilestone(raw: Record<string, unknown> & { id: string }): RoadmapMilestone {
  return {
    id: raw.id,
    type: typeof raw.type === 'string' ? raw.type : 'research_proposal',
    nameHe: typeof raw.nameHe === 'string' ? raw.nameHe : null,
    nameEn: typeof raw.nameEn === 'string' ? raw.nameEn : null,
    status: typeof raw.status === 'string' ? raw.status : 'pending',
    dueDate: toISO(raw.dueDate),
    submittedAt: toISO(raw.submittedAt),
    fileUrls: Array.isArray(raw.fileUrls) ? (raw.fileUrls as string[]) : [],
    finalGrade: typeof raw.finalGrade === 'number' ? raw.finalGrade : null,
    defenseDate: toISO(raw.defenseDate),
    defenseRoom: typeof raw.defenseRoom === 'string' ? raw.defenseRoom : null,
    defenseBuilding: typeof raw.defenseBuilding === 'string' ? raw.defenseBuilding : null,
    defenseTime: typeof raw.defenseTime === 'string' ? raw.defenseTime : null,
    onlineDefenseLink: typeof raw.onlineDefenseLink === 'string' ? raw.onlineDefenseLink : null,
    defenseMode: raw.defenseMode === 'in_person' || raw.defenseMode === 'zoom' || raw.defenseMode === 'hybrid' ? raw.defenseMode : null,
    zoomMeeting: raw.zoomMeeting && typeof raw.zoomMeeting === 'object' ? (raw.zoomMeeting as any) : null,
    examinerIds: Array.isArray(raw.examinerIds) ? (raw.examinerIds as string[]) : [],
    routing: Array.isArray(raw.routing) ? (raw.routing as RoutingStage[]) : undefined,
    currentStageIndex: typeof raw.currentStageIndex === 'number' ? raw.currentStageIndex : undefined,
    thesisExamFlow: raw.thesisExamFlow === true,
    examSchedule: raw.examSchedule && typeof raw.examSchedule === 'object' ? (raw.examSchedule as RoadmapMilestone['examSchedule']) : null,
    coordinatorPicksDefenseDate: raw.coordinatorPicksDefenseDate === true,
    gradeApproved: raw.gradeApproved === true,
    gradeOverride: raw.gradeOverride && typeof raw.gradeOverride === 'object' ? { status: (raw.gradeOverride as any).status ?? null } : null,
  };
}

export default function ProjectMilestonesScreen() {
  const router = useRouter();
  const { projectId, lang: langParam } = useLocalSearchParams<{ projectId: string; lang?: string }>();
  const lang: 'he' | 'en' = langParam === 'en' ? 'en' : 'he';
  const isRtl = lang === 'he';

  const [project, setProject] = useState<AdminProject | null>(null);
  const [milestones, setMilestones] = useState<RoadmapMilestone[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Bumped when a defense's examiners / agreed date / logistics change, to
  // reload in place — see hooks/useDefenseScheduleLiveRefresh.ts.
  const [liveTick, setLiveTick] = useState(0);
  useDefenseScheduleLiveRefresh(() => setLiveTick((t) => t + 1));
  const { roles: myRoles } = useActiveRole();
  const isSystemAdmin = myRoles.includes('system_admin' as never);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    const silent = liveTick > 0;

    (async () => {
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const [summaryRes, milestonesRes] = await Promise.all([
          apiClient.get('/api/admin/dashboard-summary'),
          apiClient.get('/api/admin/milestones', { params: { projectId } }),
        ]);
        if (cancelled) return;

        const projects: AdminProject[] = summaryRes.data?.projects ?? [];
        setProject(projects.find((p2) => p2.id === projectId) ?? null);

        const raw: Array<Record<string, unknown> & { id: string }> = milestonesRes.data ?? [];
        const mapped = raw.map(toRoadmapMilestone).sort((a, b) => resolveOrder(a) - resolveOrder(b));
        setMilestones(mapped);
      } catch (err) {
        if (!cancelled && !silent) setError(lang === 'he' ? 'טעינת הנתונים נכשלה' : 'Failed to load data');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId, lang, liveTick]);

  const title = project ? (lang === 'he' ? project.titleHe : project.titleEn) : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: p.surfaceContainerLow }}>
      <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: 40, gap: spacing.sm }}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/admin/panel' as any))}
          style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', marginBottom: spacing.xs }}
          accessibilityRole="button"
        >
          <Text style={{ fontSize: 14, fontWeight: '600', color: p.primary }}>
            {isRtl ? '→' : '←'} {lang === 'he' ? 'חזרה לפאנל הניהול' : 'Back to admin panel'}
          </Text>
        </Pressable>

        {loading && <ActivityIndicator size="large" color={p.primary} style={{ marginTop: 24 }} />}
        {!!error && (
          <View style={{ backgroundColor: p.errorContainer, borderRadius: radius.md, padding: spacing.md }}>
            <Text style={{ color: p.error, fontSize: 13 }}>{error}</Text>
          </View>
        )}

        {!loading && !error && (
          <>
            <View
              style={{
                backgroundColor: p.surface,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: p.outlineVariant,
                padding: spacing.md,
                borderLeftWidth: 4,
                borderLeftColor: p.primary,
              }}
            >
              {project ? (
                <>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: p.onSurfaceVariant, textTransform: 'uppercase' }}>
                    {project.facultyId ? facultyLabel(project.facultyId as FacultyId, lang) : ''} {project.status ? `· ${project.status}` : ''}
                  </Text>
                  <Text style={{ fontSize: 17, fontWeight: '700', color: p.onSurface, marginTop: 4 }}>{title || '—'}</Text>
                  <Text style={{ fontSize: 12, color: p.onSurfaceVariant, marginTop: 4 }}>
                    {supervisorsText(project.supervisorNames, project.supervisorName === 'Unassigned' ? null : project.supervisorName, lang)}
                    {'  ·  '}
                    👥 {project.enrolledStudentIds?.length ?? 0} {lang === 'he' ? 'סטודנטים' : 'students'}
                  </Text>
                  <Text style={{ fontSize: 12, color: p.onSurfaceVariant, marginTop: 2 }}>
                    {yearSemesterText(project.academicYear, project.semester, lang)}
                  </Text>
                  {(project.descriptionHe || project.descriptionEn) && (
                    <Text style={{ fontSize: 12, color: p.onSurfaceVariant, marginTop: 6 }}>
                      {lang === 'he' ? project.descriptionHe : project.descriptionEn}
                    </Text>
                  )}
                </>
              ) : (
                <Text style={{ fontSize: 13, color: p.onSurfaceVariant }}>{lang === 'he' ? 'הפרויקט לא נמצא' : 'Project not found'}</Text>
              )}
            </View>

            {isSystemAdmin && milestones.length > 0 && (
              <AdminMilestoneCorrections milestones={milestones} lang={lang} isRtl={isRtl} onSaved={() => setLiveTick((t) => t + 1)} />
            )}

            <MilestoneRoadmap milestones={milestones} lang={lang} isRtl={isRtl} />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const DONE_STATUSES = ['coordinator_approved', 'completed'];

/** System admin only — mirrors web's AdminMilestoneCorrections: any
 *  milestone's due date, and accomplished / not accomplished, each with a
 *  required reason (POST /api/admin/milestones/:id/override). */
function AdminMilestoneCorrections({ milestones, lang, isRtl, onSaved }: {
  milestones: RoadmapMilestone[]; lang: 'he' | 'en'; isRtl: boolean; onSaved: () => void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const row = isRtl ? ('row-reverse' as const) : ('row' as const);
  const [editing, setEditing] = useState<{ id: string; kind: 'date' | 'status' } | null>(null);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const toInput = (iso: string | null | undefined) => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  };
  const showDate = (iso: string | null | undefined) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString(he ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem' });
  };
  const save = async (m: RoadmapMilestone, kind: 'date' | 'status') => {
    const done = DONE_STATUSES.includes(m.status);
    if (kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) || isNaN(Date.parse(`${date.trim()}T12:00:00`)))) {
      setError(he ? 'תאריך לא תקין (YYYY-MM-DD).' : 'Invalid date (YYYY-MM-DD).'); return;
    }
    if (!reason.trim()) { setError(he ? 'יש לכתוב סיבה לשינוי.' : 'Please write a reason for the change.'); return; }
    setSaving(true); setError('');
    try {
      await apiClient.post(`/api/admin/milestones/${encodeURIComponent(m.id)}/override`, kind === 'date'
        ? { reason: reason.trim(), dueDate: `${date.trim()}T12:00:00` }
        : { reason: reason.trim(), completed: !done });
      setNotice(kind === 'date'
        ? (he ? 'תאריך היעד עודכן.' : 'The due date was updated.')
        : !done ? (he ? 'אבן הדרך סומנה כהושלמה.' : 'Marked accomplished.') : (he ? 'אבן הדרך סומנה כלא הושלמה — הסטודנט/ית חוזר/ת אליה.' : 'Marked not accomplished — the student is back on it.'));
      setEditing(null);
      onSaved();
    } catch (err: any) {
      setError(err?.response?.data?.message ?? err?.message ?? (he ? 'השמירה נכשלה.' : 'Save failed.'));
    } finally {
      setSaving(false);
    }
  };
  const btn = { borderWidth: 1, borderColor: p.outlineVariant, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 };
  return (
    <View style={{ backgroundColor: '#FFFBEB', borderRadius: radius.lg, borderWidth: 1, borderColor: '#FCD34D', padding: spacing.md }}>
      <Text style={[{ fontSize: 14, fontWeight: '700', color: p.onSurface }, align]}>🛠️ {he ? 'תיקון ידני של אבני הדרך (מנהל מערכת בלבד)' : 'Manual milestone corrections (system admin only)'}</Text>
      <Text style={[{ fontSize: 12, color: p.onSurfaceVariant, marginTop: 4 }, align]}>
        {he
          ? 'שינוי תאריך יעד של כל אבן דרך, וסימון כהושלמה (הסטודנט/ית עובר/ת לבאה) או כלא הושלמה (חוזר/ת אליה). כל שינוי דורש סיבה ונרשם ביומן.'
          : 'Change any due date, or mark a milestone accomplished (student moves on) or not (student goes back to it). A reason is required; every change is logged.'}
      </Text>
      {!!notice && <Text style={[{ fontSize: 13, color: '#1b7f3b', marginTop: 6 }, align]}>{notice}</Text>}
      {milestones.map((m) => {
        const done = DONE_STATUSES.includes(m.status);
        const name = (he ? m.nameHe : m.nameEn) || m.nameHe || m.nameEn || m.type;
        const isEditing = editing?.id === m.id;
        return (
          <View key={m.id} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.outlineVariant, marginTop: 6 }}>
            <Text style={[{ fontSize: 13, color: p.onSurface }, align]}>{done ? '✅' : '⏳'} {name}</Text>
            <Text style={[{ fontSize: 11, color: p.onSurfaceVariant }, align]}>{m.status} · {he ? 'יעד:' : 'Due:'} {showDate(m.dueDate)}</Text>
            <View style={{ flexDirection: row, gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              <Pressable accessibilityRole="button" style={btn} onPress={() => { setEditing({ id: m.id, kind: 'date' }); setDate(toInput(m.dueDate)); setReason(''); setError(''); setNotice(''); }}>
                <Text style={{ fontSize: 12 }}>📅 {he ? 'שינוי תאריך' : 'Change date'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={btn} onPress={() => { setEditing({ id: m.id, kind: 'status' }); setReason(''); setError(''); setNotice(''); }}>
                <Text style={{ fontSize: 12 }}>{done ? (he ? '↩️ סימון כלא הושלמה' : '↩️ Mark not accomplished') : (he ? '✅ סימון כהושלמה' : '✅ Mark accomplished')}</Text>
              </Pressable>
            </View>
            {isEditing && editing && (
              <View style={{ marginTop: 8, gap: 6 }}>
                {editing.kind === 'date' ? (
                  <TextInput
                    accessibilityLabel={he ? 'תאריך יעד חדש' : 'New due date'}
                    value={date}
                    onChangeText={setDate}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={p.onSurfaceVariant}
                    style={{ borderWidth: 1, borderColor: p.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: p.onSurface, backgroundColor: p.surface, textAlign: 'left' }}
                  />
                ) : (
                  <Text style={[{ fontSize: 13, color: p.onSurface }, align]}>
                    {done
                      ? (he ? `"${name}" תסומן כלא הושלמה והסטודנט/ית יחזור/תחזור להגיש אותה.` : `"${name}" will be marked not accomplished; the student goes back to submit it.`)
                      : (he ? `"${name}" תסומן כהושלמה והסטודנט/ית יעבור/תעבור לאבן הדרך הבאה.` : `"${name}" will be marked accomplished; the student moves to the next milestone.`)}
                  </Text>
                )}
                <TextInput
                  accessibilityLabel={he ? 'סיבה' : 'Reason'}
                  value={reason}
                  onChangeText={setReason}
                  multiline
                  placeholder={he ? 'סיבה (חובה)' : 'Reason (required)'}
                  placeholderTextColor={p.onSurfaceVariant}
                  style={[{ borderWidth: 1, borderColor: p.outlineVariant, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: p.onSurface, backgroundColor: p.surface, minHeight: 50 }, align]}
                />
                {!!error && <Text style={[{ fontSize: 12, color: p.error }, align]}>{error}</Text>}
                <View style={{ flexDirection: row, gap: 8 }}>
                  <Pressable accessibilityRole="button" disabled={saving} onPress={() => save(m, editing.kind)}
                    style={{ backgroundColor: p.primary, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14, opacity: saving ? 0.6 : 1 }}>
                    <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{saving ? '…' : he ? 'שמירה' : 'Save'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={saving} onPress={() => setEditing(null)} style={btn}>
                    <Text style={{ fontSize: 13, color: p.onSurface }}>{he ? 'ביטול' : 'Cancel'}</Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
