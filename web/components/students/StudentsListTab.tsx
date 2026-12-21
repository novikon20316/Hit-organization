'use client';

// components/students/StudentsListTab.tsx
// "Students List" tab for faculty_admin, grad_school_head, and
// administrative_secretary — scoped server-side by GET /api/admin/students-list
// (see server/src/controllers/studentsListController.ts): faculty_admin sees
// every student in their faculty regardless of major/degree, grad_school_head
// sees masters students only narrowed to whichever majors their
// coordinatorScopes name (or the whole faculty if none are set), and
// administrative_secretary ("administrative coordinator") sees whatever her
// own coordinatorScopes name. A searchable/filterable roster, modeled on
// components/staff/ManagedStaffTab.tsx's card-grid shell, with two opt-in
// actions neither of which faculty_admin gets (not part of this rollout):
// password-reset (administrative_secretary only, via `enablePasswordReset`)
// and Add/Delete Student (administrative_secretary + grad_school_head, via
// `canManageStudents` — reuses NewUserModal/adminController.ts's
// createAdminUser+eraseUserBySystemAdmin, scoped by
// scopeAuthorization.ts's isStudentWithinStaffScope, the same predicate this
// tab's own roster is filtered by).

import { Select } from '@/components/ui/Select';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { majorsForFaculty } from '@/lib/permissions';
import { getDegreeTypeColor, getTrackColor, withAlpha } from '@/lib/facultyColors';
import { NewUserModal } from '@/app/admin/panel/NewUserModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { lastNameSortKey } from '@/lib/personName';

type StudentRecord = Awaited<ReturnType<typeof apiClient.getStudentsList>>['students'][number];

// Sorting — by default start year (oldest first), then last name (the order the
// grad school head asked for). Clicking a table header sorts by that column;
// clicking it again reverses it.
type SortKey = 'start' | 'name' | 'studentId' | 'email' | 'major' | 'degree' | 'track' | 'year' | 'project' | 'status';
interface StudentSort { key: SortKey; dir: 'asc' | 'desc' }
const DEFAULT_SORT: StudentSort = { key: 'start', dir: 'asc' };

function startYearOf(s: StudentRecord): number | null {
  return s.startDate ? new Date(s.startDate).getFullYear() : null;
}

function sortValue(s: StudentRecord, key: SortKey): string | number | null {
  switch (key) {
    case 'start': return startYearOf(s);
    case 'name': return s.displayName ? lastNameSortKey(s.displayName) : null;
    case 'studentId': return s.studentId || null;
    case 'email': return s.email || null;
    case 'major': return s.major;
    case 'degree': return s.degreeType;
    case 'track': return s.track;
    case 'year': return s.yearOfStudy ?? s.derivedYearOfStudy ?? null;
    case 'project': return s.hasActiveProject ? 1 : 0;
    case 'status': return s.isActive === false ? 1 : 0;
  }
}

function compareValues(a: string | number | null, b: string | number | null): number {
  // Empty values always go last, whichever way the column is sorted.
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'he', { numeric: true, sensitivity: 'base' });
}

function sortStudents(list: StudentRecord[], sort: StudentSort): StudentRecord[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = sortValue(a, sort.key);
    const vb = sortValue(b, sort.key);
    if (va === null || vb === null) {
      const c = compareValues(va, vb);
      if (c !== 0) return c;
    } else {
      const c = compareValues(va, vb) * sign;
      if (c !== 0) return c;
    }
    // Ties: by last name, then start year.
    if (sort.key !== 'name') {
      const c = compareValues(a.displayName ? lastNameSortKey(a.displayName) : null, b.displayName ? lastNameSortKey(b.displayName) : null);
      if (c !== 0) return c;
    }
    return compareValues(startYearOf(a), startYearOf(b));
  });
}

const selectCls = 'rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none';
const inputCls = 'rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none';

function majorLabel(facultyId: string, major: string | null, lang: 'he' | 'en'): string | null {
  if (!major) return null;
  const match = majorsForFaculty(facultyId).find((m) => m.slug === major);
  return match?.label[lang] ?? major;
}

/** Per-card password-reset action — its own local state (busy/result) so
 *  resetting one student's password doesn't affect any other card. */
function ResetPasswordAction({ studentId }: { studentId: string }) {
  const { lang } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleReset = async () => {
    if (!window.confirm(
      lang === 'he'
        ? 'תיווצר סיסמה זמנית חדשה עבור הסטודנט/ית, והוא/היא יידרש/תידרש להחליף אותה בכניסה הבאה. להמשיך?'
        : "A new temporary password will be generated for this student, and they'll be required to change it on next login. Continue?"
    )) {
      return;
    }
    setBusy(true);
    try {
      const result = await apiClient.resetUserPasswordAdmin(studentId);
      setTempPassword(result.tempPassword);
    } catch (err) {
      alert(err instanceof Error ? err.message : lang === 'he' ? 'איפוס הסיסמה נכשל' : 'Failed to reset password');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!tempPassword) return;
    try {
      await navigator.clipboard.writeText(tempPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable/denied — the value is still visible on
      // screen for the coordinator to select and copy manually.
    }
  };

  return (
    <div>
      <button
        type="button"
        disabled={busy}
        onClick={handleReset}
        className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink hover:border-primary hover:text-primary disabled:opacity-60"
      >
        🔑 {busy ? (lang === 'he' ? 'מאפס…' : 'Resetting…') : (lang === 'he' ? 'איפוס סיסמה' : 'Reset password')}
      </button>

      {tempPassword && (
        <div className="mt-2 grid gap-1.5 rounded-lg border border-line bg-paper p-2">
          <span className="text-[11px] font-medium text-muted">
            {lang === 'he' ? 'סיסמה זמנית חדשה:' : 'New temporary password:'}
          </span>
          <div className="flex items-center gap-1.5">
            <code dir="ltr" className="flex-1 truncate rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink">
              {tempPassword}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              className="shrink-0 rounded-md border border-line px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface"
            >
              {copied ? (lang === 'he' ? 'הועתק!' : 'Copied!') : (lang === 'he' ? 'העתק' : 'Copy')}
            </button>
            <button
              type="button"
              onClick={() => setTempPassword(null)}
              className="shrink-0 rounded-md border border-line px-2 py-1 text-[11px] font-medium text-muted hover:text-ink"
            >
              {lang === 'he' ? 'סגור' : 'Dismiss'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Per-card delete action — mirrors ResetPasswordAction's own local
 *  busy/confirm state so erasing one student doesn't affect any other card.
 *  Reuses the exact same permanent-erase endpoint/eligibility checks as
 *  system_admin's panel (UserRow.tsx) — adminController.ts's
 *  eraseUserBySystemAdmin now also accepts administrative_secretary/
 *  grad_school_head acting within their own scope (isStudentWithinStaffScope),
 *  so no separate endpoint was needed here. */
function DeleteStudentAction({ student, onDeleted }: { student: StudentRecord; onDeleted: () => void }) {
  const { lang } = useLanguage();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleDelete = async () => {
    setBusy(true);
    setError('');
    try {
      await apiClient.eraseUserBySystemAdmin(student.id);
      setConfirming(false);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'מחיקת הסטודנט נכשלה' : 'Failed to delete student');
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink hover:border-danger hover:text-danger"
      >
        🗑️ {lang === 'he' ? 'מחק סטודנט' : 'Delete student'}
      </button>
      {error && <p className="mt-1.5 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger" role="alert">{error}</p>}

      <ConfirmDialog
        open={confirming}
        title={lang === 'he' ? 'מחיקת סטודנט לצמיתות' : 'Permanently Delete Student'}
        message={
          lang === 'he'
            ? `הפעולה תמחק לצמיתות את החשבון, הכניסה למערכת והפרופיל האישי של ${student.displayName}, וכן את ההתראות והבקשות שלו/שלה. אם יש לו/לה פרויקט פעיל, המחיקה תיחסם. לא ניתן לבטל פעולה זו.`
            : `This will permanently delete ${student.displayName}'s account, login, and personal profile, along with their notifications and applications. Blocked if they have an active project. This cannot be undone.`
        }
        confirmLabel={lang === 'he' ? 'מחק לצמיתות' : 'Delete permanently'}
        cancelLabel={lang === 'he' ? 'ביטול' : 'Cancel'}
        destructive
        busy={busy}
        onConfirm={handleDelete}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

export interface StudentsListTabProps {
  enablePasswordReset?: boolean;
  /** Surfaces "+ Add Student" and a per-card "Delete student" action —
   *  administrative_secretary and grad_school_head, whose scope is enforced
   *  server-side the same way this tab's own roster is already scoped (see
   *  server/src/services/scopeAuthorization.ts's isStudentWithinStaffScope). */
  canManageStudents?: boolean;
  /** grad_school_head can only ever manage masters students — locks the Add
   *  Student form's degree field instead of offering a choice the server
   *  would just reject. Omitted for administrative_secretary, who isn't
   *  degree-restricted. */
  addStudentDegreeType?: 'bachelors' | 'masters';
  /** administrative_secretary only — her own coordinatorScopes, so the Add
   *  Student form's faculty/major pickers only ever offer what the server
   *  would actually accept (isStudentWithinStaffScope already rejects
   *  anything else; this closes the client-side UX gap of offering it in
   *  the first place). Not used by grad_school_head, which has no
   *  equivalent per-major restriction today. */
  coordinatorAllowedScopes?: { facultyId: string; majors?: string[] }[];
  /** 'table' renders one row per student instead of the card grid —
   *  grad_school_head asked for a table. Defaults to the cards. */
  layout?: 'cards' | 'table';
  /** When given, each student's name links here (the shared student detail
   *  page, app/administrative_coordinator/dashboard/students/[studentId]). */
  studentDetailHref?: (studentId: string) => string;
}

export function StudentsListTab({ enablePasswordReset = false, canManageStudents = false, addStudentDegreeType, coordinatorAllowedScopes, layout = 'cards', studentDetailHref }: StudentsListTabProps) {
  const { lang, t } = useLanguage();
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [majorFilter, setMajorFilter] = useState('all');
  const [degreeFilter, setDegreeFilter] = useState('all');
  const [showAddStudent, setShowAddStudent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiClient
      .getStudentsList()
      .then((res) => {
        if (!cancelled) setStudents(res.students ?? []);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת רשימת הסטודנטים נכשלה' : 'Failed to load students list');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fetch after Add/Delete Student — not wrapped in the loading spinner
  // (unlike the initial load above) so the roster refreshes in place.
  const refetchStudents = () => {
    apiClient
      .getStudentsList()
      .then((res) => setStudents(res.students ?? []))
      .catch((err) => setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת רשימת הסטודנטים נכשלה' : 'Failed to load students list'));
  };
  // Also when a student is added/edited/removed anywhere else — a seed
  // script, a bulk import, another staff member (see hooks/useUsersLiveRefresh.ts).
  useUsersLiveRefresh(refetchStudents);

  const majorOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of students) {
      if (s.major && !seen.has(s.major)) seen.set(s.major, majorLabel(s.facultyId, s.major, lang) ?? s.major);
    }
    return [...seen.entries()];
  }, [students, lang]);

  const degreeOptions = useMemo(() => [...new Set(students.map((s) => s.degreeType).filter(Boolean) as string[])], [students]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      const searchOk = !q || s.displayName.toLowerCase().includes(q) || s.email.toLowerCase().includes(q) || s.studentId.toLowerCase().includes(q);
      const majorOk = majorFilter === 'all' || s.major === majorFilter;
      const degreeOk = degreeFilter === 'all' || s.degreeType === degreeFilter;
      return searchOk && majorOk && degreeOk;
    });
  }, [students, search, majorFilter, degreeFilter]);
  const [sort, setSort] = useState<StudentSort>(DEFAULT_SORT);
  const sorted = useMemo(() => sortStudents(filtered, sort), [filtered, sort]);
  const onSort = (key: SortKey) => setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  if (loading) {
    return <p className="text-sm text-muted">{lang === 'he' ? 'טוען...' : 'Loading...'}</p>;
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={lang === 'he' ? 'חפש סטודנט...' : 'Search students...'}
          className={`${inputCls} w-full max-w-sm`}
        />
        {majorOptions.length > 1 && (
          <Select value={majorFilter} onChange={(e) => setMajorFilter(e.target.value)} className={selectCls}>
            <option value="all">{lang === 'he' ? 'כל החוגים' : 'All majors'}</option>
            {majorOptions.map(([slug, label]) => (
              <option key={slug} value={slug}>
                {label}
              </option>
            ))}
          </Select>
        )}
        {degreeOptions.length > 1 && (
          <Select value={degreeFilter} onChange={(e) => setDegreeFilter(e.target.value)} className={selectCls}>
            <option value="all">{lang === 'he' ? 'כל הדרגות' : 'All degrees'}</option>
            {degreeOptions.map((d) => (
              <option key={d} value={d}>
                {t(d as 'bachelors' | 'masters')}
              </option>
            ))}
          </Select>
        )}
        {layout === 'cards' && (
          <Select
            value={sort.key === 'name' ? 'name' : 'start'}
            onChange={(e) => setSort({ key: e.target.value as SortKey, dir: 'asc' })}
            className={selectCls}
            aria-label={lang === 'he' ? 'מיון' : 'Sort'}
          >
            <option value="start">{lang === 'he' ? 'מיון: שנת התחלה, ואז שם משפחה' : 'Sort: start year, then last name'}</option>
            <option value="name">{lang === 'he' ? 'מיון: שם משפחה' : 'Sort: last name'}</option>
          </Select>
        )}
        {canManageStudents && (
          <button
            type="button"
            onClick={() => setShowAddStudent(true)}
            className="ms-auto rounded-full bg-primary px-4 py-1.5 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
          >
            + {lang === 'he' ? 'סטודנט חדש' : 'Add Student'}
          </button>
        )}
      </div>

      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      {layout === 'table' ? (
        <StudentsTable
          students={sorted}
          sort={sort}
          onSort={onSort}
          enablePasswordReset={enablePasswordReset}
          canManageStudents={canManageStudents}
          studentDetailHref={studentDetailHref}
          onDeleted={refetchStudents}
        />
      ) : (
      <div className="grid gap-3 sm:grid-cols-2">
        {sorted.map((s) => (
          <div key={s.id} className="rounded-[var(--radius)] border border-line bg-surface p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">
                  {studentDetailHref ? (
                    <Link href={studentDetailHref(s.id)} className="text-primary hover:underline">{s.displayName}</Link>
                  ) : s.displayName}
                </p>
                <p className="truncate text-xs text-muted" dir="ltr">
                  {s.email}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  s.isActive === false ? 'bg-danger-bg text-danger' : 'bg-primary/10 text-primary'
                }`}
              >
                {s.isActive === false ? (lang === 'he' ? 'מושבת' : 'Inactive') : lang === 'he' ? 'פעיל' : 'Active'}
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <span className="rounded-full bg-paper px-2 py-0.5">{facultyLabel(s.facultyId as FacultyId, lang)}</span>
              {majorLabel(s.facultyId, s.major, lang) && (
                <span className="rounded-full bg-paper px-2 py-0.5">{majorLabel(s.facultyId, s.major, lang)}</span>
              )}
              {s.degreeType && (
                <span
                  className="rounded-full px-2 py-0.5 font-medium"
                  style={{ backgroundColor: withAlpha(getDegreeTypeColor(s.degreeType)!, 0.12), color: getDegreeTypeColor(s.degreeType)! }}
                >
                  🎓 {t(s.degreeType as 'bachelors' | 'masters')}
                </span>
              )}
              {s.track && (
                <span
                  className="rounded-full px-2 py-0.5 font-medium"
                  style={{ backgroundColor: withAlpha(getTrackColor(s.track)!, 0.12), color: getTrackColor(s.track)! }}
                >
                  📘 {s.track === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : lang === 'he' ? 'פרויקט' : 'Project'}
                </span>
              )}
              {(s.yearOfStudy ?? s.derivedYearOfStudy) != null && (
                <span className="rounded-full bg-paper px-2 py-0.5">{lang === 'he' ? `שנה ${s.yearOfStudy ?? s.derivedYearOfStudy}` : `Year ${s.yearOfStudy ?? s.derivedYearOfStudy}`}</span>
              )}
              {s.hasActiveProject && (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-primary">{lang === 'he' ? 'פרויקט פעיל' : 'Active project'}</span>
              )}
            </div>

            {(enablePasswordReset || canManageStudents) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2" onClick={(e) => e.stopPropagation()}>
                {enablePasswordReset && <ResetPasswordAction studentId={s.id} />}
                {canManageStudents && <DeleteStudentAction student={s} onDeleted={refetchStudents} />}
              </div>
            )}
          </div>
        ))}
        {filtered.length === 0 && <p className="text-sm text-muted">{t('noData')}</p>}
      </div>
      )}

      {canManageStudents && (
        <NewUserModal
          open={showAddStudent}
          onClose={() => setShowAddStudent(false)}
          onCreated={() => {
            setShowAddStudent(false);
            refetchStudents();
          }}
          scope={{
            selectableRoles: ['student'],
            ...(addStudentDegreeType ? { lockedDegreeType: addStudentDegreeType } : {}),
            ...(coordinatorAllowedScopes?.length ? { allowedScopes: coordinatorAllowedScopes } : {}),
          }}
        />
      )}
    </div>
  );
}

/** The table layout of the list (see StudentsListTab's `layout`). */
function StudentsTable({ students, sort, onSort, enablePasswordReset, canManageStudents, studentDetailHref, onDeleted }: {
  students: StudentRecord[];
  sort: StudentSort;
  onSort: (key: SortKey) => void;
  enablePasswordReset: boolean;
  canManageStudents: boolean;
  studentDetailHref?: (studentId: string) => string;
  onDeleted: () => void;
}) {
  const { lang, t } = useLanguage();
  if (students.length === 0) return <p className="text-sm text-muted">{t('noData')}</p>;
  const th = 'border-b border-line px-3 py-2 text-start font-semibold text-ink';
  const td = 'border-b border-line px-3 py-2 align-top';
  const hasActions = enablePasswordReset || canManageStudents;
  return (
    <div className="overflow-x-auto rounded-[var(--radius)] border border-line bg-surface">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-paper">
            {([
              ['name', 'שם הסטודנט', 'Student name'],
              ['start', 'שנת התחלה', 'Start year'],
              ['studentId', 'מס׳ סטודנט', 'Student no.'],
              ['email', 'אימייל', 'Email'],
              [null, 'פקולטה', 'Faculty'],
              ['major', 'חוג', 'Major'],
              ['degree', 'תואר', 'Degree'],
              ['track', 'מסלול', 'Track'],
              ['year', 'שנה', 'Year'],
              ['project', 'פרויקט פעיל', 'Active project'],
              ['status', 'סטטוס', 'Status'],
            ] as const).map(([key, he, en]) => {
              const label = lang === 'he' ? he : en;
              if (!key) return <th key={en} scope="col" className={th}>{label}</th>;
              const active = sort.key === key;
              return (
                <th key={key} scope="col" className={th} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" onClick={() => onSort(key)} className="inline-flex items-center gap-1 font-semibold hover:text-primary">
                    {label}
                    <span aria-hidden className={active ? 'text-primary' : 'text-muted/50'}>{active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
                  </button>
                </th>
              );
            })}
            {hasActions && <th scope="col" className={th}>{lang === 'he' ? 'פעולות' : 'Actions'}</th>}
          </tr>
        </thead>
        <tbody>
          {students.map((s) => (
            <tr key={s.id} className="hover:bg-paper">
              <td className={`${td} font-semibold text-ink`}>
                {studentDetailHref ? (
                  <Link href={studentDetailHref(s.id)} className="text-primary hover:underline">{s.displayName}</Link>
                ) : s.displayName}
              </td>
              <td className={`${td} text-muted`}>{startYearOf(s) ?? '—'}</td>
              <td className={`${td} text-muted`} dir="ltr">{s.studentId || '—'}</td>
              <td className={`${td} text-muted`} dir="ltr">{s.email}</td>
              <td className={`${td} text-muted`}>{facultyLabel(s.facultyId as FacultyId, lang)}</td>
              <td className={`${td} text-muted`}>{majorLabel(s.facultyId, s.major, lang) ?? '—'}</td>
              <td className={`${td} text-muted`}>{s.degreeType ? t(s.degreeType as 'bachelors' | 'masters') : '—'}</td>
              <td className={`${td} text-muted`}>
                {s.track ? (s.track === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : lang === 'he' ? 'פרויקט' : 'Project') : '—'}
              </td>
              <td className={`${td} text-muted`}>{s.yearOfStudy ?? s.derivedYearOfStudy ?? '—'}</td>
              <td className={`${td} text-muted`}>{s.hasActiveProject ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No')}</td>
              <td className={td}>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${s.isActive === false ? 'bg-danger-bg text-danger' : 'bg-primary/10 text-primary'}`}>
                  {s.isActive === false ? (lang === 'he' ? 'מושבת' : 'Inactive') : lang === 'he' ? 'פעיל' : 'Active'}
                </span>
              </td>
              {hasActions && (
                <td className={td}>
                  <div className="flex flex-wrap items-start gap-2">
                    {enablePasswordReset && <ResetPasswordAction studentId={s.id} />}
                    {canManageStudents && <DeleteStudentAction student={s} onDeleted={onDeleted} />}
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
