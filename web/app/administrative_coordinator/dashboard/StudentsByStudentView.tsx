'use client';

// app/administrative_coordinator/dashboard/StudentsByStudentView.tsx
// The landing page's default view: one row per student (not per supervisor),
// built from the same dashboard groups — plus every student in scope who has
// no project yet (from the Students Report), so a registered student without
// a project or supervisor is still listed. A name opens the student page; the
// pencil edits the student's details in place.

import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '@/lib/apiClient';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import type { ProjectGroup } from './types';
import { compareByLastName } from '@/lib/personName';
import { nameMatches, contactMatches } from '@/lib/personName';

interface StudentRow {
  uid: string;
  name: string;
  email: string;
  supervisorName: string;
  projectTitle: string;
  trackType?: ProjectGroup['trackType'];
  currentMilestone: string;
  isOverdue: boolean;
  /** Too long in the current stage, due date or not. */
  isStuck: boolean;
  daysInStage: number;
  /** No project yet — listed from the Students Report. */
  noProject?: boolean;
}

type SortKey = 'name' | 'supervisor' | 'project' | 'milestone';

export function StudentsByStudentView({ groups, onEdit, studentHref }: {
  groups: ProjectGroup[];
  onEdit: (studentId: string) => void;
  studentHref?: (studentId: string) => string;
}) {
  const { lang, t } = useLanguage();
  const he = lang === 'he';
  const [search, setSearch] = useState('');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [onlyStuck, setOnlyStuck] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' });
  const [onlyNoProject, setOnlyNoProject] = useState(false);
  const [reportStudents, setReportStudents] = useState<Awaited<ReturnType<typeof apiClient.getStudentsReport>>['students']>([]);
  useEffect(() => {
    let cancelled = false;
    apiClient.getStudentsReport().then((res) => { if (!cancelled) setReportStudents(res.students); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: StudentRow[] = [];
    for (const g of groups) {
      for (const m of g.members) {
        if (seen.has(m.uid)) continue;
        seen.add(m.uid);
        out.push({
          uid: m.uid, name: m.name, email: m.email,
          supervisorName: g.supervisorName, projectTitle: g.projectTitle, trackType: g.trackType,
          currentMilestone: g.currentMilestone, isOverdue: g.isOverdue,
          isStuck: !!g.isStuck, daysInStage: g.daysInStage ?? 0,
        });
      }
    }
    for (const st of reportStudents) {
      if (seen.has(st.id) || st.status === 'in_project' || st.status === 'awaiting_defense' || st.status === 'finished') continue;
      seen.add(st.id);
      out.push({
        uid: st.id, name: st.name, email: st.email ?? '',
        supervisorName: '', projectTitle: '', 
        currentMilestone: st.status === 'applied'
          ? (he ? 'הגיש/ה בקשה לפרויקט' : 'Applied to a project')
          : (he ? 'ללא פרויקט' : 'No project yet'),
        isOverdue: false,
        isStuck: false,
        daysInStage: 0,
        noProject: true,
      });
    }
    return out;
  }, [groups, reportStudents, he]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const value = (r: StudentRow) => (sort.key === 'name' ? r.name : sort.key === 'supervisor' ? r.supervisorName : sort.key === 'project' ? r.projectTitle : r.currentMilestone) ?? '';
    const sign = sort.dir === 'asc' ? 1 : -1;
    return rows
      .filter((r) => !onlyOverdue || r.isOverdue)
      .filter((r) => !onlyStuck || r.isStuck)
      .filter((r) => !onlyNoProject || r.noProject)
      .filter((r) => !q || nameMatches(r.name, q) || contactMatches(q, r.email) || nameMatches(r.supervisorName, q) || nameMatches(r.projectTitle, q))
      .sort((a, b) => (sort.key === 'name' ? sign * compareByLastName(a.name, b.name) : sign * value(a).localeCompare(value(b), 'he', { sensitivity: 'base' }) || compareByLastName(a.name, b.name)));
  }, [rows, search, onlyOverdue, onlyStuck, onlyNoProject, sort]);

  const onSort = (key: SortKey) => setSort((p) => (p.key === key ? { key, dir: p.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  const th = 'border-b border-line px-3 py-2 text-start font-semibold text-ink';
  const td = 'border-b border-line px-3 py-2 align-top';
  const header = (key: SortKey, label: string) => {
    const active = sort.key === key;
    return (
      <th scope="col" className={th} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => onSort(key)} className="inline-flex items-center gap-1 font-semibold hover:text-primary">
          {label}
          <span aria-hidden className={active ? 'text-primary' : 'text-muted/50'}>{active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    );
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={he ? 'חיפוש סטודנט, מנחה או פרויקט...' : 'Search student, supervisor or project...'}
          className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />
        <button
          type="button"
          aria-pressed={onlyOverdue}
          onClick={() => setOnlyOverdue((v) => !v)}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium ${onlyOverdue ? 'border-danger bg-danger text-white' : 'border-line bg-surface text-ink'}`}
        >
          ⚠️ {he ? 'באיחור' : 'Overdue'}
        </button>
        <button
          type="button"
          aria-pressed={onlyStuck}
          title={he ? 'מעל 30 ימים בשלב הנוכחי, גם אם תאריך היעד עוד לא עבר' : 'Over 30 days in the current stage, even if the due date has not passed'}
          onClick={() => setOnlyStuck((v) => !v)}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium ${onlyStuck ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'}`}
        >
          ⏳ {he ? 'תקועים' : 'Stuck'}
        </button>
        <button
          type="button"
          aria-pressed={onlyNoProject}
          onClick={() => setOnlyNoProject((v) => !v)}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium ${onlyNoProject ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'}`}
        >
          {he ? 'ללא פרויקט' : 'No project'}
        </button>
        <span className="text-xs text-muted">{he ? `${shown.length} סטודנטים` : `${shown.length} students`}</span>
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted">📭 {he ? 'אין סטודנטים להצגה' : 'No students to show'}</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-line bg-surface">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-paper">
                {header('name', he ? 'שם הסטודנט' : 'Student')}
                {header('supervisor', he ? 'מנחה' : 'Supervisor')}
                {header('project', he ? 'פרויקט/תזה' : 'Project/thesis')}
                {header('milestone', he ? 'אבן דרך נוכחית' : 'Current milestone')}
                <th scope="col" className={th}>{he ? 'פעולות' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.uid} className="hover:bg-paper">
                  <td className={`${td} font-semibold`}>
                    <Link href={studentHref ? studentHref(r.uid) : `/administrative_coordinator/dashboard/students/${r.uid}`} className="text-primary hover:underline">{r.name}</Link>
                    {r.isOverdue && <span className="ms-2 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">⚠️ {t('overdue')}</span>}
                    {r.isStuck && <span className="ms-2 shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">⏳ {he ? `תקוע ${r.daysInStage} ימים` : `Stuck ${r.daysInStage} days`}</span>}
                  </td>
                  <td className={`${td} text-muted`}>{r.supervisorName || '—'}</td>
                  <td className={`${td} text-ink`}>{r.projectTitle || '—'}</td>
                  <td className={`${td} text-muted`}>{r.currentMilestone || '—'}</td>
                  <td className={td}>
                    <button
                      type="button"
                      onClick={() => onEdit(r.uid)}
                      aria-label={he ? `עריכת הפרטים של ${r.name}` : `Edit ${r.name}'s details`}
                      className="rounded-lg border border-line px-2 py-1 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                    >
                      ✏️ {he ? 'עריכה' : 'Edit'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
