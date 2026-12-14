'use client';

// components/dashboard/PendingSignoffsWidget.tsx
// Generic "what's waiting on you to sign off" widget — surfaces whatever
// examiner-invitation / final-grade sign-offs the calling user is currently
// authorized to act on (server/src/services/pendingSignoffs.ts), regardless
// of role. Mirrors the exact approve/reject-with-reason card JSX already
// used for the same two item types on grad_school_head/dashboard/page.tsx —
// that dashboard keeps its own richer, dedicated view; this is the same
// underlying data, scoped to whichever role a faculty configured instead of
// grad_school_head only. Renders nothing at all when there's nothing
// pending, so it never clutters a dashboard for staff who don't hold a
// configured sign-off role.

import { PlaceholderTitleBlockedNotice, placeholderBlockedProjectId } from '@/components/ImportedProjectFixes';
import Link from 'next/link';
import { Select } from '@/components/ui/Select';
import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { apiClient } from '@/lib/apiClient';
import { EvaluationFormModal } from '@/components/EvaluationFormModal';
import { ExaminerOpinionFormModal } from '@/components/ExaminerOpinionFormModal';

type SignoffType = 'examiners' | 'final_grade' | 'chain_stage' | 'form_signature' | 'form_final_approval';
type Urgency = 'low' | 'medium' | 'high';

interface StageFormField {
  key: string;
  labelHe: string;
  labelEn: string;
  type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno';
  required: boolean;
}

interface PendingSignoffItem {
  id: string;
  type: SignoffType;
  studentName: string;
  facultyId: string;
  title: string;
  submittedAt: string;
  urgency: Urgency;
  /** Only present for type === 'chain_stage' — see
   *  services/pendingSignoffs.ts's PendingSignoffItem. When non-empty,
   *  Approve collects these answers first instead of approving immediately. */
  stageId?: string;
  stageFormFields?: StageFormField[];
  /** Only present for type === 'chain_stage' — every chain_stage item today
   *  is a research_proposal milestone (see pendingSignoffs.ts), so this
   *  alone tells us whether the "I've read the proposal thoroughly"
   *  checkbox is required before Approve/Reject (supervisor stages only). */
  stageRole?: string;
  /** Only for the form_* types — which finished form this is. */
  formKind?: 'evaluation' | 'opinion';
  formRoleLabelHe?: string;
  formRoleLabelEn?: string;
  /** A chain_stage approved by signing a form (proposalApprovalForm.ts) —
   *  opens the form instead of approving here. */
  signedForm?: string;
}

const TYPE_LABEL: Record<SignoffType, { he: string; en: string }> = {
  examiners: { he: 'אישור בוחנים', en: 'Examiner Approval' },
  final_grade: { he: 'אישור ציון סופי', en: 'Final Grade' },
  chain_stage: { he: 'אישור אבן דרך', en: 'Milestone Approval' },
  form_signature: { he: 'חתימה על טופס הערכה', en: 'Form Signature' },
  form_final_approval: { he: 'אישור סופי של טופס הערכה', en: 'Form Final Approval' },
};

const URGENCY_COLOR: Record<Urgency, string> = {
  high: 'var(--danger)',
  medium: 'var(--accent)',
  low: 'var(--success)',
};

interface PendingSignoffsWidgetProps {
  /** When true, an empty result renders an explicit "nothing pending"
   *  message instead of nothing at all — for callers that give this widget
   *  its own dedicated tab (a blank tab reads as broken). Inline placements
   *  on an already-busy page should leave this false (the default) so the
   *  widget stays invisible for staff who never have anything pending. */
  showEmptyState?: boolean;
  /** Only show these item types — for a dashboard that already renders the
   *  rest itself (grad_school_head shows its own examiner/final-grade cards). */
  onlyTypes?: SignoffType[];
}

export function PendingSignoffsWidget({ showEmptyState = false, onlyTypes }: PendingSignoffsWidgetProps = {}) {
  const { lang } = useLanguage();
  const [items, setItems] = useState<PendingSignoffItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Closing approval refused: the imported project still has its placeholder title.
  const [placeholderBlockedId, setPlaceholderBlockedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  // Only used for type === 'chain_stage' items whose stage has its own form
  // fields (e.g. division_head's "division name" field) — Approve opens this
  // instead of approving immediately. Items with no stageFormFields skip
  // straight to the plain approve, same as every other signoff type.
  const [formTargetId, setFormTargetId] = useState<string | null>(null);
  const [stageFormValues, setStageFormValues] = useState<Record<string, string>>({});
  // Only meaningful for a chain_stage item whose stageRole is 'supervisor'
  // (a research_proposal milestone's supervisor approve stage) — gates
  // Approve/Reject below until ticked, mirroring GradeMilestoneModal.tsx's
  // identical checkbox for the same server-side confirmedProposalRead gate.
  const [confirmedReadIds, setConfirmedReadIds] = useState<Record<string, boolean>>({});
  const [openForm, setOpenForm] = useState<{ id: string; kind: 'evaluation' | 'opinion' } | null>(null);

  const fetchItems = useCallback(async () => {
    try {
      const data = await apiClient.getMyPendingSignoffs();
      const all = (data.items ?? []) as PendingSignoffItem[];
      setItems(onlyTypes ? all.filter((i) => onlyTypes.includes(i.type)) : all);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת האישורים הממתינים נכשלה' : 'Failed to load pending sign-offs');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onlyTypes is a literal array per call site; keyed by its contents
  }, [lang, onlyTypes?.join(',')]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState calls happen after the awaited network call resolves, not synchronously in this effect
    fetchItems();
  }, [fetchItems]);

  // The previous stage's approver notifies whoever is next in the chain.
  useLiveRefresh(fetchItems);

  const handleApprove = async (item: PendingSignoffItem) => {
    // A chain_stage item whose stage has its own fields collects them first
    // (see the inline form below) instead of approving on this first click.
    if (item.type === 'chain_stage' && (item.stageFormFields ?? []).length > 0 && formTargetId !== item.id) {
      setFormTargetId(item.id);
      setStageFormValues({});
      return;
    }
    if (item.type === 'chain_stage' && item.stageRole === 'supervisor' && !confirmedReadIds[item.id]) return;
    setBusyId(item.id);
    try {
      if (item.type === 'examiners') await apiClient.approveExaminerRecommendationFinal(item.id);
      else if (item.type === 'chain_stage') await apiClient.coordinatorApproveMilestone(item.id, undefined, undefined, stageFormValues, undefined, item.stageRole === 'supervisor' ? confirmedReadIds[item.id] : undefined);
      else await apiClient.approveFinalGrade(item.id);
      setFormTargetId(null);
      setStageFormValues({});
      setConfirmedReadIds((v) => ({ ...v, [item.id]: false }));
      setPlaceholderBlockedId(null);
      await fetchItems();
    } catch (err) {
      const blockedProjectId = placeholderBlockedProjectId(err);
      if (blockedProjectId) { setPlaceholderBlockedId(blockedProjectId); return; }
      setError(err instanceof Error ? err.message : lang === 'he' ? 'האישור נכשל' : 'Approval failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (item: PendingSignoffItem) => {
    if (!rejectReason.trim()) return;
    if (item.type === 'chain_stage' && item.stageRole === 'supervisor' && !confirmedReadIds[item.id]) return;
    setBusyId(item.id);
    try {
      if (item.type === 'examiners') await apiClient.rejectExaminerRecommendationFinal(item.id, rejectReason.trim());
      else if (item.type === 'chain_stage') await apiClient.coordinatorRejectMilestone(item.id, rejectReason.trim(), undefined, item.stageRole === 'supervisor' ? confirmedReadIds[item.id] : undefined);
      else await apiClient.rejectFinalGrade(item.id, rejectReason.trim());
      setRejectTargetId(null);
      setRejectReason('');
      setConfirmedReadIds((v) => ({ ...v, [item.id]: false }));
      await fetchItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'הדחייה נכשלה' : 'Rejection failed');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return null;
  if (items.length === 0 && !error) {
    if (!showEmptyState) return null;
    return <p className="text-sm text-muted">✅ {lang === 'he' ? 'אין פריטים הממתינים לאישורך' : 'Nothing awaiting your sign-off'}</p>;
  }

  return (
    <div className="mb-4">
      <h3 className="mb-2 text-sm font-semibold text-ink">
        ✍️ {lang === 'he' ? 'ממתין לאישורך' : 'Awaiting your approval'}
      </h3>
      {error && <p className="mb-2 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      {placeholderBlockedId && (
        <div className="mb-2"><PlaceholderTitleBlockedNotice projectId={placeholderBlockedId} onRenamed={() => { setPlaceholderBlockedId(null); fetchItems(); }} /></div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <div
            key={item.id}
            className="role-rail rounded-[var(--radius)] border border-line bg-surface p-4"
            style={{ '--rail-color': URGENCY_COLOR[item.urgency] } as React.CSSProperties}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${URGENCY_COLOR[item.urgency] ?? '#8899BB'}22`, color: URGENCY_COLOR[item.urgency] ?? '#8899BB' }}>
                {TYPE_LABEL[item.type]?.[lang] ?? item.type}
              </span>
              {item.submittedAt && <span className="text-xs text-muted">{new Date(item.submittedAt).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}</span>}
            </div>
            <p className="mt-1.5 text-sm font-semibold text-ink">{item.studentName}</p>
            <p className="mt-0.5 text-xs text-muted">{item.title}</p>
            {item.type === 'form_signature' && (
              <p className="mt-0.5 text-xs text-muted">{lang === 'he' ? `נדרשת חתימתך כ${item.formRoleLabelHe ?? ''}` : `Your signature is needed as ${item.formRoleLabelEn ?? ''}`}</p>
            )}

            {item.type === 'chain_stage' && item.stageRole === 'supervisor' && !item.signedForm && (
              <label className="mt-2 flex items-start gap-1.5 text-[11px] text-ink">
                <input
                  type="checkbox"
                  checked={!!confirmedReadIds[item.id]}
                  onChange={(e) => setConfirmedReadIds((v) => ({ ...v, [item.id]: e.target.checked }))}
                  className="mt-0.5"
                />
                <span>
                  {lang === 'he'
                    ? 'אני מאשר/ת שקראתי את הצעת המחקר לעומק, ועומד/ת מאחורי ההחלטה שאני מגיש/ה.'
                    : 'I confirm that I have read the proposal thoroughly, and I stand behind the decision I am submitting.'}
                </span>
              </label>
            )}

            {rejectTargetId === item.id && (
              <input
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={lang === 'he' ? 'סיבת הדחייה' : 'Rejection reason'}
                className="mt-2 w-full rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs text-ink"
              />
            )}
            {formTargetId === item.id && (
              <div className="mt-2 grid gap-2">
                {(item.stageFormFields ?? []).map((f) => (
                  <div key={f.key}>
                    <label className="mb-1 block text-xs text-muted">
                      {lang === 'he' ? f.labelHe : f.labelEn}{f.required ? ' *' : ''}
                    </label>
                    {f.type === 'textarea' ? (
                      <textarea
                        value={stageFormValues[f.key] ?? ''}
                        onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                        rows={2}
                        className="w-full rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs text-ink"
                      />
                    ) : f.type === 'yesno' ? (
                      <Select
                        value={stageFormValues[f.key] ?? ''}
                        onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                        className="w-full rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs text-ink"
                      >
                        <option value="">{lang === 'he' ? 'בחר' : 'Select'}</option>
                        <option value="yes">{lang === 'he' ? 'כן' : 'Yes'}</option>
                        <option value="no">{lang === 'he' ? 'לא' : 'No'}</option>
                      </Select>
                    ) : (
                      <input
                        value={stageFormValues[f.key] ?? ''}
                        onChange={(e) => setStageFormValues((v) => ({ ...v, [f.key]: e.target.value }))}
                        className="w-full rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs text-ink"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {item.type === 'chain_stage' && item.signedForm ? (
              <a
                href={`/proposal-approval-form?milestoneId=${encodeURIComponent(item.id)}`}
                className="mt-3 block w-full rounded-lg bg-success px-3 py-2 text-center text-xs font-semibold text-white hover:opacity-90"
              >
                📄 {lang === 'he' ? 'פתח/י את טופס האישור וחתום/י' : 'Open the approval form and sign'}
              </a>
            ) : item.type === 'form_signature' ? (
              <button
                type="button"
                onClick={() => setOpenForm({ id: item.id, kind: item.formKind ?? 'evaluation' })}
                className="mt-3 w-full rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
              >
                📄 {lang === 'he' ? 'פתח/י את הטופס וחתום/י' : 'Open the form and sign'}
              </button>
            ) : item.type === 'form_final_approval' ? (
              <Link
                href="/administrative_coordinator/dashboard?tab=overrides"
                className="mt-3 block w-full rounded-lg bg-success px-3 py-2 text-center text-xs font-semibold text-white hover:opacity-90"
              >
                📄 {lang === 'he' ? 'מעבר לאישור הסופי' : 'Go to final approval'}
              </Link>
            ) : (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => (rejectTargetId === item.id ? handleReject(item) : setRejectTargetId(item.id))}
                disabled={busyId === item.id || (item.type === 'chain_stage' && item.stageRole === 'supervisor' && !confirmedReadIds[item.id])}
                className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger disabled:opacity-60"
              >
                {rejectTargetId === item.id ? (lang === 'he' ? 'שלח דחייה' : 'Submit rejection') : (lang === 'he' ? 'דחה' : 'Reject')}
              </button>
              <button
                type="button"
                onClick={() => handleApprove(item)}
                disabled={busyId === item.id || (item.type === 'chain_stage' && item.stageRole === 'supervisor' && !confirmedReadIds[item.id])}
                className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {busyId === item.id
                  ? (lang === 'he' ? 'מאשר...' : 'Approving...')
                  : formTargetId === item.id
                    ? `✅ ${lang === 'he' ? 'שלח אישור' : 'Submit approval'}`
                    : `✅ ${lang === 'he' ? 'אשר' : 'Approve'}`}
              </button>
            </div>
            )}
          </div>
        ))}
      </div>
      {openForm?.kind === 'evaluation' && <EvaluationFormModal milestoneId={openForm.id} onClose={() => setOpenForm(null)} onChanged={fetchItems} />}
      {openForm?.kind === 'opinion' && <ExaminerOpinionFormModal milestoneId={openForm.id} onClose={() => setOpenForm(null)} onChanged={fetchItems} />}
    </div>
  );
}
