'use client';

// components/students/StudentProgressTable.tsx
// The student table on the landing page of the graduate school head and the
// administrative coordinator — the same table for both, over the same server
// rows (GET /api/project-coordinator/student-table), so the two never read
// differently. Click a header to sort; the funnel filters by that column's
// values (the same dialog as in Reports). Mobile counterpart:
// mobile/components/StudentProgressTable.tsx.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ColumnFilterDialog } from '@/app/reports/ColumnFilterDialog';
import {
  cellText, visibleRows, type ColumnFilters, type ReportColumn, type ReportRow, type ReportSort,
} from '@/app/reports/reportTable';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { apiClient, type StudentTableRow } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { compareByLastName, contactMatches, nameMatches } from '@/lib/personName';

export type StudentTableStatus = StudentTableRow['status'][number];
export type StatusFilter = 'all' | 'active' | 'stuck' | 'overdue' | 'completed' | 'no_project';

export const STATUS_FILTERS: StatusFilter[] = ['all', 'active', 'stuck', 'overdue', 'completed', 'no_project'];
export const STATUS_FILTER_LABEL: Record<StatusFilter, { he: string; en: string }> = {
  all: { he: 'סה"כ', en: 'Total' },
  active: { he: 'פעילים', en: 'Active' },
  stuck: { he: 'תקועים', en: 'Stuck' },
  overdue: { he: 'באיחור', en: 'Overdue' },
  completed: { he: 'סיימו', en: 'Done' },
  no_project: { he: 'ללא פרויקט', en: 'No project' },
};

export const countStatus = (rows: StudentTableRow[], status: StatusFilter) =>
  status === 'all' ? rows.length : rows.filter((r) => r.status.includes(status)).length;

const STATUS_LABEL: Record<StudentTableStatus, { he: string; en: string }> = {
  active: { he: 'פעיל', en: 'Active' },
  stuck: { he: 'תקוע', en: 'Stuck' },
  overdue: { he: 'באיחור', en: 'Overdue' },
  completed: { he: 'הסתיים', en: 'Completed' },
  no_project: { he: 'ללא פרויקט', en: 'No project' },
  applied: { he: 'הגיש/ה בקשה', en: 'Applied' },
  left: { he: 'פרש/ה או הפסיק/ה לימודים', en: 'Withdrew or stopped studies' },
};
const STATUS_CLASS: Record<StudentTableStatus, string> = {
  active: 'border border-line text-muted',
  stuck: 'bg-amber-100 text-amber-900',
  overdue: 'bg-danger-bg text-danger',
  completed: 'border border-success text-success',
  no_project: 'border border-line text-muted',
  applied: 'border border-line text-muted',
  left: 'border border-line text-muted',
};

const NO_GROUP = { he: '', en: '' };
const both = (he: string, en: string) => ({ he: [he], en: [en] });
const COLUMNS: ReportColumn[] = [
  { key: 'studentName', he: 'שם הסטודנט', en: 'Student', type: 'text', group: NO_GROUP },
  { key: 'facultyId', he: 'פקולטה', en: 'Faculty', type: 'text', group: NO_GROUP },
  { key: 'degreeType', he: 'תואר', en: 'Degree', type: 'text', group: NO_GROUP, labels: { bachelors: { he: 'ראשון', en: "Bachelor's" }, masters: { he: 'שני', en: "Master's" } } },
  { key: 'track', he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text', group: NO_GROUP, labels: { thesis: { he: 'Thesis', en: 'Thesis' }, project: { he: 'Final project', en: 'Final project' } } },
  { key: 'projectTitle', he: 'נושא', en: 'Topic', type: 'text', group: NO_GROUP, sources: both('projectTitleHe', 'projectTitleEn') },
  { key: 'supervisorName', he: 'מנחה', en: 'Supervisor', type: 'text', group: NO_GROUP },
  { key: 'milestone', he: 'שלב נוכחי', en: 'Current stage', type: 'text', group: NO_GROUP, sources: both('milestoneHe', 'milestoneEn'), sortBy: 'milestoneOrder' },
  { key: 'status', he: 'מצב', en: 'Status', type: 'list', group: NO_GROUP, labels: STATUS_LABEL },
  { key: 'daysInStage', he: 'ימים בשלב', en: 'Days in stage', type: 'number', group: NO_GROUP },
  { key: 'daysInProject', he: 'ימים בתזה/פרויקט', en: 'Days in thesis/project', type: 'number', group: NO_GROUP },
];
// Shown only when the list really mixes them (one faculty = no faculty column).
const ONLY_WHEN_MIXED = ['facultyId', 'degreeType'];

/** The rows for the role the viewer is acting in; refreshed by live events. */
export function useStudentTable(role: 'grad_school_head' | 'administrative_secretary', enabled: boolean) {
  const { firebaseUser } = useAuth();
  const uid = firebaseUser?.uid;
  const [rows, setRows] = useState<StudentTableRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!uid || !enabled) return;
    const call = ++latest.current;
    try {
      const { students } = await apiClient.getStudentTable(role);
      if (call !== latest.current) return;
      setRows(students);
      setFailed(false);
    } catch {
      if (call === latest.current) setFailed(true);
    }
  }, [uid, enabled, role]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; state is set after the awaited call
    reload();
  }, [reload]);
  useLiveRefresh(reload);
  return { rows, failed, reload };
}

export function StudentProgressTable({ rows, status, onStatusChange, studentHref, projectHref, onEdit }: {
  rows: StudentTableRow[];
  status: StatusFilter;
  onStatusChange: (status: StatusFilter) => void;
  studentHref: (studentId: string) => string;
  /** Makes the topic a link to the project's record. */
  projectHref?: (row: StudentTableRow) => string;
  onEdit?: (studentId: string) => void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<ColumnFilters>({});
  // Null = the default order: last name, or longest waiting first in the
  // stuck and overdue lists.
  const [sort, setSort] = useState<ReportSort | null>(null);
  const [filtering, setFiltering] = useState<ReportColumn | null>(null);

  const columns = useMemo(() => COLUMNS
    .filter((c) => !ONLY_WHEN_MIXED.includes(c.key) || filters[c.key] || new Set(rows.map((r) => r[c.key as 'facultyId' | 'degreeType'])).size > 1)
    .map((c) => (c.key !== 'facultyId' ? c : {
      ...c,
      labels: Object.fromEntries([...new Set(rows.map((r) => r.facultyId))]
        .map((id) => [id, { he: facultyLabel(id as FacultyId, 'he'), en: facultyLabel(id as FacultyId, 'en') }])),
    })), [rows, filters]);

  const effectiveSort: ReportSort = sort
    ?? (status === 'stuck' || status === 'overdue' ? { key: 'daysInStage', dir: 'desc' } : { key: 'studentName', dir: 'asc' });

  const shown = useMemo(() => {
    const q = search.trim();
    const byName = (a: StudentTableRow, b: StudentTableRow) =>
      // A project with no student goes last either way.
      Number(!a.studentName) - Number(!b.studentName) || compareByLastName(a.studentName, b.studentName);
    const found = rows
      .filter((r) => status === 'all' || r.status.includes(status))
      .filter((r) => !q || nameMatches(r.studentName, q) || contactMatches(q, r.email) || nameMatches(r.supervisorName, q)
        || nameMatches(r.projectTitleHe, q) || nameMatches(r.projectTitleEn, q))
      .sort(byName);
    const nameSort = effectiveSort.key === 'studentName';
    const result = visibleRows(
      found as unknown as ReportRow[], columns, { search: '', filters, sort: nameSort ? null : effectiveSort }, lang,
    ) as unknown as StudentTableRow[];
    if (nameSort && effectiveSort.dir === 'desc') {
      result.sort((a, b) => Number(!a.studentName) - Number(!b.studentName) || compareByLastName(b.studentName, a.studentName));
    }
    return result;
  }, [rows, columns, search, status, filters, effectiveSort.key, effectiveSort.dir, lang]); // eslint-disable-line react-hooks/exhaustive-deps -- effectiveSort is rebuilt every render; its two fields are listed

  const onSort = (key: string) => setSort({
    key, dir: effectiveSort.key === key && effectiveSort.dir === 'asc' ? 'desc' : 'asc',
  });
  const setFilter = (key: string, filter: ColumnFilters[string] | undefined) => setFilters((prev) => {
    const next = { ...prev };
    if (filter) next[key] = filter; else delete next[key];
    return next;
  });
  const filtered = columns.filter((c) => filters[c.key]);
  const td = 'border-b border-line px-3 py-2 align-top';

  const cell = (c: ReportColumn, r: StudentTableRow) => {
    const text = cellText(c, r as unknown as ReportRow, lang);
    if (c.key === 'studentName') {
      return r.studentId
        ? <Link href={studentHref(r.studentId)} className="font-semibold text-primary hover:underline">{r.studentName || '—'}</Link>
        : <span className="text-muted">{he ? 'אין סטודנטים רשומים' : 'No enrolled students'}</span>;
    }
    if (c.key === 'projectTitle' && projectHref && r.projectId) {
      return <Link href={projectHref(r)} className="hover:text-primary hover:underline">{text}</Link>;
    }
    if (c.key === 'status') {
      if (r.status.length === 0) return '—';
      // "Active" says nothing next to stuck or overdue.
      const badges = r.status.length > 1 ? r.status.filter((s) => s !== 'active') : r.status;
      return (
        <span className="flex flex-wrap gap-1">
          {badges.map((s) => <span key={s} className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[s]}`}>{STATUS_LABEL[s][lang]}</span>)}
        </span>
      );
    }
    return text;
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={he ? 'חיפוש סטודנט, מנחה או נושא...' : 'Search student, supervisor or topic...'}
          aria-label={he ? 'חיפוש סטודנט, מנחה או נושא' : 'Search student, supervisor or topic'}
          className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />
        <span className="text-xs text-muted" role="status">
          {he ? `מוצגים ${shown.length} מתוך ${rows.length}` : `Showing ${shown.length} of ${rows.length}`}
        </span>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label={he ? 'סינון לפי מצב' : 'Filter by status'}>
        {STATUS_FILTERS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            onClick={() => onStatusChange(s)}
            title={s === 'stuck' ? (he ? 'מעל 30 ימים בשלב הנוכחי, גם אם תאריך היעד עוד לא עבר' : 'Over 30 days in the current stage, even if the due date has not passed') : undefined}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium ${status === s ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink hover:border-primary'}`}
          >
            {STATUS_FILTER_LABEL[s][lang]} · {countStatus(rows, s)}
          </button>
        ))}
        {filtered.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setFilter(c.key, undefined)}
            aria-label={he ? `הסר סינון: ${c.he}` : `Remove filter: ${c.en}`}
            className="rounded-full border border-primary bg-paper px-3 py-1.5 text-xs text-primary hover:border-danger hover:text-danger"
          >
            {c[lang]} ✕
          </button>
        ))}
        {filtered.length > 1 && (
          <button type="button" onClick={() => setFilters({})} className="text-xs font-semibold text-primary hover:underline">
            {he ? 'נקה סינון' : 'Clear filters'}
          </button>
        )}
      </div>

      {/* The header stays when no row is left, so a filter can be changed
          from the column that hid them. */}
      <div className="max-h-[75vh] overflow-auto rounded-[var(--radius)] border border-line bg-surface">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-10">
            <tr className="bg-paper">
              {columns.map((c) => {
                const dir = effectiveSort.key === c.key ? effectiveSort.dir : null;
                const on = !!filters[c.key];
                return (
                  <th key={c.key} scope="col" aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'} className="border-b border-line px-3 py-2 text-start font-semibold text-ink">
                    <span className="flex items-center gap-2">
                      <button type="button" onClick={() => onSort(c.key)} title={he ? 'מיון' : 'Sort'} className="inline-flex items-center gap-1 whitespace-nowrap font-semibold hover:text-primary">
                        {c[lang]}
                        <span aria-hidden className={dir ? 'text-primary' : 'text-muted/50'}>{dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '↕'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFiltering(c)}
                        title={he ? 'סינון' : 'Filter'}
                        aria-label={he ? `סינון: ${c.he}${on ? ' (פעיל)' : ''}` : `Filter: ${c.en}${on ? ' (on)' : ''}`}
                        className={`rounded-md border p-1 ${on ? 'border-primary bg-primary text-white' : 'border-line text-muted hover:border-primary hover:text-primary'}`}
                      >
                        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3" fill="currentColor"><path d="M1 2h14l-5.5 6.5V14l-3-1.5v-4z" /></svg>
                      </button>
                    </span>
                  </th>
                );
              })}
              {onEdit && <th scope="col" className="border-b border-line px-3 py-2 text-start font-semibold text-ink">{he ? 'פעולות' : 'Actions'}</th>}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={columns.length + (onEdit ? 1 : 0)} className="px-3 py-6 text-center text-muted">📭 {he ? 'אין סטודנטים שמתאימים לסינון' : 'No students match the filters'}</td></tr>
            )}
            {shown.map((r) => (
              <tr key={`${r.projectId ?? ''}:${r.studentId ?? ''}`} className="hover:bg-paper">
                {columns.map((c) => <td key={c.key} className={`${td} text-ink`}>{cell(c, r)}</td>)}
                {onEdit && (
                  <td className={td}>
                    {r.studentId && (
                      <button
                        type="button"
                        onClick={() => onEdit(r.studentId!)}
                        aria-label={he ? `עריכת הפרטים של ${r.studentName}` : `Edit ${r.studentName}'s details`}
                        className="whitespace-nowrap rounded-lg border border-line px-2 py-1 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                      >
                        ✏️ {he ? 'עריכה' : 'Edit'}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filtering && (
        <ColumnFilterDialog
          key={filtering.key}
          lang={lang}
          column={filtering}
          rows={rows as unknown as ReportRow[]}
          current={filters[filtering.key]}
          onApply={(filter) => { setFilter(filtering.key, filter); setFiltering(null); }}
          onClose={() => setFiltering(null)}
        />
      )}
    </div>
  );
}
