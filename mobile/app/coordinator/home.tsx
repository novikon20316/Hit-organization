import React, { useState, useEffect, useRef } from 'react';
import ScheduleDefenseModal from '@/components/modals/ScheduleDefenseModal';
import ReserveDefenseDateModal from '@/components/modals/ReserveDefenseDateModal';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, Modal, TextInput, Alert,
  StyleSheet, type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { auth, db } from '../../src/firebase/firebase';
import { doc, getDoc, collection, query, where, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import type { CoordinatorScope } from '@/constants/permissions';
import ProposalRecommendationModal from '@/components/modals/ProposalRecommendationModal';
import { useRouter, useLocalSearchParams } from 'expo-router';
import type { Lang } from '../../components/i18n';
import { TopBar, FacultyBadge, getFacultyColor } from '../../components/shared';
import {type GradeWeights } from '../../components/Milestoneservice';
import { coordinatorHomeStyles, AdministrativeCoordinatorDashboardStyles } from '../../constants/styles';
import {tx} from '../../components/i18n';
import { apiClient } from '@/src/api/apiClient';
import { pickAndImportStaff, exportUsers, ImportSummary } from '@/src/api/userImportExport';
import { pickAndImportStudentRoster, downloadStudentRosterTemplate } from '@/src/api/studentRoster';
import {PendingMilestone, Project, InProgressProject, ExaminerUser, AssignedMilestone, DefensePanelMember, isDefenseDateConfirmed} from '@/types'
import { datePickParticipants, isCoordinatorPickMilestone } from '@/utils/defenseDatePicks';
import { DatePicksSummary } from '@/components/DatePicksSummary';
import FloatingActionMenu from '@/components/FloatingActionMenu';
import ChatbotFab from '@/components/ChatbotFab';
import DefenseBuildingPicker from '@/components/DefenseBuildingPicker';
import { milestoneDisplayName } from '@/utils/milestoneLabel';
import { formatTaskDeadline, thesisExamTaskLabel } from '@/utils/thesisExamTasks';
import { BulkDueDateModal } from '@/components/modals';
import { ClockPauseControl } from '@/components/ClockPauseControl';
import { TrackChangeControl } from '@/components/TrackChangeControl';
import ProjectStageChain from '@/components/ProjectStageChain';
import { PendingSignoffsWidget } from '@/components/PendingSignoffsWidget';
import { ArchivedProjectsSection } from '@/components/ArchivedProjectsSection';
import { useNotifications } from '@/src/context/NotificationsContext';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import CreateOwnProjectButton from '@/components/CreateOwnProjectButton';
import { TourTarget } from '@/components/onboarding/TourTarget';
import { ap } from '@/constants/theme';
import { InfoTooltip } from '@/components/InfoTooltip';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { FieldGuideTarget } from '@/components/guidance/FieldGuideTarget';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import {
  ASSIGN_EXAMINERS_FIELD_GUIDE, ASSIGN_EXAMINERS_GUIDE_KEY,
  DEFENSE_LOGISTICS_FIELD_GUIDE, DEFENSE_LOGISTICS_GUIDE_KEY,
  IN_PROGRESS_TAB_FIELD_GUIDE, IN_PROGRESS_TAB_GUIDE_KEY,
  PENDING_TAB_FIELD_GUIDE, PENDING_TAB_GUIDE_KEY,
  DEFENSE_TAB_FIELD_GUIDE, DEFENSE_TAB_GUIDE_KEY,
  DEADLINES_TAB_FIELD_GUIDE, DEADLINES_TAB_GUIDE_KEY,
  RECOMMENDATIONS_TAB_FIELD_GUIDE, RECOMMENDATIONS_TAB_GUIDE_KEY,
  SIGNOFFS_TAB_FIELD_GUIDE, SIGNOFFS_TAB_GUIDE_KEY,
} from '@/constants/coordinatorFieldGuide';
// Students Report tab — reused as-is from the administrative coordinator's
// dashboard (same shared constants file; the field guide copy talks about
// "your scope" generically, so no coordinator-specific wording needed) now
// that GET /api/project-coordinator/students-report also allows the plain
// `coordinator` role (see STUDENTS_REPORT_ROLES in
// projectCoordinatorController.ts). Row-tap target
// (/administrative_coordinator/students/[id]) already allows `coordinator`
// server-side (STUDENT_DETAIL_ROLES) too — mirrors the same reuse on web
// (app/coordinator/home/page.tsx importing administrative_coordinator's
// StudentsReportTab).
import {
  STUDENTS_REPORT_TAB_FIELD_GUIDE, STUDENTS_REPORT_TAB_GUIDE_KEY,
} from '@/constants/administrativeCoordinatorFieldGuide';

function assignGuideEntry(key: string) {
  return ASSIGN_EXAMINERS_FIELD_GUIDE.find((s) => s.key === key)!;
}

// ─── Students Report tab ────────────────────────────────────────────────────
// Mirrors administrative_coordinator_dashboard.tsx's own copy of this same
// roster (not imported from there — that screen doesn't export it, and
// MILESTONE_LABEL above is already duplicated the same way between these two
// screens). Unlike that screen's version, no password-reset/delete actions
// here — those are administrative_secretary-only (resetUserPasswordAdmin/
// eraseUserBySystemAdmin), never granted to the plain `coordinator` role.
type StudentStatus = 'not_in_project' | 'applied' | 'in_project' | 'awaiting_defense' | 'finished';

interface StudentReportRow {
  id: string;
  name: string;
  status: StudentStatus;
  appliedProjects: Array<{ titleHe: string; titleEn: string; projectType?: 'project' | 'thesis' }>;
  /** Project vs thesis the student is actually doing — set while enrolled. */
  projectType?: 'project' | 'thesis' | null;
  projectTitleHe: string | null;
  projectTitleEn: string | null;
  supervisorName: string | null;
  milestoneNameHe: string | null;
  milestoneNameEn: string | null;
  days: number | null;
  lastLoginAt: string | null;
  lastLoginPlatform: 'web' | 'mobile' | null;
  lastLogoutAt: string | null;
  lastLogoutPlatform: 'web' | 'mobile' | null;
}

function formatLastAt(iso: string | null, platform: 'web' | 'mobile' | null, lang: Lang): string {
  if (!iso) return lang === 'he' ? 'מעולם לא' : 'never';
  const dateStr = new Date(iso).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
  return platform ? `${dateStr} (${platform})` : dateStr;
}

const STUDENT_REPORT_STATUS_LABEL: Record<StudentStatus, { he: string; en: string }> = {
  not_in_project:   { he: 'לא נמצא בפרויקט/תזה',  en: 'Not in a project/thesis' },
  applied:          { he: 'הגיש בקשה ל־',          en: 'Submitted application to' },
  in_project:       { he: 'בפרויקט/תזה',           en: 'In project/thesis' },
  awaiting_defense: { he: 'ממתין לבחינת הגנה',      en: 'Awaiting defense exam' },
  finished:         { he: 'סיים',                  en: 'Finished' },
};

const STUDENT_REPORT_STATUS_COLOR: Record<StudentStatus, string> = {
  not_in_project:   '#8899BB',
  applied:          '#F59E0B',
  in_project:       '#3E6C8C',
  awaiting_defense: '#7C3AED',
  finished:         '#10B981',
};

// While enrolled, "In project/thesis" becomes "In project" or "In thesis";
// an application lists each one as "<track>: <title>". Mirrors web's
// StudentsReportTab.tsx statusText.
function studentReportStatusText(row: StudentReportRow, lang: Lang): string {
  if (row.status === 'in_project' && row.projectType) {
    return row.projectType === 'thesis' ? (lang === 'he' ? 'בתזה' : 'In thesis') : (lang === 'he' ? 'בפרויקט' : 'In project');
  }
  const base = STUDENT_REPORT_STATUS_LABEL[row.status][lang];
  if (row.status === 'applied' && row.appliedProjects.length > 0) {
    const names = row.appliedProjects
      .map((p) => {
        const title = (lang === 'he' ? p.titleHe : p.titleEn) || '—';
        if (!p.projectType) return title;
        const track = p.projectType === 'thesis' ? (lang === 'he' ? 'תזה' : 'thesis') : (lang === 'he' ? 'פרויקט' : 'project');
        return `${track}: ${title}`;
      })
      .join('; ');
    return `${base} ${names}`;
  }
  return base;
}

const MILESTONE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר',    en: 'Research Proposal' },
  progress_report:   { he: 'דו"ח התקדמות', en: 'Progress Report'   },
  final_report:      { he: 'דו"ח מסכם',    en: 'Final Report'      },
  defense:           { he: 'הגנה',          en: 'Defense'           },
  poster:            { he: 'פוסטר',        en: 'Poster Session'    },
};

const MILESTONE_PROGRESS: Record<string, number> = {
  research_proposal: 25,
  progress_report:   50,
  final_report:      75,
  defense:           100,
};

// Milestone TYPE ordering used only as a last resort, for a milestone doc
// that predates the `order` field being stored at all. A per-faculty/major
// workflow template can define its own milestones in any order (including
// custom types this list has never heard of) — see
// server/src/services/workflowTemplates.ts's own LEGACY_MILESTONE_TYPE_ORDER,
// which this mirrors. Never trust this as "the" ordering going forward.
const LEGACY_MILESTONE_TYPE_ORDER = ['research_proposal', 'progress_report', 'final_report', 'defense', 'poster'];

// Sort value for a milestone doc relative to its siblings on the same
// project. Prefers the doc's own `order` (correct for ANY template shape,
// including chains with no 'final_report' step at all — see
// seedDataScienceWorkflowTemplate.ts). An unrecognized/legacy type with no
// `order` sorts LAST, so it's never mistaken for "the next one due".
function resolveMilestoneOrder(m: { type?: string; order?: number }): number {
  if (typeof m.order === 'number') return m.order;
  const idx = m.type ? LEGACY_MILESTONE_TYPE_ORDER.indexOf(m.type) : -1;
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

// A team project can still have one milestone doc per student rather than
// one shared doc per type for older enrollments (see projectEnrollment.ts's
// own comments on that migration) — so "every earlier milestone is done"
// has to mean "every earlier milestone for THIS student", not every earlier
// milestone doc in the whole project, or one teammate's still-in-progress
// research proposal would block a different, further-along teammate's
// defense from ever showing up.
function sharesStudent(a: { studentIds?: string[] }, b: { studentIds?: string[] }): boolean {
  const as = a.studentIds ?? [];
  return (b.studentIds ?? []).some((id) => as.includes(id));
}

// External examiner support — no app account, gets a one-time access link by
// email instead of being picked from the internal examiner list. Examiner
// count is not fixed at exactly 2 — the coordinator can add/remove slots.
interface ExaminerSlotState {
  type: 'internal' | 'external';
  id: string;
  ext: { name: string; email: string; institution: string };
}
function emptyExaminerSlot(): ExaminerSlotState {
  return { type: 'internal', id: '', ext: { name: '', email: '', institution: '' } };
}

// ─── Academic Precision (Stitch) — coordinator screen only ───────────────────
// Local StyleSheet, not an addition to constants/styles.ts's shared
// `coordinatorHomeStyles` (which this file's own `styles` already isolates
// per-screen, but adding to it would still mean touching a file every other
// coordinator-adjacent screen could import from). New Overview + Milestones
// tabs only.
const apStyles = StyleSheet.create({
  metricCard: {
    flex: 1,
    minWidth: 150,
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
    padding: 14,
  },
  // Alert state stays on the semantic error tokens (matches web's --danger
  // family) rather than ap.* — a status color, not chrome.
  metricCardAlert: { borderColor: ap.errorContainer, backgroundColor: 'rgba(186,26,26,0.05)' },
  metricLabel: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4, color: ap.secondary, marginBottom: 8 },
  metricLabelAlert: { color: ap.error },
  metricValue: { fontSize: 28, fontWeight: '700', color: ap.onSurface },
  metricValueAlert: { color: ap.error },
  sectionCard: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
    padding: 14,
    marginTop: 14,
  },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: ap.onSurface, marginBottom: 10 },
  feedItem: { borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 4, padding: 10, marginBottom: 8 },
  feedItemAlert: { borderColor: ap.errorContainer },
  feedBadge: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.3, color: ap.onSecondaryContainer, backgroundColor: ap.secondaryContainer, alignSelf: 'flex-start', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, marginBottom: 6 },
  feedBadgeAlert: { color: ap.error, backgroundColor: ap.errorContainer },
  feedTitle: { fontSize: 13, fontWeight: '600', color: ap.onSurface },
  emptyText: { fontSize: 13, color: ap.onSurfaceVariant },
  trackerCard: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
    borderLeftWidth: 4,
    padding: 14,
    marginBottom: 10,
  },
  trackerTitle: { fontSize: 14, fontWeight: '700', color: ap.onSurface, flexShrink: 1, marginRight: 8 },
  trackerPctBadge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  trackerPctBadgeText: { fontSize: 10, fontWeight: '700' },
  trackerBarTrack: { height: 6, borderRadius: 999, backgroundColor: ap.surfaceContainer, overflow: 'hidden', marginTop: 10, marginBottom: 8 },
  trackerBarFill: { height: '100%', borderRadius: 999, backgroundColor: ap.primary },
  trackerMeta: { fontSize: 11, color: ap.onSurfaceVariant },

  // ── Pending-milestone card (Pending tab) — same visual language as
  // components/MilestoneRoadmap.tsx's cards. Additive overrides layered on
  // top of the shared coordinatorHomeStyles.card/cardHeader/etc (those stay
  // untouched — they're also used by the Defense/Deadlines/Recommendations
  // tabs, out of scope here).
  // '#b8862e'/'#fbf3e3' are the semantic "pending/warning" amber (matches
  // web's --accent), not ap.* — left as literals, not chrome.
  pendingCardAccent: { borderRadius: 14, borderLeftWidth: 4, borderLeftColor: '#b8862e' },
  pendingBadge: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: '#fbf3e3', marginBottom: 6 },
  pendingBadgeText: { fontSize: 10, fontWeight: '700', color: '#b8862e', textTransform: 'uppercase' },
  statRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: ap.surfaceVariant },
  statLabel: { fontSize: 9, fontWeight: '700', color: ap.onSurfaceVariant, textTransform: 'uppercase', marginBottom: 2 },
  statValue: { fontSize: 12, color: ap.onSurface },
});


export default function CoordinatorHome() {
  const router = useRouter();
  const [lang, setLang] = useState<Lang>('he');
  const isRtl = lang === 'he';

  const [coordinatorName, setCoordinatorName] = useState('');
  const [loading, setLoading]     = useState(true);
  
  const { activeRole, roles } = useActiveRole();
  // Only she decides a coordinator-picks defense date (server COORDINATOR_PICK_ROLES).
  const mayDecidePicks = roles.includes('administrative_secretary') || roles.includes('system_admin');
  // Lets a notification's "Go to dashboard" deep-link land on the specific
  // tab where the task actually is (e.g. ?tab=pending), instead of always
  // opening on Overview and making the coordinator search for it — same
  // ?tab= convention the web dashboard already supports.
  type CoordinatorTab = 'overview' | 'pending' | 'defense' | 'inProgress' | 'milestones' | 'deadlines' | 'recommendations' | 'signoffs' | 'archived' | 'studentsReport';
  const COORDINATOR_TABS: CoordinatorTab[] = ['overview', 'pending', 'defense', 'inProgress', 'milestones', 'deadlines', 'recommendations', 'signoffs', 'archived', 'studentsReport'];
  const { tab: tabParam } = useLocalSearchParams<{ tab?: string }>();
  const [activeTab, setActiveTab] = useState<CoordinatorTab>(
    COORDINATOR_TABS.includes(tabParam as CoordinatorTab) ? (tabParam as CoordinatorTab) : 'overview'
  );
  // "New since last opened" badges — driven by unread notifications bucketed
  // by targetScreen, same mechanism as web's SidebarShell.tsx. Visiting a tab
  // clears its notification badge, independent of any live queue-size count
  // (e.g. Pending Approval's count of everything currently pending) the tab
  // may also show.
  const { unreadByTargetScreen, markTabSeen, thesisExamTasks } = useNotifications();
  const TAB_BADGE_TARGET_SCREENS: Partial<Record<CoordinatorTab, string>> = {
    pending: 'coordinator_pending',
    defense: 'coordinator_defense',
    signoffs: 'coordinator_signoffs',
    deadlines: 'coordinator_deadlines',
    archived: 'coordinator_archived',
  };
  const newItemBadgeFor = (tab: CoordinatorTab) => {
    const targetScreen = TAB_BADGE_TARGET_SCREENS[tab];
    return targetScreen ? (unreadByTargetScreen[targetScreen] ?? 0) : 0;
  };
  useEffect(() => {
    const targetScreen = TAB_BADGE_TARGET_SCREENS[activeTab];
    if (targetScreen && (unreadByTargetScreen[targetScreen] ?? 0) > 0) {
      markTabSeen([targetScreen]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- TAB_BADGE_TARGET_SCREENS is a stable literal, re-declared each render but never changing shape
  }, [activeTab, unreadByTargetScreen, markTabSeen]);
  const [defenseSort, setDefenseSort] = useState<'daysLeft' | 'needsExaminers' | 'name'>('daysLeft');
  const [deadlines, setDeadlines] = useState<any[]>([]);
  // Committee reviews/chair decisions waiting on the signed-in user — the
  // Urgent Actions feed's 4th bucket (opens app/committees.tsx).
  const [committeeTasks, setCommitteeTasks] = useState<{ id: string; titleHe: string; titleEn: string; isChairman: boolean }[]>([]);
  const [loadingDeadlines, setLoadingDeadlines] = useState(false);
  const [showBulkDueDate, setShowBulkDueDate] = useState(false);
  const [pendingMilestones, setPendingMilestones] = useState<PendingMilestone[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  // Kept in sync below purely so the milestones listener's "a milestone
  // newly qualifies for the Pending queue" branch can read the CURRENT
  // projects list synchronously inside one onSnapshot callback — reading
  // `projects` directly there would race a still-in-flight setProjects call
  // from earlier in the very same callback (state updater functions aren't
  // guaranteed to run before the next line executes).
  const projectsRef = React.useRef<Project[]>([]);
  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);
  const [inProgressProjects, setInProgressProjects] = useState<InProgressProject[]>([]);
  const [inProgressScope, setInProgressScope] = useState<'all' | 'mine'>('all');
  const [defenseSetups,    setDefenseSetups]    = useState<PendingMilestone[]>([]);
  const [allExaminers,     setAllExaminers]     = useState<ExaminerUser[]>([]);

  // Approve modal (milestone 1 & 2)
  const [approveModal,     setApproveModal]     = useState(false);
  const [selectedMilestone,setSelectedMilestone]= useState<PendingMilestone | null>(null);

  // Tri-state research_proposal recommendation (see
  // web/app/coordinator/home/ProposalRecommendationModal.tsx) — "פרויקט
  // מאושר / מאושר בתנאי / לא מאושר", replacing the plain Approve/Reject
  // buttons for this one milestone type.
  const [proposalDecisionFor, setProposalDecisionFor] = useState<PendingMilestone | null>(null);
  const [proposalSaving, setProposalSaving] = useState(false);

  // Assign examiners modal (milestone 3) — examiner count is no longer fixed
  // at exactly 2; the coordinator can add/remove slots freely (minimum 1).
  // Every slot shares the same grade weight (see IdentityGradeWeights
  // server-side), so the weight UI is just 2 fields regardless of slot count.
  const [assignModal,      setAssignModal]      = useState(false);
  const [examinerSlots, setExaminerSlots] = useState<ExaminerSlotState[]>([emptyExaminerSlot(), emptyExaminerSlot()]);
  const [weightSupervisor,    setWeightSupervisor]    = useState('40');
  const [weightEachExaminer,  setWeightEachExaminer]  = useState('30');

  // Defense logistics modal (time/room/building only — the DATE itself comes
  // from the examiner date-matching flow, not from the coordinator).
  const [selectedProjectForDefense, setSelectedProjectForDefense] = useState<Project | null>(null);
  const [selectedDefenseMilestone, setSelectedDefenseMilestone] = useState<AssignedMilestone | null>(null);
  const [defenseModal,     setDefenseModal]     = useState(false);

  // Date-conflict resolution modal (no common date found between examiners)
  const [conflictModal, setConflictModal] = useState(false);
  const [conflictProject, setConflictProject] = useState<Project | null>(null);
  const [conflictMilestone, setConflictMilestone] = useState<AssignedMilestone | null>(null);

  // Coordinator fixes the defense date directly — see ReserveDefenseDateModal.
  const [reserveTarget, setReserveTarget] = useState<{ project: Project; milestone: AssignedMilestone } | null>(null);
  const [replacedExaminerKey, setReplacedExaminerKey] = useState('');
  const [replacementType, setReplacementType] = useState<'internal' | 'external'>('internal');
  const [replacementInternalId, setReplacementInternalId] = useState('');
  const [replacementExt, setReplacementExt] = useState({ name: '', email: '', institution: '' });

  const [projectId, setProjectId] = useState<string>('')
  const [saving, setSaving] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const coordinatorId = auth.currentUser?.uid || '';
  // Own profile, fetched once — needed only for ProposalRecommendationModal's
  // signature preview (name/facultyId/major, same inputs
  // examinerSignatureStyle uses on web).
  const [coordinatorProfile, setCoordinatorProfile] = useState<{ displayName: string; facultyId: string; major: string | null; coordinatorScopes?: CoordinatorScope[] } | null>(null);
  useEffect(() => {
    if (!coordinatorId) return;
    getDoc(doc(db, 'users', coordinatorId)).then((snap) => {
      const u = snap.data();
      if (u) setCoordinatorProfile({ displayName: u.displayName ?? '', facultyId: u.facultyId ?? '', major: u.major ?? null, coordinatorScopes: u.coordinatorScopes ?? [] });
    }).catch(() => {});
  }, [coordinatorId]);

  // ── Students Report tab ───────────────────────────────────────────────────
  const [studentsReport, setStudentsReport] = useState<StudentReportRow[]>([]);
  const [studentsReportLoading, setStudentsReportLoading] = useState(false);
  const [studentsReportLoaded, setStudentsReportLoaded] = useState(false);
  const [studentsReportNoScope, setStudentsReportNoScope] = useState(false);
  const [studentsReportSearch, setStudentsReportSearch] = useState('');
  const [studentsReportFilter, setStudentsReportFilter] = useState<'all' | StudentStatus>('all');

  // `silent` = a background live refresh: no spinner, no error alert.
  const fetchStudentsReport = React.useCallback(async (silent = false) => {
    if (!silent) setStudentsReportLoading(true);
    try {
      const res = await apiClient.get('/api/project-coordinator/students-report');
      setStudentsReport(res.data.students ?? []);
      setStudentsReportNoScope(!!res.data.noScopeAssigned);
    } catch (e: any) {
      if (!silent) Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data');
    } finally {
      setStudentsReportLoading(false);
      setStudentsReportLoaded(true);
    }
  }, [lang]);

  // Fetched lazily, the first time the tab is opened — same convention as
  // administrative_coordinator_dashboard.tsx's own fetchStudentsReport.
  useEffect(() => {
    if (activeTab === 'studentsReport' && !studentsReportLoaded) fetchStudentsReport();
  }, [activeTab, studentsReportLoaded, fetchStudentsReport]);

  // A student added/edited/removed anywhere — reload the report if it's
  // already been opened (see hooks/useUsersLiveRefresh.ts).
  useUsersLiveRefresh(() => { if (studentsReportLoaded) fetchStudentsReport(true); });

  const filteredStudentsReport = studentsReport.filter((row) => {
    const q = studentsReportSearch.trim().toLowerCase();
    const matchesSearch = !q || row.name.toLowerCase().includes(q);
    const matchesStatus = studentsReportFilter === 'all' || row.status === studentsReportFilter;
    return matchesSearch && matchesStatus;
  });

  // Live milestone listener — the REST fetch (fetchCoordinatorDashboard)
  // stays the source of truth for "shell" fields that don't change in real
  // time (project/supervisor names, student lists); this only overlays the
  // fast-changing fields (status, dueDate, scores, examiner panel) onto
  // whatever's already in pendingMilestones/projects[].milestones by id.
  // Scoped identically to getCoordinatorDashboard's own facultyId/
  // coordinatorScopes logic (server/src/controllers/coordinatorController.ts).
  const unsubMilestones = React.useRef<Unsubscribe | null>(null);
  useEffect(() => {
    if (unsubMilestones.current) { unsubMilestones.current(); unsubMilestones.current = null; }
    if (!coordinatorId || !coordinatorProfile) return;

    const scopeFacultyIds = coordinatorProfile.coordinatorScopes?.length
      ? [...new Set(coordinatorProfile.coordinatorScopes.map((s) => s.facultyId))]
      : [coordinatorProfile.facultyId];
    const isAllFaculties = scopeFacultyIds.includes('all');

    const q = isAllFaculties
      ? query(collection(db, 'milestones'))
      : query(collection(db, 'milestones'), where('facultyId', 'in', scopeFacultyIds.slice(0, 10)));

    // Same exclusions fetchCoordinatorDashboard applies client-side when
    // deriving pendingMilestones from the REST response's raw
    // pendingMilestones array — needed below to decide whether a milestone
    // newly ENTERING the base status set (e.g. a student just submitted)
    // belongs in the live-rendered list, since a pure by-id overlay would
    // never add it (there's no existing pendingMilestones entry to patch).
    function belongsInPending(data: any): boolean {
      if (data.type === 'final_report' && data.status === 'graded') return false;
      if (data.status === 'coordinator_approved') return false;
      // Still mid pre-check chain (routing present, chainPrecheckComplete
      // not yet set — see server's isChainDriven) — only genuinely pending
      // if the current stage is actually an 'approve' action. Once the
      // chain finishes (or for a legacy/non-chain milestone, which never
      // sets chainPrecheckComplete at all), this check is skipped entirely.
      if (data.routing && data.routing.length > 0 && !data.chainPrecheckComplete) {
        const stage = data.routing[data.currentStageIndex ?? 0];
        if (!stage || stage.action !== 'approve') return false;
      }
      return true;
    }
    const PENDING_STATUSES = new Set(['submitted', 'supervisor_graded', 'graded', 'coordinator_approved']);

    unsubMilestones.current = onSnapshot(
      q,
      (snapshot) => {
        // docChanges() instead of snapshot.docs: for an 'all'-faculty
        // coordinator this query has no facultyId filter (there's no
        // narrower one to apply for a true cross-faculty scope), so
        // snapshot.docs is the entire milestones collection. Rebuilding
        // liveById from the full doc list on every single write anywhere in
        // the system — most of which are irrelevant to this listener — was
        // doing that full-collection merge on every event. docChanges()
        // only reports what actually changed since the last snapshot (the
        // very first snapshot still reports every doc as 'added', so
        // initial-load behavior is unchanged), so a later, unrelated write
        // only costs processing that one doc instead of the whole set.
        const liveById = new Map(
          snapshot.docChanges().map((c) => [c.doc.id, c.doc.data()]),
        );
        function overlay<T extends { id: string }>(m: T): T {
          const live = liveById.get(m.id);
          if (!live) return m;
          return {
            ...m,
            status: live.status,
            routing: live.routing ?? null,
            currentStageIndex: live.currentStageIndex,
            dueDate: live.dueDate?.toDate?.()?.toISOString() ?? null,
            // See useStudentData.ts's/milestoneController.ts's identical
            // fix — the resolved defense date lives in `dueDate`, not a
            // separate `defenseDate` field — but only once the status
            // confirms that's actually what happened (isDefenseDateConfirmed).
            defenseDate: isDefenseDateConfirmed(live.status) ? live.dueDate?.toDate?.()?.toISOString() ?? null : null,
            defenseRoom: live.defenseRoom ?? null,
            supervisorScore: live.supervisorScore ?? null,
            supervisorComment: live.supervisorComment ?? null,
            fileUrls: live.fileUrls ?? [],
            examinerIds: live.examinerIds ?? [],
          };
        }

        setProjects((prev: any[]) => prev.map((p: any) => ({ ...p, milestones: (p.milestones ?? []).map(overlay) })));

        setPendingMilestones((prev) => {
          // overlay() patches each existing entry's live fields in place but
          // has no way to REMOVE one — so an item that just left the pending
          // set (e.g. this coordinator's own approve/reject finally landing,
          // or someone else's) used to sit here forever: still rendered,
          // still clickable, re-approving/re-rejecting an already-finalized
          // milestone as a silent no-op every time. Re-apply the same
          // eligibility check the 'additions' branch below already uses for
          // newly-qualifying items, symmetrically, to the existing ones too.
          const overlaid = prev.map(overlay).filter((m) => PENDING_STATUSES.has(m.status) && belongsInPending(m));
          const knownIds = new Set(overlaid.map((m) => m.id));
          const additions: PendingMilestone[] = [];
          liveById.forEach((data, id) => {
            if (knownIds.has(id) || !PENDING_STATUSES.has(data.status) || !belongsInPending(data)) return;
            // The raw milestone doc has no projectTitleHe/supervisorName of
            // its own (those are joined server-side) — reuse an existing
            // sibling entry for the same project (already carries them,
            // straight from REST) when there is one, since that's always
            // in sync with the current render; projectsRef is a fallback
            // for the rarer case where this is that project's very first
            // pending milestone (see projectsRef's own comment above for
            // why this can't just read `projects` state directly here).
            const sibling = overlaid.find((m) => m.projectId === data.projectId);
            const project = projectsRef.current.find((p: any) => p.id === data.projectId);
            if (!sibling && !project) return; // out of scope (or a stale/deleted project) — skip rather than guess
            const studentNames = sibling?.studentNames?.length
              ? sibling.studentNames
              : (project?.milestones?.find((m: any) => m.studentNames?.length)?.studentNames ?? []);
            additions.push({
              id,
              projectId: data.projectId ?? '',
              projectTitleHe: sibling?.projectTitleHe ?? project?.titleHe ?? '',
              projectTitleEn: sibling?.projectTitleEn ?? project?.titleEn ?? '',
              type: data.type ?? '',
              // Snapshotted from the workflow template at enrollment — the
              // only real name a custom milestone type has (see
              // utils/milestoneLabel.ts's milestoneDisplayName).
              nameHe: sibling?.nameHe ?? data.nameHe ?? null,
              nameEn: sibling?.nameEn ?? data.nameEn ?? null,
              status: data.status ?? '',
              routing: data.routing ?? null,
              currentStageIndex: data.currentStageIndex ?? 0,
              submittedAt: data.submittedAt?.toDate?.()?.toISOString() ?? null,
              studentNames,
              studentIds: data.studentIds ?? project?.enrolledStudentIds ?? [],
              supervisorId: sibling?.supervisorId ?? project?.supervisorId ?? '',
              supervisorName: sibling?.supervisorName ?? project?.supervisorName ?? 'Unassigned',
              supervisorScore: data.supervisorScore ?? null,
              supervisorComment: data.supervisorComment ?? null,
              submissionNote: data.submissionNote ?? null,
              fileUrls: data.fileUrls ?? [],
              revisionHistory: data.revisionHistory ?? [],
              facultyId: sibling?.facultyId ?? project?.facultyId ?? data.facultyId ?? '',
              examinerIds: data.examinerIds ?? [],
              examiner1Score: data.examiner1Score ?? null,
              examiner2Score: data.examiner2Score ?? null,
              gradeWeights: data.gradeWeights ?? null,
              dueDate: data.dueDate ?? null,
              defenseDate: isDefenseDateConfirmed(data.status) ? (data.dueDate ?? null) : null,
              defenseRoom: data.defenseRoom ?? null,
            } as PendingMilestone);
          });
          return additions.length ? [...overlaid, ...additions] : overlaid;
        });
      },
      (err: any) => {
        if (err?.code === 'permission-denied') return; // expected during sign-out
      }
    );
    return () => {
      if (unsubMilestones.current) { unsubMilestones.current(); unsubMilestones.current = null; }
    };
  }, [coordinatorId, coordinatorProfile]);
  const [expandedStudents, setExpandedStudents] = useState<Record<string, boolean>>({});
  // Examiner recommendations
  const [examinerRecs,    setExaminerRecs]    = useState<any[]>([]);
  const [recsTab,         setRecsTab]         = useState(false);
  // Import / export roster (Excel) — scoped to this coordinator's own faculty
  const [exportingUsers,  setExportingUsers]  = useState(false);
  const [importingStaff,  setImportingStaff]  = useState(false);
  const [importingRoster, setImportingRoster] = useState(false);



  const toggleStudentExpansion = (projectId: string, studentIndex: number) => {
    const key = `${projectId}-${studentIndex}`;
    setExpandedStudents(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleCardExpansion = (milestoneId: string) => {
    setExpandedCards((prev) => ({
      ...prev,
      [milestoneId]: !prev[milestoneId],
    }));
  };

  // ── Urgent Actions landing ────────────────────────────────────────────────
  // An Urgent Actions row lands on its specific card, not just the tab
  // (mirrors web's ?focus= deep link): each target card reports its y offset
  // inside the content ScrollView (onLayout), the tap switches tab and
  // scrolls there once the card has laid out, and rings it for a few seconds.
  const contentScrollRef = useRef<ScrollView>(null);
  const [pendingScrollKey, setPendingScrollKey] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    if (!focusKey) return;
    const t = setTimeout(() => setFocusKey(null), 4000);
    return () => clearTimeout(t);
  }, [focusKey]);
  const focusItem = (tab: CoordinatorTab, key: string) => {
    setPendingScrollKey(key);
    setFocusKey(key);
    setActiveTab(tab);
  };
  const onItemLayout = (key: string) => (e: LayoutChangeEvent) => {
    if (pendingScrollKey !== key) return;
    setPendingScrollKey(null);
    const y = e.nativeEvent.layout.y;
    setTimeout(() => contentScrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true }), 0);
  };
  const focusRing = (key: string) => (focusKey === key ? { borderWidth: 2, borderColor: '#00236f', borderRadius: 16 } : null);
  const deadlineKey = (d: { milestoneId?: string | null; id?: string | null; studentId?: string | null }) =>
    `deadline-${d.milestoneId ?? d.id ?? ''}-${d.studentId ?? ''}`;


  // ── 1. Unified Fetch Loop ───────────────────────────────────────────
  // `silent` — a background live refresh (useLiveRefresh below) must never
  // flash the full-screen spinner or pop an error alert over whatever the
  // coordinator is doing; same split as supervisor/dashboard.tsx.
  const fetchCoordinatorDashboard = async (silent = false) => {
    try {
      if (!auth.currentUser) return;
      if (!silent) setLoading(true);

      // 🚀 Replaced all multi-collection snapshots with one optimized backend matrix call
      const [profileRes, dashboardRes, examinersRes] = await Promise.all([
        apiClient.get('/api/users/profile'),
        apiClient.get('/api/coordinator/dashboard'),
        apiClient.get('/api/examiner/get-list'),
        
      ]);     
      const ActiveProjects = await apiClient.get('/api/projects/ActiveProjects')
      setInProgressProjects(ActiveProjects.data.InProgress || [])
      setCoordinatorName(profileRes.data?.displayName || 'Coordinator');
      if (profileRes.data?.language) setLang(profileRes.data.language);
      const allMilestones = dashboardRes.data.pendingMilestones || [];
      // Excludes items that share this array's coarse status filter (see
      // coordinatorController.ts's getCoordinatorDashboard) without actually
      // still needing a coordinator decision:
      //  - 'coordinator_approved' means fully finalized already — the
      //    defenseSetups bucket below still wants those, Pending shouldn't.
      //  - a chain-driven milestone (has `routing`) whose CURRENT stage isn't
      //    an 'approve' action — its status can still be 'submitted'/
      //    'supervisor_graded' from a stage owned by a different role/action,
      //    so approving/rejecting here would always fail server-side.
      //  - a chain-driven milestone whose current 'approve' stage is owned by
      //    a DIFFERENT role than the viewer's — administrative_secretary and
      //    coordinator share this screen, but a workflow template names one
      //    specific role per stage, not "coordinator tier" broadly. Mirrors
      //    web/app/coordinator/home/page.tsx's identical filter.
      //  - a legacy (pre-chain) milestone, for administrative_secretary only
      //    — legacy milestones predate per-template role assignment, so (per
      //    coordinatorController.ts's LEGACY_MILESTONE_APPROVAL_ROLES) she
      //    isn't an approver on those by default.
      setPendingMilestones(allMilestones.filter((m: PendingMilestone) => {
        if (m.type === 'final_report' && m.status === 'graded') return false;
        if (m.status === 'coordinator_approved') return false;
        if (m.routing && m.routing.length > 0 && !m.chainPrecheckComplete) {
          const stage = m.routing[m.currentStageIndex ?? 0];
          if (!stage || stage.action !== 'approve') return false;
          if (activeRole !== 'system_admin' && stage.role !== activeRole) return false;
        } else if (activeRole === 'administrative_secretary') {
          return false;
        }
        return true;
      }));
      // Only the "still needs coordinator approval" half — once approved,
      // this milestone itself needs no further action; whether the
      // (possibly final_report-less) 'defense' milestone is ready for
      // examiners is decided by stuckPendingItems below, generalized on
      // milestone order rather than hardcoded to follow a 'final_report' step.
      setDefenseSetups(allMilestones.filter(
        (m: PendingMilestone) => m.type === 'final_report' && m.status === 'graded'
      ));
      setProjects(dashboardRes.data.projects || []);
      setAllExaminers(examinersRes.data || []);
      try {
        const recsRes = await apiClient.get('/api/coordinator/examiner-recommendations');
        setExaminerRecs(recsRes.data.recommendations ?? []);
      } catch (_) { /* non-fatal */ }
    } catch (err) {
      if (silent) return;
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'טעינת לוח הבקרה נכשלה.' : 'Failed to load the dashboard.',
        [
          { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
          { text: lang === 'he' ? 'נסה שוב' : 'Retry', onPress: () => fetchCoordinatorDashboard() },
        ],
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCoordinatorDashboard();
  }, []);

  // New notification (e.g. a student just submitted a milestone) → reload
  // the dashboard in place — see hooks/useLiveRefresh.ts.
  useLiveRefresh(() => fetchCoordinatorDashboard(true));
  // Defense scheduling changed (examiners, date matching, agreed date,
  // logistics) — see hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => fetchCoordinatorDashboard(true));

  // ── Import / export faculty roster (Excel) ──────────────────────────────────
  // Scoped server-side to this coordinator's own facultyId — rows in the
  // uploaded file for other faculties are skipped and reported, not imported.
  const showImportSummary = (summary: ImportSummary) => {
    const failedLines = summary.details
      .filter((d) => d.status === 'failed')
      .map((d) => `#${d.row} ${d.email || '—'}: ${d.reason}`)
      .slice(0, 10)
      .join('\n');

    Alert.alert(
      lang === 'he' ? '📥 תוצאות ייבוא' : '📥 Import Results',
      lang === 'he'
        ? `נוצרו: ${summary.created}\nדולגו (פקולטה אחרת/כפילות): ${summary.skipped}\nנכשלו: ${summary.failed}\nמתוך ${summary.totalRows} שורות` +
          (failedLines ? `\n\n${failedLines}` : '')
        : `Created: ${summary.created}\nSkipped (other faculty/duplicate): ${summary.skipped}\nFailed: ${summary.failed}\nof ${summary.totalRows} rows` +
          (failedLines ? `\n\n${failedLines}` : '')
    );
  };

  const handleExportUsers = async () => {
    setExportingUsers(true);
    try {
      await exportUsers('coordinator');
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'ייצוא המשתמשים נכשל' : 'Failed to export users'
      );
    } finally {
      setExportingUsers(false);
    }
  };

  const handleImportStaff = async () => {
    setImportingStaff(true);
    try {
      const summary = await pickAndImportStaff('coordinator');
      if (!summary) return; // user cancelled the picker
      showImportSummary(summary);
      fetchCoordinatorDashboard();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'ייבוא הסגל נכשל' : 'Failed to import staff')
      );
    } finally {
      setImportingStaff(false);
    }
  };

  // Uploads the pre-registration student roster for this coordinator's own
  // faculty (see server/src/services/studentRoster.ts) — signup checks
  // entered ID+degree against this before a student account can be created.
  // Roster import template, built live for this coordinator's own programs
  // (a CS coordinator gets the CS file) — server/src/services/rosterTemplate.ts.
  const [downloadingRosterTemplate, setDownloadingRosterTemplate] = useState(false);
  const handleDownloadRosterTemplate = async () => {
    setDownloadingRosterTemplate(true);
    try {
      await downloadStudentRosterTemplate('coordinator');
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e?.message || (lang === 'he' ? 'הורדת התבנית נכשלה' : 'Failed to download the template'));
    } finally {
      setDownloadingRosterTemplate(false);
    }
  };

  const handleImportStudentRoster = async () => {
    setImportingRoster(true);
    try {
      const summary = await pickAndImportStudentRoster('coordinator');
      if (!summary) return; // user cancelled the picker
      const failedLines = summary.details
        .filter((d) => d.status === 'failed')
        .map((d) => `#${d.row} ${d.studentId || '—'}: ${d.reason}`)
        .slice(0, 10)
        .join('\n');
      // Imported, but the supervisor email has no account yet — linked
      // automatically when it is created (server pendingSupervisorLink.ts).
      const waiting = summary.details.filter((d) => d.status === 'imported' && d.reason).length;
      const waitingHe = waiting ? `\nממתינים לחשבון מנחה: ${waiting} (יקושרו אוטומטית כשהחשבון ייפתח)` : '';
      const waitingEn = waiting ? `\nWaiting for a supervisor account: ${waiting} (linked automatically once it exists)` : '';
      const createdHe = (summary.projectsCreated ? `\nפרויקטים/תזות שנוצרו: ${summary.projectsCreated}` : '')
        + (summary.studentsPlaced ? `\nסטודנטים רשומים ששובצו: ${summary.studentsPlaced}` : '');
      const createdEn = (summary.projectsCreated ? `\nProjects/theses created: ${summary.projectsCreated}` : '')
        + (summary.studentsPlaced ? `\nRegistered students placed: ${summary.studentsPlaced}` : '');
      Alert.alert(
        lang === 'he' ? '🎓 תוצאות ייבוא רשימת סטודנטים' : '🎓 Student Roster Import Results',
        lang === 'he'
          ? `נוספו: ${summary.imported}\nדולגו: ${summary.skipped}\nנכשלו: ${summary.failed}\nמתוך ${summary.totalRows} שורות` + createdHe + waitingHe +
            (failedLines ? `\n\n${failedLines}` : '')
          : `Added: ${summary.imported}\nSkipped: ${summary.skipped}\nFailed: ${summary.failed}\nof ${summary.totalRows} rows` + createdEn + waitingEn +
            (failedLines ? `\n\n${failedLines}` : '')
      );
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'ייבוא רשימת הסטודנטים נכשל' : 'Failed to import the student roster')
      );
    } finally {
      setImportingRoster(false);
    }
  };

  useEffect(() => {
    // Also fetched for 'overview' (not just 'deadlines') so the Urgent
    // Actions feed's "late submission" bucket has data as soon as the
    // coordinator lands on this screen — see the overview tab below.
    if (activeTab !== 'deadlines' && activeTab !== 'overview') return;
    const fetchDeadlines = async () => {
      if(coordinatorId === '') return;
      try {
        setLoadingDeadlines(true);
        const res = await apiClient.get(`/api/staff/${coordinatorId}/deadlines`);
        setDeadlines(res.data.deadlines || []);
      } catch (e) {
        Alert.alert('Error', 'Failed to load deadlines');
      } finally {
        setLoadingDeadlines(false);
      }
    };
    fetchDeadlines();
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'overview') return;
    (async () => {
      const [reviews, chair] = await Promise.allSettled([
        apiClient.get('/api/committees/mine/pending-reviews'),
        apiClient.get('/api/committees/mine/pending-chair-decisions'),
      ]);
      setCommitteeTasks([
        ...(reviews.status === 'fulfilled' ? reviews.value.data.reviews ?? [] : []).map((r: any) => ({
          id: r.milestoneId, titleHe: r.projectTitleHe ?? '', titleEn: r.projectTitleEn ?? '', isChairman: !!r.isChairman,
        })),
        ...(chair.status === 'fulfilled' ? chair.value.data.reviews ?? [] : []).map((r: any) => ({
          id: `chair-${r.milestoneId}`, titleHe: r.projectTitleHe ?? '', titleEn: r.projectTitleEn ?? '', isChairman: true,
        })),
      ]);
    })();
  }, [activeTab]);

  // ── Approve milestone (research_proposal or progress_report) ─────────────
  const handleApprove = async (milestone: PendingMilestone) => {
    if (milestone.type === 'final_report') {
      // Open assign examiners modal instead
      setSelectedMilestone(milestone);
      setProjectId(milestone.projectId);
      // milestone.examinerCount is an optional hint from the faculty's
      // workflow template — used only as the starting slot count; the
      // coordinator can still add/remove slots freely regardless.
      const startingCount = Math.max(1, milestone.examinerCount ?? 2);
      setExaminerSlots(Array.from({ length: startingCount }, emptyExaminerSlot));
      setWeightSupervisor('40');
      setWeightEachExaminer(String(Math.round((60 / startingCount) * 10) / 10));
      setAssignModal(true);
      return;
    }
    try {
      setSaving(true);
      // 🚀 Moved scoring computations & structural calculations to the server
      await apiClient.post(`/api/coordinator/${milestone.id}/approve`);
      
      Alert.alert('✅', lang === 'he' ? 'אבן הדרך אושרה בהצלחה' : 'Milestone approved successfully');
      fetchCoordinatorDashboard();
    } catch (err) {
      Alert.alert('Error', 'Failed to submit approval.');
    } finally {
      setSaving(false);
    }
  };
  //--- Reject milestone (research_proposal or progress_report) ----------------------
  const handleReject = async (milestone: PendingMilestone, reason?: string) => {
    try {
      setSaving(true);
      // 🚀 We send the ID and the reason to the server.
      // The server handles the update AND the notification creation.
      await apiClient.post(`/api/coordinator/${milestone.id}/reject`, {
        id: milestone.id,
        projectId: milestone.projectId,
        studentNames: milestone.studentNames,
        supervisorId: milestone.supervisorId,
        reason,
      });

      Alert.alert('✅', lang === 'he' ? 'אבן הדרך נדחתה' : 'Milestone rejected');
      fetchCoordinatorDashboard(); // Refresh UI
    } catch (err) {
      Alert.alert('Error', 'Failed to reject milestone');
    } finally {
      setSaving(false);
    }
  };

  // research_proposal's tri-state recommendation — "פרויקט לא מאושר" is just
  // the ordinary reject flow (mandatory reason) under a form-matching label;
  // the other two go through the approve endpoint with a `recommendation`.
  // Decision/comment come straight from ProposalRecommendationModal's own
  // local state (it owns the radio/comment inputs, not this screen) — the
  // modal only calls this once "Sign & submit decision" is actually pressed.
  const handleProposalDecision = async (
    decision: 'approved' | 'approved_conditionally' | 'rejected',
    comment: string,
    stageFormData: { committeeMember1: string; committeeMember2: string },
  ) => {
    if (!proposalDecisionFor) return;
    setProposalSaving(true);
    try {
      if (decision === 'rejected') {
        await handleReject(proposalDecisionFor, comment);
      } else {
        await apiClient.post(`/api/coordinator/${proposalDecisionFor.id}/approve`, {
          comment: comment || undefined,
          recommendation: decision,
          stageFormData,
        });
        fetchCoordinatorDashboard();
      }
      setProposalDecisionFor(null);
    } catch (err) {
      Alert.alert('Error', 'Failed to submit the recommendation.');
    } finally {
      setProposalSaving(false);
    }
  };
  // ── Assign examiners + weights (final_report) ─────────────────────────────
  // Each slot is either an internal examiner (existing app user, picked from
  // the dropdown) or an external one (no app account — gets a one-time
  // access link by email instead; see server/src/services/examinerAccess.ts).
  const buildExaminerPayload = (slot: ExaminerSlotState) =>
    slot.type === 'internal'
      ? { type: 'internal' as const, uid: slot.id }
      : { type: 'external' as const, name: slot.ext.name.trim(), email: slot.ext.email.trim(), institution: slot.ext.institution.trim() };

  const updateExaminerSlot = (idx: number, patch: Partial<ExaminerSlotState>) => {
    setExaminerSlots((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };
  const addExaminerSlot = () => setExaminerSlots((prev) => [...prev, emptyExaminerSlot()]);
  const removeExaminerSlot = (idx: number) =>
    setExaminerSlots((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));

  const handleAssignExaminers = async () => {
    if (!selectedMilestone) return;
    const currentProjectId = selectedMilestone.projectId;

    for (let i = 0; i < examinerSlots.length; i++) {
      const slot = examinerSlots[i];
      const label = lang === 'he' ? `בוחן ${i + 1}` : `Examiner ${i + 1}`;
      if (slot.type === 'internal' && !slot.id) {
        Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? `יש לבחור ${label}` : `Please select ${label}`);
        return;
      }
      if (slot.type === 'external' && (!slot.ext.name.trim() || !slot.ext.email.trim())) {
        Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? `שם ואימייל ל${label} הם שדות חובה` : `Name and email are required for ${label}`);
        return;
      }
    }
    const internalIds = examinerSlots.filter((s) => s.type === 'internal').map((s) => s.id);
    if (new Set(internalIds).size !== internalIds.length) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור בוחנים שונים זה מזה' : 'Please select distinct examiners');
      return;
    }
    const externalEmails = examinerSlots.filter((s) => s.type === 'external').map((s) => s.ext.email.trim().toLowerCase());
    if (new Set(externalEmails).size !== externalEmails.length) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש להזין בוחנים חיצוניים שונים זה מזה' : 'Please enter distinct external examiners');
      return;
    }

    // data_science defense milestones use a fixed three-rubric split instead
    // (see AssignExaminersModal.tsx's web twin for the full explanation) —
    // gradeWeights is never read for these, so skip collecting/sending it.
    const isThreeRubricDefense = selectedMilestone.facultyId === 'data_science' && selectedMilestone.type === 'defense';
    let weights: { supervisorWeight: number; examinerWeight: number } | undefined;
    if (!isThreeRubricDefense) {
      const supervisorWeight = parseFloat(weightSupervisor) / 100;
      const examinerWeight = parseFloat(weightEachExaminer) / 100;
      if (Math.abs(supervisorWeight + examinerSlots.length * examinerWeight - 1) > 0.01) {
        Alert.alert(lang === 'he' ? 'שגיאה' : 'Error',
          lang === 'he' ? 'סך המשקלות חייב להיות 100%' : 'Weights must sum to 100%');
        return;
      }
      weights = { supervisorWeight, examinerWeight };
    }
    try {
      setSaving(true);

      // 🚀 The server validates the examiners, assigns the internal ones,
      // emails a one-time access link to any external examiner, AND opens
      // the defense date-matching window — every examiner will be prompted
      // to submit candidate dates; the coordinator no longer picks a date.
      await apiClient.post(`/api/coordinator/projects/${projectId}/assign-examiners`, {
        examiners: examinerSlots.map(buildExaminerPayload),
        milestoneId: selectedMilestone.id,
        studentIds: selectedMilestone.studentIds,
        // Written onto the milestone's gradeWeights field server-side —
        // previously validated here (the check above) but never actually
        // sent, so the final grade always used the default split regardless
        // of what was entered. Omitted entirely for a three-rubric (DS)
        // defense, where it would silently do nothing.
        ...(weights ? { weights } : {}),
      });

      setAssignModal(false);
      Alert.alert(
        '✅',
        lang === 'he'
          ? 'בוחנים שובצו בהצלחה. כל בוחן יתבקש לבחור תאריכים אפשריים להגנה.'
          : 'Examiners assigned successfully. Each will be asked to submit their available defense dates.'
      );
      fetchCoordinatorDashboard();
    } catch (err) {
      // The server will send a meaningful error if assignment is invalid
      Alert.alert('Error', (err as any).response?.data?.message || 'Failed to assign examiners');
    } finally {
      setSaving(false);
    }
  };

  // ── Open the assign-examiners modal for a defense milestone stuck at
  //    'pending' — either it already has examiners and the panel just never
  //    opened, or none have been assigned yet at all. Pre-fills the known
  //    examiners when there are any; submitting it runs the normal
  //    assign-examiners flow, which is what actually opens the panel on the
  //    milestone.
  const handleReopenDefenseScheduling = (project: Project, milestone: AssignedMilestone) => {
    const knownExaminerIds = project.examinerIds ?? [];
    setSelectedMilestone({
      id: milestone.id,
      projectId: project.id,
      projectTitleHe: project.titleHe,
      projectTitleEn: project.titleEn,
      type: 'defense',
      status: milestone.status,
      studentNames: milestone.studentNames,
      studentIds: project.enrolledStudentIds ?? [],
      supervisorId: project.supervisorId ?? '',
      supervisorScore: null,
      examinerIds: project.examinerIds ?? [],
      examiner1Score: null,
      examiner2Score: null,
      gradeWeights: null,
      dueDate: milestone.dueDate,
      facultyId: project.facultyId,
      defenseDate: milestone.defenseDate,
      defenseRoom: milestone.defenseRoom,
    });
    setProjectId(project.id);
    const startingCount = Math.max(1, knownExaminerIds.length || 2);
    setExaminerSlots(
      knownExaminerIds.length > 0
        ? knownExaminerIds.map((id) => ({ type: 'internal' as const, id, ext: { name: '', email: '', institution: '' } }))
        : Array.from({ length: startingCount }, emptyExaminerSlot)
    );
    setWeightSupervisor('40');
    setWeightEachExaminer(String(Math.round((60 / startingCount) * 10) / 10));
    setAssignModal(true);
  };

  // ── Set defense logistics (time/room/building) — the date itself was
  //    already locked in by the examiner date-matching flow ─────────────────
  const openDefenseLogisticsModal = (project: Project, milestone: AssignedMilestone) => {
    setSelectedProjectForDefense(project);
    setSelectedDefenseMilestone(milestone);
    setDefenseModal(true);
  };

  /** Secondary action under a defense card's main button: fix the defense
   *  date directly. Mirrors web's DefenseTab.tsx ReserveDateButton. */
  const renderReserveDateButton = (project: Project, milestone: AssignedMilestone) => (
    <Pressable
      onPress={() => setReserveTarget({ project, milestone })}
      accessibilityRole="button"
      style={{ marginTop: 8, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 9, alignItems: 'center' }}
    >
      <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface }}>
        📅 {lang === 'he' ? 'שריין מועד הגנה' : 'Reserve defense date'}
      </Text>
    </Pressable>
  );

  // ── Date-conflict resolution (examiners had no common date) ──────────────
  const openConflictModal =(project: Project, milestone: AssignedMilestone) => {
    setConflictProject(project);
    setConflictMilestone(milestone);
    const panel = milestone.defensePanel ?? [];
    setReplacedExaminerKey(panel[0] ? `${panel[0].type}:${panel[0].ref}` : '');
    setReplacementType('internal');
    setReplacementInternalId('');
    setReplacementExt({ name: '', email: '', institution: '' });
    setConflictModal(true);
  };

  const handleKeepExaminers = async () => {
    if (!conflictMilestone) return;
    try {
      setSaving(true);
      const res = await apiClient.post(`/api/coordinator/milestones/${conflictMilestone.id}/resolve-date-conflict`, {
        action: 'keep_examiners',
      });
      setConflictModal(false);
      Alert.alert(
        '✅',
        lang === 'he'
          ? `נבחר תאריך הגנה: ${res.data.date}`
          : `Defense date auto-selected: ${res.data.date}`
      );
      fetchCoordinatorDashboard();
    } catch (err) {
      Alert.alert('Error', (err as any).response?.data?.message || 'Failed to auto-select a date');
    } finally {
      setSaving(false);
    }
  };

  const handleReplaceExaminer = async () => {
    if (!conflictMilestone || !replacedExaminerKey) return;
    if (replacementType === 'internal' && !replacementInternalId) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור בוחן חלופי' : 'Please select a replacement examiner');
      return;
    }
    if (replacementType === 'external' && (!replacementExt.name.trim() || !replacementExt.email.trim())) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'שם ואימייל הם שדות חובה' : 'Name and email are required');
      return;
    }
    try {
      setSaving(true);
      await apiClient.post(`/api/coordinator/milestones/${conflictMilestone.id}/resolve-date-conflict`, {
        action: 'replace_examiner',
        replacedExaminerKey,
        newExaminer: buildExaminerPayload({ type: replacementType, id: replacementInternalId, ext: replacementExt }),
      });
      setConflictModal(false);
      Alert.alert('✅', lang === 'he' ? 'הבוחן הוחלף — ממתין לתאריכים מהבוחן החדש' : 'Examiner replaced — awaiting the new examiner\'s dates');
      fetchCoordinatorDashboard();
    } catch (err) {
      Alert.alert('Error', (err as any).response?.data?.message || 'Failed to replace examiner');
    } finally {
      setSaving(false);
    }
  };

  // Defense milestones that need coordinator attention right now: either
  // stuck in a date conflict, or date-confirmed and waiting on time/room/
  // building. (`awaiting_defense_date`/`scheduled` need no coordinator action.)
  const defenseSchedulingItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => m.type === 'defense' && (m.status === 'date_conflict' || m.status === 'defense_date_set'))
      .map((m) => ({ project: p, milestone: m }))
  );

  // Defense milestones where examiners are already assigned and the panel is
  // just waiting on the (automatic) date-matching process — no coordinator
  // action needed here, but the coordinator should still be able to SEE who
  // is already in the defense pipeline and who their examiners are.
  // Coordinator-picks defense: everyone picked 3 dates, the administrative
  // coordinator sets the date (utils/defenseDatePicks.ts).
  const coordinatorPickItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => m.type === 'defense' && m.status === 'defense_date_coordinator')
      .map((m) => ({ project: p, milestone: m }))
  );

  const awaitingDateItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => m.type === 'defense' && m.status === 'awaiting_defense_date')
      .map((m) => ({ project: p, milestone: m }))
  );

  // The matched defense date lives on the milestone's `dueDate` field (set by
  // the date-matching flow), not `defenseDate` — and it can arrive either as
  // an ISO string, a client Timestamp instance, or an Admin-SDK-serialized
  // `{ _seconds, _nanoseconds }` object depending on the code path, so
  // normalize all three shapes here.
  const parseServerDate = (value: any): Date | null => {
    if (!value) return null;
    if (typeof value === 'string') {
      const d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof value.toDate === 'function') return value.toDate();
    if (typeof value._seconds === 'number') return new Date(value._seconds * 1000);
    return null;
  };

  // Defenses that already took place (scheduled, date in the past) but where
  // at least one panel member — internal or external — hasn't submitted a
  // grade yet. Grading itself is tracked per-examiner in `examinerGrading`
  // (keyed by defensePanel ref), not the legacy examiner1Score/examiner2Score
  // fields, which only apply to earlier milestone types.
  const now = Date.now();
  const expiredUngradedItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'scheduled') return false;
        const defenseDate = parseServerDate(m.dueDate);
        if (!defenseDate || defenseDate.getTime() >= now) return false;
        const grading = m.examinerGrading ?? {};
        return (m.defensePanel ?? []).some((member) => !grading[member.ref]?.gradedAt);
      })
      .map((m) => ({ project: p, milestone: m }))
  );

  // Defenses that are fully confirmed (time/room/building set, status
  // 'scheduled') but whose date hasn't arrived yet. These previously had no
  // bucket at all — invisible from the moment logistics were set until the
  // date passed — so the coordinator lost visibility on confirmed defenses.
  const scheduledUpcomingItems = projects.flatMap((p) =>
    (p.milestones ?? [])
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'scheduled') return false;
        const defenseDate = parseServerDate(m.dueDate);
        return !!defenseDate && defenseDate.getTime() >= now;
      })
      .map((m) => ({ project: p, milestone: m }))
  );

  // Defense milestones stuck at their initial 'pending' state, ready for the
  // coordinator to assign examiners. Every milestone (including defense) is
  // created 'pending' upfront at project enrollment (see
  // projectEnrollment.ts), so status alone can't tell "genuinely next up"
  // apart from "just hasn't been reached yet" — only checking that every
  // earlier-ordered milestone on the same project has actually finished can.
  // Generalized on `order` instead of assuming a 'final_report' milestone
  // exists right before 'defense' — some faculty chains don't have one at
  // all (see seedDataScienceWorkflowTemplate.ts), and this still works for
  // the ones that do. Also still catches the case where examiners were
  // already assigned but the panel never opened (e.g.
  // openDefenseSchedulingIfPanelReady threw) — the render branch below
  // distinguishes the two with different copy. Still mid-chain (has
  // `routing` and hasn't finished pre-checks yet) means it's genuinely
  // handled elsewhere; once the chain finishes (chainPrecheckComplete) it's
  // back to being this tab's problem, same as a defense milestone with no
  // chain at all.
  const stuckPendingItems = projects.flatMap((p) => {
    const milestones = p.milestones ?? [];
    return milestones
      .filter((m) => {
        if (m.type !== 'defense' || m.status !== 'pending') return false;
        if (m.routing && m.routing.length > 0 && !m.chainPrecheckComplete) return false;
        const myOrder = resolveMilestoneOrder(m);
        return !milestones.some(
          (other) => other.id !== m.id && sharesStudent(other, m) && resolveMilestoneOrder(other) < myOrder && other.status !== 'coordinator_approved'
        );
      })
      .map((m) => ({ project: p, milestone: m }));
  });

  const daysUntilDefense = (date: Date | null): number | null =>
    date ? Math.ceil((date.getTime() - now) / (1000 * 60 * 60 * 24)) : null;

  // ── Unified, colorable, sortable list of every defense-related card ──
  // Merges the five buckets above so the whole tab can be sorted by one
  // criterion (name / needs-examiners / days-left) instead of five fixed,
  // unsorted sections.
  const defenseCards = [
    ...defenseSetups.map((m) => ({
      kind: 'setup' as const,
      key: m.id,
      titleHe: m.projectTitleHe,
      titleEn: m.projectTitleEn,
      daysLeft: null as number | null,
      needsExaminers: true,
      setup: m,
    })),
    ...stuckPendingItems.map(({ project, milestone }) => ({
      kind: 'stuckPending' as const,
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: null as number | null,
      needsExaminers: true,
      project,
      milestone,
    })),
    ...awaitingDateItems.map(({ project, milestone }) => ({
      kind: 'awaitingDate' as const,
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: null as number | null,
      needsExaminers: false,
      project,
      milestone,
    })),
    ...coordinatorPickItems.map(({ project, milestone }) => ({
      kind: 'coordinatorPick' as const,
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: null as number | null,
      needsExaminers: false,
      project,
      milestone,
    })),
    ...defenseSchedulingItems.map(({ project, milestone }) => ({
      kind: (milestone.status === 'date_conflict' ? 'conflict' : 'dateSet') as 'conflict' | 'dateSet',
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: milestone.status === 'defense_date_set' ? daysUntilDefense(parseServerDate(milestone.dueDate)) : null,
      needsExaminers: false,
      project,
      milestone,
    })),
    ...scheduledUpcomingItems.map(({ project, milestone }) => ({
      kind: 'scheduledUpcoming' as const,
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: daysUntilDefense(parseServerDate(milestone.dueDate)),
      needsExaminers: false,
      project,
      milestone,
    })),
    ...expiredUngradedItems.map(({ project, milestone }) => ({
      kind: 'expiredUngraded' as const,
      key: milestone.id,
      titleHe: project.titleHe,
      titleEn: project.titleEn,
      daysLeft: daysUntilDefense(parseServerDate(milestone.dueDate)),
      needsExaminers: false,
      project,
      milestone,
    })),
  ];

  // Color = status priority first (conflicts/overdue always red, pending
  // action always amber), then urgency-by-date for confirmed defenses.
  const getDefenseAccent = (card: typeof defenseCards[number]): string => {
    if (card.kind === 'conflict' || card.kind === 'expiredUngraded' || card.kind === 'coordinatorPick') return '#EF4444';
    if (card.kind === 'setup' || card.kind === 'awaitingDate' || card.kind === 'stuckPending') return '#F59E0B';
    if (card.daysLeft === null) return '#F59E0B';
    if (card.daysLeft <= 3) return '#EF4444';
    if (card.daysLeft <= 7) return '#F59E0B';
    return '#10B981';
  };

  const sortedDefenseCards = [...defenseCards].sort((a, b) => {
    if (defenseSort === 'name') {
      const an = (lang === 'he' ? a.titleHe : a.titleEn) || '';
      const bn = (lang === 'he' ? b.titleHe : b.titleEn) || '';
      return an.localeCompare(bn);
    }
    if (defenseSort === 'needsExaminers' && a.needsExaminers !== b.needsExaminers) {
      return a.needsExaminers ? -1 : 1;
    }
    // Soonest/most-overdue first; items with no confirmed date yet sink to the bottom.
    if (a.daysLeft === null && b.daysLeft === null) return 0;
    if (a.daysLeft === null) return 1;
    if (b.daysLeft === null) return -1;
    return a.daysLeft - b.daysLeft;
  });

  // The Defenses tab lists only defenses still being coordinated. A fully
  // scheduled one (status 'scheduled' — upcoming, or past and waiting on
  // examiner grades) is off the list; overdue grading still surfaces in
  // Urgent Actions. Mirrors web's isScheduledDefenseCard (DefenseTab.tsx).
  const listedDefenseCards = sortedDefenseCards.filter((c) => c.kind !== 'scheduledUpcoming' && c.kind !== 'expiredUngraded');

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#8B5CF6" />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <TopBar
        name={coordinatorName}
        role="coordinator"
        lang={lang}
        isRtl={isRtl}
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
        extraMenuItems={[
          {
            key: 'relay-tasks', icon: '📨',
            label: lang === 'he' ? 'החלטות להעברה' : 'Decisions to Relay',
            onPress: () => router.push('/relay-tasks' as any),
          },
        ]}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabBar}>
        {([
          // Overview is the default landing tab (see the useState above) —
          // a read-only summary, matching the same change on web's
          // coordinator dashboard.
          { key: 'overview', heLabel: 'סקירה', enLabel: 'Overview', badge: 0 },
          { key: 'inProgress', heLabel: 'פרויקטים פעילים', enLabel: 'In Progress',       badge: inProgressProjects.length },
          { key: 'pending', heLabel: 'ממתין לאישור', enLabel: 'Pending Approval', badge: pendingMilestones.length },
          { key: 'defense', heLabel: 'הגנות',         enLabel: 'Defenses',         badge: listedDefenseCards.length },
          { key: 'milestones', heLabel: 'אבני דרך', enLabel: 'Milestones', badge: 0 },
          { key: 'recommendations', heLabel: 'המלצות בוחנים', enLabel: 'Examiner Recs', badge: examinerRecs.length },
          { key: 'signoffs', heLabel: 'ממתין לאישור ציונים ובוחנים', enLabel: 'Awaiting Grade/Examiner Approval', badge: newItemBadgeFor('signoffs') },
        ] as const).map((tab) => (
          <TourTarget key={tab.key} tourKey={tab.key}>
            <Pressable
              style={[styles.tab, activeTab === tab.key && styles.tabActive]}
              onPress={() => setActiveTab(tab.key)}
              accessibilityRole="button"
            >
              <Text style={[styles.tabText, activeTab === tab.key && styles.tabTextActive]} numberOfLines={1}>
                {lang === 'he' ? tab.heLabel : tab.enLabel}
              </Text>
              {tab.badge > 0 && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{tab.badge}</Text>
                </View>
              )}
            </Pressable>
          </TourTarget>
        ))}
        <TourTarget tourKey="deadlines">
          <Pressable
            style={[styles.tab, activeTab === 'deadlines' && styles.tabActive]}
            onPress={() => setActiveTab('deadlines')}
            accessibilityRole="button"
          >
            <Text style={styles.tabText} numberOfLines={1}>{lang === 'he' ? 'מועדי הגשה' : 'DeadLines'}</Text>
            {newItemBadgeFor('deadlines') > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{newItemBadgeFor('deadlines')}</Text>
              </View>
            )}
          </Pressable>
        </TourTarget>
        {activeRole !== 'administrative_secretary' && (
          <TourTarget tourKey="archived">
            <Pressable
              style={[styles.tab, activeTab === 'archived' && styles.tabActive]}
              onPress={() => setActiveTab('archived')}
              accessibilityRole="button"
            >
              <Text style={styles.tabText} numberOfLines={1}>{lang === 'he' ? 'ארכיון' : 'Archived'}</Text>
              {newItemBadgeFor('archived') > 0 && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{newItemBadgeFor('archived')}</Text>
                </View>
              )}
            </Pressable>
          </TourTarget>
        )}
        <TourTarget tourKey="studentsReport">
          <Pressable
            style={[styles.tab, activeTab === 'studentsReport' && styles.tabActive]}
            onPress={() => setActiveTab('studentsReport')}
            accessibilityRole="button"
          >
            <Text style={styles.tabText} numberOfLines={1}>{lang === 'he' ? 'דוח סטודנטים' : 'Students Report'}</Text>
          </Pressable>
        </TourTarget>
      </ScrollView>

      <ScrollView ref={contentScrollRef} contentContainerStyle={styles.content}>

        {activeTab === 'overview' && (() => {
          const alertCards = sortedDefenseCards.filter((c) => c.kind === 'conflict' || c.kind === 'expiredUngraded');
          // Every defense card the coordinator has something to DO about —
          // broader than alertCards above (that one's just the two most
          // severe kinds, for the red "System Alerts" metric tile). Excludes
          // 'awaitingDate' (ball's in the examiners' court) and
          // 'scheduledUpcoming' (already on track, nothing to fix).
          const defenseActionCards = sortedDefenseCards.filter((c) => c.kind !== 'awaitingDate' && c.kind !== 'scheduledUpcoming');
          // Students late on a milestone submission — deadlines' daysLeft
          // goes negative once overdue (see the 'deadlines' tab below).
          const lateMilestones = deadlines.filter((d: any) => typeof d.daysLeft === 'number' && d.daysLeft < 0);
          // Quick-jump-to-fix-screen taps on Urgent Actions cards are a
          // coordinator convenience only — administrative_secretary shares
          // this screen but has its own dashboard as its actual home, so
          // cards render as plain (non-tappable) info for that role instead.
          const canQuickNavigate = activeRole !== 'administrative_secretary';
          const defenseActionLabel = (kind: string) => {
            switch (kind) {
              case 'setup':
              case 'stuckPending':
                return lang === 'he' ? 'טרם שובצו בוחנים' : 'Needs Examiners';
              case 'conflict':
                return lang === 'he' ? 'התנגשות תאריכים' : 'Date Conflict';
              case 'coordinatorPick':
                return lang === 'he' ? 'יש לקבוע מועד' : 'Set Date';
              case 'dateSet':
                return lang === 'he' ? 'יש לקבוע פרטים' : 'Set Logistics';
              case 'expiredUngraded':
                return lang === 'he' ? 'הגנה שחלפה ללא ציון' : 'Overdue Grading';
              default:
                return lang === 'he' ? 'הגנה' : 'Defense';
            }
          };
          return (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Pressable style={apStyles.metricCard} onPress={() => setActiveTab('inProgress')} accessibilityRole="button">
                  <Text style={apStyles.metricLabel}>{lang === 'he' ? 'פרויקטים פעילים' : 'Active Projects'}</Text>
                  <Text style={apStyles.metricValue}>{inProgressProjects.length}</Text>
                </Pressable>
                <Pressable style={apStyles.metricCard} onPress={() => setActiveTab('pending')} accessibilityRole="button">
                  <Text style={apStyles.metricLabel}>{lang === 'he' ? 'הגשות ממתינות לבדיקה' : 'Submissions Pending Review'}</Text>
                  <Text style={apStyles.metricValue}>{pendingMilestones.length}</Text>
                </Pressable>
                <Pressable style={apStyles.metricCard} onPress={() => setActiveTab('defense')} accessibilityRole="button">
                  <Text style={apStyles.metricLabel}>{lang === 'he' ? 'הגנות' : 'Defenses'}</Text>
                  <Text style={apStyles.metricValue}>{listedDefenseCards.length}</Text>
                </Pressable>
                <Pressable style={[apStyles.metricCard, apStyles.metricCardAlert]} onPress={() => setActiveTab('defense')} accessibilityRole="button">
                  <Text style={[apStyles.metricLabel, apStyles.metricLabelAlert]}>{lang === 'he' ? 'התראות מערכת' : 'System Alerts'}</Text>
                  <Text style={[apStyles.metricValue, apStyles.metricValueAlert]}>{alertCards.length}</Text>
                </Pressable>
              </View>

              <View style={apStyles.sectionCard}>
                <Text style={apStyles.sectionTitle}>⚠️ {lang === 'he' ? 'פעולות דחופות' : 'Urgent Actions'}</Text>
                {defenseActionCards.length === 0 && pendingMilestones.length === 0 && lateMilestones.length === 0 && committeeTasks.length === 0 && thesisExamTasks.length === 0 ? (
                  <Text style={apStyles.emptyText}>✅ {lang === 'he' ? 'אין פעולות דחופות כרגע' : 'Nothing urgent right now'}</Text>
                ) : (
                  <>
                    {/* 0. Thesis exam steps waiting on this user personally
                        (picking dates, approvals, the exam form) — first,
                        since one person not acting holds up the whole exam.
                        Mirrors web's coordinator/home. */}
                    {thesisExamTasks.map((x) => (
                      <Pressable key={`exam-${x.milestoneId}-${x.kind}`} style={[apStyles.feedItem, apStyles.feedItemAlert]} onPress={() => router.push({ pathname: '/thesis-exam', params: { lang, milestoneId: x.milestoneId } } as any)} accessibilityRole="button">
                        <Text style={[apStyles.feedBadge, apStyles.feedBadgeAlert]}>{lang === 'he' ? 'בחינת תזה' : 'Thesis Exam'}</Text>
                        <Text style={apStyles.feedTitle}>
                          {`${thesisExamTaskLabel(x.kind, lang)}${x.deadline ? (lang === 'he' ? ` עד ${formatTaskDeadline(x.deadline, lang)}` : ` by ${formatTaskDeadline(x.deadline, lang)}`) : ''} — ${x.studentNames.join(', ') || (lang === 'he' ? x.projectTitleHe : x.projectTitleEn)}`}
                        </Text>
                      </Pressable>
                    ))}
                    {/* 1. Defense exams needing coordinator attention
                        (examiners, date conflicts, logistics, overdue
                        grading). */}
                    {defenseActionCards.slice(0, 3).map((c) => {
                      const row = (
                        <>
                          <Text style={[apStyles.feedBadge, apStyles.feedBadgeAlert]}>{defenseActionLabel(c.kind)}</Text>
                          <Text style={apStyles.feedTitle}>{lang === 'he' ? c.titleHe : c.titleEn}</Text>
                        </>
                      );
                      return canQuickNavigate ? (
                        <Pressable key={c.key} style={[apStyles.feedItem, apStyles.feedItemAlert]} onPress={() => (c.kind === 'expiredUngraded' ? setActiveTab('signoffs') : focusItem('defense', `defense-${c.key}`))} accessibilityRole="button">
                          {row}
                        </Pressable>
                      ) : (
                        <View key={c.key} style={[apStyles.feedItem, apStyles.feedItemAlert]}>{row}</View>
                      );
                    })}
                    {/* 2. Submissions awaiting review/approve/reject —
                        pendingMilestones is already filtered to whatever the
                        project's workflow template says is currently the
                        coordinator's turn to act on. */}
                    {pendingMilestones.slice(0, 3).map((m) => {
                      const row = (
                        <>
                          <Text style={apStyles.feedBadge}>{lang === 'he' ? 'ממתין לאישור' : 'Pending Approval'}</Text>
                          <Text style={apStyles.feedTitle}>{lang === 'he' ? m.projectTitleHe : m.projectTitleEn}</Text>
                        </>
                      );
                      return canQuickNavigate ? (
                        <Pressable
                          key={m.id}
                          style={apStyles.feedItem}
                          onPress={() => {
                            setExpandedCards((prev) => ({ ...prev, [m.id]: true }));
                            focusItem('pending', `pending-${m.id}`);
                          }}
                          accessibilityRole="button"
                        >
                          {row}
                        </Pressable>
                      ) : (
                        <View key={m.id} style={apStyles.feedItem}>{row}</View>
                      );
                    })}
                    {/* 3. Students late on a milestone submission. */}
                    {lateMilestones.slice(0, 3).map((d: any) => {
                      const key = `${d.milestoneId ?? d.id}-${d.studentId ?? ''}`;
                      const row = (
                        <>
                          <Text style={[apStyles.feedBadge, apStyles.feedBadgeAlert]}>{lang === 'he' ? 'הגשה באיחור' : 'Late Submission'}</Text>
                          <Text style={apStyles.feedTitle}>{`${d.studentName ?? ''}${d.projectTitle ? ` — ${d.projectTitle}` : ''}`}</Text>
                        </>
                      );
                      return canQuickNavigate ? (
                        <Pressable key={key} style={[apStyles.feedItem, apStyles.feedItemAlert]} onPress={() => focusItem('deadlines', deadlineKey(d))} accessibilityRole="button">
                          {row}
                        </Pressable>
                      ) : (
                        <View key={key} style={[apStyles.feedItem, apStyles.feedItemAlert]}>{row}</View>
                      );
                    })}
                    {/* 4. Committee reviews / chair decisions waiting on
                        this user personally — always tappable: the
                        committees screen is their own work, not a
                        coordinator-only fix screen. */}
                    {committeeTasks.slice(0, 3).map((c) => (
                      <Pressable
                        key={c.id}
                        style={apStyles.feedItem}
                        // Opens that review / the chair's decision directly
                        // (app/committees.tsx's deep link).
                        onPress={() => router.push((c.id.startsWith('chair-')
                          ? { pathname: '/committees', params: { chairMilestoneId: c.id.slice('chair-'.length) } }
                          : { pathname: '/committees', params: { milestoneId: c.id } }) as any)}
                        accessibilityRole="button"
                      >
                        <Text style={apStyles.feedBadge}>
                          {c.isChairman ? (lang === 'he' ? 'החלטת יו"ר ועדה' : 'Committee Chair Decision') : (lang === 'he' ? 'בדיקת ועדה' : 'Committee Review')}
                        </Text>
                        <Text style={apStyles.feedTitle}>{lang === 'he' ? c.titleHe : c.titleEn}</Text>
                      </Pressable>
                    ))}
                  </>
                )}
              </View>
            </>
          );
        })()}

        {activeTab === 'milestones' && (
          <>
            {inProgressProjects.length === 0 ? (
              <View style={styles.empty}>
                <Text style={styles.emptyEmoji}>🎯</Text>
                <Text style={styles.emptyText}>{lang === 'he' ? 'אין פרויקטים פעילים' : 'No active projects'}</Text>
              </View>
            ) : (
              inProgressProjects.map((p: any) => {
                const students = p.students ?? [];
                const overallProgress = students.length > 0
                  ? Math.round(students.reduce((sum: number, s: any) => sum + (s.progress ?? 0), 0) / students.length)
                  : 0;
                const accentColor = overallProgress >= 100 ? '#3f6b4c' : ap.primary;
                return (
                  <View key={p.id} style={[apStyles.trackerCard, { borderLeftColor: accentColor }]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={apStyles.trackerTitle} numberOfLines={2}>{lang === 'he' ? p.projectTitleHe : p.projectTitleEn}</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <FacultyBadge facultyId={p.facultyId} lang={lang} />
                        <View style={[apStyles.trackerPctBadge, { backgroundColor: overallProgress >= 100 ? '#eaf1ec' : '#e3e8f7' }]}>
                          <Text style={[apStyles.trackerPctBadgeText, { color: accentColor }]}>{overallProgress}%</Text>
                        </View>
                      </View>
                    </View>
                    <View style={apStyles.trackerBarTrack}>
                      <View style={[apStyles.trackerBarFill, { width: `${overallProgress}%`, backgroundColor: accentColor }]} />
                    </View>
                    <Text style={apStyles.trackerMeta}>
                      👥 {students.length} {lang === 'he' ? 'סטודנטים' : 'students'}
                    </Text>
                  </View>
                );
              })
            )}
          </>
        )}

        {activeTab === 'pending' && (
          <>
            <FieldGuideOverlay guideKey={PENDING_TAB_GUIDE_KEY} steps={PENDING_TAB_FIELD_GUIDE} />
            {pendingMilestones.length === 0 ? (
              <View style={styles.empty}>
                <Text style={styles.emptyEmoji}>✅</Text>
                <Text style={styles.emptyText}>
                  {lang === 'he' ? 'אין אבני דרך הממתינות לאישור' : 'No milestones awaiting approval'}
                </Text>
              </View>
            ) : (
              pendingMilestones.map((m) => (
                <Pressable
                  key={m.id}
                  onLayout={onItemLayout(`pending-${m.id}`)}
                  style={[
                    styles.card,
                    apStyles.pendingCardAccent,
                    expandedCards[m.id] && styles.cardExpanded,
                    focusRing(`pending-${m.id}`),
                  ]}
                  onPress={() => toggleCardExpansion(m.id)}
                  accessibilityRole="button"
                >
                  <View style={apStyles.pendingBadge}>
                    <Text style={apStyles.pendingBadgeText}>
                      📤 {lang === 'he' ? 'ממתין לאישור' : 'Awaiting Approval'}
                    </Text>
                  </View>
                  <View style={styles.cardHeader}>
                    <Text style={styles.milestoneType}>
                      {milestoneDisplayName(m, lang, MILESTONE_LABEL)}
                    </Text>
                    <FacultyBadge facultyId={m.facultyId} lang={lang} />
                  </View>
                  <Text style={styles.cardTitle}>
                    {lang === 'he' ? m.projectTitleHe : m.projectTitleEn}
                  </Text>
                  <View style={apStyles.statRow}>
                    <View>
                      <Text style={apStyles.statLabel}>{lang === 'he' ? 'סטודנטים' : 'Students'}</Text>
                      <Text style={apStyles.statValue}>👤 {m.studentNames.join(', ')}</Text>
                    </View>
                    {m.supervisorScore !== null && (
                      <View>
                        <Text style={apStyles.statLabel}>{lang === 'he' ? 'ציון מנחה' : 'Supervisor Score'}</Text>
                        <Text style={[apStyles.statValue, { fontWeight: '700' }]}>🏆 {m.supervisorScore}</Text>
                      </View>
                    )}
                  </View>
                  {expandedCards[m.id] && (
                    <View style={styles.expandedSection}>

                      {/* Supervisor comment */}
                      {(m.supervisorScore !== null || m.supervisorComment) ? (
                        <View style={styles.expandedBox}>
                          <Text style={styles.expandedTitle}>
                            {lang === 'he' ? '💬 מנחה' : '💬 Supervisor'}
                          </Text>
                          {m.supervisorScore !== null && (
                            <Text style={styles.expandedText}>
                              {lang === 'he' ? 'ציון:' : 'Score:'} {m.supervisorScore}
                            </Text>
                          )}
                          {m.supervisorComment ? (
                            <Text style={styles.expandedText}>{m.supervisorComment}</Text>
                          ) : null}
                        </View>
                      ) : null}

                      {/* Student submission note */}
                      {m.submissionNote ? (
                        <View style={styles.expandedBox}>
                          <Text style={styles.expandedTitle}>
                            {lang === 'he' ? '📝 הערת סטודנט' : '📝 Student Note'}
                          </Text>

                          <Text style={styles.expandedText}>
                            {m.submissionNote}
                          </Text>
                        </View>
                      ) : null}

                      {/* Uploaded files */}
                      {m.fileUrls && m.fileUrls.length > 0 && (
                        <View style={styles.expandedBox}>
                          <Text style={styles.expandedTitle}>
                            {lang === 'he' ? '📎 קבצים שהועלו' : '📎 Uploaded Files'}
                          </Text>

                          {m.fileUrls.map((url, index) => (
                            <Pressable
                              key={index}
                              style={styles.fileBtn}
                              onPress={() => {
                                router.push({
                                  pathname: '/pdfViewer',
                                  params: { url },
                                })}
                              }
                              accessibilityRole="button"
                            >
                              <Text style={styles.fileBtnText}>
                                📄 {lang === 'he'
                                  ? `קובץ ${index + 1}`
                                  : `File ${index + 1}`}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      )}
                    </View>
                  )}

                  {/* ── Action buttons ── */}
                  <View style={styles.actionRow}>
                    {m.type === 'research_proposal' ? (
                      <Pressable
                        style={styles.approveBtn}
                        onPress={() => setProposalDecisionFor(m)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.approveBtnText}>
                          📋 {lang === 'he' ? 'המלצת רכז הפרויקטים' : "Coordinator's recommendation"}
                        </Text>
                      </Pressable>
                    ) : (
                      <>
                        <Pressable
                          style={styles.approveBtn}
                          onPress={() => handleApprove(m)}
                          accessibilityRole="button"
                        >
                          <Text style={styles.approveBtnText}>
                            {m.type === 'final_report'
                              ? (lang === 'he' ? '👥 אשר + הקצה בוחנים' : '👥 Approve + Assign Examiners')
                              : (lang === 'he' ? '✅ אשר' : '✅ Approve')}
                          </Text>
                        </Pressable>
                        <Pressable
                          style={styles.rejectBtn}
                          onPress={() => handleReject(m)}
                          accessibilityRole="button"
                        >
                          <Text style={styles.rejectBtnText}>
                            {m.type === 'final_report'
                              ? (lang === 'he' ? '👥 דחה + אל תקצה בוחנים' : '👥 Reject + Do Not Assign Examiners')
                              : (lang === 'he' ? '❌ דחה' : '❌ Reject')}
                          </Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                </Pressable>
              ))
            )}
          </>
        )}

        {activeTab === 'defense' && (
  <>
    <FieldGuideOverlay guideKey={DEFENSE_TAB_GUIDE_KEY} steps={DEFENSE_TAB_FIELD_GUIDE} />
    {/* ── Sort selector ── */}
    <View style={styles.sortRow}>
      {([
        { key: 'daysLeft' as const,       heLabel: 'ימים להגנה',      enLabel: 'Days left' },
        { key: 'needsExaminers' as const, heLabel: 'טרם הוקצו בוחנים', enLabel: 'Needs examiners' },
        { key: 'name' as const,           heLabel: 'שם פרויקט',        enLabel: 'Name' },
      ]).map((opt) => (
        <Pressable
          key={opt.key}
          style={[styles.sortChip, defenseSort === opt.key && styles.sortChipActive]}
          onPress={() => setDefenseSort(opt.key)}
          accessibilityRole="button"
        >
          <Text style={[styles.sortChipText, defenseSort === opt.key && styles.sortChipTextActive]}>
            {lang === 'he' ? opt.heLabel : opt.enLabel}
          </Text>
        </Pressable>
      ))}
    </View>

    {listedDefenseCards.length === 0 ? (
      <View style={styles.empty}>
        <Text style={styles.emptyEmoji}>🎓</Text>
        <Text style={styles.emptyText}>
          {lang === 'he' ? 'אין הגנות לתיאום' : 'No defenses to schedule'}
        </Text>
      </View>
    ) : (
      // Each card sits in a wrapper that reports its offset and carries the
      // focus ring, so an Urgent Actions row can land on it.
      listedDefenseCards.map((card) => <View key={card.key} onLayout={onItemLayout(`defense-${card.key}`)} style={focusRing(`defense-${card.key}`)}>{(() => {
        const accentStyle = { borderLeftWidth: 4, borderLeftColor: getDefenseAccent(card) };

        // ── Bucket 1: final report graded — needs approval + examiner assignment ──
        if (card.kind === 'setup') {
          const m = card.setup;
          return (
            <Pressable
              key={card.key}
              style={[styles.card, accentStyle, expandedCards[m.id] && styles.cardExpanded]}
              onPress={() => toggleCardExpansion(m.id)}
              accessibilityRole="button"
            >
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? m.projectTitleHe : m.projectTitleEn}
                </Text>
                <FacultyBadge facultyId={m.facultyId} lang={lang} />
              </View>

              <Text style={styles.cardMeta}>👤 {m.studentNames.join(', ')}</Text>
              {m.supervisorName ? (
                <Text style={styles.cardMeta}>👨‍🏫 {lang === 'he' ? 'מנחה:' : 'Supervisor:'} {m.supervisorName}</Text>
              ) : null}
              {m.examinerIds.length > 0 && (
                <Text style={styles.cardMeta}>
                  🔬 {lang === 'he' ? 'בוחנים הוקצו' : 'Examiners assigned'}: {m.examinerIds.length}
                </Text>
              )}
              {m.defenseDate ? (
                <View style={styles.defenseDateBadge}>
                  <Text style={styles.defenseDateText}>
                    📅 {m.defenseDate}{m.defenseRoom ? ` | ${m.defenseRoom}` : ''}
                  </Text>
                </View>
              ) : null}

              {expandedCards[m.id] && (
                <View style={styles.expandedSection}>
                  <View style={styles.expandedBox}>
                    <Text style={styles.expandedTitle}>
                      {lang === 'he' ? '👤 סטודנטים' : '👤 Students'}
                    </Text>
                    {m.studentNames.map((name, i) => (
                      <Text key={i} style={styles.expandedText}>• {name}</Text>
                    ))}
                  </View>

                  {m.supervisorName ? (
                    <View style={styles.expandedBox}>
                      <Text style={styles.expandedTitle}>
                        {lang === 'he' ? '👨‍🏫 מנחה' : '👨‍🏫 Supervisor'}
                      </Text>
                      <Text style={styles.expandedText}>{m.supervisorName}</Text>
                    </View>
                  ) : null}

                  {m.milestoneGrades && m.milestoneGrades.length > 0 && (
                    <View style={styles.expandedBox}>
                      <Text style={styles.expandedTitle}>
                        {lang === 'he' ? '📊 ציונים לפי אבן דרך' : '📊 Grades by Milestone'}
                      </Text>
                      {m.milestoneGrades.map((mg, i) => (
                        <View key={i} style={styles.gradeRow}>
                          <Text style={styles.expandedText}>
                            {milestoneDisplayName(mg, lang, MILESTONE_LABEL)}
                          </Text>
                          <Text style={[
                            styles.expandedText,
                            { fontWeight: '700', color: mg.score !== null ? '#10B981' : '#8899BB' }
                          ]}>
                            {mg.score !== null ? `${mg.score}` : (lang === 'he' ? 'טרם נוקד' : 'Not graded')}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              )}

              <View style={styles.actionRow}>
                <Pressable style={styles.approveBtn} onPress={() => handleApprove(m)} accessibilityRole="button">
                  <Text style={styles.approveBtnText}>
                    {lang === 'he' ? '👥 אשר + הקצה בוחנים' : '👥 Approve + Assign Examiners'}
                  </Text>
                </Pressable>
                <Pressable style={styles.rejectBtn} onPress={() => handleReject(m)} accessibilityRole="button">
                  <Text style={styles.rejectBtnText}>
                    {lang === 'he' ? '👥 דחה + אל תקצה בוחנים' : '👥 Reject + Do Not Assign Examiners'}
                  </Text>
                </Pressable>
              </View>
            </Pressable>
          );
        }

        // ── Bucket: defense milestone stuck at 'pending' — either examiners
        //    are already on the project and the panel just never opened, or
        //    none have been assigned yet at all. Same action either way
        //    (assignExaminers/AssignExaminersModal doesn't care which). ──
        if (card.kind === 'stuckPending') {
          const { milestone, project } = card;
          const hasExaminersAlready = (project.examinerIds ?? []).length > 0;
          return (
            <View key={card.key} style={[styles.card, accentStyle]}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? project.titleHe : project.titleEn}
                </Text>
                <FacultyBadge facultyId={project.facultyId} lang={lang} />
              </View>
              <Text style={styles.cardMeta}>👤 {milestone.studentNames.join(', ')}</Text>
              <Text style={[styles.cardMeta, { color: '#F59E0B', fontWeight: '700' }]}>
                ⚠️ {hasExaminersAlready
                  ? (lang === 'he' ? 'בוחנים משובצים בפרויקט אך לא נפתח מסלול ההגנה' : 'Examiners assigned but the defense pipeline never opened')
                  : (lang === 'he' ? 'טרם שובצו בוחנים להגנה' : 'No examiners assigned yet for this defense')}
              </Text>
              <Pressable style={styles.approveBtn} onPress={() => handleReopenDefenseScheduling(project, milestone)} accessibilityRole="button">
                <Text style={styles.approveBtnText}>
                  {hasExaminersAlready
                    ? (lang === 'he' ? '🔄 פתח מסלול הגנה' : '🔄 Re-open defense scheduling')
                    : (lang === 'he' ? '👥 שבץ בוחנים' : '👥 Assign examiners')}
                </Text>
              </Pressable>
              {renderReserveDateButton(project, milestone)}
            </View>
          );
        }

        // ── Bucket 2: examiners assigned, waiting on dates from them ──
        if (card.kind === 'awaitingDate') {
          const { milestone, project } = card;
          return (
            <View key={card.key} style={[styles.card, accentStyle]}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? project.titleHe : project.titleEn}
                </Text>
                <FacultyBadge facultyId={project.facultyId} lang={lang} />
              </View>
              <Text style={styles.cardMeta}>👤 {milestone.studentNames.join(', ')}</Text>
              <Text style={styles.cardMeta}>
                🔬 {lang === 'he' ? 'בוחנים:' : 'Examiners:'} {(milestone.defensePanel ?? []).map((e) => e.displayName).join(', ') || '—'}
              </Text>
              {isCoordinatorPickMilestone(milestone) ? (
                <>
                  <Text style={[styles.cardMeta, { color: '#F59E0B', fontWeight: '700' }]}>
                    ⏳ {lang === 'he' ? 'ממתין לבחירת 3 מועדים ע״י הבוחנים והמנחה' : 'Waiting for the examiners and supervisor to pick 3 dates'}
                  </Text>
                  <DatePicksSummary participants={datePickParticipants(milestone.dateMatching, milestone.defensePanel)} lang={lang} />
                  {mayDecidePicks && renderReserveDateButton(project, milestone)}
                </>
              ) : (
                <>
                  <Text style={[styles.cardMeta, { color: '#F59E0B', fontWeight: '700' }]}>
                    ⏳ {lang === 'he' ? 'ממתין לתאריכים מהבוחנים' : 'Waiting on dates from examiners'}
                  </Text>
                  {renderReserveDateButton(project, milestone)}
                </>
              )}
            </View>
          );
        }

        // ── Coordinator-picks defense: everyone picked, she sets the date ──
        if (card.kind === 'coordinatorPick') {
          const { milestone, project } = card;
          return (
            <View key={card.key} style={[styles.card, accentStyle]}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? project.titleHe : project.titleEn}
                </Text>
                <FacultyBadge facultyId={project.facultyId} lang={lang} />
              </View>
              <Text style={styles.cardMeta}>👤 {milestone.studentNames.join(', ')}</Text>
              <Text style={[styles.cardMeta, { color: '#EF4444', fontWeight: '700' }]}>
                📅 {lang === 'he' ? 'כולם בחרו 3 מועדים — יש לקבוע תאריך ושעה' : 'Everyone picked 3 dates — set the date and time'}
              </Text>
              <DatePicksSummary participants={datePickParticipants(milestone.dateMatching, milestone.defensePanel)} lang={lang} />
              {mayDecidePicks ? (
                <Pressable style={styles.approveBtn} onPress={() => setReserveTarget({ project, milestone })} accessibilityRole="button">
                  <Text style={styles.approveBtnText}>📅 {lang === 'he' ? 'קביעת מועד ההגנה' : 'Set the defense date'}</Text>
                </Pressable>
              ) : (
                <Text style={styles.cardMeta}>{lang === 'he' ? 'הרכזת האדמיניסטרטיבית קובעת את המועד.' : 'The administrative coordinator sets the date.'}</Text>
              )}
            </View>
          );
        }

        // ── Bucket 3: date conflict — needs coordinator to resolve ──
        if (card.kind === 'conflict') {
          const { milestone, project } = card;
          return (
            <View key={card.key} style={[styles.card, accentStyle]}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? project.titleHe : project.titleEn}
                </Text>
                <FacultyBadge facultyId={project.facultyId} lang={lang} />
              </View>
              <Text style={[styles.cardMeta, { color: '#EF4444', fontWeight: '700' }]}>
                ⚠️ {lang === 'he' ? 'לא נמצא תאריך משותף בין הבוחנים' : 'No common date found between examiners'}
              </Text>
              <Pressable style={styles.approveBtn} onPress={() => openConflictModal(project, milestone)} accessibilityRole="button">
                <Text style={styles.approveBtnText}>
                  {lang === 'he' ? '🛠️ פתור התנגשות' : '🛠️ Resolve conflict'}
                </Text>
              </Pressable>
              {renderReserveDateButton(project, milestone)}
            </View>
          );
        }

        // ── Bucket 4: date matched — needs coordinator to set logistics ──
        if (card.kind === 'dateSet') {
          const { milestone, project } = card;
          return (
            <View key={card.key} style={[styles.card, accentStyle]}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>
                  {lang === 'he' ? project.titleHe : project.titleEn}
                </Text>
                <FacultyBadge facultyId={project.facultyId} lang={lang} />
              </View>
              <Text style={[styles.cardMeta, { color: '#10B981', fontWeight: '700' }]}>
                📅 {lang === 'he' ? 'מועד הגנה אושר — יש לקבוע אופן הגנה, שעה ומקום' : 'Defense date confirmed — set format, time & place'}
                {card.daysLeft !== null ? ` (${card.daysLeft}${lang === 'he' ? ' ימים' : 'd'})` : ''}
              </Text>
              {mayDecidePicks || !isCoordinatorPickMilestone(milestone) ? (
                <Pressable style={styles.approveBtn} onPress={() => openDefenseLogisticsModal(project, milestone)} accessibilityRole="button">
                  <Text style={styles.approveBtnText}>
                    {lang === 'he' ? '📍 קבע פרטים' : '📍 Set logistics'}
                  </Text>
                </Pressable>
              ) : (
                <Text style={styles.cardMeta}>{lang === 'he' ? 'הרכזת האדמיניסטרטיבית קובעת את השעה והמקום.' : 'The administrative coordinator sets the time and place.'}</Text>
              )}
            </View>
          );
        }

        // Buckets 5–6 (scheduled: upcoming, or past and awaiting grades)
        // are filtered out of listedDefenseCards above.
        return null;
      })()}</View>)
    )}
  </>
        )}
        {activeTab === 'inProgress' && (
          <>
            <FieldGuideOverlay guideKey={IN_PROGRESS_TAB_GUIDE_KEY} steps={IN_PROGRESS_TAB_FIELD_GUIDE} />
            <CreateOwnProjectButton lang={lang} isRtl={isRtl} onCreated={() => fetchCoordinatorDashboard()} />
            {inProgressProjects.length === 0 ? (
              <View style={styles.empty}>
                <Text style={styles.emptyEmoji}>📁</Text>
                <Text style={styles.emptyText}>
                  {lang === 'he' ? 'אין פרויקטים פעילים' : 'No projects in progress'}
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.sortRow}>
                  {([
                    { key: 'all' as const, heLabel: 'כל הפרויקטים', enLabel: 'All Projects' },
                    { key: 'mine' as const, heLabel: 'הפרויקטים שלי', enLabel: 'My Projects' },
                  ]).map((opt) => (
                    <Pressable
                      key={opt.key}
                      style={[styles.sortChip, inProgressScope === opt.key && styles.sortChipActive]}
                      onPress={() => setInProgressScope(opt.key)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.sortChipText, inProgressScope === opt.key && styles.sortChipTextActive]}>
                        {lang === 'he' ? opt.heLabel : opt.enLabel}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {inProgressProjects
                  .filter((p) => inProgressScope === 'all' || p.supervisorId === coordinatorId)
                  .map((p) => (
        <View
          key={p.id}
          style={[
            styles.card,
            { borderLeftWidth: 4, borderLeftColor: getFacultyColor(p.facultyId).primary },
            expandedCards[p.id] && styles.cardExpanded,
          ]} // Re-applied the card expanded style here
        >
          {/* ── Header (Now Clickable again to expand the general project card view) ── */}
          <Pressable
            style={styles.cardHeader}
            onPress={() => toggleCardExpansion(p.id)} // Restored general project card expansion toggle
            accessibilityRole="button"
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>
                {lang === 'he' ? p.projectTitleHe : p.projectTitleEn}
              </Text>
            </View>
            <FacultyBadge facultyId={p.facultyId} lang={lang} />
          </Pressable>

          {/* ── Project Metadata ── */}
          <Text style={[styles.cardMeta, !isRtl && styles.textRight]}>
            👤 {p.students?.length > 0 
                ? (lang === 'he' ? `${p.students.length} סטודנטים` : `${p.students.length} students`) 
                : (lang === 'he' ? 'אין סטודנטים' : 'No students')}
          </Text>
          <Text style={[styles.cardMeta, !isRtl && styles.textRight]}>
            👨‍🏫 {lang === 'he' ? 'מנחה:' : 'Supervisor:'} {p.supervisorName}
          </Text>

          <ClockPauseControl projectId={p.id} lang={lang} />
          <TrackChangeControl projectId={p.id} lang={lang} />

          {/* ── Only display the nested student content if the main card is expanded ── */}
          {expandedCards[p.id] && (
            <View style={{ marginTop: 15 }}>
              {p.students?.map((student: any, sIdx: number) => {
                const studentKey = `${p.id}-${sIdx}`;
                const isStudentExpanded = expandedStudents[studentKey];

                return (
                  <View key={sIdx} style={{ marginBottom: 12 }}>
                    
                    {/* Clickable Row: Student Name + Progress Bar */}
                    <Pressable
                      onPress={() => toggleStudentExpansion(p.id, sIdx)}
                      style={[{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }]}
                      accessibilityRole="button"
                    >
                      <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface, width: 80, textAlign: isRtl ? 'right' : 'left' }}>
                        {student.name}
                      </Text>

                      <View style={{ flex: 1, marginHorizontal: 10 }}>
                        <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                          <Text style={{ fontSize: 10, color: ap.onSurfaceVariant }}>
                            {lang === 'he' ? 'התקדמות' : 'Progress'}
                          </Text>
                          <Text style={{ fontSize: 10, fontWeight: '700', color: '#2E86FF' }}>
                            {student.progress}%
                          </Text>
                        </View>
                        {/* Visual Bar */}
                        <View style={{ height: 6, backgroundColor: '#E0E8FF', borderRadius: 3, overflow: 'hidden' }}>
                          <View style={{
                            height: '100%',
                            width: `${student.progress}%`,
                            backgroundColor: student.progress === 100 ? '#10B981' : '#2E86FF',
                            borderRadius: 3,
                          }} />
                        </View>
                      </View>

                      <Text style={{ color: ap.outlineVariant, fontSize: 10 }}>
                        {isStudentExpanded ? '▲' : '▼'}
                      </Text>
                    </Pressable>

                    {/* Nested Child: This Specific Student's Milestones Breakdown */}
                    {isStudentExpanded && (() => {
                      // LOW FIX: the empty-check used `student.milestones?.length === 0`
                      // but the .map() below dropped the `?.` — if milestones
                      // were ever undefined (every sibling reference to
                      // p.milestones elsewhere in this file has a `?? []`
                      // fallback; this was the one spot without it), that
                      // combination fell through to `undefined.map()` and
                      // crashed the whole screen instead of showing the
                      // empty state.
                      const milestones = student.milestones ?? [];
                      return (
                      <View style={[styles.expandedBox, { marginTop: 8, padding: 10, backgroundColor: ap.surfaceContainerLow, borderRadius: 6 }]}>
                        {milestones.length === 0 ? (
                          <Text style={styles.expandedText}>
                            {lang === 'he' ? 'לא נוצרו אבני דרך לסטודנט זה' : 'No milestones created for this student'}
                          </Text>
                        ) : (
                          milestones.map((m: any, mIdx: number) => {
                            let displayStatus = '';
                            let statusColor = '';

                            if (m.status === 'coordinator_approved' || m.status === 'completed') {
                              const grade = m.finalGrade ?? m.supervisorScore;
                              displayStatus =  grade !== null && grade !== undefined
                                ? (lang === 'he'
                                    ? `אושר (${grade})`
                                    : `Approved (${grade})`)
                                : (lang === 'he' ? 'אושר' : 'Approved');
                              statusColor = '#10B981';
                            } else if (m.status === 'submitted' || m.status === 'supervisor_graded' || m.status === 'graded') {
                              displayStatus = lang === 'he' ? 'הוגש' : 'Submitted';
                              statusColor = '#F59E0B';
                            } else {
                              displayStatus = lang === 'he' ? 'טרם הוגש' : 'Not submitted yet';
                              statusColor = ap.onSurfaceVariant;
                            }

                            return (
                              <View
                                key={mIdx}
                                style={[{
                                  flexDirection: isRtl ? 'row-reverse' : 'row',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  paddingVertical: 6,
                                  borderBottomWidth: mIdx < milestones.length - 1 ? 1 : 0,
                                  borderBottomColor: ap.surfaceContainer,
                                }]}
                              >
                                <Text style={[{ fontSize: 13, fontWeight: '500', color: ap.onSurface }, !isRtl && styles.textRight]}>
                                  {milestoneDisplayName(m, lang, MILESTONE_LABEL)}
                                </Text>
                                
                                <Text style={[{ fontSize: 13, fontWeight: '700', color: statusColor }, isRtl && styles.textRight]}>
                                  {displayStatus}
                                </Text>
                              </View>
                            );
                          })
                        )}
                        <ProjectStageChain
                          lang={lang}
                          createdAt={p.createdAt}
                          milestones={milestones.map((m: any) => ({
                            type: m.type,
                            nameHe: m.nameHe ?? undefined,
                            nameEn: m.nameEn ?? undefined,
                            status: m.status,
                            grade: m.finalGrade ?? m.supervisorScore ?? null,
                            percentOfFinalGrade: m.percentOfFinalGrade,
                            dueDate: m.dueDate,
                            submittedAt: m.submittedAt,
                          }))}
                        />
                      </View>
                      );
                    })()}
                  </View>
                );
              })}
            </View>
          )}

          {/* Bottom visual toggle indicators for the main card layout expansion */}
          <Pressable
            onPress={() => toggleCardExpansion(p.id)}
            style={{ paddingVertical: 4 }}
            accessibilityRole="button"
            accessibilityLabel={lang === 'he' ? 'הצג/הסתר פרטי פרויקט' : 'Toggle project details'}
          >
            <Text style={{ textAlign: 'center', color: ap.outlineVariant, fontSize: 11, marginTop: 6 }}>
              {expandedCards[p.id] ? '▲' : '▼'}
            </Text>
          </Pressable>
        </View>
      ))}
              </>
            )}
          </>
        )}

        {activeTab === 'deadlines' && (
          <>
            <FieldGuideOverlay guideKey={DEADLINES_TAB_GUIDE_KEY} steps={DEADLINES_TAB_FIELD_GUIDE} />
            <Pressable
              style={[styles.submitBtn, { marginBottom: 14 }]}
              onPress={() => setShowBulkDueDate(true)}
              accessibilityRole="button"
            >
              <Text style={styles.submitBtnText}>
                📅 {lang === 'he' ? 'עדכון תאריכי יעד מרוכז' : 'Bulk Update Due Dates'}
              </Text>
            </Pressable>
            {loadingDeadlines ? (
              <ActivityIndicator size="large" />
            ) : deadlines.length === 0 ? (
              <View style={styles.centered}><Text>{lang === 'he' ? 'אין מועדי הגשה' : 'No deadlines'}</Text></View>
            ) : (
              deadlines.map((d) => (
                <View key={`${d.milestoneId}-${d.studentId}`} onLayout={onItemLayout(deadlineKey(d))} style={[styles.card, { borderLeftWidth: 4, borderLeftColor: '#F59E0B' }, focusRing(deadlineKey(d))]}>
                  {/* Student Name - Bold Header */}
                  <Text style={[styles.cardTitle, { marginBottom: 12 }]}>👤 {d.studentName}</Text>

                  {/* Info Grid */}
                  <View style={{ marginBottom: 8 }}>
                    {/* Degree Type & Year of Study */}
                    <View style={{ marginBottom: 6 }}>
                      <Text style={styles.deadlineLabel}>
                        {lang === 'he' ? 'תואר:' : 'Degree:'} <Text style={styles.deadlineValue}>{d.degreeType || 'N/A'}</Text>
                      </Text>
                      <Text style={styles.deadlineLabel}>
                        {lang === 'he' ? 'שנה:' : 'Year:'} <Text style={styles.deadlineValue}>{d.yearOfStudy || '—'}</Text>
                      </Text>
                    </View>

                    {/* Project/Thesis Name */}
                    <View style={{ marginBottom: 6 }}>
                      <Text style={styles.deadlineLabel}>
                        {lang === 'he' ? 'פרויקט:' : 'Project:'} <Text style={styles.deadlineValue}>{d.projectTitle || 'N/A'}</Text>
                      </Text>
                    </View>

                    {/* Current Milestone */}
                    <View style={{ marginBottom: 6 }}>
                      <Text style={styles.deadlineLabel}>
                        {lang === 'he' ? 'אבן דרך:' : 'Milestone:'} <Text style={styles.deadlineValue}>{d.milestoneName || 'N/A'}</Text>
                      </Text>
                    </View>

                    {/* Days Until Due - Color Coded */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={styles.deadlineLabel}>
                        {lang === 'he' ? 'ימים לסיום:' : 'Days Left:'}
                      </Text>
                      <Text
                        style={[
                          styles.deadlineDaysLeft,
                          {
                            color: d.daysLeft !== null && d.daysLeft < 0 ? '#EF4444' : '#10B981',
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {d.daysLeft !== null ? `${d.daysLeft} ${lang === 'he' ? 'ימים' : 'days'}` : 'N/A'}
                      </Text>
                    </View>

                    {/* Class (for coordinator) */}
                    {d.class ? (
                      <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: ap.outlineVariant }}>
                        <Text style={styles.deadlineLabel}>
                          {lang === 'he' ? 'קבוצה:' : 'Class:'} <Text style={styles.deadlineValue}>{d.class}</Text>
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'recommendations' && (
          <>
            <FieldGuideOverlay guideKey={RECOMMENDATIONS_TAB_GUIDE_KEY} steps={RECOMMENDATIONS_TAB_FIELD_GUIDE} />
            {examinerRecs.length === 0 ? (
              <View style={styles.empty}>
                <Text style={styles.emptyEmoji}>👥</Text>
                <Text style={styles.emptyText}>
                  {lang === 'he' ? 'אין המלצות בוחנים ממתינות' : 'No pending examiner recommendations'}
                </Text>
              </View>
            ) : (
              examinerRecs.map((rec: any) => (
                <View key={rec.id} style={[styles.card, expandedCards[rec.id] && styles.cardExpanded]}>
                  <Pressable onPress={() => toggleCardExpansion(rec.id)} accessibilityRole="button">
                    <Text style={styles.cardTitle}>
                      {lang === 'he' ? rec.projectTitleHe : rec.projectTitleEn}
                    </Text>
                    <Text style={styles.cardMeta}>
                      👨‍🏫 {lang === 'he' ? 'מנחה:' : 'Supervisor:'} {rec.supervisorName}
                    </Text>
                    <Text style={styles.cardMeta}>
                      👥 {rec.recommendedExaminers?.length ?? 0}{' '}
                      {lang === 'he' ? 'בוחנים הומלצו' : 'examiners recommended'}
                    </Text>
                  </Pressable>

                  {expandedCards[rec.id] && (
                    <View style={styles.expandedSection}>
                      {(rec.recommendedExaminers ?? []).map((ex: any, i: number) => (
                        <View key={i} style={[styles.expandedBox, { marginBottom: 8 }]}>
                          <Text style={styles.expandedTitle}>
                            {lang === 'he' ? `עדיפות ${ex.priority}` : `Priority ${ex.priority}`}
                            {' · '}
                            {ex.type === 'internal' ? tx('examinerInternal', lang) : tx('examinerExternal', lang)}
                          </Text>
                          <Text style={styles.expandedText}>👤 {ex.name}</Text>
                          {ex.email ? <Text style={styles.expandedText}>✉️ {ex.email}</Text> : null}
                          {ex.institution ? <Text style={styles.expandedText}>🏛 {ex.institution}</Text> : null}
                          {ex.expertise ? <Text style={styles.expandedText}>🔬 {ex.expertise}</Text> : null}
                        </View>
                      ))}

                      <View style={styles.actionRow}>
                        <Pressable
                          style={styles.approveBtn}
                          accessibilityRole="button"
                          onPress={async () => {
                            try {
                              await apiClient.post(`/api/coordinator/examiner-recommendations/${rec.id}/approve`);
                              Alert.alert('✅', lang === 'he' ? 'ההמלצה אושרה' : 'Recommendation approved');
                              fetchCoordinatorDashboard();
                            } catch {
                              Alert.alert('Error', 'Failed to approve');
                            }
                          }}
                        >
                          <Text style={styles.approveBtnText}>
                            {lang === 'he' ? '✅ אשר המלצה' : '✅ Approve'}
                          </Text>
                        </Pressable>
                        <Pressable
                          style={styles.rejectBtn}
                          accessibilityRole="button"
                          onPress={async () => {
                            try {
                              await apiClient.post(`/api/coordinator/examiner-recommendations/${rec.id}/reject`);
                              Alert.alert('✅', lang === 'he' ? 'ההמלצה נדחתה' : 'Recommendation rejected');
                              fetchCoordinatorDashboard();
                            } catch {
                              Alert.alert('Error', 'Failed to reject');
                            }
                          }}
                        >
                          <Text style={styles.rejectBtnText}>
                            {lang === 'he' ? '❌ דחה' : '❌ Reject'}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'signoffs' && (
          <>
            <FieldGuideOverlay guideKey={SIGNOFFS_TAB_GUIDE_KEY} steps={SIGNOFFS_TAB_FIELD_GUIDE} />
            <PendingSignoffsWidget lang={lang} showEmptyState />
          </>
        )}

        {activeTab === 'archived' && (
          <ArchivedProjectsSection lang={lang} />
        )}

        {activeTab === 'studentsReport' && (() => {
          const rs = AdministrativeCoordinatorDashboardStyles;
          const fc = getFacultyColor(coordinatorProfile?.facultyId ?? 'all');
          return (
            <View>
              <FieldGuideOverlay guideKey={STUDENTS_REPORT_TAB_GUIDE_KEY} steps={STUDENTS_REPORT_TAB_FIELD_GUIDE} />
              <TextInput accessibilityLabel={lang === 'he' ? 'חיפוש לפי שם...' : 'Search by name...'}
                style={rs.searchInput}
                value={studentsReportSearch}
                onChangeText={setStudentsReportSearch}
                placeholder={lang === 'he' ? 'חיפוש לפי שם...' : 'Search by name...'}
                placeholderTextColor={ap.onSurfaceVariant}
                textAlign={lang === 'he' ? 'right' : 'left'}
              />
              <View style={rs.filterRow}>
                {(['all', 'not_in_project', 'applied', 'in_project', 'awaiting_defense', 'finished'] as const).map((st) => (
                  <Pressable
                    key={st}
                    style={[rs.filterChip, studentsReportFilter === st && { backgroundColor: fc.primary }]}
                    onPress={() => setStudentsReportFilter(st)}
                    accessibilityRole="button"
                  >
                    <Text style={[rs.filterChipText, studentsReportFilter === st && { color: '#fff' }]}>
                      {st === 'all' ? (lang === 'he' ? 'הכל' : 'All') : STUDENT_REPORT_STATUS_LABEL[st][lang]}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {studentsReportNoScope ? (
                <View style={rs.empty}>
                  <Text style={rs.emptyText}>
                    {lang === 'he'
                      ? 'לא הוקצה לך עדיין תחום אחריות (פקולטה/תואר).'
                      : 'No degree has been assigned to your account yet.'}
                  </Text>
                </View>
              ) : studentsReportLoading && !studentsReportLoaded ? (
                <ActivityIndicator style={{ marginTop: 24 }} />
              ) : filteredStudentsReport.length === 0 ? (
                <View style={rs.empty}>
                  <Text style={rs.emptyEmoji}>📭</Text>
                  <Text style={rs.emptyText}>{lang === 'he' ? 'אין סטודנטים להצגה' : 'No students to show'}</Text>
                </View>
              ) : (
                filteredStudentsReport.map((row) => {
                  const projectTitle = row.projectTitleHe || row.projectTitleEn ? (lang === 'he' ? row.projectTitleHe : row.projectTitleEn) : null;
                  const milestoneName = row.milestoneNameHe || row.milestoneNameEn ? (lang === 'he' ? row.milestoneNameHe : row.milestoneNameEn) : null;
                  const daysLabel =
                    row.days === null
                      ? '—'
                      : row.status === 'not_in_project' || row.status === 'applied'
                        ? (lang === 'he' ? `${row.days} ימים בחיפוש` : `${row.days}d searching`)
                        : `${row.days}`;
                  return (
                    <Pressable
                      key={row.id}
                      style={[rs.card, { borderLeftColor: fc.primary }]}
                      onPress={() => router.push(`/administrative_coordinator/students/${row.id}` as any)}
                      accessibilityRole="link"
                    >
                      <Text style={rs.cardTitle}>{row.name}</Text>
                      <Text style={[rs.cardSub, { color: STUDENT_REPORT_STATUS_COLOR[row.status], fontWeight: '700' }]}>
                        {studentReportStatusText(row, lang)}
                      </Text>
                      <Text style={rs.cardSub}>📁 {projectTitle ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                      <Text style={rs.cardSub}>👨‍🏫 {row.supervisorName ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                      <Text style={rs.cardSub}>📍 {milestoneName ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                      <Text style={[rs.cardSub, { fontWeight: '700', color: row.days !== null && row.days < 0 ? '#EF4444' : undefined }]}>
                        ⏳ {daysLabel}
                      </Text>
                      <Text style={[rs.cardSub, { fontSize: 10 }]}>
                        {lang === 'he' ? 'כניסה: ' : 'Login: '}{formatLastAt(row.lastLoginAt, row.lastLoginPlatform, lang)}
                        {'  ·  '}
                        {lang === 'he' ? 'יציאה: ' : 'Logout: '}{formatLastAt(row.lastLogoutAt, row.lastLogoutPlatform, lang)}
                      </Text>
                    </Pressable>
                  );
                })
              )}
            </View>
          );
        })()}

        <View style={{ height: 60 }} />
      </ScrollView>

      <FloatingActionMenu
        lang={lang}
        isRtl={isRtl}
        corner="bottom-right"
        color="#8B5CF6"
        actions={[
          { key: 'templates', icon: '🧬', label: lang === 'he' ? 'ניהול תבניות אבני דרך' : 'Manage Milestone Templates', onPress: () => router.push('/WorkflowTemplateManager' as any) },
          { key: 'reports', icon: '📊', label: lang === 'he' ? 'דוחות' : 'Reports', onPress: () => router.push('/Reports' as any) },
          { key: 'import', icon: '📥', label: lang === 'he' ? 'ייבוא סגל' : 'Import Staff', onPress: handleImportStaff, loading: importingStaff },
          { key: 'rosterTemplate', icon: '⬇️', label: lang === 'he' ? 'תבנית לרשימת סטודנטים' : 'Student Roster Template', onPress: handleDownloadRosterTemplate, loading: downloadingRosterTemplate },
          { key: 'importRoster', icon: '🎓', label: lang === 'he' ? 'ייבוא רשימת סטודנטים' : 'Import Student Roster', onPress: handleImportStudentRoster, loading: importingRoster },
          { key: 'export', icon: '📤', label: lang === 'he' ? 'ייצוא לאקסל' : 'Export Roster', onPress: handleExportUsers, loading: exportingUsers },
          { key: 'projectRecords', icon: '📜', label: lang === 'he' ? 'רישומי פרויקטים' : 'Project Records', onPress: () => router.push({ pathname: '/coordinator/records', params: { lang } } as any) },
        ]}
      />

      <ChatbotFab lang={lang} corner="bottom-left" />

      {/* ── research_proposal's full document review + tri-state decision ── */}
      {proposalDecisionFor && (
        <ProposalRecommendationModal
          milestone={proposalDecisionFor}
          coordinator={coordinatorProfile}
          busy={proposalSaving}
          lang={lang}
          isRtl={isRtl}
          onCancel={() => setProposalDecisionFor(null)}
          onConfirm={handleProposalDecision}
        />
      )}

      {/* ── Approve modal (simple confirm for milestone 1 & 2) ── */}
      <Modal visible={approveModal} animationType="fade" transparent>
        <View style={styles.overlay}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>
              {lang === 'he' ? 'אישור אבן דרך' : 'Approve Milestone'}
            </Text>
            <View style={styles.dialogBtns}>
              <Pressable style={styles.dialogCancel} onPress={() => setApproveModal(false)} accessibilityRole="button">
                <Text>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
              </Pressable>
              <Pressable
                style={styles.dialogConfirm}
                onPress={() => { setApproveModal(false); selectedMilestone && handleApprove(selectedMilestone); }}
                accessibilityRole="button"
              >
                <Text style={{ color: '#fff', fontWeight: '700' }}>
                  {lang === 'he' ? 'אשר' : 'Confirm'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Assign examiners modal ── */}
      <Modal visible={assignModal} animationType="slide" presentationStyle="pageSheet">
        <ScrollView style={styles.modal} contentContainerStyle={styles.modalContent}>
          {assignModal && (
            <FieldGuideOverlay
              guideKey={ASSIGN_EXAMINERS_GUIDE_KEY}
              steps={ASSIGN_EXAMINERS_FIELD_GUIDE.filter((s) => s.key !== 'weights' || !(selectedMilestone?.facultyId === 'data_science' && selectedMilestone?.type === 'defense'))}
            />
          )}
          <View style={styles.modalHeader}>
            <Pressable onPress={() => setAssignModal(false)} accessibilityRole="button">
              <Text style={styles.backButton}>
                ← {lang === 'he' ? 'חזור' : 'Back'}
              </Text>
            </Pressable>
          </View>
          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center' }}>
            <Text style={styles.modalTitle}>
              {lang === 'he' ? '👥 הקצאת בוחנים ומשקלות' : '👥 Assign Examiners & Weights'}
            </Text>
            <InfoTooltip textHe={assignGuideEntry('examinerSlots').description.he} textEn={assignGuideEntry('examinerSlots').description.en} />
          </View>

          <FieldGuideTarget fieldKey="examinerSlots">
          <View>
          {examinerSlots.map((slot, idx) => {
            const otherSelectedIds = examinerSlots.filter((_, i) => i !== idx).map((s) => s.id);
            return (
              <View key={idx} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={styles.fieldLabel}>
                    {lang === 'he' ? `בוחן ${idx + 1}` : `Examiner ${idx + 1}`}
                  </Text>
                  {examinerSlots.length > 1 && (
                    <Pressable onPress={() => removeExaminerSlot(idx)} accessibilityRole="button">
                      <Text style={{ color: '#EF4444', fontSize: 13 }}>✕ {lang === 'he' ? 'הסר' : 'Remove'}</Text>
                    </Pressable>
                  )}
                </View>
                <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginBottom: 8 }}>
                  <Pressable
                    style={[styles.examinerOption, { flex: 1 }, slot.type === 'internal' && styles.examinerOptionActive]}
                    onPress={() => updateExaminerSlot(idx, { type: 'internal' })}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.examinerOptionText, slot.type === 'internal' && { color: '#fff' }]}>
                      {lang === 'he' ? 'בוחן פנימי' : 'Internal'}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.examinerOption, { flex: 1 }, slot.type === 'external' && styles.examinerOptionActive]}
                    onPress={() => updateExaminerSlot(idx, { type: 'external' })}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.examinerOptionText, slot.type === 'external' && { color: '#fff' }]}>
                      {lang === 'he' ? 'בוחן חיצוני' : 'External'}
                    </Text>
                  </Pressable>
                </View>

                {slot.type === 'internal' ? (
                  allExaminers
                    .filter((ex) => !otherSelectedIds.includes(ex.id))
                    .map((ex) => (
                    <Pressable
                      key={ex.id}
                      style={[styles.examinerOption, slot.id === ex.id && styles.examinerOptionActive]}
                      onPress={() => updateExaminerSlot(idx, { id: ex.id })}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.examinerOptionText, slot.id === ex.id && { color: '#fff' }]}>
                        {ex.displayName} · {ex.email}
                      </Text>
                    </Pressable>
                  ))
                ) : (
                  [
                    { label: lang === 'he' ? 'שם *' : 'Name *', value: slot.ext.name, key: 'name' as const },
                    { label: lang === 'he' ? 'אימייל *' : 'Email *', value: slot.ext.email, key: 'email' as const },
                    { label: lang === 'he' ? 'מוסד' : 'Institution', value: slot.ext.institution, key: 'institution' as const },
                  ].map((f) => (
                    <View key={f.key} style={{ marginBottom: 8 }}>
                      <Text style={styles.weightLabel}>{f.label}</Text>
                      <TextInput accessibilityLabel={f.label}
                        style={styles.weightInput}
                        value={f.value}
                        onChangeText={(v) => updateExaminerSlot(idx, { ext: { ...slot.ext, [f.key]: v } })}
                        keyboardType={f.key === 'email' ? 'email-address' : 'default'}
                        autoCapitalize={f.key === 'email' ? 'none' : 'sentences'}
                      />
                    </View>
                  ))
                )}
              </View>
            );
          })}

          <Pressable
            style={{ borderWidth: 1.5, borderColor: '#7C3AED', borderStyle: 'dashed', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginBottom: 12 }}
            onPress={addExaminerSlot}
            accessibilityRole="button"
          >
            <Text style={{ color: '#7C3AED', fontWeight: '600', fontSize: 13 }}>＋ {lang === 'he' ? 'הוסף בוחן' : 'Add examiner'}</Text>
          </Pressable>
          </View>
          </FieldGuideTarget>

          {selectedMilestone?.facultyId === 'data_science' && selectedMilestone?.type === 'defense' ? (
            <View style={{ backgroundColor: ap.surfaceContainer, borderRadius: 10, padding: 12, marginBottom: 12 }}>
              <Text style={{ fontSize: 12, color: ap.onSurfaceVariant }}>
                {lang === 'he'
                  ? 'ציון סופי: מנחה 40% · הערכת עבודה 30% (ממוצע בין הבוחנים) · הערכת הגנה 30% (ממוצע בין הבוחנים) — המשקלות קבועות ואינן תלויות במספר הבוחנים.'
                  : 'Final grade: Supervisor 40% · Project evaluation 30% (averaged across examiners) · Defense evaluation 30% (averaged across examiners) — fixed regardless of how many examiners are on the panel.'}
              </Text>
            </View>
          ) : (
            <FieldGuideTarget fieldKey="weights">
            <>
              <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center' }}>
                <Text style={styles.fieldLabel}>
                  {lang === 'he' ? 'משקלות ציון (סה"כ 100%)' : 'Grade Weights (must total 100%)'}
                </Text>
                <InfoTooltip textHe={assignGuideEntry('weights').description.he} textEn={assignGuideEntry('weights').description.en} />
              </View>

              {[
                { label: lang === 'he' ? 'משקל מנחה (%)' : 'Supervisor weight (%)', value: weightSupervisor, set: setWeightSupervisor },
                {
                  label: lang === 'he' ? `משקל כל בוחן (מתוך ${examinerSlots.length}) (%)` : `Each examiner weight (of ${examinerSlots.length}) (%)`,
                  value: weightEachExaminer,
                  set: setWeightEachExaminer,
                },
              ].map((field) => (
                <View key={field.label}>
                  <Text style={styles.weightLabel}>{field.label}</Text>
                  <TextInput accessibilityLabel={field.label}
                    style={styles.weightInput}
                    value={field.value}
                    onChangeText={field.set}
                    keyboardType="numeric"
                    placeholder="0"
                  />
                </View>
              ))}

              <Text style={styles.weightSum}>
                {lang === 'he' ? 'סה"כ:' : 'Total:'}{' '}
                {(parseFloat(weightSupervisor || '0') + examinerSlots.length * parseFloat(weightEachExaminer || '0'))}%
              </Text>
            </>
            </FieldGuideTarget>
          )}

          <Pressable
            style={[styles.submitBtn, saving && { opacity: 0.6 }]}
            onPress={handleAssignExaminers}
            disabled={saving}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.submitBtnText}>{lang === 'he' ? 'שמור והקצה' : 'Save & Assign'}</Text>
            }
          </Pressable>

          <Pressable style={styles.cancelBtn} onPress={() => setAssignModal(false)} accessibilityRole="button">
            <Text style={styles.cancelBtnText}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
          </Pressable>
        </ScrollView>
      </Modal>

      {/* ── Defense logistics modal — set or edit format/date/time/place/Zoom ── */}
      <ScheduleDefenseModal
        visible={defenseModal}
        basePath="coordinator"
        projectId={selectedProjectForDefense?.id ?? null}
        projectTitle={selectedProjectForDefense ? (lang === 'he' ? selectedProjectForDefense.titleHe : selectedProjectForDefense.titleEn) : undefined}
        milestoneId={selectedDefenseMilestone?.id ?? null}
        confirmedDate={selectedDefenseMilestone ? parseServerDate(selectedDefenseMilestone.dueDate) : null}
        initial={selectedDefenseMilestone?.status === 'scheduled' ? selectedDefenseMilestone : undefined}
        lang={lang}
        isRtl={isRtl}
        guideKey={DEFENSE_LOGISTICS_GUIDE_KEY}
        guideSteps={DEFENSE_LOGISTICS_FIELD_GUIDE}
        onClose={() => setDefenseModal(false)}
        onSaved={() => fetchCoordinatorDashboard()}
      />

      {reserveTarget && (
        <ReserveDefenseDateModal
          visible
          lang={lang}
          milestoneId={reserveTarget.milestone.id}
          projectTitle={(lang === 'he' ? reserveTarget.project.titleHe : reserveTarget.project.titleEn) ?? ''}
          overridesExaminerDates={reserveTarget.milestone.status === 'awaiting_defense_date' || reserveTarget.milestone.status === 'date_conflict'}
          picks={isCoordinatorPickMilestone(reserveTarget.milestone) && reserveTarget.milestone.status !== 'pending'
            ? datePickParticipants(reserveTarget.milestone.dateMatching, reserveTarget.milestone.defensePanel)
            : undefined}
          onClose={() => setReserveTarget(null)}
          onReserved={() => {
            setReserveTarget(null);
            fetchCoordinatorDashboard();
          }}
        />
      )}

      {/* ── Date-conflict resolution modal ── */}
      <Modal visible={conflictModal} animationType="slide" presentationStyle="pageSheet">
        <ScrollView style={styles.modal} contentContainerStyle={styles.modalContent}>
          <Text style={styles.modalTitle}>
            {lang === 'he' ? '⚠️ לא נמצא תאריך משותף' : '⚠️ No common date found'}
          </Text>
          <Text style={styles.fieldLabel}>
            {lang === 'he'
              ? 'ניתן לשמור על אותם בוחנים ולתת למערכת לבחור תאריך (25–40 יום מהיום), או להחליף אחד הבוחנים ולהתחיל תהליך בחירה חדש עבורו.'
              : 'You can keep the same examiners and let the system auto-pick a date (25-40 days out), or replace one examiner and restart date selection for just them.'}
          </Text>

          <Pressable
            style={[styles.submitBtn, saving && { opacity: 0.6 }]}
            onPress={handleKeepExaminers}
            disabled={saving}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.submitBtnText}>
                  {lang === 'he' ? '1️⃣ שמור בוחנים ובחר תאריך אוטומטית' : '1️⃣ Keep examiners & auto-pick a date'}
                </Text>
            }
          </Pressable>

          <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
            {lang === 'he' ? '2️⃣ או החלף בוחן:' : '2️⃣ Or replace an examiner:'}
          </Text>

          <Text style={styles.weightLabel}>{lang === 'he' ? 'בוחן להחלפה' : 'Examiner to replace'}</Text>
          {(conflictMilestone?.defensePanel ?? []).map((member: DefensePanelMember) => {
            const key = `${member.type}:${member.ref}`;
            return (
              <Pressable
                key={key}
                style={[styles.examinerOption, replacedExaminerKey === key && styles.examinerOptionActive]}
                onPress={() => setReplacedExaminerKey(key)}
                accessibilityRole="button"
              >
                <Text style={[styles.examinerOptionText, replacedExaminerKey === key && { color: '#fff' }]}>
                  {member.displayName} {member.type === 'external' ? `(${lang === 'he' ? 'חיצוני' : 'external'})` : ''}
                </Text>
              </Pressable>
            );
          })}

          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginVertical: 8 }}>
            <Pressable
              style={[styles.examinerOption, { flex: 1 }, replacementType === 'internal' && styles.examinerOptionActive]}
              onPress={() => setReplacementType('internal')}
              accessibilityRole="button"
            >
              <Text style={[styles.examinerOptionText, replacementType === 'internal' && { color: '#fff' }]}>
                {lang === 'he' ? 'בוחן פנימי' : 'Internal'}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.examinerOption, { flex: 1 }, replacementType === 'external' && styles.examinerOptionActive]}
              onPress={() => setReplacementType('external')}
              accessibilityRole="button"
            >
              <Text style={[styles.examinerOptionText, replacementType === 'external' && { color: '#fff' }]}>
                {lang === 'he' ? 'בוחן חיצוני' : 'External'}
              </Text>
            </Pressable>
          </View>

          {replacementType === 'internal' ? (
            allExaminers.map((ex) => (
              <Pressable
                key={ex.id}
                style={[styles.examinerOption, replacementInternalId === ex.id && styles.examinerOptionActive]}
                onPress={() => setReplacementInternalId(ex.id)}
                accessibilityRole="button"
              >
                <Text style={[styles.examinerOptionText, replacementInternalId === ex.id && { color: '#fff' }]}>
                  {ex.displayName} · {ex.email}
                </Text>
              </Pressable>
            ))
          ) : (
            [
              { label: lang === 'he' ? 'שם *' : 'Name *', value: replacementExt.name, key: 'name' as const },
              { label: lang === 'he' ? 'אימייל *' : 'Email *', value: replacementExt.email, key: 'email' as const },
              { label: lang === 'he' ? 'מוסד' : 'Institution', value: replacementExt.institution, key: 'institution' as const },
            ].map((f) => (
              <View key={f.key} style={{ marginBottom: 8 }}>
                <Text style={styles.weightLabel}>{f.label}</Text>
                <TextInput accessibilityLabel={f.label}
                  style={styles.weightInput}
                  value={f.value}
                  onChangeText={(v) => setReplacementExt((prev) => ({ ...prev, [f.key]: v }))}
                  keyboardType={f.key === 'email' ? 'email-address' : 'default'}
                  autoCapitalize={f.key === 'email' ? 'none' : 'sentences'}
                />
              </View>
            ))
          )}

          <Pressable
            style={[styles.submitBtn, saving && { opacity: 0.6 }]}
            onPress={handleReplaceExaminer}
            disabled={saving}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.submitBtnText}>{lang === 'he' ? 'החלף בוחן' : 'Replace examiner'}</Text>
            }
          </Pressable>

          <Pressable style={styles.cancelBtn} onPress={() => setConflictModal(false)} accessibilityRole="button">
            <Text style={styles.cancelBtnText}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
          </Pressable>
        </ScrollView>
      </Modal>

      <BulkDueDateModal
        visible={showBulkDueDate}
        onClose={() => setShowBulkDueDate(false)}
        lang={lang}
        projects={projects.map((p) => ({
          id: p.id,
          label: lang === 'he' ? p.titleHe : p.titleEn,
          sublabel: Array.from(new Set((p.milestones ?? []).flatMap((m) => m.studentNames))).join(', ') || undefined,
        }))}
      />
    </SafeAreaView>
  );
}

const styles = coordinatorHomeStyles;