'use client';

// app/staff-ranks/page.tsx
// Shared by the administrative coordinator and every role above it: the
// academic title and rank of the supervisors in their faculties. The server
// (services/staffRankEdit.ts) decides who is listed and who may be edited.

import { useCallback, useEffect, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { Select } from '@/components/ui/Select';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import type { AppRole } from '@/lib/roles';
import {
  hasThesisRankRule, STAFF_RANK_LABELS, STAFF_TITLE_LABELS, THESIS_RANK_NOTE, type StaffRank, type StaffRankRow, type StaffTitle,
} from '@/lib/staffRank';

const EDITOR_ROLES: AppRole[] = [
  'administrative_secretary', 'faculty_admin', 'program_head', 'division_head', 'dean', 'school_head', 'grad_school_head', 'system_admin',
];

export default function StaffRanksPage() {
  const { loading, isAllowed } = useRequireRole(EDITOR_ROLES);
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [rows, setRows] = useState<StaffRankRow[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);

  const load = useCallback(() => apiClient.getStaffRanks()
    .then((res) => { setRows(res.staff); setError(''); })
    .catch((err) => setError(err instanceof Error ? err.message : '')), []);

  useEffect(() => { if (isAllowed) void load(); }, [isAllowed, load]);
  useUsersLiveRefresh(() => { if (isAllowed) void load(); });

  if (loading || !isAllowed) return null;

  const words = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => (!onlyMissing || !r.academicRank)
    && (!words || `${r.displayName} ${r.displayNameEn} ${r.email}`.toLowerCase().includes(words)));

  return (
    <DashboardShell
      title={he ? 'תארים ודרגות סגל' : 'Staff Titles & Ranks'}
      subtitle={he ? 'התואר והדרגה של המנחים בפקולטה שלך' : 'The title and rank of the supervisors in your faculty'}
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={he ? 'חיפוש לפי שם או דוא"ל' : 'Search by name or email'}
          aria-label={he ? 'חיפוש לפי שם או דוא"ל' : 'Search by name or email'}
          className="w-full max-w-sm rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} className="h-4 w-4 accent-primary" />
          {he ? 'רק ללא דרגה רשומה' : 'Only without a recorded rank'}
        </label>
      </div>
      {(rows ?? []).some((r) => hasThesisRankRule(r.facultyId)) && (
        <p className="mb-4 rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink">
          ⚠️ {THESIS_RANK_NOTE[lang]} {he ? 'מנחה ללא דרגה רשומה אינו/ה מוגבל/ת.' : 'A supervisor with no recorded rank is not limited.'}
        </p>
      )}
      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      {!rows && !error && <p className="text-sm text-muted">…</p>}
      {rows && shown.length === 0 && <p className="text-sm text-muted">{he ? 'אין מנחים להצגה.' : 'No supervisors to show.'}</p>}
      <ul className="grid gap-3">
        {shown.map((r) => (
          <StaffRankItem
            key={`${r.id}:${r.academicTitle}:${r.academicRank}`}
            row={r}
            lang={lang}
            onSaved={(saved) => setRows((prev) => prev?.map((x) => (x.id === r.id ? { ...x, ...saved } : x)) ?? null)}
          />
        ))}
      </ul>
    </DashboardShell>
  );
}

function StaffRankItem({ row, lang, onSaved }: {
  row: StaffRankRow; lang: 'he' | 'en'; onSaved: (saved: { academicTitle: StaffTitle; academicRank: StaffRank }) => void;
}) {
  const he = lang === 'he';
  const [title, setTitle] = useState<StaffTitle | ''>(row.academicTitle ?? '');
  const [rank, setRank] = useState<StaffRank | ''>(row.academicRank ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** The server's warning about theses they already supervise. */
  const [warning, setWarning] = useState('');
  const changed = title !== (row.academicTitle ?? '') || rank !== (row.academicRank ?? '');
  const name = (he ? row.displayName : row.displayNameEn) || row.email;

  const save = async (confirm: boolean) => {
    if (!title || !rank) return;
    setSaving(true);
    setError('');
    try {
      onSaved(await apiClient.setStaffRank(row.id, { academicTitle: title, academicRank: rank, confirm }));
    } catch (err) {
      if (err instanceof ApiError && (err.body as { code?: string } | null)?.code === 'THESES_AFFECTED') setWarning(err.message);
      else { setWarning(''); setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save'); }
    } finally {
      setSaving(false);
    }
  };
  const reset = () => { setTitle(row.academicTitle ?? ''); setRank(row.academicRank ?? ''); setWarning(''); setError(''); };

  const inputCls = 'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none disabled:opacity-60';
  const primaryBtn = 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-50';
  const plainBtn = 'rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink disabled:opacity-50';
  return (
    <li className="rounded-[var(--radius)] border border-line bg-surface p-4">
      <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_10rem_12rem_auto]">
        <div className="min-w-0 self-center">
          <p className="text-sm font-semibold text-ink">{name}</p>
          <p className="truncate text-xs text-muted">{facultyLabel(row.facultyId as FacultyId, lang)} · <bdi>{row.email}</bdi></p>
        </div>
        <label className="block text-xs text-muted">
          {he ? 'תואר' : 'Title'}
          <Select value={title} disabled={!row.canEdit || saving} onChange={(e) => { setTitle(e.target.value as StaffTitle); setWarning(''); }} aria-label={`${he ? 'תואר' : 'Title'} — ${name}`} className={inputCls}>
            <option value="" disabled>{he ? 'לא רשום' : 'Not recorded'}</option>
            {Object.entries(STAFF_TITLE_LABELS).map(([key, label]) => <option key={key} value={key}>{label[lang]}</option>)}
          </Select>
        </label>
        <label className="block text-xs text-muted">
          {he ? 'דרגה' : 'Rank'}
          <Select value={rank} disabled={!row.canEdit || saving} onChange={(e) => { setRank(e.target.value as StaffRank); setWarning(''); }} aria-label={`${he ? 'דרגה' : 'Rank'} — ${name}`} className={inputCls}>
            <option value="" disabled>{he ? 'לא רשום' : 'Not recorded'}</option>
            {Object.entries(STAFF_RANK_LABELS).map(([key, label]) => <option key={key} value={key}>{label[lang]}</option>)}
          </Select>
        </label>
        {row.canEdit && !warning && (
          <button type="button" onClick={() => save(false)} disabled={!changed || !title || !rank || saving} className={primaryBtn}>
            {saving ? '…' : he ? 'שמירה' : 'Save'}
          </button>
        )}
      </div>
      {!row.canEdit && <p className="mt-2 text-xs text-muted">{he ? '🔒 רק מנהל/ת מערכת יכול/ה לשנות.' : '🔒 Only a system admin can change this.'}</p>}
      {warning && (
        <div className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
          <p>⚠️ {warning}</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => save(true)} disabled={saving} className={primaryBtn}>{saving ? '…' : he ? 'לשמור בכל זאת' : 'Save anyway'}</button>
            <button type="button" onClick={reset} disabled={saving} className={plainBtn}>{he ? 'ביטול' : 'Cancel'}</button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </li>
  );
}
