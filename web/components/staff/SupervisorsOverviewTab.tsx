'use client';

// components/staff/SupervisorsOverviewTab.tsx
// "Supervisors" tab (grad school head, program head): every supervisor in
// scope, how many students they supervise now and before, and who — like the
// students tab, but for supervisors. Data: GET /api/project-coordinator/
// supervisors-overview (server supervisorsOverviewController.ts).

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { compareByLastName, nameMatches, contactMatches } from '@/lib/personName';

type Supervisor = Awaited<ReturnType<typeof apiClient.getSupervisorsOverview>>['supervisors'][number];
type SortKey = 'name' | 'current' | 'past';

export function SupervisorsOverviewTab({ backHref }: {
  /** This tab's own URL — a student page opened from here goes back to it. */
  backHref: string;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [supervisors, setSupervisors] = useState<Supervisor[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' });
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient.getSupervisorsOverview()
      .then((res) => { if (!cancelled) setSupervisors(res.supervisors); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : he ? 'טעינת המנחים נכשלה' : 'Failed to load supervisors'); });
    return () => { cancelled = true; };
  }, [he]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sign = sort.dir === 'asc' ? 1 : -1;
    return (supervisors ?? [])
      .filter((s) => !onlyCurrent || s.currentCount > 0)
      .filter((s) => !q || nameMatches(s.name, q) || contactMatches(q, s.email) || s.students.some((st) => nameMatches(st.name, q)))
      .sort((a, b) => {
        const c = sort.key === 'name' ? compareByLastName(a.name, b.name)
          : sort.key === 'current' ? a.currentCount - b.currentCount
          : a.pastCount - b.pastCount;
        return sign * c || compareByLastName(a.name, b.name);
      });
  }, [supervisors, search, onlyCurrent, sort]);

  if (error) return <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  if (!supervisors) return <p className="text-sm text-muted" role="status">{he ? 'טוען…' : 'Loading…'}</p>;

  const onSort = (key: SortKey) => setSort((p) => (p.key === key ? { key, dir: p.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }));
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
  const studentHref = (id: string) =>
    `/administrative_coordinator/dashboard/students/${id}?from=${encodeURIComponent(backHref)}&fromLabel=${encodeURIComponent(he ? 'רשימת המנחים' : 'the supervisors list')}`;
  const leftLabel = (left: string | null) =>
    left === 'withdrew' ? (he ? 'פרש/ה' : 'withdrew') : left === 'stopped_studies' ? (he ? 'הפסיק/ה לימודים' : 'stopped studies') : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={he ? 'חיפוש מנחה או סטודנט...' : 'Search supervisor or student...'}
          className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />
        <button
          type="button"
          aria-pressed={onlyCurrent}
          onClick={() => setOnlyCurrent((v) => !v)}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium ${onlyCurrent ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'}`}
        >
          {he ? 'מנחים כעת בלבד' : 'Supervising now only'}
        </button>
        <span className="text-xs text-muted">{he ? `${shown.length} מנחים` : `${shown.length} supervisors`}</span>
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted">{he ? 'אין מנחים להצגה' : 'No supervisors to show'}</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-line bg-surface">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-paper">
                {header('name', he ? 'מנחה' : 'Supervisor')}
                <th scope="col" className={th}>{he ? 'אימייל' : 'Email'}</th>
                {header('current', he ? 'מנחה כעת' : 'Supervising now')}
                {header('past', he ? 'הנחה בעבר' : 'Supervised before')}
                <th scope="col" className={th}>{he ? 'סטודנטים' : 'Students'}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((sv) => {
                const expanded = open === sv.id;
                const current = sv.students.filter((s) => s.current);
                return (
                  <tr key={sv.id} className="hover:bg-paper">
                    <td className={`${td} font-semibold text-ink`}>
                      {sv.name}
                      {!sv.isActive && <span className="ms-2 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">{he ? 'מושבת' : 'Inactive'}</span>}
                    </td>
                    <td className={`${td} text-muted`} dir="ltr">{sv.email || '—'}</td>
                    <td className={`${td} font-semibold text-ink`}>{sv.currentCount}</td>
                    <td className={`${td} text-muted`}>{sv.pastCount}</td>
                    <td className={td}>
                      {!expanded ? (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {current.slice(0, 3).map((st) => (
                            <Link key={`${st.projectId}-${st.id}`} href={studentHref(st.id)} className="text-primary hover:underline">{st.name}</Link>
                          ))}
                          {sv.students.length > Math.min(3, current.length) && (
                            <button type="button" onClick={() => setOpen(sv.id)} aria-expanded={false} className="text-xs font-semibold text-primary hover:underline">
                              {he ? `הצג את כל ${sv.students.length}` : `Show all ${sv.students.length}`}
                            </button>
                          )}
                        </div>
                      ) : (
                        <div>
                          <ul className="grid gap-1">
                            {sv.students.map((st) => (
                              <li key={`${st.projectId}-${st.id}`} className="text-sm">
                                <Link href={studentHref(st.id)} className="font-medium text-primary hover:underline">{st.name}</Link>
                                <span className="text-xs text-muted">
                                  {' · '}{st.kind === 'thesis' ? (he ? 'תזה' : 'Thesis') : (he ? 'פרויקט' : 'Project')}
                                  {' · '}{st.current ? (he ? 'כעת' : 'now') : (he ? 'בעבר' : 'before')}
                                  {st.supervisorRole === 'secondary' ? (he ? ' · מנחה משני/ה' : ' · co-supervisor') : ''}
                                  {leftLabel(st.left) ? ` · ${leftLabel(st.left)}` : ''}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <button type="button" onClick={() => setOpen(null)} aria-expanded className="mt-1 text-xs font-semibold text-primary hover:underline">
                            {he ? 'הסתר' : 'Hide'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
