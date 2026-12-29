// components/roleMenu.ts
// Each role's navigation, in one place: what TopBar's ☰ menu lists, and the
// row of tabs under it (components/GroupTabs.tsx). Mirrors web's
// navSections.ts / navConfig.ts grouping, limited to screens that exist on
// mobile.
//
// A menu entry stands for one or more related screens. With several, opening
// any of them shows the others as tabs. An entry never owns a screen — every
// screen keeps its own address, so notification links keep working — it only
// decides what the menu shows.
//
// Kept free of React so the whole catalogue can be checked by a script.
//
// After changing a menu, run scripts/exportMenuCatalogue.mjs — the web's Menu
// Usage page lists this catalogue to show options nobody opens.

import type { AppRole, Lang } from './i18n';
import { isSupervisorWithoutHigherRole } from '../firebase/roles';

type Label = Record<Lang, string>;

export interface CoordinatorScopeLike { facultyId?: string; major?: string | null }

/** What decides whether a conditional screen is listed. */
export interface NavContext {
  roles: AppRole[];
  activeRole?: AppRole;
  isCommitteeSubstitute: boolean;
  hasThesisExams: boolean;
  coordinatorScopes: CoordinatorScopeLike[];
}

export interface NavLeaf {
  key: string;
  icon: string;
  label: Label;
  /** Address, with `?tab=` for one section of a dashboard. */
  href: string;
  /** The section the role's own dashboard opens on when no `?tab=` (or an
   *  unknown one) is given. */
  isHome?: boolean;
  /** Opens a pop-up on a dashboard (`?modal=`) instead of a screen — drawn
   *  as a button at the end of the tab row. */
  isAction?: boolean;
  /** targetScreen key(s) (server/src/services/notificationTargets.ts) whose
   *  unread notifications/open tasks feed this screen's badge. */
  badgeTargetScreens?: string[];
  visible?: (ctx: NavContext) => boolean;
}

export interface NavEntry {
  key: string;
  icon: string;
  label: Label;
  tabs: NavLeaf[];
}

// ── Screens shared by several roles ─────────────────────────────────────────
const committees: NavLeaf = {
  key: 'committees', icon: '🧑‍⚖️', href: '/committees',
  label: { he: 'ועדות', en: 'Committees' }, badgeTargetScreens: ['committees'],
};
// A supervisor with no higher role sees Committees only while substituted
// onto one — same rule as web's sidebar.
const supervisorCommittees: NavLeaf = {
  ...committees,
  visible: (c) => c.isCommitteeSubstitute && isSupervisorWithoutHigherRole(c.roles),
};
// CS thesis exam (app/thesis-exam.tsx) — any role, only while taking part.
const thesisExam: NavLeaf = {
  key: 'thesis-exam', icon: '🎓', href: '/thesis-exam',
  label: { he: 'בחינת תזה', en: 'Thesis Exam' }, badgeTargetScreens: ['thesis_exam'],
  visible: (c) => c.hasThesisExams,
};
const relayTasks: NavLeaf = {
  key: 'relay-tasks', icon: '📨', href: '/relay-tasks',
  label: { he: 'החלטות להעברה', en: 'Decisions to Relay' },
};
const stuckMilestones: NavLeaf = {
  key: 'stuck-milestones', icon: '⏳', href: '/stuck-milestones',
  label: { he: 'אבני דרך תקועות', en: 'Stuck Milestones' }, badgeTargetScreens: ['stuck_milestones'],
};
const processTemplates: NavLeaf = {
  key: 'process-templates', icon: '🧬', href: '/WorkflowTemplateManager',
  label: { he: 'תבניות תהליך', en: 'Process Templates' },
};
const reports: NavLeaf = {
  key: 'reports', icon: '📊', href: '/Reports', label: { he: 'דוחות', en: 'Reports' },
};
const bulkPermissions: NavLeaf = {
  key: 'bulk-permissions', icon: '🛡️', href: '/BulkPermissionsManager',
  label: { he: 'הרשאות מרוכזות לפי תפקיד', en: 'Bulk Permissions by Role' },
};
const academicYear: NavLeaf = {
  key: 'academic-year', icon: '🎓', href: '/AcademicYearManager',
  label: { he: 'שנת לימודים', en: 'Academic Year' },
};
// Students not on the approved list, waiting for a decision.
const signupRequests: NavLeaf = {
  key: 'signup-requests', icon: '🆕', href: '/administrative_coordinator/signup-requests',
  label: { he: 'בקשות הרשמה', en: 'Signup Requests' }, badgeTargetScreens: ['signup_requests'],
};
// Supervisors' title and rank — administrative coordinator and above.
const staffRanks: NavLeaf = {
  key: 'staff-ranks', icon: '🎖️', href: '/staff-ranks',
  label: { he: 'תארים ודרגות', en: 'Titles & Ranks' },
};
const creditPoints: NavLeaf = {
  key: 'credit-points', icon: '💰', href: '/administrative_coordinator/credit-points',
  label: { he: 'נקודות זכות למנחים', en: 'Supervisor Credit Points' },
};
const records = (folder: string): NavLeaf => ({
  key: 'project-records', icon: '📜', href: `/${folder}/records`,
  label: { he: 'רישומי פרויקטים', en: 'Project Records' },
});

const single = (leaf: NavLeaf): NavEntry => ({ key: leaf.key, icon: leaf.icon, label: leaf.label, tabs: [leaf] });
const group = (key: string, icon: string, label: Label, tabs: NavLeaf[]): NavEntry => ({
  key: `group_${key}`, icon, label, tabs,
});

const HOME: Label = { he: 'בית', en: 'Home' };
const PROJECTS: Label = { he: 'פרויקטים', en: 'Projects' };
const APPROVALS: Label = { he: 'אישורים', en: 'Approvals' };
const STUDENTS: Label = { he: 'סטודנטים', en: 'Students' };
const SETTINGS: Label = { he: 'הגדרות', en: 'Settings' };
const PROJECT_FOLLOW_UP: Label = { he: 'מעקב פרויקטים', en: 'Project Follow-up' };
const SIGNOFFS: Label = { he: 'ממתין לאישור ציונים ובוחנים', en: 'Awaiting Grade/Examiner Approval' };

// ── system_admin ────────────────────────────────────────────────────────────
const panel = (tab: string) => `/admin/panel?tab=${tab}`;
const ADMIN: NavEntry[] = [
  group('home', '🏠', HOME, [
    { key: 'overview', icon: '📊', href: '/admin/overview', isHome: true, label: { he: 'סקירה', en: 'Overview' } },
    { key: 'maintenance', icon: '🛠️', href: '/admin/overview?modal=maintenance', isAction: true, label: { he: 'מצב תחזוקה', en: 'Maintenance mode' } },
  ]),
  group('people', '👥', { he: 'אנשים', en: 'People' }, [
    { key: 'users', icon: '👥', href: panel('users'), label: { he: 'ניהול משתמשים', en: 'User Management' } },
    staffRanks,
    bulkPermissions,
    creditPoints,
  ]),
  group('students', '📋', STUDENTS, [
    { key: 'studentRoster', icon: '📋', href: panel('studentRoster'), label: { he: 'רשימת סטודנטים', en: 'Student Roster' } },
    signupRequests,
  ]),
  group('projects', '📁', PROJECTS, [
    { key: 'projects', icon: '📁', href: panel('projects'), label: { he: 'פרויקטים', en: 'Projects' } },
    { key: 'milestones', icon: '🏁', href: panel('milestones'), label: { he: 'אבני דרך', en: 'Milestones' }, badgeTargetScreens: ['admin_panel_milestones'] },
    records('admin'),
    { key: 'archived', icon: '🗄️', href: panel('archived'), label: { he: 'ארכיון', en: 'Archived' } },
  ]),
  group('approvals', '✅', { he: 'אישורים ומעקב', en: 'Approvals & Follow-up' }, [
    { key: 'signoffs', icon: '✅', href: panel('signoffs'), label: SIGNOFFS, badgeTargetScreens: ['admin_panel_signoffs'] },
    committees,
    thesisExam,
    { key: 'defenseAccess', icon: '🔑', href: panel('defenseAccess'), label: { he: 'גישת הגנה', en: 'Defense Access' } },
  ]),
  group('settings', '⚙️', SETTINGS, [
    processTemplates,
    academicYear,
    { key: 'infoFiles', icon: '📎', href: '/Info-files', label: { he: 'מסמכי מידע לסטודנטים', en: 'Student Info Files' } },
  ]),
  single({ key: 'feedback', icon: '💬', href: panel('feedback'), label: { he: 'משוב', en: 'Feedback' }, badgeTargetScreens: ['admin_panel_feedback'] }),
];

// ── administrative_secretary (administrative coordinator) ───────────────────
const adminCoord = (tab: string) => `/administrative_coordinator/administrative_coordinator_dashboard?tab=${tab}`;
const ADMINISTRATIVE_COORDINATOR: NavEntry[] = [
  group('home', '🏠', HOME, [
    { key: 'groups', icon: '🏠', href: adminCoord('groups'), isHome: true, label: { he: 'קבוצות פרויקט', en: 'Project Groups' } },
    { key: 'new-project', icon: '📁', href: adminCoord('groups&modal=newProject'), isAction: true, label: { he: 'פרסום פרויקט חדש', en: 'Post New Project' } },
    { key: 'bulk-due-dates', icon: '📅', href: adminCoord('groups&modal=bulkDueDates'), isAction: true, label: { he: 'עדכון תאריכי יעד מרוכז', en: 'Bulk Update Due Dates' } },
  ]),
  group('students', '🧑‍🎓', STUDENTS, [
    { key: 'students', icon: '🧑‍🎓', href: adminCoord('students'), label: { he: 'דוח סטודנטים', en: 'Students Report' } },
    signupRequests,
  ]),
  group('approvals', '✅', APPROVALS, [
    { key: 'overrides', icon: '✅', href: adminCoord('overrides'), label: { he: 'אישור ציונים סופיים', en: 'Final Grade Approvals' }, badgeTargetScreens: ['admin_coordinator_overrides'] },
    {
      // Only makes sense for a coordinator narrowed to a specific major.
      key: 'committeeConflicts', icon: '🔁', href: adminCoord('committeeConflicts'),
      label: { he: 'החלפת חבר ועדה', en: 'Replace Committee Member' },
      badgeTargetScreens: ['admin_coordinator_committee_conflicts'],
      visible: (c) => c.coordinatorScopes.some((s) => s.major),
    },
    relayTasks,
  ]),
  group('defenses', '🎓', { he: 'הגנות וסמינרים', en: 'Defenses & Seminars' }, [
    {
      // Only Computer Science has seminar milestones so far.
      key: 'seminars', icon: '🎤', href: adminCoord('seminars'), label: { he: 'סמינרים', en: 'Seminars' },
      badgeTargetScreens: ['admin_coordinator_seminars'],
      visible: (c) => c.coordinatorScopes.some((s) =>
        (s.facultyId === 'sciences' || s.facultyId === 'all') && (!s.major || s.major === 'computer_science')),
    },
    thesisExam,
  ]),
  group('followUp', '📁', PROJECT_FOLLOW_UP, [stuckMilestones, records('administrative_coordinator')]),
  group('supervisors', '🧑‍🏫', { he: 'מנחים', en: 'Supervisors' }, [
    { key: 'standard-supervisors', icon: '🎖️', href: '/administrative_coordinator/standard-supervisors', label: { he: 'מנחה סטנדרטי', en: 'Standard Supervisor' } },
    staffRanks,
    creditPoints,
  ]),
  single(reports),
  group('settings', '⚙️', SETTINGS, [processTemplates, academicYear]),
];

// ── coordinator ─────────────────────────────────────────────────────────────
const coord = (tab: string) => `/coordinator/home?tab=${tab}`;
const COORDINATOR: NavEntry[] = [
  single({ key: 'overview', icon: '🏠', href: coord('overview'), isHome: true, label: HOME }),
  group('projects', '📁', PROJECTS, [
    { key: 'inProgress', icon: '📁', href: coord('inProgress'), label: { he: 'פרויקטים פעילים', en: 'In Progress' } },
    { key: 'milestones', icon: '🏁', href: coord('milestones'), label: { he: 'אבני דרך', en: 'Milestones' } },
    { key: 'deadlines', icon: '⏰', href: coord('deadlines'), label: { he: 'מועדי הגשה', en: 'Deadlines' }, badgeTargetScreens: ['coordinator_deadlines'] },
    {
      key: 'archived', icon: '🗄️', href: coord('archived'), label: { he: 'ארכיון', en: 'Archived' },
      badgeTargetScreens: ['coordinator_archived'],
      visible: (c) => c.activeRole !== 'administrative_secretary',
    },
    records('coordinator'),
  ]),
  group('approvals', '✅', APPROVALS, [
    { key: 'pending', icon: '📥', href: coord('pending'), label: { he: 'ממתין לאישור', en: 'Pending Approval' }, badgeTargetScreens: ['coordinator_pending'] },
    { key: 'signoffs', icon: '✅', href: coord('signoffs'), label: SIGNOFFS, badgeTargetScreens: ['coordinator_signoffs'] },
    committees,
    relayTasks,
  ]),
  group('defenses', '🎓', { he: 'הגנות', en: 'Defenses' }, [
    { key: 'defense', icon: '🎓', href: coord('defense'), label: { he: 'הגנות', en: 'Defenses' }, badgeTargetScreens: ['coordinator_defense'] },
    { key: 'recommendations', icon: '🧑‍🏫', href: coord('recommendations'), label: { he: 'המלצות בוחנים', en: 'Examiner Recs' } },
    thesisExam,
  ]),
  single({ key: 'studentsReport', icon: '🧑‍🎓', href: coord('studentsReport'), label: { he: 'דוח סטודנטים', en: 'Students Report' } }),
  single(reports),
  single(processTemplates),
];

// ── faculty_admin ───────────────────────────────────────────────────────────
const facultyAdmin = (tab: string) => `/faculty_admin/dashboard?tab=${tab}`;
const FACULTY_ADMIN: NavEntry[] = [
  single({ key: 'overview', icon: '🏠', href: facultyAdmin('overview'), isHome: true, label: HOME }),
  group('people', '👥', { he: 'משתמשים וסטודנטים', en: 'Users & Students' }, [
    { key: 'staff', icon: '👥', href: facultyAdmin('staff'), label: { he: 'סגל', en: 'Staff' } },
    staffRanks,
    { key: 'students', icon: '🧑‍🎓', href: facultyAdmin('students'), label: { he: 'רשימת סטודנטים', en: 'Students List' } },
    bulkPermissions,
  ]),
  group('projects', '📁', PROJECTS, [
    { key: 'deadlines', icon: '⏰', href: facultyAdmin('deadlines'), label: { he: 'מועדי הגשה', en: 'Deadlines' }, badgeTargetScreens: ['faculty_admin_deadlines'] },
    records('faculty_admin'),
    { key: 'new-project', icon: '📁', href: facultyAdmin('deadlines&modal=newProject'), isAction: true, label: { he: 'פרויקט חדש', en: 'New Project' } },
  ]),
  group('approvals', '✅', APPROVALS, [
    { key: 'signoffs', icon: '✅', href: facultyAdmin('signoffs'), label: SIGNOFFS, badgeTargetScreens: ['faculty_admin_signoffs'] },
    committees,
    thesisExam,
  ]),
  group('templates', '🧬', { he: 'תבניות', en: 'Templates' }, [
    { key: 'project-templates', icon: '📋', href: '/Facultytemplatemanager', label: { he: 'תבניות פרויקט', en: 'Project Templates' } },
    processTemplates,
  ]),
  single(reports),
];

// ── grad_school_head ────────────────────────────────────────────────────────
const gradHead = (tab: string) => `/grad_school_head/grad_school_head_dashboard?tab=${tab}`;
const GRAD_SCHOOL_HEAD: NavEntry[] = [
  group('home', '🏠', HOME, [
    { key: 'overview', icon: '🏠', href: gradHead('overview'), isHome: true, label: { he: 'סקירה כללית', en: 'Overview' } },
    { key: 'new-project', icon: '📁', href: gradHead('overview&modal=newProject'), isAction: true, label: { he: 'פרסום פרויקט חדש', en: 'Post New Project' } },
  ]),
  group('approvals', '✅', APPROVALS, [
    { key: 'approvals', icon: '✅', href: gradHead('approvals'), label: { he: 'ממתין לאישורי', en: 'Pending' }, badgeTargetScreens: ['grad_school_head_approvals'] },
    committees,
    thesisExam,
  ]),
  group('students', '🧑‍🎓', STUDENTS, [
    { key: 'students', icon: '🧑‍🎓', href: gradHead('students'), label: { he: 'רשימת סטודנטים', en: 'Students List' } },
    { key: 'supervisors', icon: '👨‍🏫', href: gradHead('supervisors'), label: { he: 'רשימת מנחים', en: 'Supervisors List' } },
    { key: 'grades', icon: '🏅', href: gradHead('grades'), label: { he: 'ציונים מאושרים', en: 'Approved Grades' } },
  ]),
  group('followUp', '⏳', { he: 'מעקב', en: 'Follow-up' }, [
    { key: 'stuck', icon: '🐢', href: gradHead('stuck'), label: { he: 'סטודנטים תקועים', en: 'Stuck Students' } },
    stuckMilestones,
    records('grad_school_head'),
  ]),
  group('staff', '🧑‍🏫', { he: 'סגל ובוחנים', en: 'Staff & Examiners' }, [
    { key: 'staff', icon: '👥', href: gradHead('staff'), label: { he: 'סגל', en: 'Staff' } },
    { key: 'examiners', icon: '⚖️', href: gradHead('examiners'), label: { he: 'עומס בוחנים', en: 'Examiners' }, badgeTargetScreens: ['grad_school_head_examiners'] },
    staffRanks,
    bulkPermissions,
  ]),
  single(reports),
  single(processTemplates),
];

// ── program_head ────────────────────────────────────────────────────────────
const programHead = (tab: string) => `/program_head/program_head_dashboard?tab=${tab}`;
const PROGRAM_HEAD: NavEntry[] = [
  single({ key: 'students', icon: '🧑‍🎓', href: programHead('students'), isHome: true, label: STUDENTS }),
  group('approvals', '✅', APPROVALS, [
    { key: 'approvals', icon: '✅', href: programHead('approvals'), label: { he: 'ממתין לאישור', en: 'Approvals' }, badgeTargetScreens: ['program_head_approvals'] },
    committees,
    thesisExam,
    relayTasks,
  ]),
  group('staff', '🧑‍🏫', { he: 'סגל', en: 'Staff' }, [
    { key: 'supervisors', icon: '🧑‍🏫', href: programHead('supervisors'), label: { he: 'מנחים', en: 'Supervisors' } },
    { key: 'staff', icon: '👥', href: programHead('staff'), label: { he: 'סגל', en: 'Staff' } },
    staffRanks,
  ]),
  group('followUp', '📁', PROJECT_FOLLOW_UP, [stuckMilestones, records('program_head')]),
];

// ── school_head ─────────────────────────────────────────────────────────────
const schoolHead = (tab: string) => `/school_head/school_head_dashboard?tab=${tab}`;
const SCHOOL_HEAD: NavEntry[] = [
  single({ key: 'overview', icon: '🏠', href: schoolHead('overview'), isHome: true, label: HOME }),
  group('approvals', '✅', APPROVALS, [
    { key: 'approvals', icon: '✅', href: schoolHead('approvals'), label: { he: 'ממתין לאישורי', en: 'Pending' }, badgeTargetScreens: ['school_head_approvals'] },
    committees,
    thesisExam,
  ]),
  group('students', '🧑‍🎓', STUDENTS, [
    { key: 'students', icon: '🧑‍🎓', href: schoolHead('students'), label: { he: 'רשימת סטודנטים', en: 'Students List' } },
    { key: 'grades', icon: '🏅', href: schoolHead('grades'), label: { he: 'ציונים מאושרים', en: 'Approved Grades' } },
  ]),
  group('followUp', '⏳', { he: 'מעקב', en: 'Follow-up' }, [
    { key: 'stuck', icon: '🐢', href: schoolHead('stuck'), label: { he: 'תקועים', en: 'Stuck' } },
    records('school_head'),
  ]),
  single({ key: 'examiners', icon: '⚖️', href: schoolHead('examiners'), label: { he: 'עומס בוחנים', en: 'Examiners' } }),
  single(staffRanks),
];

// ── supervisor / secondary_supervisor ───────────────────────────────────────
const supervisor = (tab: string) => `/supervisor/dashboard?tab=${tab}`;
const SUPERVISOR: NavEntry[] = [
  group('projects', '📁', { he: 'הפרויקטים שלי', en: 'My Projects' }, [
    { key: 'projects', icon: '📁', href: supervisor('projects'), isHome: true, label: PROJECTS, badgeTargetScreens: ['supervisor_projects'] },
    { key: 'grading', icon: '✏️', href: supervisor('grading'), label: { he: 'מתן ציונים', en: 'Grading' } },
    { key: 'recommend', icon: '🧑‍🏫', href: supervisor('recommend'), label: { he: 'המלצת בוחנים', en: 'Recommend Examiners' } },
    records('supervisor'),
  ]),
  single({ key: 'applications', icon: '📨', href: supervisor('applications'), label: { he: 'מועמדויות', en: 'Applications' }, badgeTargetScreens: ['supervisor_applications'] }),
  group('approvals', '✅', APPROVALS, [
    { key: 'signoffs', icon: '✅', href: supervisor('signoffs'), label: SIGNOFFS, badgeTargetScreens: ['supervisor_signoffs'] },
    thesisExam,
    supervisorCommittees,
    relayTasks,
  ]),
];

/** Every entry defined for `role`, before anything conditional is hidden.
 *  Roles with short menus (dean, examiner, student, …) stay ungrouped. */
export function roleNavCatalogue(role: string): NavEntry[] {
  switch (role) {
    case 'system_admin': return ADMIN;
    case 'administrative_secretary': return ADMINISTRATIVE_COORDINATOR;
    case 'coordinator': return COORDINATOR;
    case 'faculty_admin': return FACULTY_ADMIN;
    case 'grad_school_head': return GRAD_SCHOOL_HEAD;
    case 'program_head': return PROGRAM_HEAD;
    case 'school_head': return SCHOOL_HEAD;
    case 'supervisor':
    case 'secondary_supervisor': return SUPERVISOR;
    case 'dean': return [single(committees), single(thesisExam), single(staffRanks), single(records('dean'))];
    case 'division_head': return [single(committees), single(thesisExam), single(staffRanks)];
    default: return [single(thesisExam)];
  }
}

/** The menu this user sees: hidden screens dropped, and an entry left with a
 *  single screen shown under that screen's own name. */
export function roleNav(role: string, ctx: NavContext): NavEntry[] {
  return roleNavCatalogue(role).flatMap((entry) => {
    const tabs = entry.tabs.filter((t) => !t.visible || t.visible(ctx));
    if (!tabs.some((t) => !t.isAction)) return [];
    return [tabs.length === 1 ? single(tabs[0]) : { ...entry, tabs }];
  });
}

/** An address split into its path and query values. */
export function parseHref(href: string): { path: string; params: Record<string, string> } {
  const [path, query = ''] = href.split('?');
  const params: Record<string, string> = {};
  query.split('&').filter(Boolean).forEach((pair) => {
    const [k, v = ''] = pair.split('=');
    params[k] = v;
  });
  return { path, params };
}

/** Is `href` on the route named `routeName`? Expo Router names a route
 *  relative to its own navigator ('coordinator/home', but 'panel' inside
 *  app/admin), so this compares path endings. */
export function isOnRoute(href: string, routeName: string): boolean {
  return parseHref(href).path.toLowerCase().endsWith(`/${routeName.toLowerCase()}`);
}

/** The open screen and the menu entry it belongs to, if any. */
export function findActive(
  nav: NavEntry[], routeName: string, tab: string | undefined,
): { entry: NavEntry; leaf: NavLeaf } | undefined {
  const here = nav.flatMap((entry) => entry.tabs
    .filter((leaf) => !leaf.isAction && isOnRoute(leaf.href, routeName))
    .map((leaf) => ({ entry, leaf })));
  return here.find(({ leaf }) => {
    const want = parseHref(leaf.href).params.tab;
    return !want || want === tab;
  }) ?? here.find(({ leaf }) => leaf.isHome);
}
