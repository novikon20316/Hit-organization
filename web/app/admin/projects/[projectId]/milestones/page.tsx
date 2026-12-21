'use client';

// app/admin/projects/[projectId]/milestones/page.tsx
// Linked from both app/admin/panel/ProjectsTab.tsx and MilestonesTab.tsx.
// mobile/app/admin/projectMilestones.tsx (the reference UI this is ported
// from — progress ring + milestone list) calls a broken route
// (GET /api/projects/:projectId/milestones expecting a `.data.milestones`
// shape that endpoint never returns) — this uses the real, working,
// system_admin-gated endpoint instead: GET /api/admin/milestones?projectId=
// (adminController.ts's getAdminProjectMilestones), which returns a bare
// array of full raw Firestore milestone docs (Timestamps un-normalized,
// unlike GET /api/milestones's `{ milestones }` shape).
//
// No dedicated "get one admin project" endpoint exists, so project
// title/faculty/supervisor info comes from the same getAdminDashboardSummary
// call the admin panel itself already uses (see app/admin/panel/page.tsx) —
// filtered down to this one project client-side.

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import type { AppRole } from '@/lib/roles';
import { MilestoneTimeline, isCompletedStatus, type MilestoneData, type RoutingStage } from '@/components/MilestoneTimeline';
import { resolveMilestoneOrder, isDefenseDateConfirmed, type MilestoneType, type MilestoneStatus } from '@/app/student/home/types';
import type { AdminProjectRecord } from '@/app/admin/panel/types';
import { supervisorsText, yearSemesterText } from '@/lib/projectCardInfo';

const ADMIN_ROLES: AppRole[] = ['system_admin'];

// Same `{ _seconds, _nanoseconds }` vs ISO-string vs client-Timestamp
// normalization DefenseTab.tsx's parseServerDate uses — required here
// because, unlike GET /api/milestones, this admin endpoint doesn't convert
// Timestamps to ISO strings server-side.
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

function toMilestoneData(raw: Record<string, unknown> & { id: string }): MilestoneData {
  return {
    id: raw.id,
    type: (raw.type as MilestoneType) ?? 'research_proposal',
    // A custom (workflow-template) milestone type has no entry in the legacy
    // MILESTONE_LABEL map — its name only lives on the doc itself. See
    // lib/milestoneLabel.ts.
    nameHe: typeof raw.nameHe === 'string' ? raw.nameHe : null,
    nameEn: typeof raw.nameEn === 'string' ? raw.nameEn : null,
    order: typeof raw.order === 'number' ? raw.order : undefined,
    status: (raw.status as MilestoneStatus) ?? 'pending',
    dueDate: toISO(raw.dueDate),
    submittedAt: toISO(raw.submittedAt),
    fileUrls: Array.isArray(raw.fileUrls) ? (raw.fileUrls as string[]) : [],
    finalGrade: typeof raw.finalGrade === 'number' ? raw.finalGrade : null,
    supervisorScore: typeof raw.supervisorScore === 'number' ? raw.supervisorScore : null,
    // `defenseDate` has never actually existed on a milestone doc — the
    // resolved defense date (see defenseScheduling.ts's finalizeMatchedDate)
    // is written to `dueDate` instead, but only once the status confirms
    // that's actually what happened (see isDefenseDateConfirmed) — otherwise
    // dueDate is still just the original template target date.
    defenseDate: isDefenseDateConfirmed(raw.status as MilestoneStatus) ? toISO(raw.defenseDate) ?? toISO(raw.dueDate) : null,
    defenseRoom: typeof raw.defenseRoom === 'string' ? raw.defenseRoom : null,
    defenseBuilding: typeof raw.defenseBuilding === 'string' ? raw.defenseBuilding : null,
    defenseTime: typeof raw.defenseTime === 'string' ? raw.defenseTime : null,
    onlineDefenseLink: typeof raw.onlineDefenseLink === 'string' ? raw.onlineDefenseLink : null,
    defenseMode: raw.defenseMode === 'in_person' || raw.defenseMode === 'zoom' || raw.defenseMode === 'hybrid' ? raw.defenseMode : null,
    zoomMeeting: raw.zoomMeeting && typeof raw.zoomMeeting === 'object' ? (raw.zoomMeeting as MilestoneData['zoomMeeting']) : null,
    examinerNames: Array.isArray(raw.examinerNames) ? (raw.examinerNames as string[]) : [],
    examinerIds: Array.isArray(raw.examinerIds) ? (raw.examinerIds as string[]) : [],
    routing: Array.isArray(raw.routing) ? (raw.routing as RoutingStage[]) : undefined,
    currentStageIndex: typeof raw.currentStageIndex === 'number' ? raw.currentStageIndex : undefined,
    thesisExamFlow: raw.thesisExamFlow === true,
    examSchedule: raw.examSchedule && typeof raw.examSchedule === 'object' ? (raw.examSchedule as MilestoneData['examSchedule']) : null,
  };
}

export default function AdminProjectMilestonesPage() {
  const { loading: guardLoading, isAllowed, userData } = useRequireRole(ADMIN_ROLES);
  const isSystemAdmin = userData?.role === 'system_admin' || (userData?.roles ?? []).includes('system_admin');
  const { lang } = useLanguage();
  const params = useParams<{ projectId: string }>();
  const projectId = params.projectId;

  const [project, setProject] = useState<AdminProjectRecord | null>(null);
  const [milestones, setMilestones] = useState<MilestoneData[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const fetchMilestones = useCallback(async () => {
    if (!projectId) return;
    const raw = await apiClient.getAdminProjectMilestones(projectId);
    const mapped = (raw ?? []).map((m) => toMilestoneData(m));
    mapped.sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b));
    setMilestones(mapped);
  }, [projectId]);

  // Defense examiners / agreed date / logistics changed — reload in place;
  // a failed background reload just keeps what's on screen. See
  // hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => { fetchMilestones().catch(() => {}); });

  const handleApproveGrade = useCallback(
    async (milestone: MilestoneData) => {
      setActionError('');
      try {
        await apiClient.coordinatorApproveMilestone(milestone.id);
        await fetchMilestones();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : lang === 'he' ? 'אישור הציון נכשל' : 'Failed to approve the grade');
      }
    },
    [fetchMilestones, lang]
  );

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;

    (async () => {
      setLoadingData(true);
      setError('');
      try {
        const [summary] = await Promise.all([apiClient.getAdminDashboardSummary(), fetchMilestones()]);
        if (cancelled) return;
        const found = (summary.projects ?? []).find((p) => p.id === projectId) as AdminProjectRecord | undefined;
        setProject(found ?? null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת הנתונים נכשלה' : 'Failed to load data');
      } finally {
        if (!cancelled) setLoadingData(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchMilestones is stable per projectId; re-running per its identity is intentional and covered by the projectId dep already listed
  }, [projectId]);

  if (guardLoading || !isAllowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  const color = getFacultyColor(project?.facultyId);
  const title = project ? (lang === 'he' ? project.titleHe : project.titleEn) : null;

  return (
    <DashboardShell title={lang === 'he' ? 'אבני דרך של הפרויקט' : 'Project Milestones'}>
      <Link href="/admin/panel" className="text-sm font-medium text-primary hover:underline">
        {lang === 'he' ? '← חזרה לפאנל הניהול' : '← Back to admin panel'}
      </Link>

      {loadingData && <p className="mt-4 text-sm text-muted" role="status" aria-live="polite">{lang === 'he' ? 'טוען…' : 'Loading…'}</p>}
      {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      {!loadingData && !error && (
        <>
          <div className="role-rail mt-4 rounded-[var(--radius)] border border-line bg-surface p-5" style={{ '--rail-color': color } as React.CSSProperties}>
            {project ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${color}1F`, color }}>
                    {facultyLabel(project.facultyId as FacultyId, lang)}
                  </span>
                  <span className="rounded-full bg-paper px-2 py-0.5 text-xs font-medium text-ink">{project.status}</span>
                </div>
                <p className="mt-2 text-lg font-semibold text-ink">{title || '—'}</p>
                <p className="mt-1 text-sm text-muted">
                  {supervisorsText(project.supervisorNames, project.supervisorName === 'Unassigned' ? null : project.supervisorName, lang)}
                  {' · '}
                  👥 {project.enrolledStudentIds?.length ?? 0} {lang === 'he' ? 'סטודנטים' : 'students'}
                </p>
                <p className="mt-0.5 text-sm text-muted">{yearSemesterText(project.academicYear, project.semester, lang)}</p>
                {project.enrolledStudentNames?.length ? (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {project.enrolledStudentNames.map((name, i) => (
                      <li key={project.enrolledStudentIds?.[i] ?? i} className="rounded-full bg-paper px-2.5 py-0.5 text-xs font-medium text-ink">
                        🎓 {name}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {(project.descriptionHe || project.descriptionEn) && (
                  <p className="mt-2 text-sm text-muted">{lang === 'he' ? project.descriptionHe : project.descriptionEn}</p>
                )}
              </>
            ) : (
              <p className="text-sm text-muted">{lang === 'he' ? 'הפרויקט לא נמצא' : 'Project not found'}</p>
            )}
          </div>

          {actionError && (
            <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{actionError}</p>
          )}

          {isSystemAdmin && milestones.length > 0 && (
            <AdminMilestoneCorrections milestones={milestones} onSaved={() => fetchMilestones().catch(() => {})} />
          )}

          <div className="mt-5">
            <MilestoneTimeline
              milestones={milestones}
              viewerRole="system_admin"
              projectId={projectId}
              onCoordinatorApprove={handleApproveGrade}
              onAdjustDate={() => {
                fetchMilestones().catch(() => {});
              }}
            />
          </div>
        </>
      )}
    </DashboardShell>
  );
}

/** System admin only: correct a student's place in the project by hand —
 *  any milestone's due date, and whether it is accomplished. Every change
 *  needs a reason and is logged (POST /api/admin/milestones/:id/override). */
function AdminMilestoneCorrections({ milestones, onSaved }: { milestones: MilestoneData[]; onSaved: () => void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [editing, setEditing] = useState<{ m: MilestoneData; kind: 'date' | 'status' } | null>(null);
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
  const open = (m: MilestoneData, kind: 'date' | 'status') => {
    setEditing({ m, kind }); setDate(toInput(m.dueDate)); setReason(''); setError(''); setNotice('');
  };
  const save = async () => {
    if (!editing) return;
    const { m, kind } = editing;
    const done = isCompletedStatus(m.status);
    if (kind === 'date' && !date) { setError(he ? 'יש לבחור תאריך.' : 'Pick a date.'); return; }
    if (!reason.trim()) { setError(he ? 'יש לכתוב סיבה לשינוי.' : 'Please write a reason for the change.'); return; }
    setSaving(true); setError('');
    try {
      await apiClient.adminOverrideMilestone(m.id, kind === 'date'
        ? { reason: reason.trim(), dueDate: `${date}T12:00:00` }
        : { reason: reason.trim(), completed: !done });
      setNotice(kind === 'date'
        ? (he ? 'תאריך היעד עודכן.' : 'The due date was updated.')
        : !done ? (he ? 'אבן הדרך סומנה כהושלמה.' : 'The milestone was marked accomplished.') : (he ? 'אבן הדרך סומנה כלא הושלמה — הסטודנט/ית חוזר/ת אליה.' : 'The milestone was marked not accomplished — the student is back on it.'));
      setEditing(null);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה.' : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-5 rounded-[var(--radius)] border border-amber-300 bg-amber-50/40 p-5">
      <p className="text-sm font-semibold text-ink">🛠️ {he ? 'תיקון ידני של אבני הדרך (מנהל מערכת בלבד)' : 'Manual milestone corrections (system admin only)'}</p>
      <p className="mt-1 text-xs text-muted">
        {he
          ? 'שינוי תאריך יעד של כל אבן דרך, וסימון אבן דרך כהושלמה או כלא הושלמה. סימון כהושלמה מעביר את הסטודנט/ית לאבן הדרך הבאה; סימון כלא הושלמה מחזיר אליה. כל שינוי דורש סיבה ונרשם ביומן.'
          : "Change any milestone's due date, and mark a milestone accomplished or not. Accomplished moves the student to the next milestone; not accomplished brings them back to it. Every change needs a reason and is logged."}
      </p>
      {notice && <p className="mt-2 rounded-md bg-success-bg px-3 py-2 text-sm text-success" role="status">{notice}</p>}
      <ul className="mt-3 divide-y divide-line">
        {milestones.map((m) => {
          const done = isCompletedStatus(m.status);
          const name = (he ? m.nameHe : m.nameEn) || m.nameHe || m.nameEn || m.type;
          const isEditing = editing?.m.id === m.id;
          return (
            <li key={m.id} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-ink">
                  {done ? '✅' : '⏳'} {name}
                  <span className="ms-2 text-xs text-muted">{m.status} · {he ? 'יעד:' : 'Due:'} {showDate(m.dueDate)}</span>
                </span>
                <span className="flex gap-2">
                  <button type="button" onClick={() => open(m, 'date')} className="rounded-md border border-line px-2 py-0.5 text-xs hover:border-primary">
                    📅 {he ? 'שינוי תאריך' : 'Change date'}
                  </button>
                  <button type="button" onClick={() => open(m, 'status')} className="rounded-md border border-line px-2 py-0.5 text-xs hover:border-primary">
                    {done ? (he ? '↩️ סימון כלא הושלמה' : '↩️ Mark not accomplished') : (he ? '✅ סימון כהושלמה' : '✅ Mark accomplished')}
                  </button>
                </span>
              </div>
              {isEditing && (
                <div className="mt-2 grid gap-2 rounded-lg bg-surface p-3">
                  {editing.kind === 'date' ? (
                    <label className="text-xs font-medium">
                      {he ? 'תאריך יעד חדש' : 'New due date'}
                      <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block rounded-md border border-line bg-paper px-2 py-1 text-sm" />
                    </label>
                  ) : (
                    <p className="text-sm text-ink">
                      {done
                        ? (he ? `"${name}" תסומן כלא הושלמה והסטודנט/ית יחזור/תחזור להגיש אותה.` : `"${name}" will be marked not accomplished and the student goes back to submit it.`)
                        : (he ? `"${name}" תסומן כהושלמה והסטודנט/ית יעבור/תעבור לאבן הדרך הבאה.` : `"${name}" will be marked accomplished and the student moves to the next milestone.`)}
                    </p>
                  )}
                  <label className="text-xs font-medium">
                    {he ? 'סיבה (חובה)' : 'Reason (required)'}
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 block w-full rounded-md border border-line bg-paper px-2 py-1 text-sm" />
                  </label>
                  {error && <p className="text-sm text-danger" role="alert">{error}</p>}
                  <div className="flex gap-2">
                    <button type="button" disabled={saving} onClick={save} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-ink disabled:opacity-60">
                      {saving ? '…' : he ? 'שמירה' : 'Save'}
                    </button>
                    <button type="button" disabled={saving} onClick={() => setEditing(null)} className="rounded-lg border border-line px-3 py-1.5 text-sm">
                      {he ? 'ביטול' : 'Cancel'}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
