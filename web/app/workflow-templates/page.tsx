'use client';

// app/workflow-templates/page.tsx
// Ported from mobile/app/(tabs)/WorkflowTemplateManager.tsx — a top-level
// route shared across several role dashboards (faculty_admin, coordinator,
// grad_school_head, ...), not nested under any one role, mirroring
// /reports and /info-files.

import { Select } from '@/components/ui/Select';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useModalA11y } from '@/hooks/useModalA11y';
import { apiClient, ApiError, SoftError } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { FACULTY_LABELS, facultyLabel, type FacultyId } from '@/lib/i18n';
import { semesterEndLabel } from '@/lib/semesterEnd';
import { RejectModal } from './RejectModal';
import { TemplateReviewModal } from './TemplateReviewModal';
import {
  PROCESS_TYPES, canApproveTemplate, isMastersProcess, processTypeLabel, majorOptionsFor, defaultMajorFor, chainRoleLabel, DEFAULT_ROUTING,
  type AvailableTemplate, type ProcessType, type WorkflowTemplateDoc, type MilestoneRoutingSpec,
} from './types';

// Renders a chain's stages as "Role (grades/approves)" joined by arrows —
// used for both the template-level default and any milestone override in
// the read-only Current Template view.
function chainSummary(chain: MilestoneRoutingSpec, lang: 'he' | 'en'): string {
  return chain
    .map((stage) => `${chainRoleLabel(stage.role, lang)} (${stage.action === 'grade' ? (lang === 'he' ? 'מדרג' : 'grades') : (lang === 'he' ? 'מאשר' : 'approves')})`)
    .join(' → ');
}

const WORKFLOW_TEMPLATE_ROLES: AppRole[] = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head', 'system_admin'];
// These roles have no single "home" faculty (facultyId === 'all') — they
// must explicitly pick which faculty's templates they're viewing/proposing
// for, or every fetch/propose silently targets a facultyId ('all') that no
// real project ever has (see workflowTemplateController.ts). system_admin
// and grad_school_head get a free faculty picker; administrative_secretary
// is scoped further still (see isCoordinator below) — never a free choice,
// only whichever subject(s) her own coordinatorScopes actually assign her.
const FREE_CHOICE_CROSS_FACULTY_ROLES: AppRole[] = ['system_admin', 'grad_school_head'];
const SELECTABLE_FACULTY_IDS = (Object.keys(FACULTY_LABELS) as FacultyId[]).filter((id) => id !== 'all');

function WorkflowTemplatesContent() {
  const { loading: guardLoading, isAllowed } = useRequireRole(WORKFLOW_TEMPLATE_ROLES);
  const { userData, activeRole } = useAuth();
  const { lang, t } = useLanguage();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [activeProcessType, setActiveProcessType] = useState<ProcessType>('msc_thesis');
  // Read once on mount — matches how /workflow-templates/new navigates back
  // here with `?tab=pending` after a successful proposal (the routed
  // replacement for the old ProposeVersionModal's onProposed callback, which
  // used to call setTab('pending') directly).
  const [tab, setTab] = useState<'current' | 'pending' | 'history'>(() => (searchParams.get('tab') === 'pending' ? 'pending' : 'current'));
  const [templates, setTemplates] = useState<WorkflowTemplateDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Pending version open in the read-only "review before approving" view.
  const [reviewingTpl, setReviewingTpl] = useState<WorkflowTemplateDoc | null>(null);
  // Approve, for a template proposed with applyMode 'now', shows a preview
  // of affected in-progress projects before actually confirming — see
  // handleApprove below.
  const [approvePreview, setApprovePreview] = useState<{ tpl: WorkflowTemplateDoc; count: number } | null>(null);

  // Import-from-another-faculty modal state — pulls in ANOTHER faculty's
  // approved template as the starting point for a proposal in the
  // currently-viewed faculty/major/processType (the implicit target — see
  // handleDuplicate below and apiClient.duplicateWorkflowTemplate). The
  // source faculty doesn't have to be one the caller can otherwise view.
  const [duplicatingOpen, setDuplicatingOpen] = useState(false);
  const [duplicateSourceFaculty, setDuplicateSourceFaculty] = useState('');
  const [duplicateSourceMajor, setDuplicateSourceMajor] = useState('');
  const [duplicateBusy, setDuplicateBusy] = useState(false);
  const [duplicateError, setDuplicateError] = useState('');
  const [duplicateSuccess, setDuplicateSuccess] = useState('');
  const approvePreviewRef = useRef<HTMLDivElement>(null);
  const duplicatingRef = useRef<HTMLDivElement>(null);

  // The role the user is acting in now (a grad school head switched to the
  // administrative-coordinator view gets the coordinator's faculties, not a
  // free choice of every faculty).
  const role = (activeRole ?? userData?.role) as AppRole | undefined;
  const isCoordinator = role === 'administrative_secretary';
  const isFreeChoiceCrossFaculty = !!role && FREE_CHOICE_CROSS_FACULTY_ROLES.includes(role);

  const [selectedFacultyId, setSelectedFacultyId] = useState<string>('');
  // undefined = not picked yet: opens on a program that has a template.
  const [selectedMajor, setSelectedMajor] = useState<string | null | undefined>(undefined);
  const [available, setAvailable] = useState<{ facultyId: string; list: AvailableTemplate[] } | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [coordinatorScopeIndex, setCoordinatorScopeIndex] = useState(0);

  // The administrative coordinator's own assigned subject(s) — {facultyId, major?}
  // tuples on her own user doc's coordinatorScopes (same generic field the
  // 'coordinator' role uses; see server/src/controllers/
  // workflowTemplateController.ts's resolveCoordinatorScope). Never a free
  // choice: if she holds more than one, she picks among only her own.
  const coordinatorScopes = (userData?.coordinatorScopes ?? []) as { facultyId: string; major?: string }[];
  const coordinatorScope = isCoordinator ? coordinatorScopes[coordinatorScopeIndex] : undefined;
  const coordinatorFacultyIds = coordinatorScopes.length > 0
    ? [...new Set(coordinatorScopes.map((s) => s.facultyId))]
    : userData?.facultyId && userData.facultyId !== 'all' ? [userData.facultyId] : [];

  // A single-major faculty (e.g. data_science: one major, named after the
  // faculty itself) has nothing left to narrow with a coordinatorScopes
  // entry, so administrative_secretary is commonly provisioned there with a
  // real facultyId on her own user doc and an empty coordinatorScopes array
  // instead — same shape server/src/controllers/scopeAuthorization.ts's
  // withinCoordinatorScope (and the Users tab that already uses it) already
  // falls back to. Without this, her own real facultyId here fell through to
  // undefined the instant coordinatorScopes was empty, showing "no scope
  // assigned" even though she has one. Only kicks in when she holds no
  // coordinatorScopes at all; a real (even single) entry still wins.
  const facultyId =
    isFreeChoiceCrossFaculty ? selectedFacultyId
    : isCoordinator ? (coordinatorScope?.facultyId ?? (coordinatorScopes.length === 0 && userData?.facultyId && userData.facultyId !== 'all' ? userData.facultyId : undefined))
    : userData?.facultyId;
  // A plain 'coordinator' can ALSO be scoped to one specific major within
  // their own faculty via coordinatorScopes — the same generic field
  // administrative_secretary uses (e.g. {facultyId:'sciences',
  // major:'computer_science'}). Only administrative_secretary's major was
  // ever read from it here, so a coordinator's own major-scoped templates
  // (created with `major` set) were invisible on this screen: `major` fell
  // through to null → GET /api/workflow-templates?major=all → the server
  // treats 'all' as "faculty-wide only" and returns ONLY major===null
  // templates (see workflowTemplateController.ts's listWorkflowTemplates),
  // hiding every major-specific one she'd made. Falls back to null (no major
  // filter — her whole faculty) when she has no matching scope, same as the
  // server's own coordinatorScopes fallback elsewhere.
  const ownCoordinatorScope = coordinatorScopes.find((s) => s.facultyId === userData?.facultyId);
  const fixedMajor: string | null =
    isCoordinator ? (coordinatorScope?.major ?? null)
    : role === 'coordinator' ? (ownCoordinatorScope?.major ?? null)
    : null;
  // Everyone not tied to one program picks which one to look at. This used to
  // be system_admin only, so heads were stuck on "all programs" — empty in a
  // faculty whose templates all belong to a program.
  const canPickMajor = !!facultyId && !fixedMajor;
  const major: string | null =
    !canPickMajor ? fixedMajor
    : selectedMajor !== undefined ? selectedMajor
    : available?.facultyId === facultyId ? defaultMajorFor(available.list, activeProcessType, tab === 'pending') : null;

  // administrative_secretary has no Pending Approval tab (see the tabs list
  // further below) — correct for the `?tab=pending` redirect case (or any
  // other stale state) rather than leaving her stuck on a tab with no
  // button left to reach it from.
  useEffect(() => {
    if (isCoordinator && tab === 'pending') setTab('current');
  }, [isCoordinator, tab]);

  useEffect(() => {
    if (isFreeChoiceCrossFaculty && !selectedFacultyId && SELECTABLE_FACULTY_IDS.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- role (and so isFreeChoiceCrossFaculty) only becomes known once userData loads asynchronously; this just seeds a sensible default the first time that becomes true, same pattern as the fetch-on-mount effects elsewhere in this file
      setSelectedFacultyId(SELECTABLE_FACULTY_IDS[0]!);
    }
  }, [isFreeChoiceCrossFaculty, selectedFacultyId]);

  const majorOptions = canPickMajor && facultyId ? majorOptionsFor(facultyId, activeProcessType, lang) : [];

  // Auto-pick the major when this faculty+process-type combination only ever
  // offers one — there's nothing to actually choose, so force it (and the
  // picker below gets disabled) instead of showing a misleading "All majors"
  // default that would in practice always mean that one major anyway. Resets
  // back to "all majors" the moment the combination stops being singular (a
  // different faculty/tab picked), so a forced value never lingers once the
  // picker is unlocked again.
  useEffect(() => {
    if (!canPickMajor) return;
    if (majorOptions.length === 1) {
      if (selectedMajor !== majorOptions[0]!.slug) setSelectedMajor(majorOptions[0]!.slug);
    } else if (selectedMajor && !majorOptions.some((m) => m.slug === selectedMajor)) {
      setSelectedMajor(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- majorOptions is a fresh array each render; its content only ever depends on facultyId/activeProcessType/lang, listed here instead
  }, [canPickMajor, facultyId, activeProcessType, lang]);

  // facultyId/major can each change across two separate renders in quick
  // succession (e.g. picking a faculty here also auto-selects its one major
  // in a separate effect a render later) — both fire their own fetch with no
  // cancellation, and without this guard a slower, now-stale request (e.g.
  // the pre-auto-pick one with major=null) can resolve after the correct one
  // and silently overwrite it, showing "no approved template" until the user
  // happens to retry with different network timing (e.g. a refresh).
  const fetchSeqRef = useRef(0);
  const fetchTemplates = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    if (!facultyId) {
      setLoading(false);
      return;
    }
    try {
      const data = await apiClient.getWorkflowTemplates(facultyId, major);
      if (seq !== fetchSeqRef.current) return;
      setTemplates((data.templates ?? []) as unknown as WorkflowTemplateDoc[]);
      setAvailable({ facultyId, list: data.available ?? [] });
      setLoadError('');
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת התבניות נכשלה' : 'Failed to load templates');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setLoadedKey(`${facultyId}|${major}`);
      }
    }
  }, [facultyId, major, lang]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; fetchTemplates's setState calls happen after its awaited network call resolves, not synchronously in this effect
    if (isAllowed) fetchTemplates();
  }, [isAllowed, fetchTemplates]);

  const approvedForActive = templates.find((tpl) => tpl.processType === activeProcessType && tpl.status === 'approved');
  const otherProcessType: ProcessType | null =
    activeProcessType === 'msc_thesis' ? 'msc_project'
    : activeProcessType === 'msc_project' ? 'msc_thesis'
    : null;
  const approvedForOther = otherProcessType
    ? templates.find((tpl) => tpl.processType === otherProcessType && tpl.status === 'approved')
    : undefined;
  const pending = templates.filter((tpl) => tpl.status === 'pending_approval');
  const pendingForActive = pending.filter((tpl) => tpl.processType === activeProcessType);
  const history = templates.filter((tpl) => tpl.status === 'rejected' || tpl.status === 'superseded');
  const historyForActive = history.filter((tpl) => tpl.processType === activeProcessType);

  // For an applyMode:'now' proposal, show a preview of affected in-progress
  // projects before actually approving — final confirmation re-fetched
  // right here since time may have passed since the proposal was created.
  const handleApproveClick = async (tpl: WorkflowTemplateDoc) => {
    if (tpl.applyMode !== 'now') {
      handleApprove(tpl);
      return;
    }
    setBusyId(tpl.id);
    setActionError('');
    try {
      const preview = await apiClient.getWorkflowTemplateRetroactivePreview({ facultyId: tpl.facultyId, major: tpl.major, processType: tpl.processType });
      setApprovePreview({ tpl, count: preview.count });
    } catch (err) {
      setActionError(err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'טעינת התצוגה המקדימה נכשלה' : 'Failed to load the preview');
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (tpl: WorkflowTemplateDoc) => {
    setBusyId(tpl.id);
    setActionError('');
    try {
      await apiClient.approveWorkflowTemplate(tpl.id);
      setApprovePreview(null);
      await fetchTemplates();
    } catch (err) {
      setActionError(err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'האישור נכשל' : 'Approval failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (reason: string) => {
    if (!rejectingId) return;
    setBusyId(rejectingId);
    setActionError('');
    try {
      await apiClient.rejectWorkflowTemplate(rejectingId, reason);
      setRejectingId(null);
      await fetchTemplates();
    } catch (err) {
      setActionError(err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'הדחייה נכשלה' : 'Rejection failed');
    } finally {
      setBusyId(null);
    }
  };

  const openDuplicate = () => {
    setDuplicatingOpen(true);
    setDuplicateSourceFaculty('');
    setDuplicateSourceMajor('');
    setDuplicateError('');
    setDuplicateSuccess('');
  };

  const handleDuplicate = async () => {
    if (!duplicateSourceFaculty || !facultyId) return;
    setDuplicateBusy(true);
    setDuplicateError('');
    try {
      await apiClient.duplicateWorkflowTemplate({
        sourceFacultyId: duplicateSourceFaculty,
        sourceMajor: duplicateSourceMajor || null,
        processType: activeProcessType,
        targetFacultyId: facultyId,
        targetMajor: major,
      });
      setDuplicateSuccess(
        lang === 'he' ? 'יובא כהצעה חדשה הממתינה לאישור' : 'Imported as a new proposal awaiting approval'
      );
      await fetchTemplates();
    } catch (err) {
      setDuplicateError(err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'הייבוא נכשל' : 'Import failed');
    } finally {
      setDuplicateBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setActionError('');
    try {
      await apiClient.deleteWorkflowTemplate(id);
      setConfirmDeleteId(null);
      await fetchTemplates();
    } catch (err) {
      setActionError(err instanceof ApiError || err instanceof SoftError ? err.message : lang === 'he' ? 'המחיקה נכשלה' : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  useModalA11y(approvePreviewRef, !!approvePreview, () => setApprovePreview(null));
  useModalA11y(duplicatingRef, duplicatingOpen, () => setDuplicatingOpen(false));

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      title={lang === 'he' ? 'תבניות תהליך' : 'Process Templates'}
      subtitle={lang === 'he' ? 'הגדרת אבני הדרך לכל סוג תהליך' : 'Configure the milestone list for each process type'}
    >
      {isFreeChoiceCrossFaculty && (
        <label className="mb-4 block max-w-xs">
          <span className="mb-1.5 block text-xs font-medium text-muted">
            {lang === 'he' ? 'פקולטה' : 'Faculty'}
          </span>
          <Select
            value={selectedFacultyId}
            onChange={(e) => { setSelectedFacultyId(e.target.value); setSelectedMajor(undefined); }}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
          >
            {SELECTABLE_FACULTY_IDS.map((id) => (
              <option key={id} value={id}>{FACULTY_LABELS[id][lang]}</option>
            ))}
          </Select>
        </label>
      )}

      {isCoordinator && !facultyId && (
        <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">
          {lang === 'he'
            ? 'לא הוקצה לך תחום אחריות עדיין — פנה למנהל המערכת שיקצה לך תחום.'
            : 'No subject has been assigned to your account yet — ask your system_admin to assign one.'}
        </p>
      )}
      {isCoordinator && coordinatorScopes.length > 1 && (
        <label className="mb-4 block max-w-xs">
          <span className="mb-1.5 block text-xs font-medium text-muted">
            {lang === 'he' ? 'תחום אחריות' : 'Your subject'}
          </span>
          <Select
            value={coordinatorScopeIndex}
            onChange={(e) => { setCoordinatorScopeIndex(Number(e.target.value)); setSelectedMajor(undefined); }}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
          >
            {coordinatorScopes.map((s, i) => (
              <option key={i} value={i}>
                {facultyLabel(s.facultyId as FacultyId, lang)}
                {s.major ? ` — ${s.major}` : ` (${lang === 'he' ? 'כל המגמות' : 'all majors'})`}
              </option>
            ))}
          </Select>
        </label>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        {PROCESS_TYPES.map((pt) => (
          <button
            key={pt.key}
            type="button"
            onClick={() => setActiveProcessType(pt.key)}
            className={`rounded-full border px-3.5 py-1.5 text-sm font-medium ${
              activeProcessType === pt.key ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'
            }`}
          >
            {lang === 'he' ? pt.he : pt.en}
          </button>
        ))}
      </div>

      {canPickMajor && (
        <label className="mb-4 block max-w-xs">
          <span className="mb-1.5 block text-xs font-medium text-muted">
            {lang === 'he' ? 'מגמה / תחום' : 'Subject / Major'}
          </span>
          <Select
            value={major ?? ''}
            onChange={(e) => setSelectedMajor(e.target.value || null)}
            disabled={majorOptions.length === 1}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            {majorOptions.length !== 1 && (
              <option value="">{lang === 'he' ? 'כל המגמות בפקולטה' : 'All majors in this faculty'}</option>
            )}
            {majorOptions.map((m) => (
              <option key={m.slug} value={m.slug}>{m.label}</option>
            ))}
          </Select>
        </label>
      )}

      <div className="mb-5 flex gap-1 border-b border-line">
        {([
          { key: 'current' as const, label: lang === 'he' ? 'תבנית נוכחית' : 'Current Template', badge: 0 },
          // administrative_secretary proposes/edits templates but has no
          // approval authority (see canApproveTemplate) — she also shouldn't
          // see what's awaiting someone else's decision.
          ...(isCoordinator ? [] : [{ key: 'pending' as const, label: lang === 'he' ? 'ממתין לאישור' : 'Pending Approval', badge: pendingForActive.length }]),
          { key: 'history' as const, label: lang === 'he' ? 'היסטוריה' : 'History', badge: 0 },
        ]).map(({ key, label, badge }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === key ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {label}
            {badge > 0 ? ` (${badge})` : ''}
          </button>
        ))}
      </div>

      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}
      {actionError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{actionError}</p>}

      {/* Nothing until this program's own answer is in: never a wrong "no template". */}
      {loading || (!!facultyId && loadedKey !== `${facultyId}|${major}`) ? (
        <p className="text-sm text-muted">{t('loading')}</p>
      ) : tab === 'current' ? (
        <div>
          {approvedForActive ? (
            <div className="mb-4 rounded-[var(--radius)] border border-line bg-surface p-4">
              <p className="mb-2 text-xs text-muted">
                {lang === 'he' ? `גרסה ${approvedForActive.version} · מאושר` : `Version ${approvedForActive.version} · Approved`}
              </p>
              {approvedForActive.createdByMajor && (
                <p className="mb-2 text-xs text-muted">
                  {lang === 'he' ? '📚 ' : '📚 '}
                  {lang === 'he' ? 'התמחות של יוצר התבנית: ' : 'Template Creator Major: '}
                  {approvedForActive.createdByMajor}
                </p>
              )}
              <p className="mb-2 rounded-md bg-paper px-2.5 py-1.5 text-xs text-ink">
                🔀 {lang === 'he' ? 'שרשרת ברירת מחדל: ' : 'Default chain: '}
                {chainSummary(approvedForActive.defaultRouting && approvedForActive.defaultRouting.length > 0 ? approvedForActive.defaultRouting : DEFAULT_ROUTING, lang)}
              </p>
              {(() => {
                // Mirrors the server's own legacy-default fallback (workflowTemplates.ts's
                // resolveExaminerSignoffRole): omitted -> grad_school_head for msc_thesis,
                // none otherwise. 'none' (explicit opt-out) never displays.
                const resolvedSignoff = approvedForActive.examinerSignoffRole
                  ?? (approvedForActive.processType === 'msc_thesis' ? 'grad_school_head' : 'none');
                if (resolvedSignoff === 'none') return null;
                return (
                  <p className="mb-2 rounded-md bg-[#EFEBF6] px-2.5 py-1.5 text-xs font-medium" style={{ color: '#5B21B6' }}>
                    🎓 {lang === 'he' ? `הזמנת בוחנים דורשת אישור: ${chainRoleLabel(resolvedSignoff as any, lang)}` : `Examiner invitations require sign-off from: ${chainRoleLabel(resolvedSignoff as any, lang)}`}
                  </p>
                );
              })()}
              <p className="mb-2 rounded-md bg-[#EFEBF6] px-2.5 py-1.5 text-xs font-medium" style={{ color: '#5B21B6' }}>
                🎓 {lang === 'he'
                  ? `אישור ציון סופי (הגנה): ${chainRoleLabel(approvedForActive.finalGradeSignoffRole ?? 'grad_school_head', lang)}`
                  : `Final grade sign-off (defense): ${chainRoleLabel(approvedForActive.finalGradeSignoffRole ?? 'grad_school_head', lang)}`}
              </p>
              {[...approvedForActive.milestones]
                .sort((a, b) => a.order - b.order)
                .map((m, idx) => (
                  <div key={m.type} className={`flex items-center gap-2.5 py-2 ${idx > 0 ? 'border-t border-line' : ''}`}>
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EDE9FE] text-xs font-bold text-primary">{idx + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-ink">
                        {lang === 'he' ? m.nameHe : m.nameEn}
                        <span className="ms-1.5 font-normal text-muted">
                          {lang === 'he' ? `— ${m.percentOfFinalGrade ?? 0}% מהציון הכולל` : `— ${m.percentOfFinalGrade ?? 0}% of final grade`}
                        </span>
                      </p>
                      <p className="text-xs text-muted">
                        📅 {m.dateMode === 'semester_end'
                    ? semesterEndLabel(m.semesterEnd, lang)
                    : m.dateMode === 'fixed'
                          ? (lang === 'he' ? `תאריך קבוע: ${m.fixedDate ?? '—'}` : `Fixed: ${m.fixedDate ?? '—'}`)
                          : (lang === 'he' ? `יום ${m.dueDaysFromStart}` : `Day ${m.dueDaysFromStart}`)}
                        {m.requiresExaminers ? ` · 👥 ${lang === 'he' ? 'בוחנים' : 'Examiners'}` : ''}
                        {m.seminarScheduling ? ` · 🎤 ${lang === 'he' ? 'סמינר' : 'Seminar'}` : ''}
                        {m.gradingComponents && m.gradingComponents.length > 0
                          ? ` · 📊 ${m.gradingComponents.length} ${lang === 'he' ? 'מרכיבי ציון' : 'grading components'}`
                          : ''}
                      </p>
                      {m.routing && m.routing.length > 0 && (
                        <p className="mt-0.5 text-[11px] text-accent">
                          🔀 {lang === 'he' ? 'שרשרת מותאמת: ' : 'Custom chain: '}{chainSummary(m.routing, lang)}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div className="mb-4 rounded-[var(--radius)] border border-line bg-surface p-6 text-center">
              <p className="text-2xl">📋</p>
              <p className="mt-2 text-sm text-muted">
                {lang === 'he'
                  ? 'אין תבנית מאושרת לתהליך זה — נעשה שימוש בברירת המחדל של המערכת.'
                  : 'No approved template for this process yet — the system default is used.'}
              </p>
            </div>
          )}

          {!isCoordinator && pendingForActive.length > 0 && (
            <p className="mb-3 text-xs font-semibold text-accent">
              ⏳ {lang === 'he' ? 'יש הצעה ממתינה לאישור לתהליך זה' : 'A proposal is pending approval for this process'}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => router.push(approvedForActive ? buildEditHref(approvedForActive, true) : buildProposeHref(activeProcessType, facultyId, major, 'own'))}
              className="flex-1 rounded-lg bg-primary py-3 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
            >
              {approvedForActive
                ? (lang === 'he' ? '👁️ צפה או ערוך תבנית' : '👁️ View or Edit Template')
                : (lang === 'he' ? '➕ הצע תבנית חדשה' : '➕ Propose New Template')
              }
            </button>
            {otherProcessType && approvedForOther && (
              <button
                type="button"
                onClick={() => router.push(buildProposeHref(activeProcessType, facultyId, major, 'other'))}
                title={lang === 'he'
                  ? `העתק את כל אבני הדרך מתבנית ${processTypeLabel(otherProcessType, lang)}`
                  : `Copy every milestone from the ${processTypeLabel(otherProcessType, lang)} template`}
                className="flex-1 rounded-lg border border-primary py-3 text-sm font-semibold text-primary hover:bg-[#EDE9FE]"
              >
                📋 {lang === 'he' ? `העתק מ${processTypeLabel(otherProcessType, lang)}` : `Copy from ${processTypeLabel(otherProcessType, lang)}`}
              </button>
            )}
            {facultyId && (
              <button
                type="button"
                onClick={() => openDuplicate()}
                title={lang === 'he'
                  ? 'ייבא תבנית מאושרת מפקולטה אחרת כנקודת פתיחה להצעה כאן, גם אם אינך מרכז/ת שם'
                  : "Import another faculty's approved template as a starting point for a proposal here, even if you're not a coordinator there"}
                className="flex-1 rounded-lg border border-line py-3 text-sm font-semibold text-ink hover:border-primary hover:text-primary"
              >
                🌐 {lang === 'he' ? 'ייבוא מפקולטה אחרת' : 'Import from another faculty'}
              </button>
            )}
          </div>
        </div>
      ) : tab === 'pending' && !isCoordinator ? pendingForActive.length === 0 ? (
        <p className="text-sm text-muted">✅ {lang === 'he' ? 'אין הצעות ממתינות' : 'No pending proposals'}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {pendingForActive.map((tpl) => {
            const canApprove = canApproveTemplate(tpl, userData);
            return (
              <div key={tpl.id} className="role-rail rounded-[var(--radius)] border border-line bg-surface p-4" style={{ '--rail-color': 'var(--accent)' } as React.CSSProperties}>
                <p className="text-sm font-semibold text-ink">
                  {processTypeLabel(tpl.processType, lang)} · {lang === 'he' ? `גרסה ${tpl.version}` : `Version ${tpl.version}`}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {tpl.milestones.length} {lang === 'he' ? 'אבני דרך' : 'milestones'}
                  {tpl.proposedNote ? ` · ${tpl.proposedNote}` : ''}
                </p>
                {tpl.createdByMajor && (
                  <p className="mt-1 text-xs text-muted">
                    {lang === 'he' ? '📚 ' : '📚 '}
                    {lang === 'he' ? 'התמחות: ' : 'Creator Major: '}
                    {tpl.createdByMajor}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => router.push(buildEditHref(tpl))}
                    className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                  >
                    ✏️ {lang === 'he' ? 'ערוך' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewingTpl(tpl)}
                    className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                  >
                    🔍 {lang === 'he' ? 'סקירה לפני אישור' : 'Review changes'}
                  </button>
                </div>
                {tpl.applyMode === 'now' && (
                  <p className="mt-1 text-xs font-medium text-danger">
                    ⚡ {lang === 'he' ? 'תחול מיידית על תהליכים בעיצומם' : 'Applies immediately to in-progress processes'}
                  </p>
                )}
                {!canApprove && (
                  <p className="mt-2 text-xs italic text-muted">
                    {isMastersProcess(tpl.processType)
                      ? lang === 'he'
                        ? 'ממתין לאישור ראש בית הספר ללימודי מוסמכים'
                        : 'Awaiting grad school head approval'
                      : lang === 'he'
                        ? 'ממתין לאישור הפקולטה'
                        : 'Awaiting faculty approval'}
                  </p>
                )}
                {canApprove && confirmDeleteId === tpl.id ? (
                  <div className="mt-3 grid gap-2">
                    <p className="text-xs text-danger">{lang === 'he' ? 'למחוק את ההצעה הזו לצמיתות?' : 'Permanently delete this proposal?'}</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleDelete(tpl.id)}
                        disabled={busyId === tpl.id}
                        className="flex-1 rounded-lg bg-danger px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                      >
                        {lang === 'he' ? 'מחק' : 'Delete'}
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="flex-1 rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink">
                        {lang === 'he' ? 'ביטול' : 'Cancel'}
                      </button>
                    </div>
                  </div>
                ) : canApprove ? (
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleApproveClick(tpl)}
                      disabled={busyId === tpl.id}
                      className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      ✅ {t('approve')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRejectingId(tpl.id)}
                      disabled={busyId === tpl.id}
                      className="flex-1 rounded-lg bg-danger px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      ❌ {t('reject')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(tpl.id)}
                      disabled={busyId === tpl.id}
                      className="rounded-lg border border-line px-2.5 py-2 text-xs font-medium text-danger hover:border-danger"
                    >
                      🗑️
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : historyForActive.length === 0 ? (
        <p className="text-sm text-muted">{lang === 'he' ? 'אין היסטוריה להצגה' : 'No history to show'}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {historyForActive.map((tpl) => {
            const canDelete = canApproveTemplate(tpl, userData);
            return (
              <div key={tpl.id} className="rounded-[var(--radius)] border border-line bg-surface p-4 opacity-90">
                <p className="text-sm font-semibold text-ink">
                  {processTypeLabel(tpl.processType, lang)} · {lang === 'he' ? `גרסה ${tpl.version}` : `Version ${tpl.version}`}
                  {' · '}
                  <span className={tpl.status === 'rejected' ? 'text-danger' : 'text-muted'}>
                    {tpl.status === 'rejected' ? (lang === 'he' ? 'נדחה' : 'Rejected') : (lang === 'he' ? 'הוחלף' : 'Superseded')}
                  </span>
                </p>
                <p className="mt-1 text-xs text-muted">
                  {tpl.milestones.length} {lang === 'he' ? 'אבני דרך' : 'milestones'}
                  {tpl.rejectionReason ? ` · ${tpl.rejectionReason}` : ''}
                </p>
                {tpl.createdByMajor && (
                  <p className="mt-1 text-xs text-muted">
                    {lang === 'he' ? '📚 ' : '📚 '}
                    {lang === 'he' ? 'התמחות: ' : 'Creator Major: '}
                    {tpl.createdByMajor}
                  </p>
                )}
                {tpl.retroactiveAffectedCount !== undefined && (
                  <p className="mt-1 text-xs text-muted">
                    {lang === 'he' ? `הוחל רטרואקטיבית על ${tpl.retroactiveAffectedCount} תהליכים` : `Retroactively applied to ${tpl.retroactiveAffectedCount} process(es)`}
                  </p>
                )}
                {confirmDeleteId === tpl.id ? (
                  <div className="mt-3 grid gap-2">
                    <p className="text-xs text-danger">{lang === 'he' ? 'למחוק לצמיתות?' : 'Permanently delete?'}</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleDelete(tpl.id)}
                        disabled={busyId === tpl.id}
                        className="flex-1 rounded-lg bg-danger px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                      >
                        {lang === 'he' ? 'מחק' : 'Delete'}
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="flex-1 rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink">
                        {lang === 'he' ? 'ביטול' : 'Cancel'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => router.push(buildEditHref(tpl))}
                      className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                    >
                      ✏️ {lang === 'he' ? 'ערוך ושלח שוב' : 'Edit & Resubmit'}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(tpl.id)}
                        className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-danger hover:border-danger"
                      >
                        🗑️ {lang === 'he' ? 'מחק' : 'Delete'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <RejectModal open={!!rejectingId} busy={busyId === rejectingId} onCancel={() => setRejectingId(null)} onConfirm={handleReject} />
      {reviewingTpl && (
        <TemplateReviewModal
          templateId={reviewingTpl.id}
          canApprove={canApproveTemplate(reviewingTpl, userData)}
          onApprove={() => {
            const tpl = reviewingTpl;
            setReviewingTpl(null);
            handleApproveClick(tpl);
          }}
          onClose={() => setReviewingTpl(null)}
        />
      )}

      {approvePreview && (
        <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
          <div
            ref={approvePreviewRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-[var(--radius)] bg-surface p-5 shadow-lg outline-none"
          >
            <h2 className="text-base font-semibold text-ink">⚡ {lang === 'he' ? 'החלה רטרואקטיבית' : 'Retroactive application'}</h2>
            <p className="mt-2 text-sm text-ink">
              {lang === 'he'
                ? `אישור התבנית יעדכן מיידית ${approvePreview.count} תהליכים בעיצומם.`
                : `Approving this template will immediately update ${approvePreview.count} in-progress process(es).`}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApprovePreview(null)}
                disabled={busyId === approvePreview.tpl.id}
                className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-ink hover:bg-paper"
              >
                {lang === 'he' ? 'ביטול' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => handleApprove(approvePreview.tpl)}
                disabled={busyId === approvePreview.tpl.id}
                className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60"
              >
                {busyId === approvePreview.tpl.id ? '…' : lang === 'he' ? 'אשר בכל זאת' : 'Confirm & Approve'}
              </button>
            </div>
          </div>
        </div>
      )}

      {duplicatingOpen && (
        <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
          <div
            ref={duplicatingRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-[var(--radius)] bg-surface p-5 shadow-lg outline-none"
          >
            <h2 className="text-base font-semibold text-ink">
              🌐 {lang === 'he' ? 'ייבוא תבנית מפקולטה אחרת' : 'Import a template from another faculty'}
            </h2>
            <p className="mt-2 text-sm text-muted">
              {lang === 'he'
                ? `יובאו כל אבני הדרך של התבנית המאושרת של הפקולטה שתבחר/י, כהצעה חדשה עבור ${processTypeLabel(activeProcessType, lang)} כאן — גם אם אינך בעל/ת תפקיד באותה פקולטה.`
                : `Copies every milestone from the faculty you pick's approved template, as a new ${processTypeLabel(activeProcessType, lang)} proposal here — even if you hold no role in that faculty.`}
            </p>
            {duplicateSuccess ? (
              <>
                <p className="mt-3 rounded-md bg-success-bg px-2.5 py-1.5 text-sm text-success" role="status">{duplicateSuccess}</p>
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setDuplicatingOpen(false)}
                    className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
                  >
                    {lang === 'he' ? 'סגור' : 'Close'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <label className="mt-4 block">
                  <span className="mb-1.5 block text-xs font-medium text-muted">{lang === 'he' ? 'פקולטת מקור' : 'Source faculty'}</span>
                  <Select
                    value={duplicateSourceFaculty}
                    onChange={(e) => { setDuplicateSourceFaculty(e.target.value); setDuplicateSourceMajor(''); }}
                    disabled={duplicateBusy}
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
                  >
                    <option value="">{lang === 'he' ? 'בחר פקולטה' : 'Select a faculty'}</option>
                    {/* The administrative coordinator imports only from her own
                        faculties — other faculties never appear for her. */}
                    {SELECTABLE_FACULTY_IDS
                      .filter((id) => !isCoordinator || coordinatorFacultyIds.includes(id))
                      .map((id) => (
                        <option key={id} value={id}>{FACULTY_LABELS[id][lang]}</option>
                      ))}
                  </Select>
                </label>
                {duplicateSourceFaculty && (
                  <label className="mt-3 block">
                    <span className="mb-1.5 block text-xs font-medium text-muted">{lang === 'he' ? 'מגמה (אופציונלי)' : 'Major (optional)'}</span>
                    <Select
                      value={duplicateSourceMajor}
                      onChange={(e) => setDuplicateSourceMajor(e.target.value)}
                      disabled={duplicateBusy}
                      className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
                    >
                      <option value="">{lang === 'he' ? 'כל המגמות בפקולטה' : 'All majors in this faculty'}</option>
                      {majorOptionsFor(duplicateSourceFaculty, activeProcessType, lang).map((m) => (
                        <option key={m.slug} value={m.slug}>{m.label}</option>
                      ))}
                    </Select>
                  </label>
                )}
                {duplicateError && <p className="mt-3 rounded-md bg-danger-bg px-2.5 py-1.5 text-xs text-danger" role="alert">{duplicateError}</p>}
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDuplicatingOpen(false)}
                    disabled={duplicateBusy}
                    className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-ink hover:bg-paper"
                  >
                    {lang === 'he' ? 'ביטול' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDuplicate}
                    disabled={duplicateBusy || !duplicateSourceFaculty}
                    className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60"
                  >
                    {duplicateBusy ? '…' : lang === 'he' ? 'ייבא' : 'Import'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </DashboardShell>
  );
}

// Builds the query string for /workflow-templates/new — facultyId/major are
// only appended when resolved (a coordinator with no assigned subject yet
// has neither), matching how ProposeVersionModal's `facultyId`/`major` props
// used to be optional/nullable.
function buildProposeHref(processType: ProcessType, facultyId: string | undefined, major: string | null, from: 'own' | 'other'): string {
  const params = new URLSearchParams();
  params.set('processType', processType);
  if (facultyId) params.set('facultyId', facultyId);
  if (major) params.set('major', major);
  if (from === 'other') params.set('from', 'other');
  return `/workflow-templates/new?${params.toString()}`;
}

// Edits a SPECIFIC existing template (current/pending/history, any status) —
// carries its own facultyId/major/processType rather than the page's
// currently-selected ones, so e.g. editing a history entry from a different
// major than the one currently selected in the picker still opens correctly
// pre-filled. new/page.tsx resolves `templateId` to that exact doc and, for
// a still-pending one, saves in place instead of proposing a new version.
function buildEditHref(tpl: WorkflowTemplateDoc, viewOnly = true): string {
  const params = new URLSearchParams();
  params.set('processType', tpl.processType);
  params.set('templateId', tpl.id);
  params.set('facultyId', tpl.facultyId);
  if (tpl.major) params.set('major', tpl.major);
  params.set('mode', viewOnly ? 'view' : 'edit');
  return `/workflow-templates/new?${params.toString()}`;
}

// useSearchParams() forces this static route into client-side rendering at
// the Suspense boundary during prerendering (Next.js requirement) — same
// pattern as app/maintenance/page.tsx and app/defense-access/page.tsx.
export default function WorkflowTemplatesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-paper">
          <p className="text-sm text-muted">…</p>
        </div>
      }
    >
      <WorkflowTemplatesContent />
    </Suspense>
  );
}
