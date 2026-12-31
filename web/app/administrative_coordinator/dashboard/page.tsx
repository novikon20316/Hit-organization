'use client';

// app/administrative_coordinator/dashboard/page.tsx
// Ported from mobile/app/administrative_coordinator/administrative_coordinator_dashboard.tsx.
// Dropped: the "View" button that routed to /admin/panel?groupId=... — that
// page is system_admin-gated (this role would just get redirected away) and
// never reads a groupId param anyway, so it was a dead link on mobile too.
//
// useSearchParams() forces this static route into client-side rendering at
// the Suspense boundary during prerendering (Next.js requirement) — wrapped
// below so the rest of the app shell can still be prerendered (see the same
// fix applied to coordinator/home, faculty_admin/dashboard, etc.).

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { defenseModeIcon, defenseModeLabel, resolveDefenseMode, showsDefensePlace } from '@/lib/defenseDisplay';
import { useSearchParams } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { getFacultyColor } from '@/lib/facultyColors';
import type { AppRole } from '@/lib/roles';
import { withinCoordinatorScope, CS_MASTERS_SCOPE } from '@/lib/permissions';
import { BulkDueDateModal } from '@/components/BulkDueDateModal';
import { PendingSignoffsWidget } from '@/components/dashboard/PendingSignoffsWidget';
import { SendExaminerModal } from './SendExaminerModal';
import { DefenseLogisticsModal } from './DefenseLogisticsModal';
import { NewProjectModal } from './NewProjectModal';
import { StudentsReportTab } from './StudentsReportTab';
import { GradeOverridesTab } from './GradeOverridesTab';
import { ThesisOpinionsSection } from './ThesisOpinionsSection';
import { CommitteeConflictsTab } from './CommitteeConflictsTab';
import { SeminarsTab } from './SeminarsTab';
import { UngradedCsMastersTab } from '@/components/students/UngradedCsMastersTab';
import { StudentsListTab } from '@/components/students/StudentsListTab';
import { StaffMilestoneFilesButton } from '@/components/StaffMilestoneFilesButton';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import {
  GROUPS_TAB_FIELD_GUIDE, GROUPS_TAB_GUIDE_KEY,
  STUDENTS_REPORT_TAB_FIELD_GUIDE, STUDENTS_REPORT_TAB_GUIDE_KEY,
  USERS_TAB_FIELD_GUIDE, USERS_TAB_GUIDE_KEY,
  OVERRIDES_TAB_FIELD_GUIDE, OVERRIDES_TAB_GUIDE_KEY,
  UNGRADED_TAB_FIELD_GUIDE, UNGRADED_TAB_GUIDE_KEY,
} from './fieldGuide';
import { CoordinatorStatisticsTab } from '@/components/dashboard/CoordinatorStatisticsTab';
import { StudentContactModal, type ContactMember } from './StudentContactModal';
import { StudentProgressTable, useStudentTable, type StatusFilter } from '@/components/students/StudentProgressTable';
import { StudentEditModal } from './StudentEditModal';
import { UnsavedChangesGuard } from '@/lib/unsavedChanges';
import { MilestoneFilePanel } from '@/components/MilestoneFilePanel';
import { downloadFile, fileNameFromUrl } from '@/lib/fileClickPreview';
import type { ProjectGroup, MemberMilestoneGrade } from './types';
import { NumberDetailsModal } from '@/components/dashboard/NumberDetailsModal';
import { coordinatorCardRows, COORDINATOR_CARD_EXTRA, type CoordinatorCard } from './cardRows';
import { MILESTONE_LABEL as MILESTONE_TYPE_LABEL } from '@/app/coordinator/home/types';
import { milestoneDisplayName } from '@/lib/milestoneLabel';
import { STATUS_CONFIG, STATUS_LABEL, type MilestoneStatus } from '@/app/student/home/types';
import { nameMatches, contactMatches } from '@/lib/personName';
import { supervisorsText, yearSemesterText } from '@/lib/projectCardInfo';

const ADMIN_COORDINATOR_ROLES: AppRole[] = ['administrative_secretary', 'system_admin'];

const CARD_TITLE: Record<CoordinatorCard, { he: string; en: string }> = {
  students: { he: 'סטודנטים', en: 'Students' },
  active: { he: 'פעילות', en: 'Active' },
  defenses: { he: 'הגנות מתוכננות', en: 'Defenses' },
  overdue: { he: 'באיחור', en: 'Overdue' },
  stuck: { he: 'תקועים (מעל 30 יום בשלב)', en: 'Stuck (30+ days in stage)' },
};

// Was a hardcoded 3-bucket (done/submitted/else) scheme that had no idea
// about the defense-panel statuses (examiners_assigned, awaiting_defense_date,
// etc.) — every one of those fell into the generic "else" bucket and rendered
// identically to a milestone nobody had touched yet, which is exactly why an
// examiner-assigned defense milestone never stood out here. Now reuses the
// same STATUS_CONFIG/STATUS_LABEL the student dashboard and MilestoneTimeline
// already use, so every screen agrees on what each status looks like.
function gradeStatusColor(m: MemberMilestoneGrade): string {
  return STATUS_CONFIG[m.status as MilestoneStatus]?.color ?? '#8899BB';
}

function gradeStatusLabel(m: MemberMilestoneGrade, lang: 'he' | 'en'): string {
  if (m.finalGrade !== null) {
    // gradeApproved is only written by the final-grade sign-off chains (head
    // of school / thesis exam); an ordinary milestone finishes as
    // coordinator_approved/completed and never carries it, so those finished
    // steps wrongly read "not yet approved" here.
    const isApproved = m.gradeApproved || isMilestoneDone(m.status);
    const approved = isApproved ? (lang === 'he' ? 'מאושר' : 'Approved') : lang === 'he' ? 'טרם אושר' : 'Not yet approved';
    return `${m.finalGrade} · ${approved}`;
  }
  return STATUS_LABEL[m.status as MilestoneStatus]?.[lang] ?? (lang === 'he' ? 'טרם הוגש' : 'Not submitted yet');
}

// 0 for a missing/unparseable date, so those land at the end of a
// newest-first sort instead of throwing it off with NaN.
function createdAtMs(g: ProjectGroup): number {
  const t = g.createdAt ? Date.parse(g.createdAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

function isMilestoneDone(status: string): boolean {
  return status === 'coordinator_approved' || status === 'completed';
}

// Per-student stepper shown under the student's name on the project card, so
// a group with several students each gets its own at-a-glance progress
// readout without opening the "Grades" section below or hovering anything —
// a first cut of this used a hover-only tooltip on a row of plain dots, but
// that wasn't legible enough for the coordinator using it, so every step now
// prints its milestone name and status directly underneath the circle.
// Mirrors the circle-stepper styling in coordinator/home/InProgressTab.tsx
// (done = filled green check, current = filled status color, future =
// outlined).
function MilestoneMiniProgress({
  milestones,
  memberName,
  lang,
  onOpenFile,
}: {
  milestones: MemberMilestoneGrade[];
  memberName: string;
  lang: 'he' | 'en';
  onOpenFile: (payload: { title: string; subtitle: string; submissionNote: string; fileUrls: string[] }) => void;
}) {
  // Which step's file chips are currently unfolded underneath the stepper —
  // one at a time, per member (this component is instantiated once per
  // member row, so expanding one member's step never affects another's).
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

  if (milestones.length === 0) {
    return <p className="text-[11px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'לא נוצרו אבני דרך' : 'No milestones yet'}</p>;
  }
  const firstIncompleteIdx = milestones.findIndex((m) => !isMilestoneDone(m.status));
  const expanded = expandedIdx !== null ? milestones[expandedIdx] : null;
  return (
    <div>
      <div className="flex flex-wrap items-start gap-y-2">
        {milestones.map((m, idx) => {
          const done = isMilestoneDone(m.status);
          const isCurrent = !done && firstIncompleteIdx !== -1 && idx === firstIncompleteIdx;
          const isFuture = !done && !isCurrent;
          const color = done ? '#10B981' : gradeStatusColor(m);
          return (
            <div key={idx} className="flex items-start">
              <button
                type="button"
                onClick={() => setExpandedIdx((prev) => (prev === idx ? null : idx))}
                className="flex w-[78px] shrink-0 flex-col items-center text-center hover:opacity-80"
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                    isFuture ? 'border-2 bg-administrative-coordinator-surface-container-lowest' : 'text-white'
                  } ${expandedIdx === idx ? 'ring-2 ring-offset-1 ring-administrative-coordinator-primary' : ''}`}
                  style={isFuture ? { borderColor: color, color } : { backgroundColor: color }}
                >
                  {done ? '✓' : idx + 1}
                </span>
                <span className={`mt-1 text-[10px] leading-tight text-administrative-coordinator-on-surface ${isCurrent ? 'font-bold' : 'font-medium'}`}>
                  {milestoneDisplayName(m, lang, MILESTONE_TYPE_LABEL)}
                </span>
                <span className="text-[9px] font-semibold leading-tight" style={{ color }}>
                  {gradeStatusLabel(m, lang)}
                </span>
              </button>
              {idx < milestones.length - 1 && (
                <span
                  className="mt-3 h-px w-3 shrink-0"
                  style={{ backgroundColor: firstIncompleteIdx === -1 || idx < firstIncompleteIdx ? '#10B981' : '#D8DCE6' }}
                />
              )}
            </div>
          );
        })}
      </div>

      {expanded && (
        <div className="mt-1.5 rounded-lg bg-administrative-coordinator-surface-container-low p-2">
          {expanded.examinerNames.length > 0 && (
            <p className="mb-1.5 text-[11px] text-administrative-coordinator-on-surface">
              👥 {expanded.examinerNames.join(', ')}
            </p>
          )}
          {expanded.fileUrls.length === 0 ? (
            <p className="text-[11px] text-administrative-coordinator-on-surface-variant">{lang === 'he' ? 'לא הוגשו קבצים' : 'No files submitted'}</p>
          ) : (
            <div className="flex flex-wrap gap-1">
              {expanded.fileUrls.map((url, i) => {
                const fileName = fileNameFromUrl(url, i, lang);
                return (
                  <span key={i} className="flex items-center overflow-hidden rounded-md border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest text-[10px] text-administrative-coordinator-on-surface">
                    {/* Same split as the Grades section's file chips below —
                        clicking the name always previews, the separate ⬇
                        button always downloads. */}
                    <button
                      type="button"
                      title={lang === 'he' ? 'תצוגה מקדימה' : 'Preview'}
                      onClick={() =>
                        onOpenFile({
                          title: milestoneDisplayName(expanded, lang, MILESTONE_TYPE_LABEL),
                          subtitle: memberName,
                          submissionNote: expanded.submissionNote,
                          fileUrls: expanded.fileUrls,
                        })
                      }
                      className="flex items-center gap-1 px-1.5 py-0.5 hover:text-administrative-coordinator-primary"
                    >
                      📄 <span className="max-w-[8rem] truncate">{fileName}</span>
                    </button>
                    <button
                      type="button"
                      title={lang === 'he' ? 'הורדה' : 'Download'}
                      onClick={() => downloadFile(url, fileName)}
                      className="border-s border-administrative-coordinator-outline-variant px-1.5 py-0.5 text-administrative-coordinator-on-surface-variant hover:text-administrative-coordinator-primary"
                    >
                      ⬇
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AdministrativeCoordinatorDashboardContent() {
  const { loading: guardLoading, isAllowed, userData } = useRequireRole(ADMIN_COORDINATOR_ROLES);
  const { firebaseUser, activeRole } = useAuth();
  // "Students Without a Grade Average" only ever lists computer_science
  // master's students (UngradedCsMastersTab.tsx) — an administrative
  // coordinator scoped to a different faculty/major (e.g. data_science) has
  // no business with that population. The sidebar link is already hidden for
  // her (navSections.ts's `visible`), but this re-checks server-equivalent
  // scope here too so a direct/typed ?tab=ungraded URL can't bypass it.
  const canSeeUngraded = withinCoordinatorScope(userData, CS_MASTERS_SCOPE);
  // "Replace Committee Member" only makes sense for a coordinator narrowed
  // to a specific major (a whole-faculty coordinator has no single
  // committee this feature could scope its conflict list to) — see
  // scopeAuthorization.ts's isStudentWithinStaffScope for the same
  // "empty scope means no narrowing, not 'everything'" reasoning school_head
  // uses. Mirrors the sidebar's own `visible` gate (navSections.ts).
  const canSeeCommitteeConflicts = (userData?.coordinatorScopes ?? []).some((s) => s.major);
  // Faculty/major restriction for the "Add Student" form (NewUserModal's
  // `scope.allowedScopes`) — mirrors withinCoordinatorScope's own fallback
  // (facultyId-only lock when no coordinatorScopes are configured) so the
  // picker never offers a faculty/major the server would reject anyway.
  const coordinatorAllowedScopes = useMemo(() => {
    if (userData?.coordinatorScopes?.length) {
      const byFaculty = new Map<string, Set<string> | null>();
      for (const scope of userData.coordinatorScopes) {
        if (!scope.major) {
          byFaculty.set(scope.facultyId, null); // null = every major allowed
        } else if (byFaculty.get(scope.facultyId) !== null) {
          const set = byFaculty.get(scope.facultyId) ?? new Set<string>();
          set.add(scope.major);
          byFaculty.set(scope.facultyId, set);
        }
      }
      return [...byFaculty.entries()].map(([facultyId, majors]) => ({ facultyId, ...(majors ? { majors: [...majors] } : {}) }));
    }
    if (userData?.facultyId && userData.facultyId !== 'all') {
      return [{ facultyId: userData.facultyId }];
    }
    return undefined;
  }, [userData]);
  const { lang, t } = useLanguage();
  const searchParams = useSearchParams();

  // The URL's `?tab=` is the single source of truth for which tab is open —
  // no separate mirrored state — so that the sidebar's links (e.g.
  // /administrative_coordinator/dashboard?tab=students) actually switch
  // tabs even when this page is already mounted, and browser back/forward
  // works too. Also lets the student-detail page's back link (?tab=students)
  // land back on the Students Report tab instead of always resetting to
  // Groups.
  const paramTab = searchParams.get('tab');
  const activeTab: 'groups' | 'students' | 'overrides' | 'statistics' | 'ungraded' | 'users' | 'committeeConflicts' | 'seminars' =
    paramTab === 'students' || paramTab === 'overrides' || paramTab === 'statistics' || paramTab === 'users'
      || (paramTab === 'ungraded' && canSeeUngraded)
      || (paramTab === 'committeeConflicts' && canSeeCommitteeConflicts)
      || (paramTab === 'seminars' && canSeeUngraded)
      ? paramTab
      : 'groups';
  const [facultyId, setFacultyId] = useState('');
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [stats, setStats] = useState({ totalGroups: 0, activeGroups: 0, scheduledDefenses: 0, overdueGroups: 0, stuckGroups: 0 });
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [noScopeAssigned, setNoScopeAssigned] = useState(false);

  // The number card whose list is open.
  const [openCard, setOpenCard] = useState<CoordinatorCard | null>(null);
  const [search, setSearch] = useState('');
  const [filterTrack, setFilterTrack] = useState<'all' | 'bachelor_project' | 'masters_project'>('all');
  const [filterOverdue, setFilterOverdue] = useState(false);
  const [expandedGrades, setExpandedGrades] = useState<Record<string, boolean>>({});
  // Project Groups tab: supervisor list → drill into that supervisor's own
  // groups, instead of one flat list of every project at once. Grouped by
  // supervisorId when present (two supervisors can share a display name);
  // falls back to a name-keyed bucket for legacy/unassigned projects with
  // no supervisorId at all.
  // Kept in the URL too (view= / supervisor=), so Back from a student page
  // returns to the same supervisor's list.
  const [viewingSupervisorKey, setViewingSupervisorKeyState] = useState<string | null>(() => searchParams.get('supervisor'));
  const [supervisorSearch, setSupervisorSearch] = useState('');

  const [examinerModalGroup, setExaminerModalGroup] = useState<ProjectGroup | null>(null);
  const [defenseModalGroup, setDefenseModalGroup] = useState<ProjectGroup | null>(null);
  const [showBulkDueDate, setShowBulkDueDate] = useState(false);
  const [showNewProject, setShowNewProject] = useState(false);
  const [contactMember, setContactMember] = useState<ContactMember | null>(null);
  // Landing view: one row per student (default) or browse by supervisor.
  const [groupsView, setGroupsViewState] = useState<'students' | 'supervisors'>(() => (searchParams.get('view') === 'supervisors' || searchParams.get('supervisor') ? 'supervisors' : 'students'));
  const syncGroupsUrl = (view: 'students' | 'supervisors', supervisor: string | null) => {
    const params = new URLSearchParams(window.location.search);
    params.set('tab', 'groups');
    params.set('view', view);
    if (supervisor) params.set('supervisor', supervisor); else params.delete('supervisor');
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params.toString()}`);
  };
  const setGroupsView = (view: 'students' | 'supervisors') => { setGroupsViewState(view); syncGroupsUrl(view, null); };
  const setViewingSupervisorKey = (key: string | null) => { setViewingSupervisorKeyState(key); syncGroupsUrl('supervisors', key); };
  /** Where a student page opened from here goes back to. */
  const studentReturn = (): { from: string; label: string } => ({
    from: `${window.location.pathname}${window.location.search}`,
    label: viewingSupervisorKey
      ? (lang === 'he' ? `הסטודנטים של ${supervisorSummaries.find((x) => x.key === viewingSupervisorKey)?.name ?? ''}` : `${supervisorSummaries.find((x) => x.key === viewingSupervisorKey)?.name ?? ''}'s students`)
      : (lang === 'he' ? 'רשימת הסטודנטים' : 'the students list'),
  });
  const [editingStudentId, setEditingStudentId] = useState<string | null>(null);
  const studentTable = useStudentTable('administrative_secretary', isAllowed && activeTab === 'groups' && groupsView === 'students');
  const [studentStatusFilter, setStudentStatusFilter] = useState<StatusFilter>('all');
  const [filePreviewFor, setFilePreviewFor] = useState<{ title: string; subtitle: string; submissionNote: string; fileUrls: string[] } | null>(null);

  const fetchDashboard = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      const data = await apiClient.getProjectCoordinatorDashboard(firebaseUser.uid);
      setFacultyId(data.facultyId ?? '');
      setGroups((data.groups ?? []) as ProjectGroup[]);
      setStats({ stuckGroups: 0, ...(data.stats ?? { totalGroups: 0, activeGroups: 0, scheduledDefenses: 0, overdueGroups: 0 }) });
      setNoScopeAssigned(!!data.noScopeAssigned);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data');
    } finally {
      setLoadingData(false);
    }
  }, [firebaseUser, lang]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState calls happen after the awaited network call resolves, not synchronously in this effect
    if (isAllowed) fetchDashboard();
  }, [isAllowed, fetchDashboard]);

  // Defense examiners / agreed date / logistics changed (by anyone, incl.
  // date matching completing on its own) — see
  // hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => { if (isAllowed) fetchDashboard(); });

  const supervisorKey = (g: ProjectGroup) => g.supervisorId ?? `name:${g.supervisorName}`;

  // Newest first, everywhere on this tab: a supervisor ranks by their most
  // recently created project, and their own projects list newest-to-oldest.
  // Legacy projects with no createdAt sort last; ties fall back to name.
  const supervisorSummaries = useMemo(() => {
    const map = new Map<string, { key: string; name: string; projectCount: number; overdueCount: number; latestCreatedAt: number }>();
    groups.forEach((g) => {
      const key = supervisorKey(g);
      const created = createdAtMs(g);
      const existing = map.get(key);
      if (existing) {
        existing.projectCount++;
        if (g.isOverdue) existing.overdueCount++;
        existing.latestCreatedAt = Math.max(existing.latestCreatedAt, created);
      } else {
        map.set(key, { key, name: g.supervisorName, projectCount: 1, overdueCount: g.isOverdue ? 1 : 0, latestCreatedAt: created });
      }
    });
    return [...map.values()].sort((a, b) => b.latestCreatedAt - a.latestCreatedAt || a.name.localeCompare(b.name));
  }, [groups]);

  const filteredSupervisors = useMemo(() => {
    const q = supervisorSearch.trim().toLowerCase();
    return !q ? supervisorSummaries : supervisorSummaries.filter((s) => nameMatches(s.name, q));
  }, [supervisorSummaries, supervisorSearch]);

  const viewingSupervisor = supervisorSummaries.find((s) => s.key === viewingSupervisorKey) ?? null;

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups
      .filter((g) => !viewingSupervisorKey || supervisorKey(g) === viewingSupervisorKey)
      .filter((g) => {
        const matchesSearch = !q || nameMatches(g.projectTitle, q) || nameMatches(g.supervisorName, q) || g.members.some((m) => nameMatches(m.name, q));
        const matchesTrack = filterTrack === 'all' || g.trackType === filterTrack;
        const matchesOverdue = !filterOverdue || g.isOverdue;
        return matchesSearch && matchesTrack && matchesOverdue;
      })
      .sort((a, b) => createdAtMs(b) - createdAtMs(a));
  }, [groups, search, filterTrack, filterOverdue, viewingSupervisorKey]);

  const facultyColor = getFacultyColor(facultyId);
  const studentCount = useMemo(() => new Set(groups.flatMap((g) => g.members.map((m) => m.uid))).size, [groups]);

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      // ADMIN_COORDINATOR_ROLES above is only administrative_secretary +
      // system_admin — the title must say which one is actually looking,
      // not always claim "Administrative Coordinator" (that misled a
      // system_admin into thinking their own role had changed — same class
      // of bug fixed on the sidebar in app/administrative_coordinator/layout.tsx).
      title={
        activeRole === 'system_admin'
          ? (lang === 'he' ? 'לוח בקרה — תצוגת רכזת אדמיניסטרטיבית (מנהל מערכת)' : 'Administrative Coordinator View (System Admin)')
          : (lang === 'he' ? 'לוח בקרה — רכזת אדמיניסטרטיבית' : 'Administrative Coordinator Dashboard')
      }
      subtitle={lang === 'he' ? 'סטודנטים, פרויקטים, הגנות ובוחנים חיצוניים' : 'Students, projects, defenses, and external examiners'}
      showBackButton={activeTab !== 'groups'}
    >
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {/* Students, not groups: in one-student programs (e.g. CS M.Sc.)
            "34 groups" read wrong. Groups are added only when they differ. */}
        <StatCard
          value={studentCount}
          label={lang === 'he'
            ? `סטודנטים${studentCount !== stats.totalGroups ? ` (${stats.totalGroups} קבוצות)` : ''}`
            : `Students${studentCount !== stats.totalGroups ? ` (${stats.totalGroups} groups)` : ''}`}
          color={facultyColor}
          onClick={() => setOpenCard('students')}
        />
        <StatCard value={stats.activeGroups} label={lang === 'he' ? 'פעילות' : 'Active'} color="var(--success)" onClick={() => setOpenCard('active')} />
        <StatCard value={stats.scheduledDefenses} label={lang === 'he' ? 'הגנות מתוכננות' : 'Defenses'} color="#3E6C8C" onClick={() => setOpenCard('defenses')} />
        <StatCard value={stats.overdueGroups} label={lang === 'he' ? 'באיחור' : 'Overdue'} color="var(--danger)" onClick={() => setOpenCard('overdue')} />
        {/* Over 30 days in the current stage, due date or not — the heads' "stuck". */}
        <StatCard value={stats.stuckGroups} label={lang === 'he' ? 'תקועים (מעל 30 יום בשלב)' : 'Stuck (30+ days in stage)'} color="#B45309" onClick={() => setOpenCard('stuck')} />
      </div>
      {openCard && (
        <NumberDetailsModal
          title={CARD_TITLE[openCard][lang]}
          rows={coordinatorCardRows(groups, openCard, lang)}
          extraLabel={COORDINATOR_CARD_EXTRA[openCard]?.[lang]}
          studentHref={(uid) => {
            const back = studentReturn();
            return `/administrative_coordinator/dashboard/students/${uid}?from=${encodeURIComponent(back.from)}&fromLabel=${encodeURIComponent(activeTab === 'groups' ? back.label : (lang === 'he' ? 'לוח הבקרה' : 'the dashboard'))}`;
          }}
          onClose={() => setOpenCard(null)}
        />
      )}

      <PendingSignoffsWidget />

      {activeTab === 'overrides' ? (
        <div data-field-guide-id="overrideList">
          <FieldGuideOverlay guideKey={OVERRIDES_TAB_GUIDE_KEY} steps={OVERRIDES_TAB_FIELD_GUIDE} />
          <GradeOverridesTab />
          <ThesisOpinionsSection />
        </div>
      ) : activeTab === 'committeeConflicts' ? (
        <CommitteeConflictsTab />
      ) : activeTab === 'seminars' ? (
        <SeminarsTab />
      ) : activeTab === 'students' ? (
        <div data-field-guide-id="reportList">
          <FieldGuideOverlay guideKey={STUDENTS_REPORT_TAB_GUIDE_KEY} steps={STUDENTS_REPORT_TAB_FIELD_GUIDE} />
          <StudentsReportTab enableMessaging />
        </div>
      ) : activeTab === 'users' ? (
        <div data-field-guide-id="userList">
          <FieldGuideOverlay guideKey={USERS_TAB_GUIDE_KEY} steps={USERS_TAB_FIELD_GUIDE} />
          <StudentsListTab enablePasswordReset canManageStudents coordinatorAllowedScopes={coordinatorAllowedScopes} />
        </div>
      ) : activeTab === 'statistics' ? (
        <CoordinatorStatisticsTab showCreditPoints={false} />
      ) : activeTab === 'ungraded' ? (
        <div data-field-guide-id="ungradedList">
          <FieldGuideOverlay guideKey={UNGRADED_TAB_GUIDE_KEY} steps={UNGRADED_TAB_FIELD_GUIDE} />
          <UngradedCsMastersTab />
        </div>
      ) : (
        <div data-field-guide-id="groupList">
        <FieldGuideOverlay guideKey={GROUPS_TAB_GUIDE_KEY} steps={GROUPS_TAB_FIELD_GUIDE} />
        <>
      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}

      {!loadingData && noScopeAssigned && (
        <p className="mb-4 rounded-md bg-[#FBF3E3] px-3 py-2 text-sm text-accent">
          {lang === 'he'
            ? 'לא הוקצה לך עדיין תחום אחריות (פקולטה/תואר). פנה/י למנהל המערכת כדי להקצות לך תואר.'
            : 'No degree has been assigned to your account yet — ask your system_admin to assign one via Coordinator Scope.'}
        </p>
      )}

      {loadingData ? (
        <p className="text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowNewProject(true)}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
            >
              📁 {lang === 'he' ? 'פרסום פרויקט חדש' : 'Post New Project'}
            </button>
            <button
              type="button"
              onClick={() => setShowBulkDueDate(true)}
              className="rounded-lg border border-accent bg-[#FBF3E3] px-4 py-2 text-sm font-semibold text-accent"
            >
              📅 {lang === 'he' ? 'עדכון תאריכי יעד מרוכז' : 'Bulk Update Due Dates'}
            </button>
          </div>

          <div className="mb-3 inline-flex rounded-full border border-line bg-surface p-0.5" role="group" aria-label={lang === 'he' ? 'תצוגה' : 'View'}>
            {([['students', '👤', 'לפי סטודנט', 'By student'], ['supervisors', '👨‍🏫', 'לפי מנחה', 'By supervisor']] as const).map(([key, icon, heLabel, enLabel]) => (
              <button
                key={key}
                type="button"
                aria-pressed={groupsView === key}
                onClick={() => { setGroupsView(key); setViewingSupervisorKeyState(null); }}
                className={`rounded-full px-3 py-1.5 text-xs font-medium ${groupsView === key ? 'bg-primary text-primary-ink' : 'text-ink'}`}
              >
                {icon} {lang === 'he' ? heLabel : enLabel}
              </button>
            ))}
          </div>

          {groupsView === 'students' ? (
            // The same table the graduate school head's home shows.
            studentTable.rows ? (
              <StudentProgressTable
                rows={studentTable.rows}
                status={studentStatusFilter}
                onStatusChange={setStudentStatusFilter}
                onEdit={setEditingStudentId}
                studentHref={(uid) => `/administrative_coordinator/dashboard/students/${uid}?from=${encodeURIComponent('/administrative_coordinator/dashboard?tab=groups&view=students')}&fromLabel=${encodeURIComponent(lang === 'he' ? 'רשימת הסטודנטים' : 'the students list')}`}
              />
            ) : studentTable.failed ? (
              <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{lang === 'he' ? 'טעינת הסטודנטים נכשלה' : 'Failed to load students'}</p>
            ) : (
              <p className="text-sm text-muted" role="status">{t('loading')}</p>
            )
          ) : !viewingSupervisorKey ? (
            <>
              <input
                value={supervisorSearch}
                onChange={(e) => setSupervisorSearch(e.target.value)}
                placeholder={lang === 'he' ? 'חיפוש מנחה...' : 'Search supervisor...'}
                className="mb-3 w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
              />

              {/* Supervisor list — click a supervisor to drill into their
                  own project groups below, instead of one flat list of
                  everyone's. */}
              <div className="grid gap-3 sm:grid-cols-2">
                {filteredSupervisors.map((sv) => (
                  <button
                    key={sv.key}
                    type="button"
                    onClick={() => setViewingSupervisorKey(sv.key)}
                    className="role-rail rounded-[var(--radius)] border border-line bg-surface p-4 text-start hover:border-primary"
                    style={{ '--rail-color': sv.overdueCount > 0 ? 'var(--danger)' : facultyColor } as React.CSSProperties}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-semibold text-ink">👨‍🏫 {sv.name}</p>
                      {sv.overdueCount > 0 && <span className="shrink-0 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">⚠️ {sv.overdueCount}</span>}
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      📁 {sv.projectCount} {lang === 'he' ? 'פרויקטים/תזות' : sv.projectCount === 1 ? 'project/thesis' : 'projects/theses'}
                    </p>
                  </button>
                ))}
                {filteredSupervisors.length === 0 && <p className="text-sm text-muted">📭 {lang === 'he' ? 'אין מנחים להצגה' : 'No supervisors to show'}</p>}
              </div>
            </>
          ) : (
          <>
          <button
            type="button"
            onClick={() => setViewingSupervisorKey(null)}
            className="mb-3 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
          >
            {lang === 'he' ? '← חזרה למנחים' : '← Back to supervisors'}
          </button>
          <p className="mb-3 text-sm font-semibold text-ink">👨‍🏫 {viewingSupervisor?.name}</p>

          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="mb-3 w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
          />
          <div className="mb-4 flex flex-wrap gap-1.5">
            {(['all', 'bachelor_project', 'masters_project'] as const).map((track) => (
              <button
                key={track}
                type="button"
                onClick={() => setFilterTrack(track)}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                  filterTrack === track ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'
                }`}
              >
                {track === 'all' ? t('all') : track === 'bachelor_project' ? t('trackBachelorProject') : t('trackMastersProject')}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setFilterOverdue((v) => !v)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                filterOverdue ? 'border-danger bg-danger text-white' : 'border-line bg-surface text-ink'
              }`}
            >
              ⚠️ {lang === 'he' ? 'באיחור' : 'Overdue'}
            </button>
          </div>

          <div className="grid gap-3">
            {filteredGroups.map((group) => (
              <div
                key={group.id}
                className="role-rail rounded-[var(--radius)] border border-line bg-surface p-4"
                style={{ '--rail-color': group.isOverdue ? 'var(--danger)' : facultyColor } as React.CSSProperties}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-ink">{group.projectTitle}</p>
                  {group.isOverdue && <span className="shrink-0 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-medium text-danger">⚠️ {t('overdue')}</span>}
                  {group.isStuck && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">⏳ {lang === 'he' ? `תקוע ${group.daysInStage} ימים` : `Stuck ${group.daysInStage} days`}</span>}
                </div>
                <p className="mt-1 text-xs text-muted">{supervisorsText(group.supervisorNames, group.supervisorName === 'Unassigned' ? null : group.supervisorName, lang)}</p>
                <p className="mt-0.5 text-xs text-muted">{yearSemesterText(group.academicYear, group.semester, lang)}</p>
                <div className="mt-1 grid gap-1">
                  {group.members.map((m) => (
                    <div key={m.uid} className="grid gap-1.5 rounded-lg bg-paper p-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setContactMember({ uid: m.uid, name: m.name, email: m.email, phoneNumber: m.phoneNumber });
                        }}
                        className="w-fit truncate text-xs font-semibold text-ink underline hover:text-primary"
                      >
                        👤 {m.name}
                      </button>
                      <MilestoneMiniProgress milestones={m.milestones} memberName={m.name} lang={lang} onOpenFile={setFilePreviewFor} />
                    </div>
                  ))}
                </div>

                <div className="mt-2 flex items-center justify-between">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${group.trackType === 'bachelor_project' ? 'bg-[#E9F0F5] text-[#3E6C8C]' : 'bg-[#EFEBF6] text-[#6E5A99]'}`}>
                    {group.trackType === 'bachelor_project' ? t('trackBachelorProject') : t('trackMastersProject')}
                  </span>
                  <span className="text-xs text-muted">📍 {group.currentMilestone}</span>
                </div>

                {group.defenseDate ? (
                  <p className="mt-2 rounded-lg bg-paper px-2.5 py-1.5 text-xs font-medium text-ink">
                    🛡 {t('defenseDate')} {new Date(group.defenseDate).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}
                    {group.defenseTime ? ` · ${group.defenseTime}` : ''}
                    {showsDefensePlace(group) && group.defenseRoom ? ` · ${group.defenseRoom}` : ''}
                    {group.defenseTime ? ` · ${defenseModeIcon(resolveDefenseMode(group))} ${defenseModeLabel(resolveDefenseMode(group), lang)}` : ''}
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-muted">📅 {t('defenseNotScheduled')}</p>
                )}

                <button
                  type="button"
                  onClick={() => setExpandedGrades((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
                  className="mt-2 flex w-full items-center justify-between rounded-lg bg-paper px-2.5 py-1.5 text-xs font-medium text-ink"
                >
                  <span>🎓 {lang === 'he' ? 'ציונים' : 'Grades'}</span>
                  <span className="text-muted">{expandedGrades[group.id] ? '▲' : '▼'}</span>
                </button>

                {expandedGrades[group.id] && (
                  <div className="mt-1.5 grid gap-2 rounded-lg bg-paper p-2.5">
                    {group.members.length === 0 && (
                      <p className="text-xs text-muted">{lang === 'he' ? 'אין סטודנטים בקבוצה זו' : 'No students in this group'}</p>
                    )}
                    {group.members.map((member) => (
                      <div key={member.uid}>
                        <p className="text-xs font-semibold text-ink">{member.name}</p>
                        {member.milestones.length === 0 ? (
                          <p className="text-xs text-muted">{lang === 'he' ? 'לא נוצרו אבני דרך' : 'No milestones yet'}</p>
                        ) : (
                          member.milestones.map((m, mIdx) => (
                            <div
                              key={mIdx}
                              className={`py-1 text-xs ${mIdx < member.milestones.length - 1 ? 'border-b border-line' : ''}`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-muted">{milestoneDisplayName(m, lang, MILESTONE_TYPE_LABEL)}</span>
                                <span className="font-semibold" style={{ color: gradeStatusColor(m) }}>
                                  {gradeStatusLabel(m, lang)}
                                </span>
                              </div>
                              {m.examinerNames.length > 0 && (
                                <p className="mt-0.5 text-[11px] text-muted">👥 {m.examinerNames.join(', ')}</p>
                              )}
                              {m.id && <StaffMilestoneFilesButton milestoneId={m.id} onUploaded={fetchDashboard} className="mt-1" />}
                              {m.fileUrls.length > 0 && (
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {m.fileUrls.map((url, i) => {
                                    const fileName = fileNameFromUrl(url, i, lang);
                                    return (
                                      <span
                                        key={i}
                                        className="flex items-center overflow-hidden rounded-md border border-line bg-surface text-[10px] text-ink"
                                      >
                                        {/* A single click always previews — no double-click
                                            ambiguity, since download only ever happens from the
                                            separate ⬇ button next to it (a coordinator's main
                                            need here is to look at the file, not save it). */}
                                        <button
                                          type="button"
                                          title={lang === 'he' ? 'תצוגה מקדימה' : 'Preview'}
                                          onClick={() =>
                                            setFilePreviewFor({
                                              title: milestoneDisplayName(m, lang, MILESTONE_TYPE_LABEL),
                                              subtitle: member.name,
                                              submissionNote: m.submissionNote,
                                              fileUrls: m.fileUrls,
                                            })
                                          }
                                          className="flex items-center gap-1 px-1.5 py-0.5 hover:text-primary"
                                        >
                                          📄 <span className="max-w-[8rem] truncate">{fileName}</span>
                                        </button>
                                        <button
                                          type="button"
                                          title={lang === 'he' ? 'הורדה' : 'Download'}
                                          onClick={() => downloadFile(url, fileName)}
                                          className="border-s border-line px-1.5 py-0.5 text-muted hover:text-primary"
                                        >
                                          ⬇
                                        </button>
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDefenseModalGroup(group)}
                    className="flex-1 rounded-lg border border-success px-2.5 py-1.5 text-xs font-medium text-success hover:bg-success-bg"
                  >
                    🛡 {group.defenseTime ? (lang === 'he' ? 'עריכת פרטי ההגנה' : 'Edit defense') : t('scheduleDefense')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExaminerModalGroup(group)}
                    className="flex-1 rounded-lg border border-accent px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-[#FBF3E3]"
                  >
                    📧 {t('externalExaminer')}
                  </button>
                </div>
              </div>
            ))}
            {filteredGroups.length === 0 && <p className="text-sm text-muted">📭 {lang === 'he' ? 'אין קבוצות להצגה' : 'No groups to show'}</p>}
          </div>
          </>
          )}
        </>
      )}
        </>
        </div>
      )}

      {examinerModalGroup && (
        <SendExaminerModal
          key={examinerModalGroup.id}
          group={examinerModalGroup}
          onClose={() => setExaminerModalGroup(null)}
        />
      )}
      {defenseModalGroup && (
        <DefenseLogisticsModal key={defenseModalGroup.id} group={defenseModalGroup} onClose={() => setDefenseModalGroup(null)} onSaved={fetchDashboard} />
      )}
      {showBulkDueDate && (
        <BulkDueDateModal
          projects={groups.map((g) => ({ id: g.id, label: g.projectTitle, sublabel: g.members.map((m) => m.name).join(', ') || undefined }))}
          onClose={() => setShowBulkDueDate(false)}
          onSaved={fetchDashboard}
        />
      )}
      <NewProjectModal open={showNewProject} onClose={() => setShowNewProject(false)} onCreated={fetchDashboard} />
      <StudentContactModal
        member={contactMember}
        studentHref={(uid) => {
          const r = studentReturn();
          return `/administrative_coordinator/dashboard/students/${uid}?from=${encodeURIComponent(r.from)}&fromLabel=${encodeURIComponent(r.label)}`;
        }}
        onClose={() => setContactMember(null)}
        onEdit={(uid) => { setContactMember(null); setEditingStudentId(uid); }}
      />
      {editingStudentId && (
        <StudentEditModal
          key={editingStudentId}
          studentId={editingStudentId}
          track={null}
          onSaved={async () => { await Promise.all([fetchDashboard(), studentTable.reload()]); }}
          onClose={() => setEditingStudentId(null)}
        />
      )}
      {/* After the edit window, so its question shows on top of it. */}
      {activeTab === 'groups' && <UnsavedChangesGuard />}
      {filePreviewFor && (
        <MilestoneFilePanel
          title={filePreviewFor.title}
          subtitle={filePreviewFor.subtitle}
          submissionNote={filePreviewFor.submissionNote}
          fileUrls={filePreviewFor.fileUrls}
          onClose={() => setFilePreviewFor(null)}
        />
      )}
    </DashboardShell>
  );
}

export default function AdministrativeCoordinatorDashboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">…</p>}>
      <AdministrativeCoordinatorDashboardContent />
    </Suspense>
  );
}

function StatCard({ value, label, color, onClick }: { value: number; label: string; color: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" className="rounded-[var(--radius)] border border-line bg-surface p-4 text-start transition-colors hover:border-primary">
      <div className="text-2xl font-semibold" style={{ color }}>
        {value}
      </div>
      <div className="text-xs text-muted">{label}</div>
    </button>
  );
}
