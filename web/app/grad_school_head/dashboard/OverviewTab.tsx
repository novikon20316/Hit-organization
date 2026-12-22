'use client';

// app/grad_school_head/dashboard/OverviewTab.tsx
// The graduate school head's home tab — see the component's own comment.

import { useState } from 'react';
import Link from 'next/link';
import {
  StudentProgressTable, countStatus, STATUS_FILTERS, STATUS_FILTER_LABEL, type StatusFilter,
} from '@/components/students/StudentProgressTable';
import { useLanguage } from '@/contexts/LanguageContext';
import { type StudentTableRow } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';

// Overview: ?faculty=<facultyId>&show=<status> narrows the student table to
// what was clicked in the faculty table above it.
export const isStatusFilter = (v: string | null): v is StatusFilter => !!v && (STATUS_FILTERS as string[]).includes(v);
export const overviewHref = (facultyId: string | null, show: StatusFilter) => {
  const qs = new URLSearchParams({ tab: 'overview' });
  if (facultyId) qs.set('faculty', facultyId);
  if (show !== 'all') qs.set('show', show);
  return `/grad_school_head/dashboard?${qs.toString()}`;
};

const STATUS_COLOR: Partial<Record<StatusFilter, string>> = {
  active: '#3E6C8C', stuck: 'var(--danger)', overdue: 'var(--accent)', completed: 'var(--success)',
};

// The home tab: how many students each faculty has in each state, and under it
// the students themselves — the same table the administrative coordinator
// works with. Clicking a faculty or a number narrows the table below, and both
// are counted from the same rows, so they always agree.
export function OverviewTab({ rows, failed, facultyId, status, onStatusChange, projectHref }: {
  rows: StudentTableRow[] | null;
  failed: boolean;
  facultyId: string | null;
  status: StatusFilter;
  onStatusChange: (s: StatusFilter) => void;
  projectHref: (r: StudentTableRow) => string;
}) {
  const { lang, t } = useLanguage();
  const he = lang === 'he';
  const [sort, setSort] = useState<{ key: 'faculty' | StatusFilter; dir: 'asc' | 'desc' }>({ key: 'faculty', dir: 'asc' });

  if (!rows) {
    return failed
      ? <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{he ? 'טעינת הסטודנטים נכשלה' : 'Failed to load students'}</p>
      : <p className="text-sm text-muted" role="status">{t('loading')}</p>;
  }

  const nameOf = (id: string) => facultyLabel(id as FacultyId, lang);
  const sign = sort.dir === 'asc' ? 1 : -1;
  const faculties = [...new Set(rows.map((r) => r.facultyId))]
    .map((id) => ({ id, rows: rows.filter((r) => r.facultyId === id) }))
    .sort((a, b) => (sort.key === 'faculty' ? 0 : sign * (countStatus(a.rows, sort.key) - countStatus(b.rows, sort.key)))
      || (sort.key === 'faculty' ? sign : 1) * nameOf(a.id).localeCompare(nameOf(b.id), lang));
  const header = (key: 'faculty' | StatusFilter, label: string) => {
    const dir = sort.key === key ? sort.dir : null;
    return (
      <th key={key} scope="col" aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'} className="border-b border-line px-3 py-2 text-start font-semibold text-ink">
        <button
          type="button"
          // Numbers open largest first, names from the start of the alphabet.
          onClick={() => setSort({ key, dir: dir ? (dir === 'asc' ? 'desc' : 'asc') : key === 'faculty' ? 'asc' : 'desc' })}
          className="inline-flex items-center gap-1 whitespace-nowrap font-semibold hover:text-primary"
        >
          {label}
          <span aria-hidden className={dir ? 'text-primary' : 'text-muted/50'}>{dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '↕'}</span>
        </button>
      </th>
    );
  };
  const here = overviewHref(facultyId, status);

  return (
    <div>
      <div className="overflow-x-auto rounded-[var(--radius)] border border-line bg-surface">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-paper">
              {header('faculty', he ? 'פקולטה' : 'Faculty')}
              {STATUS_FILTERS.map((s) => header(s, STATUS_FILTER_LABEL[s][lang]))}
            </tr>
          </thead>
          <tbody>
            {faculties.map((f) => (
              <tr key={f.id} className={f.id === facultyId ? 'bg-paper' : undefined}>
                <td className="border-b border-line px-3 py-2">
                  <Link href={overviewHref(f.id, 'all')} scroll={false} aria-current={f.id === facultyId ? 'true' : undefined} className="font-semibold text-ink hover:text-primary hover:underline">
                    {nameOf(f.id)}
                  </Link>
                </td>
                {STATUS_FILTERS.map((s) => {
                  const value = countStatus(f.rows, s);
                  return (
                    <td key={s} className="border-b border-line px-3 py-2">
                      <Link
                        href={overviewHref(f.id, s)}
                        scroll={false}
                        aria-label={`${nameOf(f.id)}, ${STATUS_FILTER_LABEL[s][lang]}: ${value}`}
                        className="font-semibold hover:underline"
                        style={{ color: STATUS_COLOR[s] ?? 'var(--ink)' }}
                      >
                        {value}
                      </Link>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mb-3 mt-6 flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-ink">{he ? 'סטודנטים' : 'Students'}{facultyId ? ` · ${nameOf(facultyId)}` : ''}</h2>
        {facultyId && (
          <Link href={overviewHref(null, status)} scroll={false} className="text-xs font-medium text-primary hover:underline">
            {he ? 'הצג את כל הפקולטות' : 'Show all faculties'}
          </Link>
        )}
      </div>
      <StudentProgressTable
        rows={facultyId ? rows.filter((r) => r.facultyId === facultyId) : rows}
        status={status}
        onStatusChange={onStatusChange}
        studentHref={(id) => `/administrative_coordinator/dashboard/students/${id}?from=${encodeURIComponent(here)}&fromLabel=${encodeURIComponent(he ? 'רשימת הסטודנטים' : 'the students list')}`}
        projectHref={projectHref}
      />
    </div>
  );
}
