'use client';

// app/admin/panel/page.tsx
// Ported from mobile/app/admin/panel.tsx — Overview, Users, Projects,
// Milestones, Defense Access, and Feedback tabs, plus maintenance-mode/
// academic-calendar settings. Staff import lives in BulkImportModal
// (already wired into the Users tab toolbar below).
//
// useSearchParams() forces this static route into client-side rendering at
// the Suspense boundary during prerendering (Next.js requirement) — wrapped
// below so the rest of the app shell can still be prerendered.

import { Select } from '@/components/ui/Select';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { collection, query, where, orderBy, onSnapshot, doc, getDoc, type Unsubscribe } from 'firebase/firestore';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { db } from '@/lib/firebase';
import { PendingSignoffsWidget } from '@/components/dashboard/PendingSignoffsWidget';
import { SystemHealthCard } from '@/components/SystemHealthCard';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import type { ProfileField } from '@/lib/profileFields';
import { facultyLabel, roleLabel, type FacultyId } from '@/lib/i18n';
import { getFacultyColor } from '@/lib/facultyColors';
import { VALID_FACULTY_IDS, VALID_ROLES, isStaff, type AppRole } from '@/lib/roles';
import { UserRow } from './UserRow';
import {
  LOGIN_COUNT_FILTERS, LOGIN_COUNT_FILTER_KEYS, LAST_LOGIN_FILTERS, LAST_LOGIN_FILTER_KEYS,
  matchesLoginCount, matchesLastLogin, type LoginCountFilter, type LastLoginFilter,
} from '@/lib/loginFilters';
import { NewUserModal } from './NewUserModal';
import { MergeUsersModal } from './MergeUsersModal';
import { EditUserModal } from './EditUserModal';
import { BulkImportModal } from '@/components/BulkImportModal';
import { ProjectsTab } from './ProjectsTab';
import { MilestonesTab } from './MilestonesTab';
import { DefenseAccessTab } from './DefenseAccessTab';
import { FeedbackTab } from './FeedbackTab';
import { StudentRosterTab } from './StudentRosterTab';
import { MaintenanceModal } from './MaintenanceModal';
import { Enforce2FAModal } from './Enforce2FAModal';
import { AcademicCalendarModal } from './AcademicCalendarModal';
import { StudentStatusesModal } from './StudentStatusesModal';
import { DecisionRelayModal } from './DecisionRelayModal';
import { CoordinatorStatisticsTab } from '@/components/dashboard/CoordinatorStatisticsTab';
import { ArchivedProjectsTab } from '@/components/ArchivedProjectsTab';
import { RolePermissionsCard } from './RolePermissionsCard';
import { UsersByFacultyCard } from './UsersByFacultyCard';
import type { AdminUserRecord, AdminProjectRecord, AdminMilestoneRecord, StudentStatusConfig } from './types';

const ADMIN_ROLES: AppRole[] = ['system_admin'];
const DISPLAYED_FACULTIES = VALID_FACULTY_IDS.filter((id) => id !== 'all');
const selectCls = 'rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none';

type AdminTab = 'overview' | 'users' | 'projects' | 'milestones' | 'defenseAccess' | 'feedback' | 'studentRoster' | 'signoffs' | 'statistics' | 'archived';

const ADMIN_TABS: AdminTab[] = ['overview', 'users', 'projects', 'milestones', 'defenseAccess', 'feedback', 'studentRoster', 'signoffs', 'statistics', 'archived'];
const isAdminTab = (v: string | null): v is AdminTab => !!v && (ADMIN_TABS as string[]).includes(v);

// Every quick-action modal that used to live in this page's own
// DashboardShell hamburger menu — now triggered from AdminSidebarNav
// instead, via this same "URL is the source of truth" pattern as `tab`
// above, so they open correctly from any admin page, not just when this
// one happens to already be mounted.
type AdminModal = 'maintenance' | 'academicCalendar' | 'studentStatuses' | 'bulkImport' | 'enforce2fa' | 'decisionRelay';
const ADMIN_MODALS: AdminModal[] = ['maintenance', 'academicCalendar', 'studentStatuses', 'bulkImport', 'enforce2fa', 'decisionRelay'];
const isAdminModal = (v: string | null): v is AdminModal => !!v && (ADMIN_MODALS as string[]).includes(v);

function AdminPanelContent() {
  const { loading: guardLoading, isAllowed } = useRequireRole(ADMIN_ROLES);
  const { lang, t } = useLanguage();
  const router = useRouter();
  const searchParams = useSearchParams();

  // The URL's `?tab=` is the single source of truth for which tab is open —
  // no separate mirrored state — so that AdminSidebarNav's "User
  // Management" link (/admin/panel?tab=users) actually switches tabs even
  // when this page is already mounted (a same-page client-side navigation
  // doesn't remount the component), and browser back/forward works too.
  // useSearchParams() re-renders this Client Component on every such
  // navigation, so this stays in sync automatically.
  const paramTab = searchParams.get('tab');
  const tab: AdminTab = isAdminTab(paramTab) ? paramTab : 'overview';
  // Same URL-as-source-of-truth idea as `tab` — AdminSidebarNav links to
  // /admin/panel?modal=maintenance (etc.), preserving whatever `tab` is
  // already in the URL. Closing a modal just strips `modal` back out.
  const paramModal = searchParams.get('modal');
  const activeModal: AdminModal | null = isAdminModal(paramModal) ? paramModal : null;
  const closeModal = useCallback(() => {
    const qs = new URLSearchParams(searchParams);
    qs.delete('modal');
    const query = qs.toString();
    router.replace(query ? `/admin/panel?${query}` : '/admin/panel', { scroll: false });
  }, [router, searchParams]);
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [projects, setProjects] = useState<AdminProjectRecord[]>([]);
  const [milestones, setMilestones] = useState<AdminMilestoneRecord[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | AppRole>('all');
  const [staffFilter, setStaffFilter] = useState<'all' | 'staff' | 'student'>('all');
  const [facultyFilter, setFacultyFilter] = useState<'all' | FacultyId>('all');
  const [loginCountFilter, setLoginCountFilter] = useState<LoginCountFilter>('all');
  const [lastLoginFilter, setLastLoginFilter] = useState<LastLoginFilter>('all');
  const [showColorLegend, setShowColorLegend] = useState(false);
  // Missing profile details per uid (server/src/services/profileFields.ts) —
  // phone presence comes from the server-only private contact doc.
  const [missingByUser, setMissingByUser] = useState<Record<string, ProfileField[]>>({});
  const [missingOnly, setMissingOnly] = useState(false);
  const [showNewUser, setShowNewUser] = useState(false);
  const [showMergeUsers, setShowMergeUsers] = useState(false);
  const [editingUser, setEditingUser] = useState<AdminUserRecord | null>(null);
  const [statusConfig, setStatusConfig] = useState<StudentStatusConfig>({ primary: [], secondary: [] });
  // Accounts currently disabled by the 3-strikes failed-login flow.
  const [lockedUsers, setLockedUsers] = useState<Array<{ code: string; uid: string; email: string; displayName: string; ip: string; location: string; createdAt: string }>>([]);
  const [loadingLocked, setLoadingLocked] = useState(false);
  const [lockedUsersError, setLockedUsersError] = useState('');
  const [liftingCode, setLiftingCode] = useState<string | null>(null);
  // Bumped after a roster import so StudentRosterTab (which fetches its own
  // data independently of fetchDashboard) remounts and refetches — otherwise
  // an import while already on that tab wouldn't show up until the next
  // filter change.
  const [rosterRefreshKey, setRosterRefreshKey] = useState(0);

  const fetchDashboard = useCallback(async () => {
    try {
      const [data, missingRes] = await Promise.all([
        apiClient.getAdminDashboardSummary(),
        // Non-fatal: the list still loads without the missing-details badges.
        apiClient.getAllMissingProfileFieldsAdmin().catch(() => null),
      ]);
      if (missingRes) setMissingByUser(missingRes.missing ?? {});
      setUsers((data.users ?? []) as unknown as AdminUserRecord[]);
      setProjects((data.projects ?? []) as unknown as AdminProjectRecord[]);
      setMilestones((data.milestones ?? []) as unknown as AdminMilestoneRecord[]);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת לוח הבקרה נכשלה' : 'Failed to load the dashboard');
    } finally {
      setLoadingData(false);
    }
  }, [lang]);

  const fetchStatusConfig = useCallback(async () => {
    try {
      const res = await apiClient.getStudentStatusOptions();
      setStatusConfig(res);
    } catch {
      // Non-fatal — student-status badges just stay hidden if this fails.
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; fetchDashboard's setState calls all happen after its awaited network call resolves, not synchronously in this effect
    if (isAllowed) fetchDashboard();
    if (isAllowed) fetchStatusConfig();
  }, [isAllowed, fetchDashboard, fetchStatusConfig]);

  // A user added/edited/removed anywhere — a seed script, a bulk import,
  // another admin — shows up in the Users tab without a reload. Only a
  // "something changed" marker is live; the data still comes from
  // dashboard-summary (see hooks/useUsersLiveRefresh.ts).
  useUsersLiveRefresh(() => { if (isAllowed) fetchDashboard(); });
  // Same for projects' defense dates / examiners (see
  // hooks/useDefenseScheduleLiveRefresh.ts).
  useDefenseScheduleLiveRefresh(() => { if (isAllowed) fetchDashboard(); });

  // Live locked-accounts listener — system_admin's live scope is
  // deliberately narrow (security events only, not general app data), per
  // the user's own framing. Replaces the old REST poll-on-mount entirely:
  // this is the exact same query listPendingLockouts() runs server-side
  // (services/loginSecurity.ts), so it needs the same composite index,
  // which already exists (confirmed live via the REST endpoint working).
  // displayName/location aren't stored on the incident doc itself, so each
  // snapshot re-resolves them per row (small list — at most a handful of
  // concurrently-locked accounts) to keep parity with the REST shape.
  const unsubLocked = useRef<Unsubscribe | null>(null);
  useEffect(() => {
    if (unsubLocked.current) { unsubLocked.current(); unsubLocked.current = null; }
    if (!isAllowed) return;

    setLoadingLocked(true);
    const q = query(collection(db, 'loginSecurityIncidents'), where('status', '==', 'pending'), orderBy('createdAt', 'desc'));
    unsubLocked.current = onSnapshot(
      q,
      async (snapshot) => {
        try {
          const rows = await Promise.all(
            snapshot.docs.map(async (d) => {
              const data = d.data();
              let displayName = '';
              try {
                const userSnap = await getDoc(doc(db, 'users', data.uid));
                displayName = (userSnap.data()?.displayName as string) ?? '';
              } catch {
                // non-fatal — row just falls back to showing the email
              }
              const loc = data.location as { city?: string; region?: string; country?: string } | null | undefined;
              return {
                code: d.id,
                uid: data.uid,
                email: data.email,
                displayName,
                ip: data.ip ?? '',
                location: loc ? [loc.city, loc.region, loc.country].filter(Boolean).join(', ') : '',
                createdAt: data.createdAt,
              };
            })
          );
          setLockedUsers(rows);
          setLockedUsersError('');
        } catch (err) {
          setLockedUsersError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת חשבונות נעולים נכשלה' : 'Failed to load locked accounts');
        } finally {
          setLoadingLocked(false);
        }
      },
      (err: any) => {
        // Previously silent when this failed (console.error only) — the
        // "Locked Accounts" stat card would just show 0, indistinguishable
        // from "actually zero locked accounts."
        if (err?.code === 'permission-denied') { setLoadingLocked(false); return; } // expected during sign-out — still clear loading so a stuck permission error never leaves the spinner up forever
        setLockedUsersError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת חשבונות נעולים נכשלה' : 'Failed to load locked accounts');
        setLoadingLocked(false);
      }
    );
    return () => {
      if (unsubLocked.current) { unsubLocked.current(); unsubLocked.current = null; }
    };
  }, [isAllowed, lang]);

  const handleLiftLockout = async (code: string) => {
    if (liftingCode) return;
    setLiftingCode(code);
    try {
      await apiClient.liftLoginLockout(code);
      setLockedUsers((prev) => prev.filter((l) => l.code !== code));
    } catch (err) {
      // Previously silent — clicking "Lift lockout" on an incident the
      // server had already resolved/expired (stale data, or a race with
      // another admin) looked like the button just didn't do anything: no
      // error shown, and the row stayed in the list forever since it's only
      // ever removed on the success path. A 404/409 here means the server
      // already knows this isn't a real pending lockout anymore, so drop it
      // from the list too instead of leaving a dead row an admin can retry
      // forever with the same non-result.
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        setLockedUsers((prev) => prev.filter((l) => l.code !== code));
      } else {
        alert(err instanceof Error ? err.message : lang === 'he' ? 'הסרת הנעילה נכשלה' : 'Failed to lift the lockout');
      }
    } finally {
      setLiftingCode(null);
    }
  };

  const stats = useMemo(
    () => ({
      totalUsers: users.length,
      activeUsers: users.filter((u) => u.isActive).length,
      inactiveUsers: users.filter((u) => !u.isActive).length,
      totalProjects: projects.length,
      activeProjects: projects.filter((p) => p.status === 'in_progress').length,
      pendingMilestones: milestones.filter((m) => m.status === 'submitted').length,
    }),
    [users, projects, milestones]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    return users
      .filter((u) => {
        const searchOk =
          !q || u.displayName?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q) || u.role?.toLowerCase().includes(q);
        const roleOk = roleFilter === 'all' || u.role === roleFilter || (u.roles ?? []).includes(roleFilter);
        const staffOk = staffFilter === 'all' || (staffFilter === 'staff' ? isStaff(u.role) : u.role === 'student');
        const facultyOk = facultyFilter === 'all' || u.facultyId === facultyFilter;
        const loginsOk = matchesLoginCount(u, loginCountFilter);
        const lastLoginOk = matchesLastLogin(u, lastLoginFilter, now);
        const missingOk = !missingOnly || (missingByUser[u.id]?.length ?? 0) > 0;
        return searchOk && roleOk && staffOk && facultyOk && loginsOk && lastLoginOk && missingOk;
      })
      .sort((a, b) => (a.displayName || a.email || '').localeCompare(b.displayName || b.email || '', 'he'));
  }, [users, search, roleFilter, staffFilter, facultyFilter, loginCountFilter, lastLoginFilter, missingOnly, missingByUser]);

  // Faculty-color legend for the Users tab — the colored rail on each
  // UserRow card is getFacultyColor(user.facultyId); this counts the
  // currently filtered/displayed users per color so the legend always
  // matches what's on screen.
  const colorLegend = useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of filteredUsers) {
      const color = getFacultyColor(u.facultyId);
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
    const entries = DISPLAYED_FACULTIES.map((id) => ({
      key: id as string,
      label: facultyLabel(id, lang),
      color: getFacultyColor(id),
      count: counts.get(getFacultyColor(id)) ?? 0,
    }));
    const otherColor = getFacultyColor(undefined);
    const otherCount = counts.get(otherColor) ?? 0;
    if (otherCount > 0) {
      entries.push({
        key: 'none',
        label: lang === 'he' ? 'ללא פקולטה (כלל-מערכתי)' : 'No faculty (system-wide)',
        color: otherColor,
        count: otherCount,
      });
    }
    return entries;
  }, [filteredUsers, lang]);

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-admin-surface">
        <p className="text-sm text-admin-on-surface-variant">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      title={lang === 'he' ? 'פאנל ניהול' : 'Admin Panel'}
      subtitle={lang === 'he' ? 'סטטיסטיקות מערכת וניהול משתמשים' : 'System stats and user management'}
      showBackButton={tab !== 'overview'}
    >
      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}
      {lockedUsersError && (
        <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
          🔒 {lang === 'he'
            ? `לא ניתן היה לטעון את רשימת החשבונות הנעולים (${lockedUsersError}) — ספירת "חשבונות נעולים" למטה אינה אמינה עד שהבעיה תיפתר.`
            : `Couldn't load locked accounts (${lockedUsersError}) — the "Locked Accounts" count below is not reliable until this is fixed.`}
        </p>
      )}

      {loadingData ? (
        <p className="text-sm text-muted">{t('loading')}</p>
      ) : tab === 'overview' ? (
        <OverviewTab stats={stats} projects={projects} users={users} lockedUsers={lockedUsers} lang={lang} />
      ) : tab === 'users' ? (
        <div className="pb-20">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === 'he' ? 'חפש משתמש...' : 'Search user...'}
              className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
            />
            <Select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value as typeof staffFilter)} className={selectCls}>
              <option value="all">{lang === 'he' ? 'הכל' : 'All'}</option>
              <option value="staff">{lang === 'he' ? 'צוות בלבד' : 'Staff only'}</option>
              <option value="student">{lang === 'he' ? 'סטודנטים בלבד' : 'Students only'}</option>
            </Select>
            <Select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as typeof roleFilter)} className={selectCls}>
              <option value="all">{lang === 'he' ? 'כל התפקידים' : 'All roles'}</option>
              {VALID_ROLES.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r, lang)}
                </option>
              ))}
            </Select>
            <Select value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value as typeof facultyFilter)} className={selectCls}>
              <option value="all">{lang === 'he' ? 'כל הפקולטות' : 'All faculties'}</option>
              {DISPLAYED_FACULTIES.map((id) => (
                <option key={id} value={id}>
                  {facultyLabel(id, lang)}
                </option>
              ))}
            </Select>
            <Select
              value={loginCountFilter}
              onChange={(e) => setLoginCountFilter(e.target.value as LoginCountFilter)}
              className={selectCls}
              aria-label={t('adminLoginCountAll')}
            >
              {LOGIN_COUNT_FILTERS.map((f) => (
                <option key={f} value={f}>{t(LOGIN_COUNT_FILTER_KEYS[f])}</option>
              ))}
            </Select>
            <Select
              value={lastLoginFilter}
              onChange={(e) => setLastLoginFilter(e.target.value as LastLoginFilter)}
              className={selectCls}
              aria-label={t('adminLastLoginAll')}
            >
              {LAST_LOGIN_FILTERS.map((f) => (
                <option key={f} value={f}>{t(LAST_LOGIN_FILTER_KEYS[f])}</option>
              ))}
            </Select>
            <label className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink">
              <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} />
              {lang === 'he' ? 'חסרים פרטים' : 'Missing details'}
              <span className="text-xs font-semibold text-muted">({users.filter((u) => (missingByUser[u.id]?.length ?? 0) > 0).length})</span>
            </label>
            <button
              type="button"
              onClick={() => setShowColorLegend((v) => !v)}
              aria-expanded={showColorLegend}
              aria-label={lang === 'he' ? 'מקרא צבעי פקולטה' : 'Faculty color legend'}
              title={lang === 'he' ? 'מקרא צבעי פקולטה' : 'Faculty color legend'}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-semibold ${
                showColorLegend ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-surface text-ink hover:border-primary'
              }`}
            >
              ⓘ
            </button>
            <button
              type="button"
              onClick={() => {
                const qs = new URLSearchParams(searchParams);
                qs.set('modal', 'enforce2fa');
                router.push(`/admin/panel?${qs.toString()}`, { scroll: false });
              }}
              className="ms-auto rounded-lg border border-line bg-surface px-3.5 py-2 text-sm font-medium text-ink hover:border-primary"
            >
              🔐 {lang === 'he' ? 'אכיפת 2FA' : 'Enforce 2FA'}
            </button>
            <button
              type="button"
              onClick={() => setShowMergeUsers(true)}
              className="rounded-lg border border-line bg-surface px-3.5 py-2 text-sm font-medium text-ink hover:border-primary"
            >
              🔗 {lang === 'he' ? 'מיזוג משתמשים' : 'Merge Users'}
            </button>
          </div>

          {showColorLegend && (
            <div className="mb-4 flex flex-wrap gap-x-5 gap-y-2 rounded-lg border border-line bg-surface p-3">
              {colorLegend.map((entry) => (
                <div key={entry.key} className="flex items-center gap-2 text-sm text-ink">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />
                  <span>{entry.label}</span>
                  <span className="font-semibold text-muted">({entry.count})</span>
                </div>
              ))}
              {colorLegend.length === 0 && <p className="text-sm text-muted">{t('noData')}</p>}
            </div>
          )}

          {(loadingLocked || lockedUsers.length > 0) && (
            <div className="mb-4 rounded-lg border border-danger/30 bg-danger-bg p-4">
              <p className="mb-2 text-sm font-semibold text-danger">
                🔒 {lang === 'he' ? 'חשבונות נעולים (3 סיסמאות שגויות)' : 'Locked accounts (3 wrong-password attempts)'}
              </p>
              {loadingLocked ? (
                <p className="text-sm text-muted">{t('loading')}</p>
              ) : (
                <div className="grid gap-2">
                  {lockedUsers.map((l) => (
                    <div key={l.code} className="flex items-center justify-between gap-3 rounded-md bg-surface px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{l.displayName || l.email}</p>
                        <p className="truncate text-xs text-muted">
                          {l.email} · {new Date(l.createdAt).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US')}{l.location ? ` · ${l.location}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLiftLockout(l.code)}
                        disabled={liftingCode === l.code}
                        className="shrink-0 rounded-md bg-danger px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                      >
                        {liftingCode === l.code ? '…' : lang === 'he' ? 'הסר נעילה' : 'Lift lockout'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            {filteredUsers.map((u) => (
              <UserRow key={u.id} user={u} statusConfig={statusConfig} onChanged={fetchDashboard} onEdit={setEditingUser} missingFields={missingByUser[u.id]} />
            ))}
          </div>
          {filteredUsers.length === 0 && <p className="text-sm text-muted">{t('noData')}</p>}
        </div>
      ) : tab === 'projects' ? (
        <ProjectsTab projects={projects} milestones={milestones} users={users} onChanged={fetchDashboard} />
      ) : tab === 'milestones' ? (
        <MilestonesTab projects={projects} milestones={milestones} users={users} onChanged={fetchDashboard} />
      ) : tab === 'defenseAccess' ? (
        <DefenseAccessTab />
      ) : tab === 'studentRoster' ? (
        <StudentRosterTab key={rosterRefreshKey} />
      ) : tab === 'signoffs' ? (
        <PendingSignoffsWidget showEmptyState />
      ) : tab === 'statistics' ? (
        <CoordinatorStatisticsTab />
      ) : tab === 'archived' ? (
        <ArchivedProjectsTab />
      ) : (
        <FeedbackTab />
      )}

      <NewUserModal open={showNewUser} onClose={() => setShowNewUser(false)} onCreated={fetchDashboard} />
      <MergeUsersModal open={showMergeUsers} users={users} onClose={() => setShowMergeUsers(false)} onMerged={fetchDashboard} />
      {editingUser && (
        <EditUserModal key={editingUser.id} user={editingUser} onClose={() => setEditingUser(null)} onSaved={fetchDashboard} showProfileDetails />
      )}
      {activeModal === 'bulkImport' && (
        <BulkImportModal
          scope="admin"
          onClose={closeModal}
          onImported={() => {
            fetchDashboard();
            setRosterRefreshKey((k) => k + 1);
          }}
        />
      )}
      {activeModal === 'maintenance' && <MaintenanceModal onClose={closeModal} />}
      {activeModal === 'decisionRelay' && <DecisionRelayModal onClose={closeModal} />}
      {activeModal === 'enforce2fa' && <Enforce2FAModal onClose={closeModal} />}
      {activeModal === 'academicCalendar' && <AcademicCalendarModal onClose={closeModal} />}
      {activeModal === 'studentStatuses' && (
        <StudentStatusesModal
          onClose={() => {
            closeModal();
            fetchStatusConfig();
          }}
        />
      )}

      {tab === 'users' && (
        <div className="fixed start-0 end-0 bottom-0 z-30 border-t border-line bg-surface px-4 py-3 lg:start-64">
          <div className="mx-auto max-w-6xl">
            <button
              type="button"
              onClick={() => setShowNewUser(true)}
              className="w-full rounded-lg bg-primary py-3 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
            >
              + {lang === 'he' ? 'משתמש חדש' : 'New User'}
            </button>
          </div>
        </div>
      )}
    </DashboardShell>
  );
}

export default function AdminPanelPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">…</p>}>
      <AdminPanelContent />
    </Suspense>
  );
}


function OverviewTab({
  stats,
  projects,
  users,
  lockedUsers,
  lang,
}: {
  stats: { totalUsers: number; activeUsers: number; inactiveUsers: number; totalProjects: number; activeProjects: number; pendingMilestones: number };
  projects: AdminProjectRecord[];
  users: AdminUserRecord[];
  lockedUsers: Array<{ code: string; uid: string; email: string; displayName: string; ip: string; location: string; createdAt: string }>;
  lang: 'he' | 'en';
}) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="flex flex-col gap-6 lg:col-span-9">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <StatCard icon="👥" value={stats.totalUsers} label={lang === 'he' ? 'סה"כ משתמשים' : 'Total Users'} href="/admin/panel?tab=users" />
          <UploadedUsersCard lang={lang} />
          <StatCard icon="✅" value={stats.activeUsers} label={lang === 'he' ? 'פעילים' : 'Active'} tone="success" href="/admin/panel?tab=users" />
          <StatCard icon="💤" value={stats.inactiveUsers} label={lang === 'he' ? 'לא פעילים' : 'Inactive'} href="/admin/panel?tab=users" />
          <StatCard icon="🔒" value={lockedUsers.length} label={lang === 'he' ? 'חשבונות נעולים' : 'Locked Accounts'} tone={lockedUsers.length > 0 ? 'danger' : undefined} href="/admin/panel?tab=users" />
        </div>

        <div className="rounded-admin-lg border border-admin-outline-variant bg-admin-surface p-5">
          <h2 className="mb-4 text-sm font-semibold text-admin-on-surface">🎨 {lang === 'he' ? 'פרויקטים לפי פקולטה' : 'Projects by Faculty'}</h2>
          <div className="grid gap-3">
            {DISPLAYED_FACULTIES.map((id) => {
              const count = projects.filter((p) => p.facultyId === id).length;
              if (!count) return null;
              const color = getFacultyColor(id);
              return (
                <div key={id} className="flex items-center gap-3">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                  <span className="w-40 shrink-0 truncate text-sm text-admin-on-surface">{facultyLabel(id as FacultyId, lang)}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-admin-surface-container">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${(count / Math.max(projects.length, 1)) * 100}%`, backgroundColor: color }}
                    />
                  </div>
                  <span className="w-6 shrink-0 text-end text-sm text-admin-on-surface-variant">{count}</span>
                </div>
              );
            })}
            {projects.length === 0 && <p className="text-sm text-admin-on-surface-variant">{lang === 'he' ? 'אין פרויקטים עדיין' : 'No projects yet'}</p>}
          </div>
        </div>

        <UsersByFacultyCard users={users} lang={lang} />

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-2">
          <StatCard icon="📁" value={stats.totalProjects} label={lang === 'he' ? 'פרויקטים' : 'Projects'} href="/admin/panel?tab=projects" />
          <StatCard icon="🔥" value={stats.activeProjects} label={lang === 'he' ? 'פעילים' : 'In Progress'} href="/admin/panel?tab=projects" />
        </div>
      </div>

      <div className="lg:col-span-3">
        <RolePermissionsCard users={users} lockedUsers={lockedUsers} lang={lang} />
        <SystemHealthCard lang={lang} />
      </div>
    </div>
  );
}

/** Students on the uploaded roster vs. how many of them signed up. */
function UploadedUsersCard({ lang }: { lang: 'he' | 'en' }) {
  const [counts, setCounts] = useState<{ uploaded: number; registered: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiClient.getStudentRosterStats().then((r) => !cancelled && setCounts(r)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <StatCard
      icon="📋"
      value={counts?.uploaded ?? 0}
      label={lang === 'he' ? 'משתמשים שהועלו' : 'Uploaded users'}
      sub={counts ? (lang === 'he' ? `${counts.registered} התחברו · ${counts.uploaded - counts.registered} עוד לא` : `${counts.registered} signed in · ${counts.uploaded - counts.registered} not yet`) : undefined}
      href="/admin/panel?tab=studentRoster"
    />
  );
}

function StatCard({ icon, value, label, tone, href, sub }: { icon: string; value: number; label: string; tone?: 'success' | 'danger'; href?: string; sub?: string }) {
  const valueCls = tone === 'success' ? 'text-[#059669]' : tone === 'danger' ? 'text-admin-error' : 'text-admin-on-surface';
  const content = (
    <>
      <span className="mb-2 text-[28px] leading-none">{icon}</span>
      <span className={`text-3xl font-semibold leading-none ${valueCls}`}>{value}</span>
      <span className="mt-1 text-[11px] font-medium uppercase tracking-wider text-admin-on-surface-variant">{label}</span>
      {sub && <span className="mt-0.5 text-[11px] text-admin-on-surface-variant">{sub}</span>}
    </>
  );
  const cls = 'flex flex-col items-center justify-center rounded-admin-lg border border-admin-outline-variant bg-admin-surface p-4 text-center transition-colors hover:border-admin-primary-container';
  return href ? (
    <Link href={href} className={cls}>
      {content}
    </Link>
  ) : (
    <div className={cls}>{content}</div>
  );
}
