'use client';

// app/administrative_coordinator/dashboard/GradeOverridesTab.tsx
// The coordinator's half of the three-rubric final-grade override workflow
// (see workflowTemplates.ts's finalGradeComponents) — a supervisor proposed
// changing a defense milestone's auto-calculated grade with a mandatory
// reason (supervisorController.ts's decideFinalGrade); she either approves
// the change or keeps the automatic grade (gradSchoolHeadController.ts's
// decideGradeOverride — same controller/gating as the grad_school_head's
// existing final-grade sign-off, since finalGradeSignoffRole is configurable
// per template and set to administrative_secretary for data_science). Her
// approval of a defense is also what marks the student as having finished
// the project or thesis, with its date and time (projectCompletion.ts).

import { PlaceholderTitleBlockedNotice, placeholderBlockedProjectId } from '@/components/ImportedProjectFixes';
import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { openMilestoneFile } from '@/lib/openMilestoneFile';
import { EvaluationFormModal } from '@/components/EvaluationFormModal';

interface GradeOverrideRow {
  milestoneId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  studentNames: string[];
  kind: 'auto_confirmed' | 'override';
  autoCalculatedFinalGrade: number | null;
  proposedGrade: number | null;
  reason: string;
  supervisorEvaluationTotal: number | null;
  examinerProjectAvg: number | null;
  examinerDefenseAvg: number | null;
  supervisorEvaluationFileUrls: string[];
  examinerProjectFileUrls: string[];
  examinerDefenseFileUrls: string[];
  gradeOverrideFileUrls: string[];
  perStudent?: boolean;
  milestoneNameHe?: string;
  milestoneNameEn?: string;
  students?: Array<{ id: string; name: string; autoCalculatedFinalGrade: number | null; proposedGrade: number | null }>;
}

// L8: these files are private on Cloudinary — each click gets a signed link
// from the API (openMilestoneFile) instead of opening the stored URL.
function FileLinks({ label, urls, milestoneId }: { label: string; urls: string[]; milestoneId: string }) {
  if (urls.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span className="text-[10px] text-administrative-coordinator-on-surface-variant">{label}</span>
      {urls.map((url, i) => (
        <button key={i} type="button" onClick={() => { void openMilestoneFile(milestoneId, url); }} aria-label={`${label} ${i + 1}`} className="rounded-full border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest px-2 py-0.5 text-xs text-administrative-coordinator-on-surface hover:border-administrative-coordinator-primary">
          📄 {i + 1}
        </button>
      ))}
    </div>
  );
}

export function GradeOverridesTab() {
  const { lang } = useLanguage();
  const [rows, setRows] = useState<GradeOverrideRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formFor, setFormFor] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // An approve/keep failure shows above the list instead of replacing it
  // (`error` is only for the list failing to load).
  const [actionError, setActionError] = useState('');
  const [placeholderBlockedId, setPlaceholderBlockedId] = useState<string | null>(null);

  const fetchRows = () => {
    setLoading(true);
    return apiClient
      .getPendingGradeOverrides()
      .then((res) => {
        setRows(res.overrides);
        setError('');
      })
      .catch((err) => setError(err instanceof Error ? err.message : lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const decide = async (milestoneId: string, decision: 'approve_override' | 'keep_auto') => {
    if (!window.confirm(lang === 'he'
      ? 'אישור סופי: הציון יינעל, והסטודנט/ים יסומנו במערכת כמי שסיימו, עם תאריך ושעת האישור. להמשיך?'
      : 'Final approval: the grade is locked and the student(s) are marked as finished, with the date and time of this approval. Continue?')) return;
    setBusyId(milestoneId);
    setNotice('');
    setActionError('');
    setPlaceholderBlockedId(null);
    try {
      await apiClient.decideGradeOverride(milestoneId, decision);
      await fetchRows();
      setNotice(lang === 'he' ? 'האישור הסופי נשמר ונרשם בתיק הפרויקט.' : 'The final approval was saved in the project record.');
    } catch (err) {
      const blockedProjectId = placeholderBlockedProjectId(err);
      if (blockedProjectId) setPlaceholderBlockedId(blockedProjectId);
      else setActionError(err instanceof Error ? err.message : lang === 'he' ? 'הפעולה נכשלה' : 'The action failed');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <p className="text-sm text-administrative-coordinator-on-surface-variant">…</p>;
  if (error) return <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  const noticeLine = (
    <>
      {notice && <p className="mb-3 rounded-md bg-success-bg px-3 py-2 text-sm text-success" role="status">{notice}</p>}
      {actionError && <p className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{actionError}</p>}
      {placeholderBlockedId && (
        <div className="mb-3"><PlaceholderTitleBlockedNotice projectId={placeholderBlockedId} onRenamed={() => { setPlaceholderBlockedId(null); fetchRows(); }} /></div>
      )}
    </>
  );
  if (rows.length === 0) {
    return (
      <>
        {noticeLine}
        <p className="text-sm text-administrative-coordinator-on-surface-variant">✅ {lang === 'he' ? 'אין ציונים סופיים ממתינים לאישור' : 'No final grades pending approval'}</p>
      </>
    );
  }

  return (
    <>
    {noticeLine}
    <div className="grid gap-3 sm:grid-cols-2">
      {rows.map((r) => (
        <div key={r.milestoneId} className="role-rail rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-4" style={{ '--rail-color': 'var(--accent)' } as React.CSSProperties}>
          <p className="text-sm font-semibold text-administrative-coordinator-on-surface">{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</p>
          {r.perStudent && (r.milestoneNameHe || r.milestoneNameEn) && (
            <p className="text-xs font-medium text-administrative-coordinator-primary">{lang === 'he' ? r.milestoneNameHe : r.milestoneNameEn}</p>
          )}
          <p className="mt-0.5 text-xs text-administrative-coordinator-on-surface-variant">👤 {r.studentNames.join(', ')}</p>

          {r.perStudent ? (
            <>
              {/* Per-student evaluation form: one grade per student — the
                  rubric aggregates above don't apply, the signed form does. */}
              <table className="mt-3 w-full text-xs">
                <thead>
                  <tr className="text-administrative-coordinator-on-surface-variant">
                    <th className="py-1 text-start font-medium">{lang === 'he' ? 'סטודנט/ית' : 'Student'}</th>
                    <th className="py-1 text-center font-medium">{lang === 'he' ? 'מחושב' : 'Computed'}</th>
                    {r.kind === 'override' && <th className="py-1 text-center font-medium text-accent">{lang === 'he' ? 'מוצע' : 'Proposed'}</th>}
                  </tr>
                </thead>
                <tbody>
                  {(r.students ?? []).map((s) => (
                    <tr key={s.id} className="border-t border-administrative-coordinator-outline-variant">
                      <td className="py-1.5 text-administrative-coordinator-on-surface">{s.name}</td>
                      <td className="py-1.5 text-center font-bold text-administrative-coordinator-on-surface">{s.autoCalculatedFinalGrade ?? '—'}</td>
                      {r.kind === 'override' && <td className="py-1.5 text-center font-bold text-accent">{s.proposedGrade ?? '—'}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                type="button"
                onClick={() => setFormFor(r.milestoneId)}
                className="mt-2 text-xs font-medium text-administrative-coordinator-primary hover:underline"
              >
                📄 {lang === 'he' ? 'צפייה בטופס ההערכה החתום' : 'View the signed evaluation form'}
              </button>
              {r.kind === 'override' && (
                <p className="mt-2 rounded-md bg-administrative-coordinator-surface-container-low px-2.5 py-1.5 text-xs text-administrative-coordinator-on-surface">💬 {r.reason}</p>
              )}
              <div className="mt-3 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => decide(r.milestoneId, 'approve_override')}
                  disabled={busyId === r.milestoneId}
                  className="flex-1 rounded-lg bg-administrative-coordinator-primary px-2.5 py-1.5 text-xs font-semibold text-administrative-coordinator-on-primary hover:bg-administrative-coordinator-primary-container disabled:opacity-60"
                >
                  {r.kind === 'override' ? (lang === 'he' ? '✓ אשר את השינוי' : '✓ Approve change') : (lang === 'he' ? '✓ אשר ציונים סופיים' : '✓ Approve final grades')}
                </button>
                {r.kind === 'override' && (
                  <button
                    type="button"
                    onClick={() => decide(r.milestoneId, 'keep_auto')}
                    disabled={busyId === r.milestoneId}
                    className="flex-1 rounded-lg border border-administrative-coordinator-outline-variant px-2.5 py-1.5 text-xs font-medium text-administrative-coordinator-on-surface hover:bg-administrative-coordinator-surface-container-low disabled:opacity-60"
                  >
                    {lang === 'he' ? 'השאר מחושב' : 'Keep computed'}
                  </button>
                )}
              </div>
            </>
          ) : (
          <>
          {(r.supervisorEvaluationTotal != null || r.examinerProjectAvg != null || r.examinerDefenseAvg != null) && (
            <div className="mt-2 flex gap-1.5">
              <div className="flex-1 rounded-md bg-administrative-coordinator-surface-container-low p-1.5 text-center">
                <p className="text-[10px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'מנחה' : 'Supervisor'}</p>
                <p className="text-xs font-semibold text-administrative-coordinator-on-surface">{r.supervisorEvaluationTotal ?? '—'}</p>
              </div>
              <div className="flex-1 rounded-md bg-administrative-coordinator-surface-container-low p-1.5 text-center">
                <p className="text-[10px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'בוחן — עבודה' : 'Examiner — project'}</p>
                <p className="text-xs font-semibold text-administrative-coordinator-on-surface">{r.examinerProjectAvg ?? '—'}</p>
              </div>
              <div className="flex-1 rounded-md bg-administrative-coordinator-surface-container-low p-1.5 text-center">
                <p className="text-[10px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'בוחן — הגנה' : 'Examiner — defense'}</p>
                <p className="text-xs font-semibold text-administrative-coordinator-on-surface">{r.examinerDefenseAvg ?? '—'}</p>
              </div>
            </div>
          )}

          <FileLinks label={lang === 'he' ? '📎 מנחה:' : '📎 Supervisor:'} urls={r.supervisorEvaluationFileUrls} milestoneId={r.milestoneId} />
          <FileLinks label={lang === 'he' ? '📎 בוחן — עבודה:' : '📎 Examiner — project:'} urls={r.examinerProjectFileUrls} milestoneId={r.milestoneId} />
          <FileLinks label={lang === 'he' ? '📎 בוחן — הגנה:' : '📎 Examiner — defense:'} urls={r.examinerDefenseFileUrls} milestoneId={r.milestoneId} />
          <FileLinks label={lang === 'he' ? '📎 טופס הציון הסופי:' : '📎 Final-grade form:'} urls={r.gradeOverrideFileUrls} milestoneId={r.milestoneId} />

          {r.kind === 'override' ? (
            <>
              <div className="mt-3 flex gap-2">
                <div className="flex-1 rounded-lg bg-administrative-coordinator-surface-container-low p-2 text-center">
                  <p className="text-[10px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'ציון מחושב' : 'Computed'}</p>
                  <p className="text-lg font-bold text-administrative-coordinator-on-surface">{r.autoCalculatedFinalGrade}</p>
                </div>
                <div className="flex-1 rounded-lg bg-[#FBF3E3] p-2 text-center">
                  <p className="text-[10px] text-accent">{lang === 'he' ? 'ציון מוצע' : 'Proposed'}</p>
                  <p className="text-lg font-bold text-accent">{r.proposedGrade}</p>
                </div>
              </div>

              <p className="mt-2 rounded-md bg-administrative-coordinator-surface-container-low px-2.5 py-1.5 text-xs text-administrative-coordinator-on-surface">💬 {r.reason}</p>

              <div className="mt-3 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => decide(r.milestoneId, 'approve_override')}
                  disabled={busyId === r.milestoneId}
                  className="flex-1 rounded-lg bg-administrative-coordinator-primary px-2.5 py-1.5 text-xs font-semibold text-administrative-coordinator-on-primary hover:bg-administrative-coordinator-primary-container disabled:opacity-60"
                >
                  {lang === 'he' ? '✓ אשר את השינוי' : '✓ Approve change'}
                </button>
                <button
                  type="button"
                  onClick={() => decide(r.milestoneId, 'keep_auto')}
                  disabled={busyId === r.milestoneId}
                  className="flex-1 rounded-lg border border-administrative-coordinator-outline-variant px-2.5 py-1.5 text-xs font-medium text-administrative-coordinator-on-surface hover:bg-administrative-coordinator-surface-container-low disabled:opacity-60"
                >
                  {lang === 'he' ? 'השאר מחושב' : 'Keep computed'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="mt-3 rounded-lg bg-administrative-coordinator-surface-container-low p-2 text-center">
                <p className="text-[10px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'המנחה אישר את הציון המחושב' : "Supervisor confirmed the computed grade"}</p>
                <p className="text-lg font-bold text-administrative-coordinator-on-surface">{r.proposedGrade}</p>
              </div>

              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => decide(r.milestoneId, 'approve_override')}
                  disabled={busyId === r.milestoneId}
                  className="w-full rounded-lg bg-administrative-coordinator-primary px-2.5 py-1.5 text-xs font-semibold text-administrative-coordinator-on-primary hover:bg-administrative-coordinator-primary-container disabled:opacity-60"
                >
                  {lang === 'he' ? '✓ אשר ציון סופי' : '✓ Approve final grade'}
                </button>
              </div>
            </>
          )}
          </>
          )}
        </div>
      ))}
      {formFor && <EvaluationFormModal milestoneId={formFor} onClose={() => setFormFor(null)} />}
    </div>
    </>
  );
}
