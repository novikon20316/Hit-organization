// app/admin/panel.tsx
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  TextInput,
  Alert,
  Switch,
  Modal,
} from 'react-native';
import { AppUser, SystemStats, UserRecord, ProjectRecord, MilestoneRecord, StatusOption } from '@/types';
import * as DocumentPicker from 'expo-document-picker';
import * as Clipboard from 'expo-clipboard';
import {SafeAreaView} from 'react-native-safe-area-context'
import { apiClient } from '@/src/api/apiClient';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { pickAndImportStaff, exportUsers, ImportSummary } from '@/src/api/userImportExport';
import { pickAndImportStudentRoster, downloadStudentRosterTemplate, listStudentRoster, updateStudentRosterEntry, deleteStudentRosterEntry, type RosterEntry } from '@/src/api/studentRoster';
import { auth } from '../../src/firebase/firebase';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { facultyLabel, tx, type Lang, type AppRole, type FacultyId } from '../../components/i18n';
import {
  LOGIN_COUNT_FILTERS, LOGIN_COUNT_FILTER_KEYS, LAST_LOGIN_FILTERS, LAST_LOGIN_FILTER_KEYS,
  matchesLoginCount, matchesLastLogin, effectiveLoginCount, type LoginCountFilter, type LastLoginFilter,
} from '../../utils/loginFilters';
import { CROSS_FACULTY_ROLES } from '../../firebase/roles';
import { staffFacultyMajorLabel, type ScopeRule, type CoordinatorScope } from '../../constants/permissions';
import type { RoleFacultyField } from '../../constants/roleFacultyPicker';
import { getProgramByKey } from '../../constants/faculties';
import { VALID_ROLES, isStaff } from '../../firebase/roles';
import {
  TopBar,
  StatCard,
  FacultyBadge,
  StatusBadge,
  getFacultyColor,
  getRoleAccent,
  getDegreeTypeAccent,
  getTrackAccent,
  FACULTY_COLORS,
} from '../../components/shared';
import { adminPanelStyles } from '../../constants/styles';
import { ap, palette } from '../../constants/theme';
import {ROLE_LABELS} from '../../constants';
import { ADMIN_NAVIGATION_ITEMS, ADMIN_DIRECTORY_ITEMS } from '../../constants/adminMenu';
import type { HeaderMenuItem } from '../../components/HeaderMenu';
import { useNotifications } from '../../src/context/NotificationsContext';
import { AdminProfileDetailsModal } from '@/components/modals/AdminProfileDetailsModal';
import { profileFieldLabel, type ProfileField } from '@/constants/profileFields';
import {NewUserModal, AddStudentToProjectModal, MaintenanceModal, EditUserModal, NewProjectModal, ScheduleDefenseModal, BulkDueDateModal, StudentStatusesModal, Enforce2FAModal} from '@/components/modals';
import AddRosterEntryModal from '@/components/modals/AddRosterEntryModal';
import { InfoTooltip } from '@/components/InfoTooltip';
import type { PrerequisiteSpec } from '@/components/Prerequisites';
import FloatingActionMenu from '@/components/FloatingActionMenu';
import { PendingSignoffsWidget } from '@/components/PendingSignoffsWidget';
import { ArchivedProjectsSection } from '@/components/ArchivedProjectsSection';
import CreateOwnProjectButton from '@/components/CreateOwnProjectButton';
import { isCompletedStatus } from '@/components/MilestoneRoadmap';

// Mirrors server/src/services/studentRoster.ts's importApprovedStudentsFromBuffer
// column parsing exactly — keep in sync if that function's expected columns change.
// The column headers and FacultyId values are literal tokens the parser
// matches on and can't be translated (raw.studentid / raw.facultyid etc., and
// VALID_FACULTIES in userImportExport.ts) — the Hebrew copy says so
// explicitly instead of silently mixing in untranslated English, and adds
// each faculty's Hebrew name next to its code (same names as FACULTY_COLORS).
const ROSTER_IMPORT_FORMAT_HELP = {
  he:
    'כותרות העמודות בשורה הראשונה של הקובץ חייבות להיות באנגלית, בדיוק כפי שמופיע כאן — הן ערכים טכניים קבועים ולא טקסט לתרגום:\n\n' +
    '• StudentId — מספר ת.ז., 9 ספרות\n' +
    '• FullName — שם מלא (חובה. שורה בלי שם תידחה, כי הסטודנט נבדק מול השם הזה בהרשמה)\n' +
    "• DegreeType — bachelors או masters (ניתן גם 'תואר ראשון' / 'תואר שני')\n" +
    '• Major — מגמה (אופציונלי)\n' +
    '• FacultyId — קוד הפקולטה, בדיוק כך:\n' +
    '   sciences (מדעים), electrical (חשמל ואלקטרוניקה), industrial (תעשייה וניהול טכנולוגיה),\n' +
    '   learning_tech (טכנולוגיות למידה), medical_tech (טכנולוגיות רפואיות), design (עיצוב), data_science (מדעי הנתונים)',
  en:
    'The header row must use these exact English column names — they\'re fixed technical tokens the parser matches on:\n\n' +
    '• StudentId — 9-digit ID number\n' +
    '• FullName — full name (required. A row without a name is rejected, because signup checks the student against it)\n' +
    "• DegreeType — bachelors or masters (Hebrew 'תואר ראשון' / 'תואר שני' also accepted)\n" +
    '• Major — optional\n' +
    '• FacultyId — the faculty code, exactly as shown:\n' +
    '   sciences, electrical, industrial, learning_tech, medical_tech, design, data_science',
};

function formatLastAt(iso: string | null | undefined, platform: 'web' | 'mobile' | null | undefined, lang: Lang): string {
  if (!iso) return lang === 'he' ? 'מעולם לא' : 'never';
  const dateStr = new Date(iso).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
  return platform ? `${dateStr} (${platform})` : dateStr;
}

const FEEDBACK_URGENCY_LABEL = {
  high:   { he: 'דחוף',  en: 'High' },
  medium: { he: 'בינוני', en: 'Medium' },
  low:    { he: 'נמוך',  en: 'Low' },
} as const;

const FEEDBACK_CATEGORY_LABEL = {
  bug:             { he: 'תקלה',       en: 'Bug' },
  feature_request: { he: 'בקשה לפיצ׳ר', en: 'Feature request' },
  ux:              { he: 'שימושיות',    en: 'Usability' },
  question:        { he: 'שאלה',       en: 'Question' },
  other:           { he: 'אחר',        en: 'Other' },
} as const;

export default function PanelScreen() {
  const router = useRouter();
  const [projectFile, setProjectFile] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [lang, setLang] = useState<Lang>('he');
  const isRtl = lang === 'he';
  const { projectId, tab: tabParam } = useLocalSearchParams<{ projectId: string; tab?: string }>();
  const [loading, setLoading] = useState(true);
  // Feeds TopBar's fullScreenMenu — same combined nav+directory item list as
  // app/admin/overview.tsx, so switching admin sections is available from
  // the hamburger on every admin screen, not just from the (now-removed)
  // app/admin/menu.tsx intermediate screen.
  const { unreadByTargetScreen: adminMenuUnread, markTabSeen: markAdminMenuTabSeen } = useNotifications();
  const [adminName, setAdminName] = useState('');
  const [showNewUser, setShowNewUser] = useState(false);
  const [exportingUsers, setExportingUsers] = useState(false);
  const [importingRoster, setImportingRoster] = useState(false);
  const [importingStaff, setImportingStaff] = useState(false);
  // Visible progress for the staff import — the FAB's own "loading" spinner
  // is inside the pill that collapses the instant it's tapped, so it was
  // never actually visible to the user during the (sometimes long, since
  // every row awaits a real email send) upload+processing. See ImportProgressOverlay.
  const [importProgress, setImportProgress] = useState<{ stage: 'uploading' | 'processing'; percent?: number } | null>(null);

  const [users, setUsers] = useState<UserRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [milestones, setMilestones] = useState<MilestoneRecord[]>([]);

  // Lets a notification's "Go to dashboard" deep-link land on a specific tab
  // (?tab=...) instead of always opening on Overview — same convention the
  // web dashboard already supports.
  type AdminPanelTab = 'overview' | 'users' | 'projects' | 'milestones' | 'defenseAccess' | 'feedback' | 'studentRoster' | 'signoffs' | 'archived';
  const ADMIN_PANEL_TABS: AdminPanelTab[] = ['overview', 'users', 'projects', 'milestones', 'defenseAccess', 'feedback', 'studentRoster', 'signoffs', 'archived'];
  const [activeTab] = useState<AdminPanelTab>(
    ADMIN_PANEL_TABS.includes(tabParam as AdminPanelTab) ? (tabParam as AdminPanelTab) : 'overview'
  );
  // Section switching happens via TopBar's ☰ full-screen menu (each row
  // pushes this screen with a different `tab` param — see adminMenuItems
  // below, built from constants/adminMenu.ts) — this screen just displays
  // whichever tab it was opened with, so the header reflects that tab
  // instead of the old in-page pill strip.
  const ADMIN_TAB_META: Record<AdminPanelTab, { icon: string; label: Record<Lang, string> }> = {
    overview: { icon: '📊', label: { he: 'סקירה', en: 'Overview' } },
    users: { icon: '👥', label: { he: 'ניהול משתמשים', en: 'User Management' } },
    projects: { icon: '📁', label: { he: 'פרויקטים', en: 'Projects' } },
    milestones: { icon: '🏁', label: { he: 'אבני דרך', en: 'Milestones' } },
    defenseAccess: { icon: '🔑', label: { he: 'גישת הגנה', en: 'Defense Access' } },
    feedback: { icon: '💬', label: { he: 'משוב', en: 'Feedback' } },
    studentRoster: { icon: '📋', label: { he: 'רשימת סטודנטים', en: 'Student Roster' } },
    signoffs: { icon: '✅', label: { he: 'ממתין לאישור ציונים ובוחנים', en: 'Awaiting Grade/Examiner Approval' } },
    archived: { icon: '🗄️', label: { he: 'ארכיון', en: 'Archived' } },
  };

  // ── Real feedback awaiting review — one-way (see feedbackController.ts);
  //    system_admin reviews/resolves here instead of replying in-thread ──────
  const [feedbackMessages, setFeedbackMessages] = useState<any[]>([]);
  const [loadingFeedback, setLoadingFeedback] = useState(false);
  const [feedbackStatusFilter, setFeedbackStatusFilter] = useState<'open' | 'resolved'>('open');
  const [resolvingFeedbackId, setResolvingFeedbackId] = useState<string | null>(null);

  // ── Accounts currently disabled by the 3-strikes failed-login flow ───────
  const [lockedUsers, setLockedUsers] = useState<Array<{ code: string; uid: string; email: string; displayName: string; ip: string; location: string; createdAt: string }>>([]);
  const [loadingLocked, setLoadingLocked] = useState(false);
  const [liftingCode, setLiftingCode] = useState<string | null>(null);

  // ── Expired defense-day access grants (external examiners who missed their
  //    day-of window) — system_admin can grant a longer recovery window ────
  const [defenseGrants, setDefenseGrants] = useState<any[]>([]);
  const [loadingDefenseGrants, setLoadingDefenseGrants] = useState(false);
  const [extendGrantCode, setExtendGrantCode] = useState<string | null>(null);
  const [extendNewDate, setExtendNewDate] = useState('');
  const [extendReason, setExtendReason] = useState('');
  const [extendingGrant, setExtendingGrant] = useState(false);

  // ── Pre-registration student roster (see src/api/studentRoster.ts) — the
  //    allowlist coordinators/admin upload before students self-register;
  //    this is the first place system_admin can actually view/edit it rather
  //    than only ever writing to it via import ──────────────────────────────
  const [rosterEntries, setRosterEntries] = useState<RosterEntry[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [rosterError, setRosterError] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterFacultyFilter, setRosterFacultyFilter] = useState('all');
  const [rosterDegreeFilter, setRosterDegreeFilter] = useState<'all' | 'bachelors' | 'masters'>('all');
  // הועלה / פנוי / בפרויקט־תזה (server-computed rosterState), filtered on the device.
  const [rosterUsedFilter, setRosterUsedFilter] = useState<'all' | 'uploaded' | 'free' | 'in_project'>('all');
  const [editingRosterId, setEditingRosterId] = useState<string | null>(null);
  const [editRosterStudentId, setEditRosterStudentId] = useState('');
  const [editRosterFullName, setEditRosterFullName] = useState('');
  const [editRosterMajor, setEditRosterMajor] = useState('');
  const [savingRosterId, setSavingRosterId] = useState<string | null>(null);
  const [confirmDeleteRosterId, setConfirmDeleteRosterId] = useState<string | null>(null);
  const [showAddRosterModal, setShowAddRosterModal] = useState(false);

  const [userSearch, setUserSearch] = useState('');
  const [projectFilter, setProjectFilter] = useState('all');
  const [facultyFilter, setFacultyFilter] = useState('all');
  const [userStaffFilter, setUserStaffFilter] = useState<'all' | 'staff' | 'student'>('all');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | AppRole>('all');
  const [userFacultyFilter, setUserFacultyFilter] = useState('all');
  const [userLoginCountFilter, setUserLoginCountFilter] = useState<LoginCountFilter>('all');
  const [userLastLoginFilter, setUserLastLoginFilter] = useState<LastLoginFilter>('all');
  // Missing profile details per uid (server/src/services/profileFields.ts;
  // phone presence comes from the server-only private contact doc).
  const [missingByUser, setMissingByUser] = useState<Record<string, ProfileField[]>>({});
  const [userMissingOnly, setUserMissingOnly] = useState(false);
  const [detailsUser, setDetailsUser] = useState<UserRecord | null>(null);

  const [userModal, setUserModal] = useState(false);
  const [editUser, setEditUser] = useState<UserRecord | null>(null);
  const [editRole, setEditRole] = useState('');
  const [editRoles, setEditRoles] = useState<string[]>([]);
  const [editFaculty, setEditFaculty] = useState('');
  // Granular permissions — UI only for now, not yet sent to the server
  // (see constants/permissions.ts and PermissionsEditorModal).
  const [editPermissionRules, setEditPermissionRules] = useState<ScopeRule[]>([]);
  // Coordinator's own operational scope — UI only for now, see
  // constants/permissions.ts and CoordinatorScopesModal.
  const [editCoordinatorScopes, setEditCoordinatorScopes] = useState<CoordinatorScope[]>([]);
  // Majors restriction (supervisor / secondary_supervisor only) — unlike the
  // two above, this one IS persisted server-side (see updateUserRoleAdmin).
  const [editAssignedMajors, setEditAssignedMajors] = useState<string[]>([]);
  // Student department (major) + degree level — IS persisted server-side
  // too, shown/edited for any account holding the student role, primary or
  // additional (see EditUserModal's showDepartment).
  const [editMajor, setEditMajor] = useState('');
  const [editDegreeType, setEditDegreeType] = useState<'bachelors' | 'masters'>('bachelors');
  const [editYearOfStudy, setEditYearOfStudy] = useState<number | null>(null);
  // Extra faculties this user holds a given role in, beyond their own
  // facultyId — independently per role, keyed by field name (see
  // constants/roleFacultyPicker.ts). Persisted server-side (see
  // updateUserRoleAdmin's *FacultyIds fields).
  const [editFacultyIdsByField, setEditFacultyIdsByField] = useState<Record<RoleFacultyField, string[]>>({
    supervisorFacultyIds: [],
    secondarySupervisorFacultyIds: [],
    facultyAdminFacultyIds: [],
    programHeadFacultyIds: [],
    gradSchoolHeadFacultyIds: [],
    internalExaminerFacultyIds: [],
  });
  // Student Primary/Secondary status — independent axes, persisted via a
  // separate endpoint (see handleSaveUser). null = "— none —".
  const [editPrimaryStatus, setEditPrimaryStatus] = useState<string | null>(null);
  const [editSecondaryStatus, setEditSecondaryStatus] = useState<string | null>(null);
  // The only way to discard a specific user from an active 2FA-enforcement
  // policy (see server/src/services/twoFactorEnforcement.ts) — saved via its
  // own dedicated endpoint in handleSaveUser, same pattern as
  // editPrimaryStatus/editSecondaryStatus above.
  const [editTwoFactorExempt, setEditTwoFactorExempt] = useState(false);
  const [saving, setSaving] = useState(false);
  // ── New user modal state ───────────────────────────────────────────────────
  const [newUserName,    setNewUserName]    = useState('');
  const [newUserEmail,   setNewUserEmail]   = useState('');
  const [newUserRole,    setNewUserRole]    = useState('student');
  const [newUserFaculty, setNewUserFaculty] = useState('');
  const [creatingUser,   setCreatingUser]   = useState(false);
  const [newUserPhone,      setNewUserPhone]      = useState('');
  const [newUserDegree,     setNewUserDegree]     = useState<'bachelors' | 'masters' | ''>('');
  const [newUserYear,       setNewUserYear]       = useState('1');
  const [newUserMajor,      setNewUserMajor]      = useState('');
  const [newUserStudentId,  setNewUserStudentId]  = useState('');
  const [newUserTempPassword, setNewUserTempPassword] = useState('');
  // Optional majors restriction for supervisor/secondary_supervisor roles —
  // empty = unrestricted (all majors in the faculty). See
  // constants/permissions.ts's majorsForFaculty.
  const [newUserAssignedMajors, setNewUserAssignedMajors] = useState<string[]>([]);
// -----------------------------------------------------------------------------
  const [maintenanceModal, setMaintenanceModal] = useState(false);
  const [enforce2FAModal, setEnforce2FAModal] = useState(false);
  const [studentStatusesModal, setStudentStatusesModal] = useState(false);
  // Resolved once per screen load (not per user row) — used to render each
  // student row's status badge and to know which keys are currently valid.
  // See server/src/services/studentStatuses.ts.
  const [studentStatusOptions, setStudentStatusOptions] = useState<{ primary: StatusOption[]; secondary: StatusOption[] }>({ primary: [], secondary: [] });
  const [academicCalendarModal, setAcademicCalendarModal] = useState(false);
  const [academicCalendarLoading, setAcademicCalendarLoading] = useState(false);
  const [fallMonth, setFallMonth]     = useState('11');
  const [fallDay, setFallDay]         = useState('1');
  const [springMonth, setSpringMonth] = useState('3');
  const [springDay, setSpringDay]     = useState('1');
  const [maintenanceTitle, setMaintenanceTitle] = useState('');
  const [warnDays, setWarnDays]       = useState(0);
  const [warnHours, setWarnHours]     = useState(2);
  const [warnMinutes, setWarnMinutes] = useState(0);

  const [durDays, setDurDays]         = useState(0);
  const [durHours, setDurHours]       = useState(4);
  const [durMinutes, setDurMinutes]   = useState(0);
  const [blockedRoles, setBlockedRoles] = useState<string[]>([]);
  const [broadcastEnabled, setBroadcastEnabled] = useState(true);
  // Mobile's own live maintenance status — fetched whenever the modal opens
  // so the "End now" button there can end it early without switching to
  // the web admin panel.
  const [maintenanceStatus, setMaintenanceStatus] = useState<{ isActive: boolean; title: string; endsAt: string | null } | null>(null);
  const [deactivatingMaintenance, setDeactivatingMaintenance] = useState(false);
  // ── New project modal state ───────────────────────────────────────────────
  const fetchSupervisorsSeqRef = useRef(0);
  const [newProjectFacultyIds, setNewProjectFacultyIds] = useState<string[]>([]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newTitleHe,  setNewTitleHe]  = useState('');
  const [newTitleEn,  setNewTitleEn]  = useState('');
  const [newDescHe,   setNewDescHe]   = useState('');
  const [newDescEn,   setNewDescEn]   = useState('');
  const [newDegreeTypes, setNewDegreeTypes] = useState<('bachelors' | 'masters')[]>(['bachelors']);
  const [newProjectTypes, setNewProjectTypes] = useState<('project' | 'thesis')[]>(['project']);
  const [newSkills,   setNewSkills]   = useState('');
  const [newPrerequisites, setNewPrerequisites] = useState<PrerequisiteSpec[]>([]);
  const [newMinAverageGrade, setNewMinAverageGrade] = useState<number | null>(null);
  const [newMinCreditPoints, setNewMinCreditPoints] = useState<number | null>(null);
  const [creating,    setCreating]    = useState(false);
  const [allSupervisors, setAllSupervisors] = useState<AppUser[]>([]);
  const [selectedSupervisor, setSelectedSupervisor] = useState<AppUser | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [maxStudents, setMaxStudents] = useState<number>(1);
  const [selectedProgram, setSelectedProgram] = React.useState<string | null>(null);
  // ── Add student to project state ──────────────────────────────────────────────
  const [addStudentModal, setAddStudentModal] = useState(false);
  const [addStudentProject, setAddStudentProject] = useState<ProjectRecord | null>(null);
  const [studentSearch, setStudentSearch] = useState('');
  const [addingStudent, setAddingStudent] = useState(false);
  // ── Schedule defense state ─────────────────────────────────────────────────────
  const [defenseProject, setDefenseProject] = useState<ProjectRecord | null>(null);
  // Which project card's progress bar has its percentage label showing —
  // tap toggles it (no hover on a phone; hover also works on web).
  const [progressTipProjectId, setProgressTipProjectId] = useState<string | null>(null);
  const [showBulkDueDate, setShowBulkDueDate] = useState(false);
  //-----------------------------------------------------------------------------------
  const unsubUsersRef      = useRef<(() => void) | null>(null);
  const unsubProjectsRef   = useRef<(() => void) | null>(null);
  const unsubMilestonesRef = useRef<(() => void) | null>(null);
  const unsubNotifsRef     = useRef<(() => void) | null>(null);
  const uid = auth.currentUser?.uid;

  const activeProjectIds = useMemo(() => {
    return new Set(projects.map((p) => p.id));
  }, [projects]);

  // ── 1. Unified Core Dashboard Synchronization ────────────────────────
  
  // `silent` = a background live refresh: no spinner, no error alert.
  const fetchAllDashboardData = async (silent = false) => {
    try {
      if (!auth.currentUser) return;
      if (silent !== true) setLoading(true);

      // 🚀 Replaced separate snapshots with clean relational endpoints
      const [adminProfile, dataMatrix] = await Promise.all([
        apiClient.get('/api/users/profile'),
        apiClient.get('/api/admin/dashboard-summary') // Expected response payload format: { users: [], projects: [], milestones: [], unreadCount: 0 }
      ]);

      setAdminName(adminProfile.data?.displayName || 'Admin');
      if (adminProfile.data?.language) setLang(adminProfile.data.language);

      setUsers(dataMatrix.data.users || []);
      // Non-fatal: the list still shows without the missing-details badges.
      apiClient.get('/api/admin/users/missing-fields')
        .then((res) => setMissingByUser(res.data?.missing ?? {}))
        .catch(() => undefined);
      setProjects(dataMatrix.data.projects || []);
      setMilestones(dataMatrix.data.milestones || []);
    } catch (err) {
      if (silent === true) return;
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'טעינת לוח הבקרה נכשלה.' : 'Failed to load the dashboard.',
        [
          { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
          { text: lang === 'he' ? 'נסה שוב' : 'Retry', onPress: () => fetchAllDashboardData() },
        ],
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllDashboardData();
  }, []);

  // A user added/edited/removed anywhere (incl. by a script or another
  // admin) — refresh the Users list in place.
  useUsersLiveRefresh(() => fetchAllDashboardData(true));
  // Same for projects' defense dates / examiners (see
  // hooks/useDefenseScheduleLiveRefresh.ts).
  useDefenseScheduleLiveRefresh(() => fetchAllDashboardData(true));

  // Student status option lists — fetched once at screen load, not per row
  // (see server/src/controllers/studentStatusController.ts's GET, open to
  // any authenticated user).
  useEffect(() => {
    apiClient.get('/api/student-statuses')
      .then((res) => setStudentStatusOptions({ primary: res.data?.primary ?? [], secondary: res.data?.secondary ?? [] }))
      .catch(() => {});
  }, []);

  const resolveStatusLabel = (key: string | null | undefined, list: StatusOption[]): string | null => {
    if (!key) return null;
    const found = list.find((o) => o.key === key);
    return found ? (lang === 'he' ? found.labelHe : found.labelEn) : null;
  };

  useEffect(() => {
    const fetchProjectMilestones = async () => {
      try {
        if (!projectId) {
          return;
        }

        // 2. Call your existing list endpoint passing the parameter filter
        const responseData = await apiClient.get('/api/admin/milestones',{
          params: { projectId }
        });
        const milestones = responseData.data;
        // Update your state here (e.g., setMilestones(responseData))

      } catch {}
    };

    fetchProjectMilestones();
  }, [projectId]);

  // ── 2. Supervisor Picker Sync ────────────────────────────────────────
  // Fetches per selected faculty and merges (dedup by id) — a project can
  // now be posted open to more than one faculty at once.
  useEffect(() => {
    // Toggling faculty checkboxes in quick succession reruns this effect
    // once per toggle with no request cancellation — without this guard, a
    // slower request for an earlier (now-stale) selection can resolve after
    // a faster one for the current selection and silently overwrite it.
    const seq = ++fetchSupervisorsSeqRef.current;
    const fetchSupervisors = async () => {
      if (newProjectFacultyIds.length === 0) {
        setAllSupervisors([]);
        return;
      }
      try {
        // Note: the server reads `facultyIds` (plural) — a single `facultyId`
        // key here would never match, silently returning an empty list
        // regardless of selection. Passing the whole array once (rather than
        // one request per faculty) also lets a single-faculty account's
        // cross-faculty grant (supervisorFacultyIds/secondarySupervisorFacultyIds)
        // match correctly.
        const res = await apiClient.get('/api/admin/supervisors', { params: { facultyIds: newProjectFacultyIds } });
        if (seq !== fetchSupervisorsSeqRef.current) return;
        // Single-select picker (one primary supervisor per project) — only
        // offer candidates actually eligible as a PRIMARY supervisor for the
        // selected faculty/ies (see getSupervisorsList's eligibleAsSupervisor).
        const eligible: AppUser[] = (res.data || []).filter((s: any) => s.eligibleAsSupervisor);
        setAllSupervisors(eligible);
      } catch (err) {
        if (seq !== fetchSupervisorsSeqRef.current) return;
      }
    };
    if (showNewProject) fetchSupervisors();
  }, [newProjectFacultyIds.join(','), showNewProject]);

  // ── Defense-day access grants — external examiners who missed their window ──
  useEffect(() => {
    if (activeTab !== 'defenseAccess') return;
    const fetchExpiredGrants = async () => {
      try {
        setLoadingDefenseGrants(true);
        const res = await apiClient.get('/api/admin/defense-access-grants', { params: { status: 'expired' } });
        setDefenseGrants(res.data.grants || []);
      } catch {} finally {
        setLoadingDefenseGrants(false);
      }
    };
    fetchExpiredGrants();
  }, [activeTab]);

  // ── Student roster tab — debounced so typing in the search box doesn't
  //    refetch on every keystroke ──────────────────────────────────────────
  const fetchRosterEntries = async () => {
    try {
      setLoadingRoster(true);
      setRosterError('');
      const entries = await listStudentRoster({
        facultyId: rosterFacultyFilter === 'all' ? undefined : rosterFacultyFilter,
        degreeType: rosterDegreeFilter === 'all' ? undefined : rosterDegreeFilter,
        q: rosterSearch.trim() || undefined,
      });
      setRosterEntries(entries);
    } catch (err) {
      setRosterError(lang === 'he' ? 'טעינת רשימת הסטודנטים נכשלה' : 'Failed to load the student roster');
    } finally {
      setLoadingRoster(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'studentRoster') return;
    const id = setTimeout(fetchRosterEntries, 300);
    return () => clearTimeout(id);
  }, [activeTab, rosterFacultyFilter, rosterDegreeFilter, rosterSearch]);

  const startRosterEdit = (entry: RosterEntry) => {
    setEditingRosterId(entry.id);
    setEditRosterStudentId(entry.studentId);
    setEditRosterFullName(entry.fullName ?? '');
    setEditRosterMajor(entry.major ?? '');
    setConfirmDeleteRosterId(null);
  };

  const handleSaveRosterEdit = async (entry: RosterEntry) => {
    const trimmedId = editRosterStudentId.trim();
    if (!/^\d{9}$/.test(trimmedId)) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'מספר ת.ז. חייב להיות בן 9 ספרות' : 'Student ID must be exactly 9 digits');
      return;
    }
    setSavingRosterId(entry.id);
    try {
      await updateStudentRosterEntry(entry.id, { studentId: trimmedId, fullName: editRosterFullName.trim(), major: editRosterMajor.trim() || null });
      setEditingRosterId(null);
      await fetchRosterEntries();
    } catch (err: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', err.response?.data?.message || err.message || 'Save failed');
    } finally {
      setSavingRosterId(null);
    }
  };

  const handleReopenRoster = async (entry: RosterEntry) => {
    setSavingRosterId(entry.id);
    try {
      await updateStudentRosterEntry(entry.id, { used: false });
      await fetchRosterEntries();
    } catch (err: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', err.response?.data?.message || err.message || 'Action failed');
    } finally {
      setSavingRosterId(null);
    }
  };

  const handleDeleteRoster = async (entry: RosterEntry) => {
    setSavingRosterId(entry.id);
    try {
      await deleteStudentRosterEntry(entry.id);
      setConfirmDeleteRosterId(null);
      setRosterEntries((prev) => prev.filter((e) => e.id !== entry.id));
    } catch (err: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', err.response?.data?.message || err.message || 'Delete failed');
    } finally {
      setSavingRosterId(null);
    }
  };

  // ── Feedback chat — real feedback awaiting review ────────────────────────
  useEffect(() => {
    if (activeTab !== 'feedback') return;
    const fetchFeedback = async () => {
      try {
        setLoadingFeedback(true);
        const res = await apiClient.get('/api/feedback/admin', { params: { status: feedbackStatusFilter } });
        // Most urgent first; untriaged (AI unavailable) after high — same as web.
        const rank = (m: any) => (m.urgency === 'high' ? 0 : m.urgency === 'medium' ? 1 : m.urgency === 'low' ? 2 : 0.5);
        setFeedbackMessages([...(res.data.messages || [])].sort((a, b) => rank(a) - rank(b)));
      } catch {} finally {
        setLoadingFeedback(false);
      }
    };
    fetchFeedback();
  }, [activeTab, feedbackStatusFilter]);

  // ── Locked-account list (3-strikes failed-login lockouts) ───────────────
  const fetchLockedUsers = async () => {
    try {
      setLoadingLocked(true);
      const res = await apiClient.getLockedUsers();
      setLockedUsers(res.lockouts ?? []);
    } catch {} finally {
      setLoadingLocked(false);
    }
  };
  useEffect(() => {
    if (activeTab !== 'users') return;
    fetchLockedUsers();
  }, [activeTab]);

  const handleLiftLockout = async (code: string) => {
    if (liftingCode) return;
    setLiftingCode(code);
    try {
      await apiClient.liftLoginLockout(code);
      setLockedUsers((prev) => prev.filter((l) => l.code !== code));
      Alert.alert(
        lang === 'he' ? 'הצליח' : 'Success',
        lang === 'he' ? 'הנעילה הוסרה. סיסמה זמנית חדשה נשלחה למשתמש.' : 'Lockout lifted. A new temp password was emailed to the user.'
      );
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'הסרת הנעילה נכשלה' : 'Failed to lift the lockout')
      );
    } finally {
      setLiftingCode(null);
    }
  };

  const handleResolveFeedback = async (id: string) => {
    try {
      setResolvingFeedbackId(id);
      await apiClient.patch(`/api/feedback/admin/${id}/resolve`);
      setFeedbackMessages((prev) => prev.filter((f) => f.id !== id));
    } catch (err: any) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to resolve feedback');
    } finally {
      setResolvingFeedbackId(null);
    }
  };

  const handleExtendGrant = async () => {
    if (!extendGrantCode || !extendNewDate.trim()) return;
    const parsed = new Date(extendNewDate.trim());
    if (isNaN(parsed.getTime())) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'תאריך לא תקין' : 'Invalid date');
      return;
    }
    try {
      setExtendingGrant(true);
      await apiClient.post(`/api/admin/defense-access-grants/${extendGrantCode}/extend`, {
        newExpiresAtISO: parsed.toISOString(),
        reason: extendReason.trim(),
      });
      Alert.alert('✅', lang === 'he' ? 'הגישה הוארכה בהצלחה' : 'Access extended successfully');
      setExtendGrantCode(null);
      setExtendNewDate('');
      setExtendReason('');
      setDefenseGrants((prev) => prev.filter((g) => g.code !== extendGrantCode));
    } catch (err: any) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to extend access');
    } finally {
      setExtendingGrant(false);
    }
  };

  const handleAddStudentToProject = async (user: UserRecord) => {
    if (!addStudentProject) return;

    // ── 1. User Confirmation Dialog (Preserved Exactly) ─────────────────
    Alert.alert(
      lang === 'he' ? 'אישור הוספה' : 'Confirm Addition',
      lang === 'he'
        ? `האם להוסיף את ${user.displayName} לפרויקט "${addStudentProject.titleHe}"?`
        : `Add ${user.displayName} to project "${addStudentProject.titleEn}"?`,
      [
        { text: lang === 'he' ? 'לא' : 'No', style: 'cancel' },
        {
          text: lang === 'he' ? 'כן' : 'Yes',
          onPress: async () => {
            setAddingStudent(true);
            try {
              // ── 2. Replaced Direct Firestore updateDoc / arrayUnion ───────
              // Instead of manually pushing to enrolledStudentIds and updating 
              // hasActiveProject in a separate table, let the server handle it safely.
              await apiClient.post(`/api/admin/projects/${addStudentProject.id}/enroll-student`, {
                studentId: user.id
              });

              // ── 3. Reset UI States Following Success ──────────────────────
              setAddStudentModal(false);
              setAddStudentProject(null);
              setStudentSearch('');

              Alert.alert(
                '✅', 
                lang === 'he' 
                  ? `${user.displayName} נוסף לפרויקט בהצלחה` 
                  : `${user.displayName} added successfully`
              );
              
              // ── 4. Dynamic UI Re-hydration ──────────────────────────────
              // Re-fetches all system stats, fresh project configurations, and mapped arrays
              fetchAllDashboardData(); 

            } catch (e: any) {
              // Pull backend error messages gracefully
              const errorMsg = e.response?.data?.message || String(e);
              Alert.alert('Error', errorMsg);
            } finally {
              setAddingStudent(false);
            }
          },
        },
      ]
    );
  };

  const handleCreateUser = async () => {
    // ── 1. Client-Side Input Validations (Preserved Exactly) ─────────────
    if (!newUserName.trim()) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'יש למלא שם' : 'Name is required'
      );
      return;
    }
    if (!newUserEmail.trim()) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'יש למלא אימייל' : 'Email is required'
      );
      return;
    }
    const isCrossFaculty = CROSS_FACULTY_ROLES.includes(newUserRole as AppRole);
    if (!isCrossFaculty && !newUserFaculty) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'יש לבחור פקולטה' : 'Please select a faculty'
      );
      return;
    }
    // major must be one of constants/faculties.ts's canonical slugs (picked
    // via NewUserModal's program picker) — never a free-text/blank fallback,
    // since scope-matching (e.g. coordinator assignment) depends on it.
    if (newUserRole === 'student' && !newUserMajor.trim()) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'יש לבחור מגמה' : 'Please select a major'
      );
      return;
    }

    setCreatingUser(true);

    try {
      const isStudent = newUserRole === 'student';

      // ── 2. Send Clean Parameters to the Server ──────────────────────────
      // Let the Node.js server handle building the Firestore defaults
      // (like language: 'he', additionalRoles: [], creating the initial notification, etc.)
      const { data } = await apiClient.post<{ tempPassword: string }>('/api/admin/users/create', {
        displayName:     newUserName.trim(),
        email:           newUserEmail.trim().toLowerCase(),
        phoneNumber:     newUserPhone.trim() || null,
        role:            newUserRole,
        // Cross-faculty roles (system_admin, administrative coordinator, grad_school_head,
        // internal_examiner) are college-wide by definition — never scope them to
        // whatever faculty happened to be selected in the picker.
        facultyId:       isCrossFaculty ? 'all' : newUserFaculty,

        // Student-specific fields passed dynamically
        degreeType:  isStudent ? newUserDegree : null,
        yearOfStudy: isStudent ? (parseInt(newUserYear) || 1) : null,
        major:       isStudent ? newUserMajor.trim() : null,
        studentId:   isStudent ? (newUserStudentId.trim() || null) : null,

        // Optional majors restriction — only meaningful for supervisor /
        // secondary_supervisor roles; empty/omitted = unrestricted (all
        // majors in the faculty). Validated server-side too — see
        // adminController.ts's createAdminUser.
        assignedMajors: ['supervisor', 'secondary_supervisor'].includes(newUserRole)
          ? newUserAssignedMajors
          : undefined,

        // Left blank to let the server auto-generate one via generateTempPassword().
        tempPassword: newUserTempPassword.trim() || undefined,
      });

      // ── 3. Reset All UI Fields Following Success ───────────────────────
      setShowNewUser(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserRole('student');
      setNewUserFaculty('');
      setNewUserPhone('');
      setNewUserDegree('bachelors');
      setNewUserYear('1');
      setNewUserMajor('');
      setNewUserStudentId('');
      setNewUserTempPassword('');
      setNewUserAssignedMajors([]);

      // The temp password is only ever shown here — the admin must capture
      // it now (or rely on the account_created email) since it's never
      // stored in plaintext anywhere after this.
      const createdTempPassword = data?.tempPassword;
      Alert.alert(
        '✅',
        (lang === 'he'
          ? `המשתמש ${newUserName} נוצר בהצלחה`
          : `User ${newUserName} created successfully`) +
          (createdTempPassword
            ? `\n\n${lang === 'he' ? 'סיסמה זמנית' : 'Temporary password'}: ${createdTempPassword}`
            : ''),
        createdTempPassword
          ? [
              {
                text: lang === 'he' ? 'העתק סיסמה' : 'Copy password',
                onPress: () => { Clipboard.setStringAsync(createdTempPassword); },
              },
              { text: lang === 'he' ? 'סגור' : 'Close', style: 'cancel' },
            ]
          : undefined
      );

      // 💡 Pro-tip: Trigger your parent state dashboard refresh function
      // here if you want the user list component to instantly show the new addition:
      fetchAllDashboardData();

    } catch (e: any) {
      // Checks if your backend custom error middleware dispatched a precise error string
      const fallbackError = e.response?.data?.message || String(e);
      Alert.alert('Error', fallbackError);
    } finally {
      setCreatingUser(false);
    }
  };

  // ── Import / export users (Excel) ───────────────────────────────────────────
  const showImportSummary = (summary: ImportSummary) => {
    const failedLines = summary.details
      .filter((d) => d.status === 'failed')
      .map((d) => `#${d.row} ${d.email || '—'}: ${d.reason}`)
      .slice(0, 10)
      .join('\n');

    Alert.alert(
      lang === 'he' ? '📥 תוצאות ייבוא' : '📥 Import Results',
      lang === 'he'
        ? `נוצרו: ${summary.created}\nדולגו: ${summary.skipped}\nנכשלו: ${summary.failed}\nמתוך ${summary.totalRows} שורות` +
          (failedLines ? `\n\n${failedLines}` : '')
        : `Created: ${summary.created}\nSkipped: ${summary.skipped}\nFailed: ${summary.failed}\nof ${summary.totalRows} rows` +
          (failedLines ? `\n\n${failedLines}` : '')
    );
  };

  const handleExportUsers = async () => {
    setExportingUsers(true);
    try {
      await exportUsers('admin');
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
    setImportProgress({ stage: 'uploading', percent: 0 });
    try {
      const summary = await pickAndImportStaff('admin', (stage, percent) => setImportProgress({ stage, percent }));
      if (!summary) return; // user cancelled the picker
      showImportSummary(summary);
      fetchAllDashboardData();
    } catch (e: any) {
      const timedOut = e.code === 'ECONNABORTED';
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message
          || (timedOut
            ? (lang === 'he'
                ? 'התגובה מהשרת התעכבה — ייתכן שחלק מהמשתמשים נוצרו בכל זאת. בדוק ברשימת המשתמשים לפני ניסיון חוזר.'
                : "The server took too long to respond — some users may have been created anyway. Check the users list before retrying.")
            : (lang === 'he' ? 'ייבוא הסגל נכשל' : 'Failed to import staff'))
      );
    } finally {
      setImportingStaff(false);
      setImportProgress(null);
    }
  };

  // Uploads the pre-registration student roster (see server/src/services/
  // studentRoster.ts) — signup checks entered ID+degree against this before
  // a student account can be created.
  // Roster import template for one faculty, built live on the server from
  // its current workflow templates — the faculty comes from this tab's
  // faculty filter (server/src/services/rosterTemplate.ts).
  const [downloadingRosterTemplate, setDownloadingRosterTemplate] = useState(false);
  const handleDownloadRosterTemplate = async () => {
    if (rosterFacultyFilter === 'all') {
      Alert.alert(
        lang === 'he' ? 'בחירת פקולטה' : 'Choose a faculty',
        lang === 'he' ? 'בחרו פקולטה בסינון למטה, ואז הורידו את התבנית שלה.' : 'Pick a faculty in the filter below, then download its template.',
      );
      return;
    }
    setDownloadingRosterTemplate(true);
    try {
      await downloadStudentRosterTemplate('admin', rosterFacultyFilter);
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e?.message || (lang === 'he' ? 'הורדת התבנית נכשלה' : 'Failed to download the template'));
    } finally {
      setDownloadingRosterTemplate(false);
    }
  };

  const handleImportStudentRoster = async () => {
    setImportingRoster(true);
    try {
      const summary = await pickAndImportStudentRoster('admin');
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
      if (activeTab === 'studentRoster') fetchRosterEntries();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'ייבוא רשימת הסטודנטים נכשל' : 'Failed to import the student roster')
      );
    } finally {
      setImportingRoster(false);
    }
  };

  // ── Create project ─────────────────────────────────────────────────────────
  const handleCreateProject = async () => {
    if (!selectedSupervisor || !newTitleHe.trim() || !newTitleEn.trim() || newProjectFacultyIds.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש למלא את כל השדות' : 'Missing required arguments');
      return;
    }
    if (newDegreeTypes.length === 0 || newProjectTypes.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור לפחות סוג תואר אחד וסוג פרויקט אחד' : 'Select at least one degree type and one project type');
      return;
    }
    setCreating(true);
    try {
      // 🚀 Replaced client-side addDoc write allocation loop
      await apiClient.post('/api/admin/projects', {
        supervisorId: selectedSupervisor.id,
        facultyIds: newProjectFacultyIds,
        titleHe: newTitleHe.trim(),
        titleEn: newTitleEn.trim(),
        descriptionHe: newDescHe.trim(),
        descriptionEn: newDescEn.trim(),
        degreeTypes: newDegreeTypes,
        projectTypes: newProjectTypes,
        maxStudents: maxStudents,
        requiredSkills: newSkills.split(',').map((s) => s.trim()).filter(Boolean),
        prerequisites: newPrerequisites.filter((p) => p.subject.trim()).map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null ? { minGrade: p.minGrade } : {}) })),
        ...(newMinAverageGrade != null ? { minAverageGrade: newMinAverageGrade } : {}),
        ...(newMinCreditPoints != null ? { minCreditPoints: newMinCreditPoints } : {}),
        // Optional single-major restriction — selectedProgram holds a
        // level-specific program *key* (e.g. "bsc_cs"), but the backend's
        // `major` field expects the canonical subject *slug* (e.g.
        // "computer_science"), so resolve through getProgramByKey. Omitted
        // = open to every major in the faculty (today's default).
        major: selectedProgram ? getProgramByKey(selectedProgram)?.slug : undefined,
      });

      setShowNewProject(false);
      setNewTitleHe(''); setNewTitleEn('');
      setNewDescHe(''); setNewDescEn('');
      setNewPrerequisites([]);
      setNewMinAverageGrade(null);
      setNewMinCreditPoints(null);
      setNewSkills('');
      setSelectedProgram(null);

      Alert.alert('✅', lang === 'he' ? 'הפרויקט פורסם בהצלחה!' : 'Project published successfully!');
      fetchAllDashboardData();
    } catch {} finally {
      setCreating(false);
    }
  };

  const deleteProject = async (projectId: string) => {
    // Server now archives instead of permanently deleting (see
    // server/src/services/projectErasure.ts) — restorable from the
    // Archived tab, never gone for good.
    Alert.alert(
      lang === 'he' ? 'העברת פרויקט לארכיון' : 'Archive Project',
      lang === 'he' ? 'הפרויקט יועבר לארכיון וניתן יהיה לשחזרו בכל עת.' : 'The project will be moved to the archive and can be restored at any time.',
      [
        { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
        {
          text: lang === 'he' ? 'העבר לארכיון' : 'Archive',
          style: 'destructive',
          onPress: async () => {
            try {
              await apiClient.delete(`/api/admin/projects/${projectId}`);
              fetchAllDashboardData();
            } catch {}
          },
        },
      ]
    );
  };

  const stats: SystemStats = useMemo(() => {
    return {
      totalUsers: users.length,
      totalProjects: projects.length,
      activeProjects: projects.filter((p) => p.status === 'in_progress').length,
      totalMilestones: milestones.length,
      pendingMilestones: milestones.filter((m) => m.status === 'submitted').length,
      totalApplications: 0,
    };
  }, [users, projects, milestones]);

  // Raw milestone docs don't carry the project title or student names —
  // those live on the project/user documents, so join them in here rather
  // than reading fields that never exist on the milestone itself.
  const projectsById = useMemo(() => {
    const map: Record<string, ProjectRecord> = {};
    projects.forEach((p) => { map[p.id] = p; });
    return map;
  }, [projects]);

  const userNamesById = useMemo(() => {
    const map: Record<string, string> = {};
    users.forEach((u) => { map[u.id] = u.displayName; });
    return map;
  }, [users]);

  const groupedMilestones = useMemo(() => Object.values(
    milestones.reduce((acc: any, milestone) => {
      const key = milestone.projectId;
      if (!acc[key]) {
        const project = projectsById[key];
        const studentNames = (project?.enrolledStudentIds ?? [])
          .map((sid: string) => userNamesById[sid] ?? sid);
        acc[key] = {
          projectId: milestone.projectId,
          projectTitleHe: project?.titleHe ?? milestone.projectTitleHe ?? '',
          projectTitleEn: project?.titleEn ?? milestone.projectTitleEn ?? '',
          facultyId: project?.facultyId ?? milestone.facultyId ?? '',
          studentNames,
          milestones: [],
        };
      }
      acc[key].milestones.push(milestone);
      return acc;
    }, {})
  ), [milestones, projectsById, userNamesById]);

  const usersFilterNow = Date.now();
  const filteredUsers = users
    .filter((u) => {
      const q = userSearch.toLowerCase();
      const searchOk =
        !q ||
        u.displayName?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.role?.toLowerCase().includes(q);
      const staffOk =
        userStaffFilter === 'all' || (userStaffFilter === 'staff' ? isStaff(u.role as AppRole) : u.role === 'student');
      const roleOk = userRoleFilter === 'all' || u.role === userRoleFilter || (u.roles ?? []).includes(userRoleFilter);
      const facultyOk = userFacultyFilter === 'all' || u.facultyId === userFacultyFilter;
      const loginsOk = matchesLoginCount(u, userLoginCountFilter);
      const lastLoginOk = matchesLastLogin(u, userLastLoginFilter, usersFilterNow);
      const missingOk = !userMissingOnly || (missingByUser[u.id]?.length ?? 0) > 0;
      return searchOk && staffOk && roleOk && facultyOk && loginsOk && lastLoginOk && missingOk;
    })
    .sort((a, b) => (a.displayName || a.email || '').localeCompare(b.displayName || b.email || '', 'he'));

  const filteredProjects = projects.filter((p) => {
    const statusOk = projectFilter === 'all' || p.status === projectFilter;
    const facultyOk = facultyFilter === 'all' || p.facultyId === facultyFilter;
    return statusOk && facultyOk;
  });

  // Same completed/total count the project's milestone roadmap shows
  // (components/MilestoneRoadmap.tsx) — dashboard-summary already carries
  // every milestone, so no extra request.
  const progressByProject = useMemo(() => {
    const map: Record<string, { completed: number; total: number }> = {};
    for (const m of milestones) {
      const entry = (map[m.projectId] ??= { completed: 0, total: 0 });
      entry.total += 1;
      if (isCompletedStatus(m.status)) entry.completed += 1;
    }
    return map;
  }, [milestones]);

  const openEditUser = (user: UserRecord) => {
    setEditUser(user);
    setEditRole(user.role);
    setEditRoles(user.roles?.length ? user.roles : [user.role]); // ← ADD
    setEditFaculty(user.facultyId);
    // Persisted server-side via role-update's permissionRules/
    // coordinatorScopes fields — see constants/permissions.ts.
    setEditPermissionRules(user.permissionRules ?? []);
    setEditCoordinatorScopes(user.coordinatorScopes ?? []);
    // Unlike the two above, assignedMajors IS persisted server-side, so it
    // loads from the actual user doc (see UserRecord.assignedMajors).
    setEditAssignedMajors(user.assignedMajors ?? []);
    setEditMajor(user.major ?? '');
    setEditDegreeType((user.degreeType as 'bachelors' | 'masters') ?? 'bachelors');
    setEditYearOfStudy((user as any).yearOfStudy ?? null);
    setEditFacultyIdsByField({
      supervisorFacultyIds: user.supervisorFacultyIds ?? [],
      secondarySupervisorFacultyIds: user.secondarySupervisorFacultyIds ?? [],
      facultyAdminFacultyIds: user.facultyAdminFacultyIds ?? [],
      programHeadFacultyIds: user.programHeadFacultyIds ?? [],
      gradSchoolHeadFacultyIds: user.gradSchoolHeadFacultyIds ?? [],
      internalExaminerFacultyIds: user.internalExaminerFacultyIds ?? [],
    });
    // Student-only, independent of role/faculty — loads from the actual
    // user doc, same as assignedMajors above.
    setEditPrimaryStatus(user.primaryStatus ?? null);
    setEditSecondaryStatus(user.secondaryStatus ?? null);
    setEditTwoFactorExempt((user as any).twoFactorExempt ?? false);
    setUserModal(true);
  };

  const handleSaveUser = async () => {
    if (!editUser) return;
    // Mirrors EditUserModal's showDepartment — the Degree/Department fields
    // are shown for any account holding the student role (a staff member who
    // is also a student elsewhere needs them, or the student browse list
    // hides every project). A cross-faculty ('all') account has no majors to
    // pick, so don't block its save on one.
    const isStudentEdit = editRole === 'student' || editRoles.includes('student');
    if (isStudentEdit && !editMajor && editFaculty !== 'all') {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור מגמה' : 'Please select a department');
      return;
    }
    // A missing year makes the student home show "not eligible".
    if (isStudentEdit && editYearOfStudy == null) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור שנת לימודים' : 'Please select a year of study');
      return;
    }
    const originalYear = (editUser as any).yearOfStudy ?? null;
    try {
      setSaving(true);
      await apiClient.post(`/api/admin/users/${editUser.id}/role-update`, {
        role:      editRole,
        roles:     editRoles,
        facultyId: editFaculty,
        // Only meaningfully persisted server-side when role is supervisor /
        // secondary_supervisor (see updateUserRoleAdmin) — sent unconditionally
        // here since the server already gates on role.
        assignedMajors: editAssignedMajors,
        major: isStudentEdit && editMajor ? editMajor : undefined,
        degreeType: isStudentEdit ? editDegreeType : undefined,
        // Only when changed — changing an existing year needs
        // system_admin/administrative_secretary server-side.
        yearOfStudy: isStudentEdit && editYearOfStudy !== originalYear ? editYearOfStudy : undefined,
        supervisorFacultyIds: editFacultyIdsByField.supervisorFacultyIds,
        secondarySupervisorFacultyIds: editFacultyIdsByField.secondarySupervisorFacultyIds,
        facultyAdminFacultyIds: editFacultyIdsByField.facultyAdminFacultyIds,
        programHeadFacultyIds: editFacultyIdsByField.programHeadFacultyIds,
        gradSchoolHeadFacultyIds: editFacultyIdsByField.gradSchoolHeadFacultyIds,
        internalExaminerFacultyIds: editFacultyIdsByField.internalExaminerFacultyIds,
        permissionRules: editPermissionRules,
        coordinatorScopes: (editRole === 'coordinator' || editRoles.includes('coordinator')) ? editCoordinatorScopes : undefined,
      });

      // Student status is a separate axis from role/faculty, set through its
      // own endpoint — only meaningful (and only sent) when the user being
      // saved is (still) a student. See studentStatusController.setStudentStatus.
      if (editRole === 'student' || editRoles.includes('student')) {
        await apiClient.post(`/api/admin/users/${editUser.id}/status`, {
          primaryStatus:   editPrimaryStatus,
          secondaryStatus: editSecondaryStatus,
        });
      }

      if (editTwoFactorExempt !== ((editUser as any).twoFactorExempt ?? false)) {
        await apiClient.post(`/api/admin/users/${editUser.id}/2fa-exempt`, { exempt: editTwoFactorExempt });
      }

      Alert.alert('Success', lang === 'he' ? 'המשתמש עודכן בהצלחה' : 'User updated successfully');
      setUserModal(false);
      fetchAllDashboardData();
    } catch {} finally {
      setSaving(false);
    }
  };

  const toggleUserActive = async (userId: string, current: boolean) => {
    try {
      // 🚀 Replaced direct updateDoc boolean payload toggle
      await apiClient.post(`/api/admin/users/${userId}/toggle-status`, {
        isActive: !current
      });
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, isActive: !current } : u));
    } catch {}
  };

  const eraseUser = (userId: string, userName: string) => {
    Alert.alert(
      lang === 'he' ? 'מחיקת משתמש לצמיתות' : 'Permanently erase user',
      lang === 'he'
        ? `הפעולה תמחק לצמיתות את החשבון, הכניסה למערכת והפרופיל האישי של ${userName}, וכן את ההתראות והבקשות שלו. רשומות שבהן הוא מוזכר במקומות אחרים (הודעות, אבני דרך, פרויקטים, יומן ביקורת) יישארו במקומן אך יוצגו כ"לא ידוע" במקום שמו. לא ניתן לבטל פעולה זו. להמשיך?`
        : `This will permanently delete ${userName}'s account, login, and personal profile, along with their notifications and applications. Records they're referenced in elsewhere (messages, milestones, projects, audit history) stay in place but will show as "Unknown" instead of their name. This cannot be undone. Continue?`,
      [
        { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
        {
          text: lang === 'he' ? 'מחק לצמיתות' : 'Erase permanently',
          style: 'destructive',
          onPress: async () => {
            try {
              await apiClient.post(`/api/admin/users/${userId}/erase`);
              setUsers(prev => prev.filter(u => u.id !== userId));
              Alert.alert('✅', lang === 'he' ? 'המשתמש נמחק' : 'User erased');
            } catch (e: any) {
              Alert.alert(
                lang === 'he' ? 'שגיאה' : 'Error',
                e.response?.data?.message || (lang === 'he' ? 'מחיקת המשתמש נכשלה' : 'Failed to erase user'),
              );
            }
          },
        },
      ],
    );
  };

  const saveMaintenance = async () => {
    try {
      const warnMs =
        warnDays * 86_400_000 + warnHours * 3_600_000 + warnMinutes * 60_000;
      const durMs =
        durDays  * 86_400_000 + durHours  * 3_600_000 + durMinutes  * 60_000;

    await apiClient.post('/api/admin/system/maintenance', {
      // Mobile only ever manages its own maintenance flag from here — web
      // and mobile are independent now (see server/src/services/maintenanceStatus.ts),
      // and the dual-platform control panel lives in the web admin panel.
      platform:          'mobile',
      title: maintenanceTitle.trim() || 'Scheduled Maintenance',
      shutdownAt:        Date.now() + warnMs,   // when the app shuts down
      maintenanceDurMs:  durMs,                 // how long it stays down
      broadcastEnabled,
    });

      Alert.alert('Success', lang === 'he' ? 'מצב תחזוקה הופעל' : 'Maintenance mode activated');
      setMaintenanceModal(false);
    } catch {}
  };

  const fetchMaintenanceStatus = async () => {
    try {
      const res = await apiClient.get('/api/system/maintenance-status', { params: { platform: 'mobile' } });
      setMaintenanceStatus(res.data);
    } catch (e) {
      setMaintenanceStatus(null);
    }
  };

  const deactivateMaintenance = async () => {
    setDeactivatingMaintenance(true);
    try {
      await apiClient.delete('/api/admin/system/maintenance', { data: { platform: 'mobile' } });
      await fetchMaintenanceStatus();
      Alert.alert('✅', lang === 'he' ? 'מצב התחזוקה בוטל' : 'Maintenance mode ended');
    } catch (e) {
      Alert.alert('Error', lang === 'he' ? 'ביטול מצב התחזוקה נכשל' : 'Failed to end maintenance mode');
    } finally {
      setDeactivatingMaintenance(false);
    }
  };

  const openAcademicCalendar = async () => {
    setAcademicCalendarModal(true);
    setAcademicCalendarLoading(true);
    try {
      const res = await apiClient.get('/api/admin/academic-calendar');
      setFallMonth(String(res.data.fallSemesterStartMonth));
      setFallDay(String(res.data.fallSemesterStartDay));
      setSpringMonth(String(res.data.springSemesterStartMonth));
      setSpringDay(String(res.data.springSemesterStartDay));
    } catch (e) {
      Alert.alert('Error', lang === 'he' ? 'טעינת לוח השנה נכשלה' : 'Failed to load the academic calendar');
    } finally {
      setAcademicCalendarLoading(false);
    }
  };

  const saveAcademicCalendar = async () => {
    try {
      setAcademicCalendarLoading(true);
      await apiClient.put('/api/admin/academic-calendar', {
        fallSemesterStartMonth: Number(fallMonth),
        fallSemesterStartDay: Number(fallDay),
        springSemesterStartMonth: Number(springMonth),
        springSemesterStartDay: Number(springDay),
      });
      Alert.alert('✅', lang === 'he' ? 'לוח השנה עודכן' : 'Academic calendar updated');
      setAcademicCalendarModal(false);
    } catch (e: any) {
      Alert.alert('Error', e.response?.data?.message || (lang === 'he' ? 'עדכון לוח השנה נכשל' : 'Failed to update the academic calendar'));
    } finally {
      setAcademicCalendarLoading(false);
    }
  };

  const pickFile = async (isNew: boolean) => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf' });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    if(isNew){
      setProjectFile(asset.uri);
      setProjectName(asset.name);  
    } else{
  
    }  
  };

  const adminMenuBadgeFor = (targetScreens?: string[]) =>
    (targetScreens ?? []).reduce((sum, ts) => sum + (adminMenuUnread[ts] ?? 0), 0);
  const adminMenuItems: HeaderMenuItem[] = [
    ...ADMIN_NAVIGATION_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      label: item.label[lang],
      badge: adminMenuBadgeFor(item.badgeTargetScreens),
      sectionTitle: i === 0 ? (lang === 'he' ? 'ניווט' : 'Navigation') : undefined,
      onPress: () => {
        if (item.badgeTargetScreens?.length) markAdminMenuTabSeen(item.badgeTargetScreens);
        router.push(item.href as any);
      },
    })),
    ...ADMIN_DIRECTORY_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      label: item.label[lang],
      sectionTitle: i === 0 ? (lang === 'he' ? 'תוכן וניהול' : 'Directories & Config') : undefined,
      onPress: () => router.push(item.href as any),
    })),
  ];

  if (loading) {
    return (
      <View style={styles.loader}>
        <ActivityIndicator size="large" color="#EF4444" />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <TopBar
        name={adminName}
        role="system_admin"
        lang={lang}
        isRtl={isRtl}
        fullScreenMenu
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
        onMaintenance={() => { setMaintenanceModal(true); fetchMaintenanceStatus(); }}
        extraMenuItems={adminMenuItems}
        onBeforeSignOut={() => {
          unsubUsersRef.current?.();
          unsubProjectsRef.current?.();
          unsubMilestonesRef.current?.();
          unsubNotifsRef.current?.();
        }}
      />

      <View style={styles.hero}>
        <Text style={[styles.heroTitle, isRtl && styles.textRight]}>
          {ADMIN_TAB_META[activeTab].icon} {ADMIN_TAB_META[activeTab].label[lang]}
        </Text>
      </View>

      {activeTab === 'users' && (
        <>
          <View style={styles.searchBox}>
            <TextInput accessibilityLabel={lang === 'he' ? 'חפש משתמש...' : 'Search user...'}
              placeholder={
                lang === 'he' ? 'חפש משתמש...' : 'Search user...'
              }
              value={userSearch}
              onChangeText={setUserSearch}
              style={styles.searchInput}
            />
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.userFilterRow}
            contentContainerStyle={styles.userFilterRowContent}
          >
            <Pressable
              style={[styles.userFilterChip, { backgroundColor: '#1a1a2e', borderColor: '#1a1a2e' }]}
              onPress={() => setEnforce2FAModal(true)}
              accessibilityRole="button"
            >
              <Text style={[styles.userFilterChipText, { color: '#FFFFFF' }]}>
                🔐 {lang === 'he' ? 'אכיפת 2FA' : 'Enforce 2FA'}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.userFilterChip, userMissingOnly && { backgroundColor: palette.warningBg, borderColor: palette.warning }]}
              onPress={() => setUserMissingOnly((v) => !v)}
              accessibilityRole="button"
              accessibilityState={{ selected: userMissingOnly }}
            >
              <Text style={styles.userFilterChipText}>
                ⚠️ {lang === 'he' ? 'חסרים פרטים' : 'Missing details'} ({users.filter((u) => (missingByUser[u.id]?.length ?? 0) > 0).length})
              </Text>
            </Pressable>
            <View style={styles.userFilterDivider} />
            {(
              [
                { key: 'all', label: lang === 'he' ? 'הכל' : 'All' },
                { key: 'staff', label: lang === 'he' ? 'צוות' : 'Staff' },
                { key: 'student', label: lang === 'he' ? 'סטודנטים' : 'Students' },
              ] as const
            ).map((opt) => (
              <Pressable
                key={opt.key}
                style={[styles.userFilterChip, userStaffFilter === opt.key && styles.userFilterChipActive]}
                onPress={() => setUserStaffFilter(opt.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: userStaffFilter === opt.key }}
              >
                <Text style={[styles.userFilterChipText, userStaffFilter === opt.key && styles.userFilterChipTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}
            <View style={styles.userFilterDivider} />
            <Pressable
              style={[styles.userFilterChip, userRoleFilter === 'all' && styles.userFilterChipActive]}
              onPress={() => setUserRoleFilter('all')}
              accessibilityRole="button"
              accessibilityState={{ selected: userRoleFilter === 'all' }}
            >
              <Text style={[styles.userFilterChipText, userRoleFilter === 'all' && styles.userFilterChipTextActive]}>
                {lang === 'he' ? 'כל התפקידים' : 'All roles'}
              </Text>
            </Pressable>
            {VALID_ROLES.map((r) => (
              <Pressable
                key={r}
                style={[styles.userFilterChip, userRoleFilter === r && styles.userFilterChipActive]}
                onPress={() => setUserRoleFilter(r)}
                accessibilityRole="button"
                accessibilityState={{ selected: userRoleFilter === r }}
              >
                <Text style={[styles.userFilterChipText, userRoleFilter === r && styles.userFilterChipTextActive]}>
                  {ROLE_LABELS[r]?.[lang] ?? r}
                </Text>
              </Pressable>
            ))}
            <View style={styles.userFilterDivider} />
            <Pressable
              style={[styles.userFilterChip, userFacultyFilter === 'all' && styles.userFilterChipActive]}
              onPress={() => setUserFacultyFilter('all')}
              accessibilityRole="button"
              accessibilityState={{ selected: userFacultyFilter === 'all' }}
            >
              <Text style={[styles.userFilterChipText, userFacultyFilter === 'all' && styles.userFilterChipTextActive]}>
                {lang === 'he' ? 'כל הפקולטות' : 'All faculties'}
              </Text>
            </Pressable>
            {Object.entries(FACULTY_COLORS)
              .filter(([k]) => k !== 'default' && k !== 'all')
              .map(([id, fc]) => (
                <Pressable
                  key={id}
                  style={[styles.userFilterChip, userFacultyFilter === id && styles.userFilterChipActive]}
                  onPress={() => setUserFacultyFilter(id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: userFacultyFilter === id }}
                >
                  <Text style={[styles.userFilterChipText, userFacultyFilter === id && styles.userFilterChipTextActive]}>
                    {fc.label[lang]}
                  </Text>
                </Pressable>
              ))}
            <View style={styles.userFilterDivider} />
            {LOGIN_COUNT_FILTERS.map((f) => (
              <Pressable
                key={`logins-${f}`}
                style={[styles.userFilterChip, userLoginCountFilter === f && styles.userFilterChipActive]}
                onPress={() => setUserLoginCountFilter(f)}
                accessibilityRole="button"
                accessibilityState={{ selected: userLoginCountFilter === f }}
              >
                <Text style={[styles.userFilterChipText, userLoginCountFilter === f && styles.userFilterChipTextActive]}>
                  {tx(LOGIN_COUNT_FILTER_KEYS[f], lang)}
                </Text>
              </Pressable>
            ))}
            <View style={styles.userFilterDivider} />
            {LAST_LOGIN_FILTERS.map((f) => (
              <Pressable
                key={`last-${f}`}
                style={[styles.userFilterChip, userLastLoginFilter === f && styles.userFilterChipActive]}
                onPress={() => setUserLastLoginFilter(f)}
                accessibilityRole="button"
                accessibilityState={{ selected: userLastLoginFilter === f }}
              >
                <Text style={[styles.userFilterChipText, userLastLoginFilter === f && styles.userFilterChipTextActive]}>
                  {tx(LAST_LOGIN_FILTER_KEYS[f], lang)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}

      <ScrollView
        style={styles.contentScroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {activeTab === 'overview' && (
          <>
            {/* Each tile's `color` is a distinct per-category accent (red/
                blue/amber/purple), same multi-hue pattern already kept
                as-is on the supervisor dashboard's StatCard row (amber for
                Pending Applications, purple for Need Grading) — not plain
                chrome, so left untouched here too. */}
            <View style={styles.statsGrid}>
              <StatCard
                emoji="👥"
                value={stats.totalUsers}
                label={lang === 'he' ? 'משתמשים' : 'Users'}
                color="#EF4444"
              />

              <StatCard
                emoji="📁"
                value={stats.totalProjects}
                label={lang === 'he' ? 'פרויקטים' : 'Projects'}
                color="#3B82F6"
              />

              <StatCard
                emoji="🔥"
                value={stats.activeProjects}
                label={lang === 'he' ? 'פעילים' : 'Active'}
                color="#F59E0B"
              />

              <StatCard
                emoji="⏳"
                value={stats.pendingMilestones}
                label={lang === 'he' ? 'ממתינים' : 'Pending'}
                color="#8B5CF6"
              />
            </View>

            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>
                🎨 {lang === 'he'
                  ? 'פרויקטים לפי פקולטה'
                  : 'Projects by Faculty'}
              </Text>

              {Object.entries(FACULTY_COLORS)
                .filter(([k]) => k !== 'default')
                .map(([id, fc]) => {
                  const count = projects.filter(
                    (p) => p.facultyId === id
                  ).length;

                  if (!count) return null;

                  return (
                    <View key={id} style={styles.facultyRow}>
                      <View
                        style={[
                          styles.facultyDot,
                          { backgroundColor: fc.primary },
                        ]}
                      />

                      <Text style={styles.facultyText}>
                        {fc.label[lang]}
                      </Text>

                      <View style={styles.facultyBar}>
                        <View
                          style={[
                            styles.facultyFill,
                            {
                              width: `${(count / projects.length) * 100}%`,
                              backgroundColor: fc.primary,
                            },
                          ]}
                        />
                      </View>

                      <Text style={styles.facultyCount}>{count}</Text>
                    </View>
                  );
                })}
            </View>
            {/* Manage Student Info Files / Academic Year Management / Bulk
                Permissions by Role moved into the TopBar's ☰ menu
                (extraMenuItems above) — same routes, no functionality
                dropped, just decluttered off this tab. */}
          </>
        )}

        {activeTab === 'users' && (
          <>
            {/* Locked-accounts card is a self-contained semantic-danger
                block (red bg/border/text throughout, including the plain
                display-name text inside it) — left entirely untouched, same
                treatment already-migrated examinerHomeStyles gave its own
                green "context" box. */}
            {(loadingLocked || lockedUsers.length > 0) && (
              <View style={{ backgroundColor: '#FEF2F2', borderRadius: 14, borderWidth: 1, borderColor: '#FECACA', padding: 14, marginBottom: 14 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#991B1B', marginBottom: 4 }}>
                  🔒 {lang === 'he' ? 'חשבונות נעולים (3 סיסמאות שגויות)' : 'Locked accounts (3 wrong-password attempts)'}
                </Text>
                {loadingLocked ? (
                  <ActivityIndicator color="#991B1B" style={{ marginTop: 6 }} />
                ) : (
                  lockedUsers.map((l) => (
                    <View key={l.code} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#FEE2E2', marginTop: 6 }}>
                      <View style={{ flex: 1, marginRight: 10 }}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#111827' }}>{l.displayName || l.email}</Text>
                        <Text style={{ fontSize: 11, color: '#7F1D1D' }}>
                          {l.email} · {new Date(l.createdAt).toLocaleString()}{l.location ? ` · ${l.location}` : ''}
                        </Text>
                      </View>
                      <Pressable
                        style={{ backgroundColor: '#991B1B', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 }}
                        onPress={() => handleLiftLockout(l.code)}
                        disabled={liftingCode === l.code}
                        accessibilityRole="button"
                      >
                        {liftingCode === l.code
                          ? <ActivityIndicator color="#fff" size="small" />
                          : <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{lang === 'he' ? 'הסר נעילה' : 'Lift lockout'}</Text>
                        }
                      </Pressable>
                    </View>
                  ))
                )}
              </View>
            )}
            {filteredUsers.length === 0 && (
              <Text style={styles.projectMeta}>
                {lang === 'he' ? 'לא נמצאו משתמשים' : 'No users found'}
              </Text>
            )}
            {filteredUsers.map((u) => {
              const fc = getFacultyColor(u.facultyId);
              const rc = getRoleAccent(u.role);

              return (
                <View key={u.id} style={styles.userCard}>
                  <View style={styles.userTop}>
                    <View
                      style={[
                        styles.avatar,
                        { backgroundColor: fc.primary },
                      ]}
                    >
                      <Text style={styles.avatarText}>
                        {(u.displayName || '?').charAt(0).toUpperCase()}
                      </Text>
                    </View>

                    <View style={{ flex: 1 }}>
                      <Text style={styles.userName}>
                        {u.displayName}
                      </Text>

                      <Text style={styles.userEmail}>{u.email}</Text>
                      <Text style={{ fontSize: 10, color: ap.onSurfaceVariant }}>
                        {lang === 'he' ? 'כניסה: ' : 'Login: '}{formatLastAt(u.lastLoginAt, u.lastLoginPlatform, lang)}
                        {'  ·  '}
                        {tx('adminLoginCountLabel', lang)}: {effectiveLoginCount(u)}
                        {'  ·  '}
                        {lang === 'he' ? 'יציאה: ' : 'Logout: '}{formatLastAt(u.lastLogoutAt, u.lastLogoutPlatform, lang)}
                      </Text>
                    </View>

                    <Switch
                      value={u.isActive}
                      onValueChange={() =>
                        toggleUserActive(u.id, u.isActive)
                      }
                    />
                  </View>

                  {(missingByUser[u.id]?.length ?? 0) > 0 && (
                    <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 8, marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: palette.warningBg, borderWidth: 1, borderColor: palette.warningBorder }}>
                      <Text style={{ flex: 1, fontSize: 12, color: '#92400E', textAlign: isRtl ? 'right' : 'left' }}>
                        ⚠️ {lang === 'he' ? 'חסרים: ' : 'Missing: '}{missingByUser[u.id]!.map((f) => profileFieldLabel(f, lang)).join(', ')}
                      </Text>
                      <Pressable onPress={() => setDetailsUser(u)} accessibilityRole="button" style={{ borderWidth: 1, borderColor: ap.outlineVariant, backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 }}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface }}>＋ {lang === 'he' ? 'השלם' : 'Add'}</Text>
                      </Pressable>
                    </View>
                  )}

                  <View style={styles.userBottom}>
                    <View style={{ alignItems: 'flex-start' }}>
                      <View style={[styles.roleBadge, { backgroundColor: rc.bg }]}>
                        <Text style={[styles.roleBadgeText, { color: rc.text }]}>
                          {ROLE_LABELS[u.role as AppRole]?.[lang] ?? u.role}
                        </Text>
                      </View>
                      {u.role !== 'student' && u.role !== 'system_admin' && (
                        <Text style={{ marginTop: 2, marginStart: 4, fontSize: 11, color: ap.onSurfaceVariant }}>
                          {staffFacultyMajorLabel(u.facultyId, u.assignedMajors, lang, (id) => facultyLabel(id as FacultyId, lang))}
                        </Text>
                      )}
                    </View>

                    {/* Student-only degree type (bachelors/masters) + track
                        (thesis/project) badges — a second color dimension
                        alongside the faculty avatar/rail above, same palette
                        as web's admin Users tab (see lib/facultyColors.ts
                        there, components/shared.tsx's
                        DEGREE_TYPE_ACCENT/TRACK_ACCENT here). */}
                    {u.role === 'student' && getDegreeTypeAccent((u as any).degreeType) && (
                      <View style={[styles.roleBadge, { backgroundColor: getDegreeTypeAccent((u as any).degreeType)!.bg }]}>
                        <Text style={[styles.roleBadgeText, { color: getDegreeTypeAccent((u as any).degreeType)!.text }]}>
                          🎓 {getDegreeTypeAccent((u as any).degreeType)!.label[lang]}
                        </Text>
                      </View>
                    )}
                    {u.role === 'student' && getTrackAccent((u as any).track) && (
                      <View style={[styles.roleBadge, { backgroundColor: getTrackAccent((u as any).track)!.bg }]}>
                        <Text style={[styles.roleBadgeText, { color: getTrackAccent((u as any).track)!.text }]}>
                          📘 {getTrackAccent((u as any).track)!.label[lang]}
                        </Text>
                      </View>
                    )}

                    {/* Student Primary/Secondary status badge — students
                        with a status set only (see server/src/services/
                        studentStatuses.ts). Magenta bg/text left as-is: a
                        distinct category-tag color (like the multi-hue
                        StatCard row above), not plain chrome. */}
                    {u.role === 'student' && u.primaryStatus && (
                      <View style={[styles.roleBadge, { backgroundColor: '#FDF4FF' }]}>
                        <Text style={[styles.roleBadgeText, { color: '#A21CAF' }]} numberOfLines={1}>
                          🏷️ {resolveStatusLabel(u.primaryStatus, studentStatusOptions.primary)}
                          {u.secondaryStatus ? ` · ${resolveStatusLabel(u.secondaryStatus, studentStatusOptions.secondary)}` : ''}
                        </Text>
                      </View>
                    )}

                    {/* 2FA status badge */}
                    <View style={[
                      styles.roleBadge,
                      { backgroundColor: (u as any).totp_enabled ? '#ECFDF5' : '#F1F5F9' }
                    ]}>
                      <Text style={{
                        fontSize: 11, fontWeight: '700',
                        color: (u as any).totp_enabled ? '#10B981' : '#94A3B8'
                      }}>
                        {(u as any).totp_enabled
                          ? (lang === 'he' ? '🔐 2FA פעיל' : '🔐 2FA On')
                          : (lang === 'he' ? '🔓 2FA כבוי' : '🔓 2FA Off')}
                      </Text>
                    </View>

                    {/* Discarded from the 2FA rule by a system_admin (see
                        server/src/services/twoFactorEnforcement.ts) — the
                        discard itself happens in Edit User; this badge +
                        quick "re-enforce" button is the only per-row 2FA
                        control, and only ever shown for an already-exempted
                        user. */}
                    {(u as any).twoFactorExempt && (
                      <>
                        <View style={[styles.roleBadge, { backgroundColor: '#FEF3C7' }]}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#92400E' }}>
                            🚫 {lang === 'he' ? 'פטור מחובת 2FA' : 'Exempt from 2FA rule'}
                          </Text>
                        </View>
                        <Pressable
                          style={[styles.editBtn, { backgroundColor: '#FFFBEB', borderColor: '#F59E0B' }]}
                          accessibilityRole="button"
                          onPress={async () => {
                            try {
                              await apiClient.post(`/api/admin/users/${u.id}/2fa-exempt`, { exempt: false });
                              fetchAllDashboardData();
                            } catch {
                              Alert.alert('Error', lang === 'he' ? 'אכיפת 2FA מחדש נכשלה' : 'Failed to re-enforce 2FA');
                            }
                          }}
                        >
                          <Text style={[styles.editBtnText, { color: '#B45309' }]}>
                            🔐 {lang === 'he' ? 'אכוף 2FA מחדש' : 'Re-enforce 2FA'}
                          </Text>
                        </Pressable>
                      </>
                    )}

                    {/* Disable 2FA button — only shown when enabled */}
                    {(u as any).totp_enabled && (
                      <Pressable
                        style={[styles.editBtn, { backgroundColor: '#FFF7ED', borderColor: '#F97316' }]}
                        accessibilityRole="button"
                        onPress={() => {
                          Alert.alert(
                            lang === 'he' ? 'ביטול 2FA' : 'Disable 2FA',
                            lang === 'he'
                              ? `האם לבטל את האימות הדו-שלבי עבור ${u.displayName}?`
                              : `Disable 2FA for ${u.displayName}?`,
                            [
                              { text: lang === 'he' ? 'לא' : 'Cancel', style: 'cancel' },
                              {
                                text: lang === 'he' ? 'כן, בטל' : 'Yes, disable',
                                style: 'destructive',
                                onPress: async () => {
                                  try {
                                    await apiClient.post(`/api/admin/users/${u.id}/disable-2fa`);
                                    Alert.alert('✅', lang === 'he' ? '2FA בוטל בהצלחה' : '2FA disabled successfully');
                                    fetchAllDashboardData();
                                  } catch {
                                    Alert.alert('Error', lang === 'he' ? 'שגיאה בביטול 2FA' : 'Failed to disable 2FA');
                                  }
                                },
                              },
                            ]
                          );
                        }}
                      >
                        <Text style={[styles.editBtnText, { color: '#F97316' }]}>
                          🔓 {lang === 'he' ? 'בטל 2FA' : 'Disable 2FA'}
                        </Text>
                      </Pressable>
                    )}

                    <Pressable
                      style={styles.editBtn}
                      accessibilityRole="button"
                      onPress={() => {
                        Alert.alert(
                          lang === 'he' ? 'איפוס הדרכות' : 'Reset Walkthroughs',
                          lang === 'he'
                            ? `כל סיורי ההדרכה וההסברים המונפשים בשדות עבור ${u.displayName} יופיעו שוב מההתחלה, כולל אלו שכבר נסגרו. להמשיך?`
                            : `Every onboarding tour and animated field-guide walkthrough for ${u.displayName} will show again from scratch, including ones already dismissed. Continue?`,
                          [
                            { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
                            {
                              text: lang === 'he' ? 'כן, אפס' : 'Yes, reset',
                              onPress: async () => {
                                try {
                                  await apiClient.post(`/api/admin/users/${u.id}/reset-onboarding`);
                                  Alert.alert('✅', lang === 'he' ? 'ההדרכות אופסו' : 'Walkthroughs reset');
                                } catch {
                                  Alert.alert('Error', lang === 'he' ? 'איפוס ההדרכות נכשל' : 'Failed to reset walkthroughs');
                                }
                              },
                            },
                          ]
                        );
                      }}
                    >
                      <Text style={styles.editBtnText}>🧭 {lang === 'he' ? 'אפס הדרכות' : 'Reset walkthroughs'}</Text>
                    </Pressable>

                    <Pressable style={styles.editBtn} onPress={() => openEditUser(u)} accessibilityRole="button">
                      <Text style={styles.editBtnText}>✏️ {lang === 'he' ? 'ערוך' : 'Edit'}</Text>
                    </Pressable>

                    <Pressable style={styles.editBtn} onPress={() => setDetailsUser(u)} accessibilityRole="button">
                      <Text style={styles.editBtnText}>👤 {lang === 'he' ? 'פרטים' : 'Details'}</Text>
                    </Pressable>

                    <Pressable
                      style={[styles.editBtn, { backgroundColor: '#FEF2F2', borderColor: '#EF4444' }]}
                      onPress={() => eraseUser(u.id, u.displayName)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.editBtnText, { color: '#EF4444' }]}>
                        🗑️ {lang === 'he' ? 'מחק' : 'Erase'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </>
        )}

        {activeTab === 'projects' && (
          <>
            <CreateOwnProjectButton lang={lang} isRtl={isRtl} onCreated={fetchAllDashboardData} />
            {filteredProjects.length === 0 && (
              <Text style={styles.projectMeta}>
                {lang === 'he' ? 'לא נמצאו פרויקטים' : 'No projects found'}
              </Text>
            )}
            {filteredProjects.map((p) => {
              const { completed, total } = progressByProject[p.id] ?? { completed: 0, total: 0 };
              const percent = total ? Math.round((completed / total) * 100) : 0;
              // LRI…PDI isolates the count so Hebrew's RTL run doesn't
              // reorder "0 / 4" into "4 / 0".
              const progressLabel = total
                ? lang === 'he'
                  ? `${percent}% · \u2066${completed} / ${total}\u2069 אבני דרך הושלמו`
                  : `${percent}% · ${completed} / ${total} milestones completed`
                : lang === 'he'
                  ? 'עדיין אין אבני דרך'
                  : 'No milestones yet';
              const showProgressTip = progressTipProjectId === p.id;
              return (
              <View key={p.id} style={[styles.projectCard, { borderLeftColor: getFacultyColor(p.facultyId).primary }]}>
                <View style={styles.projectHeader}>
                  <FacultyBadge facultyId={p.facultyId} lang={lang} />
                  <StatusBadge status={p.status} lang={lang} />
                </View>

                <Text style={styles.projectTitle}>
                  {lang === 'he' ? p.titleHe : p.titleEn}
                </Text>

                <Text style={styles.projectMeta}>
                  👨‍🏫 {p.supervisorName || 'No Supervisor'}
                </Text>

                <Text style={styles.projectMeta}>
                  👥 {p.enrolledStudentIds?.length || 0}{' '}
                  {lang === 'he' ? 'סטודנטים' : 'students'}
                  {p.enrolledStudentNames?.length ? `: ${p.enrolledStudentNames.join(', ')}` : ''}
                </Text>

                <Pressable
                  onPress={() => setProgressTipProjectId(showProgressTip ? null : p.id)}
                  onHoverIn={() => setProgressTipProjectId(p.id)}
                  onHoverOut={() => setProgressTipProjectId((cur) => (cur === p.id ? null : cur))}
                  accessibilityRole="progressbar"
                  accessibilityLabel={progressLabel}
                  accessibilityValue={{ min: 0, max: 100, now: percent }}
                  hitSlop={8}
                  style={{ marginTop: 8, marginBottom: 6 }}
                >
                  {showProgressTip && (
                    <Text
                      style={{
                        alignSelf: 'center',
                        marginBottom: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 4,
                        overflow: 'hidden',
                        backgroundColor: ap.onSurface,
                        color: ap.surfaceContainerLowest,
                        fontSize: 11,
                        fontWeight: '500',
                        writingDirection: isRtl ? 'rtl' : 'ltr',
                      }}
                    >
                      {progressLabel}
                    </Text>
                  )}
                  <View style={{ height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: ap.surfaceContainerHigh }}>
                    <View
                      style={{
                        height: '100%',
                        width: `${percent}%`,
                        borderRadius: 4,
                        backgroundColor: getFacultyColor(p.facultyId).primary,
                        alignSelf: isRtl ? 'flex-end' : 'flex-start',
                      }}
                    />
                  </View>
                </Pressable>

                {/* Footer — separated from the metadata above like every
                    other role's project card (Fresh Project Card Designs) */}
                <View style={{ marginTop: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: ap.outlineVariant }}>
                  <Pressable
                    style={styles.addStudentBtn}
                    onPress={() => {
                      setAddStudentProject(p);
                      setStudentSearch('');
                      setAddStudentModal(true);
                    }}
                    accessibilityRole="button"
                  >
                    <Text style={styles.addStudentBtnText}>
                      👤➕ {lang === 'he' ? 'הוסף סטודנט' : 'Add Student'}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={styles.addStudentBtn}
                    onPress={() => setDefenseProject(p)}
                    accessibilityRole="button"
                  >
                    <Text style={styles.addStudentBtnText}>
                      🛡 {lang === 'he' ? 'תאם הגנה' : 'Schedule Defense'}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={styles.deleteBtn}
                    onPress={() => deleteProject(p.id)}
                    accessibilityRole="button"
                  >
                    <Text style={styles.deleteBtnText}>
                      🗑️ {lang === 'he' ? 'מחק' : 'Delete'}
                    </Text>
                  </Pressable>
                </View>
              </View>
              );
            })}
          </>
        )}

        {activeTab === 'milestones' && (
          <>
            <Pressable
              style={[styles.submitBtn, { marginBottom: 14 }]}
              onPress={() => setShowBulkDueDate(true)}
              accessibilityRole="button"
            >
              <Text style={styles.submitBtnText}>
                📅 {lang === 'he' ? 'עדכון תאריכי יעד מרוכז' : 'Bulk Update Due Dates'}
              </Text>
            </Pressable>
            {groupedMilestones
            .filter((g: any) => activeProjectIds.has(g.projectId))
            .map((project: any) => {

              const submittedCount = project.milestones.filter(
                (m: any) => m.status === 'submitted'
              ).length;

              const pendingCount = project.milestones.filter(
                (m: any) => m.status === 'pending'
              ).length;

              return (
                <Pressable
                  key={project.projectId}
                  style={styles.projectMilestoneCard}
                  onPress={() =>
                    router.push({
                      pathname: '/admin/projectMilestones',
                      params: {
                        projectId: project.projectId,
                        lang: lang,
                      },
                    })
                  }
                  accessibilityRole="link"
                >
                  {/* Header */}
                  <View style={styles.projectHeader}>
                    <FacultyBadge
                      facultyId={project.facultyId}
                      lang={lang}
                    />

                    <View style={styles.milestoneCounter}>
                      <Text style={styles.milestoneCounterText}>
                        📋 {project.milestones.length}
                      </Text>
                    </View>
                  </View>

                  {/* Project title */}
                  <Text style={styles.projectTitle}>
                    {lang === 'he'
                      ? project.projectTitleHe
                      : project.projectTitleEn}
                  </Text>

                  {/* Students */}
                  <Text style={styles.projectMeta}>
                    👤 {project.studentNames.length} {lang === 'he' ? 'סטודנטים' : 'students'}
                    {project.studentNames.length > 0 ? ` — ${project.studentNames.join(', ')}` : ''}
                  </Text>

                  {/* Stats */}
                  <View style={styles.milestoneStatsRow}>

                    <View style={styles.milestoneStatBox}>
                      <Text style={styles.milestoneStatEmoji}>⏳</Text>
                      <Text style={styles.milestoneStatValue}>
                        {pendingCount}
                      </Text>
                    </View>

                    <View style={styles.milestoneStatBox}>
                      <Text style={styles.milestoneStatEmoji}>📨</Text>
                      <Text style={styles.milestoneStatValue}>
                        {submittedCount}
                      </Text>
                    </View>

                    <View style={styles.milestoneStatBox}>
                      <Text style={styles.milestoneStatEmoji}>✅</Text>
                      <Text style={styles.milestoneStatValue}>
                        {
                          project.milestones.filter(
                            (m: any) => m.status === 'approved'
                          ).length
                        }
                      </Text>
                    </View>

                  </View>

                  {/* Footer */}
                  <Text style={styles.openProjectText}>
                    👉 {lang === 'he'
                      ? 'לחץ לצפייה בכל אבני הדרך'
                      : 'Tap to view all milestones'}
                  </Text>

                </Pressable>
              );
            })}
          </>
        )}

        {activeTab === 'defenseAccess' && (
          <>
            <Text style={styles.sectionTitle}>
              {lang === 'he'
                ? 'בוחנים חיצוניים שהחמיצו את חלון הגישה ביום ההגנה'
                : 'External examiners who missed their defense-day access window'}
            </Text>
            {/* Purple spinner/button below (#8B5CF6, also in the Student
                Roster tab and its Reopen button) left as its pre-existing
                color — not the admin-red brand accent and not clearly
                plain chrome either; flagging rather than guessing. */}
            {loadingDefenseGrants ? (
              <ActivityIndicator size="large" color="#8B5CF6" />
            ) : defenseGrants.length === 0 ? (
              <Text style={styles.projectMeta}>
                {lang === 'he' ? 'אין בקשות הארכה ממתינות' : 'No pending extension requests'}
              </Text>
            ) : (
              defenseGrants.map((g) => (
                <View key={g.code} style={styles.projectMilestoneCard}>
                  <Text style={styles.projectTitle}>{g.examinerName}</Text>
                  <Text style={styles.projectMeta}>📧 {g.examinerEmail}</Text>
                  <Text style={styles.projectMeta}>
                    📅 {lang === 'he' ? 'תאריך הגנה:' : 'Defense date:'} {g.defenseDateISO}
                  </Text>
                  {extendGrantCode === g.code ? (
                    <View style={{ marginTop: 10 }}>
                      <TextInput accessibilityLabel={lang === 'he' ? 'תוקף חדש (ISO)' : 'New expiry (ISO date)'}
                        style={adminPanelStyles.input}
                        value={extendNewDate}
                        onChangeText={setExtendNewDate}
                        placeholder={lang === 'he' ? 'תוקף חדש (ISO)' : 'New expiry (ISO date)'}
                      />
                      <TextInput accessibilityLabel={lang === 'he' ? 'סיבה (אופציונלי)' : 'Reason (optional)'}
                        style={[adminPanelStyles.input, { marginTop: 8 }]}
                        value={extendReason}
                        onChangeText={setExtendReason}
                        placeholder={lang === 'he' ? 'סיבה (אופציונלי)' : 'Reason (optional)'}
                      />
                      <Pressable
                        style={[styles.submitBtn, extendingGrant && { opacity: 0.6 }]}
                        onPress={handleExtendGrant}
                        disabled={extendingGrant}
                        accessibilityRole="button"
                      >
                        {extendingGrant
                          ? <ActivityIndicator color="#fff" />
                          : <Text style={styles.submitBtnText}>{lang === 'he' ? 'אשר הארכה' : 'Confirm extension'}</Text>
                        }
                      </Pressable>
                      <Pressable style={{ paddingVertical: 10, alignItems: 'center', marginTop: 6 }} onPress={() => setExtendGrantCode(null)} accessibilityRole="button">
                        <Text style={{ color: ap.outline, fontSize: 14 }}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      style={[styles.submitBtn, { marginTop: 10 }]}
                      onPress={() => { setExtendGrantCode(g.code); setExtendNewDate(''); setExtendReason(''); }}
                      accessibilityRole="button"
                    >
                      <Text style={styles.submitBtnText}>
                        {lang === 'he' ? '🔓 הארך גישה' : '🔓 Extend access'}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'studentRoster' && (
          <>
            <Text style={styles.sectionTitle}>
              {lang === 'he'
                ? 'רשימת הסטודנטים המאושרים שהועלתה על ידי רכזי הפקולטות (או המערכת)'
                : "The approved-students allowlist uploaded by faculty coordinators (or system-wide)"}
            </Text>

            <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
              <Pressable
                style={[styles.submitBtn, { flex: 1, backgroundColor: ap.surfaceContainerLowest, borderWidth: 1.5, borderColor: ap.outlineVariant }]}
                onPress={handleImportStudentRoster}
                disabled={importingRoster}
                accessibilityRole="button"
              >
                {importingRoster
                  ? <ActivityIndicator color={ap.onSurface} size="small" />
                  : <Text style={[styles.submitBtnText, { color: ap.onSurface }]}>📤 {lang === 'he' ? 'ייבוא מקובץ' : 'Import from file'}</Text>
                }
              </Pressable>
              <View style={{ justifyContent: 'center' }}>
                <InfoTooltip
                  textHe={ROSTER_IMPORT_FORMAT_HELP.he}
                  textEn={ROSTER_IMPORT_FORMAT_HELP.en}
                  accessibilityLabel={lang === 'he' ? 'מידע על מבנה קובץ הייבוא' : 'Import file format info'}
                />
              </View>
              <Pressable
                style={[styles.submitBtn, { flex: 1, backgroundColor: ap.surfaceContainerLowest, borderWidth: 1.5, borderColor: ap.primary }]}
                onPress={() => setShowAddRosterModal(true)}
                accessibilityRole="button"
              >
                <Text style={[styles.submitBtnText, { color: ap.primary }]}>➕ {lang === 'he' ? 'הוסף סטודנט' : 'Add Student'}</Text>
              </Pressable>
            </View>

            <Pressable
              style={[styles.submitBtn, { marginBottom: 14, backgroundColor: ap.surfaceContainerLowest, borderWidth: 1.5, borderColor: ap.outlineVariant }]}
              onPress={handleDownloadRosterTemplate}
              disabled={downloadingRosterTemplate}
              accessibilityRole="button"
            >
              {downloadingRosterTemplate
                ? <ActivityIndicator color={ap.onSurface} size="small" />
                : <Text style={[styles.submitBtnText, { color: ap.onSurface }]}>
                    ⬇️ {lang === 'he'
                      ? (rosterFacultyFilter === 'all' ? 'תבנית ייבוא — בחרו פקולטה בסינון' : 'הורדת תבנית ייבוא לפקולטה שנבחרה')
                      : (rosterFacultyFilter === 'all' ? 'Import template — pick a faculty in the filter' : 'Download import template for this faculty')}
                  </Text>
              }
            </Pressable>

            <View style={styles.searchBox}>
              <TextInput accessibilityLabel={lang === 'he' ? 'חפש לפי ת.ז. או שם...' : 'Search by ID or name...'}
                placeholder={lang === 'he' ? 'חפש לפי ת.ז. או שם...' : 'Search by ID or name...'}
                value={rosterSearch}
                onChangeText={setRosterSearch}
                style={styles.searchInput}
              />
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.userFilterRow}
              contentContainerStyle={styles.userFilterRowContent}
            >
              {(
                [
                  { key: 'all', label: lang === 'he' ? 'הכל' : 'All' },
                  { key: 'uploaded', label: lang === 'he' ? 'הועלה' : 'Uploaded' },
                  { key: 'free', label: lang === 'he' ? 'פנוי' : 'Free' },
                  { key: 'in_project', label: lang === 'he' ? 'בפרויקט/תזה' : 'In project/thesis' },
                ] as const
              ).map((opt) => (
                <Pressable
                  key={opt.key}
                  style={[styles.userFilterChip, rosterUsedFilter === opt.key && styles.userFilterChipActive]}
                  onPress={() => setRosterUsedFilter(opt.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: rosterUsedFilter === opt.key }}
                >
                  <Text style={[styles.userFilterChipText, rosterUsedFilter === opt.key && styles.userFilterChipTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
              <View style={styles.userFilterDivider} />
              {(
                [
                  { key: 'all', label: lang === 'he' ? 'כל התארים' : 'All degrees' },
                  { key: 'bachelors', label: lang === 'he' ? 'תואר ראשון' : "Bachelor's" },
                  { key: 'masters', label: lang === 'he' ? 'תואר שני' : "Master's" },
                ] as const
              ).map((opt) => (
                <Pressable
                  key={opt.key}
                  style={[styles.userFilterChip, rosterDegreeFilter === opt.key && styles.userFilterChipActive]}
                  onPress={() => setRosterDegreeFilter(opt.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: rosterDegreeFilter === opt.key }}
                >
                  <Text style={[styles.userFilterChipText, rosterDegreeFilter === opt.key && styles.userFilterChipTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
              <View style={styles.userFilterDivider} />
              <Pressable
                style={[styles.userFilterChip, rosterFacultyFilter === 'all' && styles.userFilterChipActive]}
                onPress={() => setRosterFacultyFilter('all')}
                accessibilityRole="button"
                accessibilityState={{ selected: rosterFacultyFilter === 'all' }}
              >
                <Text style={[styles.userFilterChipText, rosterFacultyFilter === 'all' && styles.userFilterChipTextActive]}>
                  {lang === 'he' ? 'כל הפקולטות' : 'All faculties'}
                </Text>
              </Pressable>
              {Object.entries(FACULTY_COLORS)
                .filter(([k]) => k !== 'default' && k !== 'all')
                .map(([id, fc]) => (
                  <Pressable
                    key={id}
                    style={[styles.userFilterChip, rosterFacultyFilter === id && styles.userFilterChipActive]}
                    onPress={() => setRosterFacultyFilter(id)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: rosterFacultyFilter === id }}
                  >
                    <Text style={[styles.userFilterChipText, rosterFacultyFilter === id && styles.userFilterChipTextActive]}>
                      {fc.label[lang]}
                    </Text>
                  </Pressable>
                ))}
            </ScrollView>

            {/* What each status badge means — right under the filters. */}
            <View style={{ marginBottom: 10, gap: 4 }}>
              {([
                { bg: '#F3F4F6', fg: '#6B7280', he: 'הועלה', en: 'Uploaded', exHe: 'הועלה לרשימה ועדיין לא נרשם/התחבר למערכת', exEn: 'On the uploaded list, has not signed up yet' },
                { bg: '#EFF6FF', fg: '#2E86FF', he: 'פנוי', en: 'Free', exHe: 'נרשם והתחבר למערכת, ואינו באמצע פרויקט/תזה', exEn: 'Signed up and signed in, not in the middle of a project/thesis' },
                { bg: '#DCFCE7', fg: '#15803D', he: 'בפרויקט/תזה', en: 'In project/thesis', exHe: 'באמצע פרויקט/תזה, ולפחות אבן דרך אחת הושלמה', exEn: 'In the middle of a project/thesis, at least one milestone done' },
              ]).map((l) => (
                <View key={l.en} style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ backgroundColor: l.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                    <Text style={{ fontSize: 11, fontWeight: '600', color: l.fg }}>{lang === 'he' ? l.he : l.en}</Text>
                  </View>
                  <Text style={{ flex: 1, fontSize: 11, color: ap.onSurfaceVariant, textAlign: isRtl ? 'right' : 'left' }}>{lang === 'he' ? l.exHe : l.exEn}</Text>
                </View>
              ))}
            </View>

            {rosterError ? (
              <Text style={[styles.projectMeta, { color: '#EF4444' }]}>{rosterError}</Text>
            ) : loadingRoster ? (
              <ActivityIndicator size="large" color="#8B5CF6" />
            ) : rosterEntries.length === 0 ? (
              <Text style={styles.projectMeta}>{lang === 'he' ? 'לא נמצאו רשומות' : 'No entries found'}</Text>
            ) : (
              rosterEntries.filter((e) => rosterUsedFilter === 'all' || (e.rosterState ?? 'uploaded') === rosterUsedFilter).map((entry) => (
                <View key={entry.id} style={[styles.projectMilestoneCard, { borderRadius: 14, borderWidth: 1, borderColor: ap.outlineVariant, shadowOpacity: 0, elevation: 0 }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.projectTitle}>{entry.studentId}</Text>
                      <Text style={styles.projectMeta}>{entry.fullName || '—'}</Text>
                    </View>
                    <View
                      style={{
                        borderRadius: 999,
                        paddingHorizontal: 10,
                        paddingVertical: 3,
                        backgroundColor: entry.rosterState === 'in_project' ? '#DCFCE7' : entry.rosterState === 'free' ? '#EFF6FF' : '#F3F4F6',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: entry.rosterState === 'in_project' ? '#15803D' : entry.rosterState === 'free' ? '#2E86FF' : '#6B7280' }}>
                        {entry.rosterState === 'in_project'
                          ? (lang === 'he' ? 'בפרויקט/תזה' : 'In project/thesis')
                          : entry.rosterState === 'free'
                            ? (lang === 'he' ? 'פנוי' : 'Free')
                            : (lang === 'he' ? 'הועלה' : 'Uploaded')}
                      </Text>
                    </View>
                  </View>

                  <Text style={styles.projectMeta}>
                    {FACULTY_COLORS[entry.facultyId as keyof typeof FACULTY_COLORS]?.label?.[lang] ?? entry.facultyId}
                    {' · '}
                    {entry.degreeType === 'masters' ? (lang === 'he' ? 'תואר שני' : "Master's") : (lang === 'he' ? 'תואר ראשון' : "Bachelor's")}
                    {entry.major ? ` · ${entry.major}` : ''}
                  </Text>

                  {entry.inProgress && (() => {
                    const ip = entry.inProgress;
                    const he = lang === 'he';
                    const supLine = (label: string, email: string, id: string | null, name?: string | null) => (
                      <Text style={{ fontSize: 12, marginTop: 2, color: id ? '#15803D' : '#B45309', fontWeight: id ? '400' : '700', textAlign: isRtl ? 'right' : 'left' }}>
                        {label}: {id ? `✓ ${name || email}` : `⏳ ${he ? 'ממתין לחשבון' : 'waiting for account'} — ${email}`}
                      </Text>
                    );
                    return (
                      <View style={{ marginTop: 6, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8 }}>
                        <Text style={[styles.projectMeta, { marginTop: 0 }]}>
                          {ip.projectType === 'thesis' ? (he ? 'תזה' : 'Thesis') : he ? 'פרויקט' : 'Project'}
                          {' · '}
                          {he ? `${ip.completedMilestones} אבני דרך הושלמו` : `${ip.completedMilestones} milestone(s) done`}
                        </Text>
                        {supLine(he ? 'מנחה' : 'Supervisor', ip.supervisorEmail, ip.supervisorId, ip.supervisorName)}
                        {!!ip.secondarySupervisorEmail && supLine(he ? 'מנחה משני' : 'Second supervisor', ip.secondarySupervisorEmail, ip.secondarySupervisorId, ip.secondarySupervisorName)}
                        {entry.placedProjectId ? (
                          <Text style={{ fontSize: 12, marginTop: 2, color: '#15803D', textAlign: isRtl ? 'right' : 'left' }}>{he ? '✓ נרשם/ה והוצב/ה בפרויקט' : '✓ Signed up and placed in the project'}</Text>
                        ) : entry.placementWaitingForSupervisor ? (
                          <Text style={{ fontSize: 12, marginTop: 2, color: '#B45309', fontWeight: '700', textAlign: isRtl ? 'right' : 'left' }}>{he ? 'נרשם/ה — הפרויקט ייפתח כשלמנחה יהיה חשבון' : 'Signed up — project opens once the supervisor has an account'}</Text>
                        ) : null}
                      </View>
                    );
                  })()}

                  {editingRosterId === entry.id ? (
                    <View style={{ marginTop: 10 }}>
                      <TextInput accessibilityLabel={lang === 'he' ? 'מספר ת.ז.' : 'Student ID'}
                        style={adminPanelStyles.input}
                        value={editRosterStudentId}
                        onChangeText={setEditRosterStudentId}
                        placeholder={lang === 'he' ? 'מספר ת.ז.' : 'Student ID'}
                        keyboardType="number-pad"
                        maxLength={9}
                      />
                      <TextInput accessibilityLabel={lang === 'he' ? 'שם מלא' : 'Full name'}
                        style={[adminPanelStyles.input, { marginTop: 8 }]}
                        value={editRosterFullName}
                        onChangeText={setEditRosterFullName}
                        placeholder={lang === 'he' ? 'שם מלא' : 'Full name'}
                      />
                      <TextInput accessibilityLabel={lang === 'he' ? 'מגמה (אופציונלי)' : 'Major (optional)'}
                        style={[adminPanelStyles.input, { marginTop: 8 }]}
                        value={editRosterMajor}
                        onChangeText={setEditRosterMajor}
                        placeholder={lang === 'he' ? 'מגמה (אופציונלי)' : 'Major (optional)'}
                      />
                      <Pressable
                        style={[styles.submitBtn, { backgroundColor: ap.surfaceContainerLowest, borderWidth: 1.5, borderColor: ap.primary }, savingRosterId === entry.id && { opacity: 0.6 }]}
                        onPress={() => handleSaveRosterEdit(entry)}
                        disabled={savingRosterId === entry.id}
                        accessibilityRole="button"
                      >
                        {savingRosterId === entry.id
                          ? <ActivityIndicator color={ap.primary} />
                          : <Text style={[styles.submitBtnText, { color: ap.primary }]}>{lang === 'he' ? 'שמור' : 'Save'}</Text>
                        }
                      </Pressable>
                      <Pressable style={{ paddingVertical: 10, alignItems: 'center', marginTop: 6 }} onPress={() => setEditingRosterId(null)} accessibilityRole="button">
                        <Text style={{ color: ap.outline, fontSize: 14 }}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                      </Pressable>
                    </View>
                  ) : confirmDeleteRosterId === entry.id ? (
                    <View style={{ marginTop: 10 }}>
                      <Text style={{ color: '#EF4444', fontSize: 13, marginBottom: 8 }}>
                        {lang === 'he' ? 'למחוק את הרשומה הזו לצמיתות?' : 'Permanently delete this entry?'}
                      </Text>
                      <Pressable
                        style={[styles.submitBtn, { backgroundColor: '#FEF2F2', borderWidth: 1.5, borderColor: '#EF4444' }, savingRosterId === entry.id && { opacity: 0.6 }]}
                        onPress={() => handleDeleteRoster(entry)}
                        disabled={savingRosterId === entry.id}
                        accessibilityRole="button"
                      >
                        {savingRosterId === entry.id
                          ? <ActivityIndicator color="#EF4444" />
                          : <Text style={[styles.submitBtnText, { color: '#EF4444' }]}>{lang === 'he' ? 'מחק' : 'Delete'}</Text>
                        }
                      </Pressable>
                      <Pressable style={{ paddingVertical: 10, alignItems: 'center', marginTop: 6 }} onPress={() => setConfirmDeleteRosterId(null)} accessibilityRole="button">
                        <Text style={{ color: ap.outline, fontSize: 14 }}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                      <Pressable
                        style={[styles.submitBtn, { flex: 1, marginTop: 0, backgroundColor: ap.surfaceContainerLowest, borderWidth: 1.5, borderColor: ap.outlineVariant }]}
                        onPress={() => startRosterEdit(entry)}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.submitBtnText, { color: ap.primary }]}>✏️ {lang === 'he' ? 'ערוך' : 'Edit'}</Text>
                      </Pressable>
                      {entry.used && (
                        <Pressable
                          style={[styles.submitBtn, { flex: 1, marginTop: 0, backgroundColor: '#F5F3FF', borderWidth: 1.5, borderColor: '#8B5CF6' }]}
                          onPress={() => handleReopenRoster(entry)}
                          accessibilityRole="button"
                        >
                          <Text style={[styles.submitBtnText, { color: '#8B5CF6' }]}>🔓 {lang === 'he' ? 'פתח מחדש' : 'Reopen'}</Text>
                        </Pressable>
                      )}
                      <Pressable
                        style={[styles.submitBtn, { marginTop: 0, backgroundColor: '#FEF2F2', borderWidth: 1.5, borderColor: '#EF4444', flex: entry.used ? 0 : 1, paddingHorizontal: 14 }]}
                        onPress={() => setConfirmDeleteRosterId(entry.id)}
                        accessibilityRole="button"
                        accessibilityLabel={lang === 'he' ? 'מחק רשומה' : 'Delete entry'}
                      >
                        <Text style={styles.submitBtnText}>🗑️</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'feedback' && (
          <>
            <Text style={styles.sectionTitle}>
              {lang === 'he'
                ? 'משוב אמיתי שהתקבל מהמשתמשים (חד-כיווני — לא ניתן להשיב בתוך הצ׳אט)'
                : 'Real feedback from users (one-way — replies aren\'t sent back in-thread)'}
            </Text>

            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
              {(['open', 'resolved'] as const).map((st) => (
                <Pressable
                  key={st}
                  style={[styles.tab, feedbackStatusFilter === st && styles.tabActive]}
                  onPress={() => setFeedbackStatusFilter(st)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: feedbackStatusFilter === st }}
                >
                  <Text style={[styles.tabText, feedbackStatusFilter === st && styles.tabTextActive]}>
                    {st === 'open'
                      ? (lang === 'he' ? 'פתוח' : 'Open')
                      : (lang === 'he' ? 'טופל' : 'Resolved')}
                  </Text>
                </Pressable>
              ))}
            </View>

            {loadingFeedback ? (
              <ActivityIndicator size="large" color={ap.primary} />
            ) : feedbackMessages.length === 0 ? (
              <Text style={styles.projectMeta}>
                {lang === 'he' ? 'אין משוב להצגה' : 'No feedback to show'}
              </Text>
            ) : (
              feedbackMessages.map((f) => (
                <View key={f.id} style={styles.projectMilestoneCard}>
                  {(f.urgency || f.category) && (
                    <Text style={[styles.projectMeta, { marginBottom: 4, fontWeight: '700', color: f.urgency === 'high' ? '#B42318' : f.urgency === 'medium' ? '#92400E' : '#64748B' }]}>
                      {[
                        f.urgency && FEEDBACK_URGENCY_LABEL[f.urgency as keyof typeof FEEDBACK_URGENCY_LABEL]?.[lang],
                        f.category && FEEDBACK_CATEGORY_LABEL[f.category as keyof typeof FEEDBACK_CATEGORY_LABEL]?.[lang],
                      ].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                  <Text style={styles.projectTitle}>{f.userName} · {f.role}</Text>
                  {f.summaryEn && <Text style={[styles.projectMeta, { marginTop: 6, fontWeight: '600', writingDirection: 'ltr' }]}>{f.summaryEn}</Text>}
                  <Text style={[styles.projectMeta, { marginTop: 6 }]}>{f.text}</Text>
                  {f.duplicateOfId && (
                    <Text style={[styles.projectMeta, { marginTop: 6, color: '#92400E' }]}>
                      {lang === 'he' ? 'ייתכן שזהה למשוב פתוח: ' : 'Possible duplicate of open feedback: '}
                      {feedbackMessages.find((m) => m.id === f.duplicateOfId)?.text?.slice(0, 60) ?? f.duplicateOfId}
                    </Text>
                  )}
                  {f.context && (
                    <Text style={[styles.projectMeta, { marginTop: 6, writingDirection: 'ltr' }]}>
                      {[
                        f.context.screen,
                        [f.context.platform, f.context.appVersion].filter(Boolean).join(' '),
                        f.context.device,
                      ].filter(Boolean).join('\n')}
                    </Text>
                  )}
                  {f.aiReasoning && (
                    <Text style={[styles.projectMeta, { marginTop: 6, fontStyle: 'italic' }]}>
                      🤖 {f.aiReasoning}
                    </Text>
                  )}
                  {f.status !== 'resolved' && (
                    <Pressable
                      style={[styles.submitBtn, { marginTop: 10 }, resolvingFeedbackId === f.id && { opacity: 0.6 }]}
                      onPress={() => handleResolveFeedback(f.id)}
                      disabled={resolvingFeedbackId === f.id}
                      accessibilityRole="button"
                    >
                      {resolvingFeedbackId === f.id
                        ? <ActivityIndicator color="#fff" />
                        : <Text style={styles.submitBtnText}>{lang === 'he' ? '✅ סמן כטופל' : '✅ Mark resolved'}</Text>
                      }
                    </Pressable>
                  )}
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'signoffs' && <PendingSignoffsWidget lang={lang} showEmptyState />}

        {activeTab === 'archived' && <ArchivedProjectsSection lang={lang} />}

        <View style={{ height: (activeTab === 'users' || activeTab === 'projects') ? 90 : 80 }} />
      </ScrollView>

      {activeTab === 'users' && (
        <View style={{
          position: 'absolute', left: 0, right: 0, bottom: 0,
          backgroundColor: ap.surfaceContainerLowest, padding: 16,
          borderTopWidth: 1, borderTopColor: ap.outlineVariant,
        }}>
          <Pressable style={styles.submitBtn} onPress={() => setShowNewUser(true)} accessibilityRole="button">
            <Text style={styles.submitBtnText}>
              ➕ {lang === 'he' ? 'הוסף משתמש' : 'Add User'}
            </Text>
          </Pressable>
        </View>
      )}

      {activeTab === 'projects' && (
        <View style={{
          position: 'absolute', left: 0, right: 0, bottom: 0,
          backgroundColor: ap.surfaceContainerLowest, padding: 16,
          borderTopWidth: 1, borderTopColor: ap.outlineVariant,
        }}>
          <Pressable style={styles.submitBtn} onPress={() => setShowNewProject(true)} accessibilityRole="button">
            <Text style={styles.submitBtnText}>
              ➕ {lang === 'he' ? 'הוסף פרויקט' : 'Add Project'}
            </Text>
          </Pressable>
        </View>
      )}

      <FloatingActionMenu
        lang={lang}
        isRtl={isRtl}
        corner="bottom-right"
        bottomOffset={(activeTab === 'users' || activeTab === 'projects') ? 100 : 24}
        actions={[
          { key: 'import', icon: '📥', label: lang === 'he' ? 'ייבוא סגל' : 'Import Staff', onPress: handleImportStaff, loading: importingStaff },
          { key: 'importRoster', icon: '🎓', label: lang === 'he' ? 'ייבוא רשימת סטודנטים' : 'Import Student Roster', onPress: handleImportStudentRoster, loading: importingRoster },
          { key: 'export', icon: '📤', label: lang === 'he' ? 'ייצוא לאקסל' : 'Export Excel', onPress: handleExportUsers, loading: exportingUsers },
          { key: 'calendar', icon: '📅', label: lang === 'he' ? 'לוח שנה אקדמי' : 'Academic Calendar', onPress: openAcademicCalendar },
          { key: 'studentStatuses', icon: '🏷️', label: lang === 'he' ? 'סטטוסי סטודנטים' : 'Student Statuses', onPress: () => setStudentStatusesModal(true) },
          { key: 'workflowTemplates', icon: '🧬', label: lang === 'he' ? 'תבניות תהליך' : 'Process Templates', onPress: () => router.push('/WorkflowTemplateManager' as any) },
        ]}
      />

      {/* Academic calendar settings — the two admin-editable semester start
          dates consumed by the graduation-based auto-deletion sweep (see
          server/src/services/accountDeletion.ts). Summer's start/end are
          fixed, not configurable here — see that file's comments. */}
      <Modal visible={academicCalendarModal} animationType="slide" presentationStyle="formSheet" onRequestClose={() => setAcademicCalendarModal(false)}>
        <View style={{ flex: 1, backgroundColor: ap.surfaceContainerLowest, padding: 20 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
            <Text style={{ fontSize: 18, fontWeight: '800', color: ap.onSurface }}>
              📅 {lang === 'he' ? 'לוח שנה אקדמי' : 'Academic Calendar'}
            </Text>
            <Pressable
              onPress={() => setAcademicCalendarModal(false)}
              accessibilityRole="button"
              accessibilityLabel={lang === 'he' ? 'סגור' : 'Close'}
            >
              <Text style={{ fontSize: 20, color: ap.onSurfaceVariant }}>✕</Text>
            </Pressable>
          </View>

          {academicCalendarLoading ? (
            <ActivityIndicator size="large" color={ap.primary} />
          ) : (
            <>
              <Text style={{ fontSize: 13, color: ap.onSurfaceVariant, marginBottom: 16 }}>
                {lang === 'he'
                  ? 'סמסטר הקיץ קבוע (יולי–ספטמבר). התאריכים הבאים משמשים גם לחישוב מחיקת חשבון אוטומטית לסטודנטים שסיימו את משך הלימודים.'
                  : "Summer semester is fixed (July–September). These dates also feed the automatic graduation-based account-deletion check."}
              </Text>

              <Text style={{ fontSize: 14, fontWeight: '700', marginBottom: 6, color: ap.onSurface }}>
                {lang === 'he' ? 'תחילת סמסטר סתיו' : 'Fall semester start'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10, marginBottom: 16 }}>
                <TextInput accessibilityLabel={lang === 'he' ? 'חודש (1-12)' : 'Month (1-12)'}
                  style={{ flex: 1, borderWidth: 1.5, borderColor: ap.outlineVariant, borderRadius: 10, padding: 12, color: ap.onSurface }}
                  value={fallMonth}
                  onChangeText={setFallMonth}
                  keyboardType="numeric"
                  placeholder={lang === 'he' ? 'חודש (1-12)' : 'Month (1-12)'}
                />
                <TextInput accessibilityLabel={lang === 'he' ? 'יום' : 'Day'}
                  style={{ flex: 1, borderWidth: 1.5, borderColor: ap.outlineVariant, borderRadius: 10, padding: 12, color: ap.onSurface }}
                  value={fallDay}
                  onChangeText={setFallDay}
                  keyboardType="numeric"
                  placeholder={lang === 'he' ? 'יום' : 'Day'}
                />
              </View>

              <Text style={{ fontSize: 14, fontWeight: '700', marginBottom: 6, color: ap.onSurface }}>
                {lang === 'he' ? 'תחילת סמסטר אביב' : 'Spring semester start'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10, marginBottom: 24 }}>
                <TextInput accessibilityLabel={lang === 'he' ? 'חודש (1-12)' : 'Month (1-12)'}
                  style={{ flex: 1, borderWidth: 1.5, borderColor: ap.outlineVariant, borderRadius: 10, padding: 12, color: ap.onSurface }}
                  value={springMonth}
                  onChangeText={setSpringMonth}
                  keyboardType="numeric"
                  placeholder={lang === 'he' ? 'חודש (1-12)' : 'Month (1-12)'}
                />
                <TextInput accessibilityLabel={lang === 'he' ? 'יום' : 'Day'}
                  style={{ flex: 1, borderWidth: 1.5, borderColor: ap.outlineVariant, borderRadius: 10, padding: 12, color: ap.onSurface }}
                  value={springDay}
                  onChangeText={setSpringDay}
                  keyboardType="numeric"
                  placeholder={lang === 'he' ? 'יום' : 'Day'}
                />
              </View>

              <Pressable
                style={{ backgroundColor: ap.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center' }}
                onPress={saveAcademicCalendar}
                accessibilityRole="button"
              >
                <Text style={{ color: ap.onPrimary, fontWeight: '700', fontSize: 15 }}>
                  {lang === 'he' ? 'שמור' : 'Save'}
                </Text>
              </Pressable>
            </>
          )}
        </View>
      </Modal>

      <NewProjectModal
        visible={showNewProject}
        setVisible={setShowNewProject}
        mode="admin"
        lang={lang}
        isRtl={isRtl}

        titleHe={newTitleHe}
        setTitleHe={setNewTitleHe}
        titleEn={newTitleEn}
        setTitleEn={setNewTitleEn}

        descHe={newDescHe}
        setDescHe={setNewDescHe}
        descEn={newDescEn}
        setDescEn={setNewDescEn}

        skills={newSkills}
        setSkills={setNewSkills}

        prerequisites={newPrerequisites}
        setPrerequisites={setNewPrerequisites}

        minAverageGrade={newMinAverageGrade}
        setMinAverageGrade={setNewMinAverageGrade}
        minCreditPoints={newMinCreditPoints}
        setMinCreditPoints={setNewMinCreditPoints}

        facultyIds={newProjectFacultyIds}
        setFacultyIds={setNewProjectFacultyIds}

        degreeTypes={newDegreeTypes}
        setDegreeTypes={setNewDegreeTypes}

        projectTypes={newProjectTypes}
        setProjectTypes={setNewProjectTypes}

        supervisors={allSupervisors}
        selectedSupervisor={selectedSupervisor}
        setSelectedSupervisor={setSelectedSupervisor}

        onCreate={handleCreateProject}
        creating={creating}

        maxStudents={maxStudents}
        setMaxStudents={setMaxStudents}

        setShowConfirm={setShowConfirm}

        projectName={projectName}
        setProjectName={setProjectName}

        projectFile={projectFile}
        setProjectFile={setProjectFile}

        selectedProgram={selectedProgram}
        setSelectedProgram={setSelectedProgram}

        pickFile={(b) => pickFile(b)}

        facultyColors={FACULTY_COLORS}
        styles={styles}
      />

      <AdminProfileDetailsModal
        userId={detailsUser?.id ?? null}
        userLabel={detailsUser ? `${detailsUser.displayName ?? ''} — ${detailsUser.email ?? ''}` : undefined}
        displayName={detailsUser?.displayName}
        lang={lang}
        isRtl={isRtl}
        onClose={() => setDetailsUser(null)}
        onSaved={(uid, missing) => {
          setMissingByUser((prev) => {
            const next = { ...prev };
            if (missing.length) next[uid] = missing; else delete next[uid];
            return next;
          });
          fetchAllDashboardData(true);
        }}
      />

      <EditUserModal
        visible={userModal}
        setVisible={setUserModal}

        lang={lang}

        role={editRole}
        setRole={setEditRole}

        faculty={editFaculty}
        setFaculty={setEditFaculty}

        roleLabels={ROLE_LABELS}
        facultyColors={FACULTY_COLORS}

        onSave={handleSaveUser}
        saving={saving}

        roles={editRoles}
        setRoles={setEditRoles}

        permissionRules={editPermissionRules}
        setPermissionRules={setEditPermissionRules}

        coordinatorScopes={editCoordinatorScopes}
        setCoordinatorScopes={setEditCoordinatorScopes}

        assignedMajors={editAssignedMajors}
        setAssignedMajors={setEditAssignedMajors}

        major={editMajor}
        setMajor={setEditMajor}
        degreeType={editDegreeType}
        setDegreeType={setEditDegreeType}
        yearOfStudy={editYearOfStudy}
        setYearOfStudy={setEditYearOfStudy}

        facultyIdsByField={editFacultyIdsByField}
        setFacultyIdsByField={setEditFacultyIdsByField}

        primaryStatus={editPrimaryStatus}
        setPrimaryStatus={setEditPrimaryStatus}
        secondaryStatus={editSecondaryStatus}
        setSecondaryStatus={setEditSecondaryStatus}

        twoFactorExempt={editTwoFactorExempt}
        setTwoFactorExempt={setEditTwoFactorExempt}

        styles={styles}
      />

      <StudentStatusesModal
        visible={studentStatusesModal}
        onClose={() => {
          setStudentStatusesModal(false);
          // Re-fetch — labels/keys may have changed (edited/removed/added)
          // since this modal was opened, and both the row badges above and
          // the EditUserModal's dropdowns rely on this cached copy.
          apiClient.get('/api/student-statuses')
            .then((res) => setStudentStatusOptions({ primary: res.data?.primary ?? [], secondary: res.data?.secondary ?? [] }))
            .catch(() => {});
        }}
        lang={lang}
      />

      <Enforce2FAModal
        visible={enforce2FAModal}
        onClose={() => setEnforce2FAModal(false)}
        lang={lang}
      />

      <MaintenanceModal
        visible={maintenanceModal}
        setVisible={setMaintenanceModal}
        lang={lang}

        currentStatus={maintenanceStatus}
        onDeactivate={deactivateMaintenance}
        deactivating={deactivatingMaintenance}

        title={maintenanceTitle}
        setTitle={setMaintenanceTitle}
        warnDays={warnDays}
        setWarnDays={setWarnDays}
        warnHours={warnHours}
        setWarnHours={setWarnHours}
        warnMinutes={warnMinutes}
        setWarnMinutes={setWarnMinutes}
        durDays={durDays}
        setDurDays={setDurDays}
        durHours={durHours}
        setDurHours={setDurHours}
        durMinutes={durMinutes}
        setDurMinutes={setDurMinutes}
        broadcastEnabled={broadcastEnabled}
        setBroadcastEnabled={setBroadcastEnabled}
        blockedRoles={blockedRoles}
        setBlockedRoles={setBlockedRoles}
        onSave={saveMaintenance}
      />
      {/* ── Add Student to Project Modal ── */}
      <AddStudentToProjectModal
        visible={addStudentModal}
        lang={lang}
        isRtl={isRtl}
        styles={styles}

        users={users}
        project={addStudentProject}
        studentSearch={studentSearch}
        setStudentSearch={setStudentSearch}
        

        setVisible={setAddStudentModal}
        setProject={setAddStudentProject}

        addingStudent={addingStudent}

        onAddStudent={handleAddStudentToProject}
        getFacultyColor={getFacultyColor}
      />
      {/* ── Schedule Defense Modal ── */}
      <ScheduleDefenseModal
        visible={!!defenseProject}
        basePath="admin"
        projectId={defenseProject?.id ?? null}
        projectTitle={defenseProject ? (lang === 'he' ? defenseProject.titleHe : defenseProject.titleEn) : undefined}
        confirmedDate={parseProjectDefenseDate(defenseProject?.defenseDate)}
        initial={defenseProject?.defenseSchedulingState === 'scheduled' ? defenseProject : undefined}
        lang={lang}
        isRtl={isRtl}
        onClose={() => setDefenseProject(null)}
        onSaved={fetchAllDashboardData}
      />
      <BulkDueDateModal
        visible={showBulkDueDate}
        onClose={() => setShowBulkDueDate(false)}
        lang={lang}
        projects={projects.map((p) => ({
          id: p.id,
          label: lang === 'he' ? p.titleHe : p.titleEn,
          sublabel: (p.enrolledStudentIds ?? []).map((sid) => userNamesById[sid] ?? sid).join(', ') || undefined,
        }))}
        onSaved={fetchAllDashboardData}
      />

      <AddRosterEntryModal
        visible={showAddRosterModal}
        onClose={() => setShowAddRosterModal(false)}
        onCreated={fetchRosterEntries}
        lang={lang}
      />

      <NewUserModal
        visible={showNewUser}
        lang={lang}
        isRtl={isRtl}
        styles={styles}

        newUserName={newUserName}
        newUserEmail={newUserEmail}
        newUserPhone={newUserPhone}
        newUserRole={newUserRole}
        newUserFaculty={newUserFaculty}
        newUserDegree={newUserDegree}
        newUserYear={newUserYear}
        newUserMajor={newUserMajor}
        newUserStudentId={newUserStudentId}
        newUserTempPassword={newUserTempPassword}
        newUserAssignedMajors={newUserAssignedMajors}

        setVisible={setShowNewUser}
        setNewUserName={setNewUserName}
        setNewUserEmail={setNewUserEmail}
        setNewUserPhone={setNewUserPhone}
        setNewUserRole={setNewUserRole}
        setNewUserFaculty={setNewUserFaculty}
        setNewUserDegree={setNewUserDegree}
        setNewUserYear={setNewUserYear}
        setNewUserMajor={setNewUserMajor}
        setNewUserStudentId={setNewUserStudentId}
        setNewUserTempPassword={setNewUserTempPassword}
        setNewUserAssignedMajors={setNewUserAssignedMajors}

        onCreate={handleCreateUser}
        creating={creatingUser}
      />

      {/* Visible upload/processing progress — a plain absolutely-positioned
          overlay (not tucked inside the FAB, which collapses the instant
          it's tapped and would hide any indicator placed there) so the
          admin has actual feedback while a multi-row import (each row does
          a real awaited email send) is still working. */}
      {importProgress && (
        <View
          pointerEvents="auto"
          style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(17,24,39,0.45)',
            alignItems: 'center', justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <View style={{
            backgroundColor: ap.surfaceContainerLowest, borderRadius: 20, paddingVertical: 28, paddingHorizontal: 32,
            alignItems: 'center', minWidth: 220,
          }}>
            {/* Spinner left as its pre-existing purple (#7C3AED) — not the
                admin-red brand accent and not clearly plain chrome either
                (a leftover ad hoc color, possibly copied from the
                coordinator role); flagging rather than guessing. */}
            <ActivityIndicator size="large" color="#7C3AED" />
            <Text style={{ marginTop: 14, fontSize: 15, fontWeight: '700', color: ap.onSurface }}>
              {importProgress.stage === 'uploading'
                ? (lang === 'he' ? `מעלה קובץ... ${importProgress.percent ?? 0}%` : `Uploading file... ${importProgress.percent ?? 0}%`)
                : (lang === 'he' ? 'מעבד ויוצר משתמשים...' : 'Processing & creating users...')}
            </Text>
            <Text style={{ marginTop: 6, fontSize: 12, color: ap.outline, textAlign: 'center' }}>
              {lang === 'he' ? 'נא לא לסגור את האפליקציה' : 'Please don’t close the app'}
            </Text>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = adminPanelStyles;

function parseProjectDefenseDate(value: ProjectRecord['defenseDate']): Date | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  return typeof value._seconds === 'number' ? new Date(value._seconds * 1000) : null;
}
