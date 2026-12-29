// app/admin/navConfig.ts
// system_admin's sidebar nav content, extracted out of layout.tsx so it can
// also be reused by app/workflow-templates/layout.tsx (a route shared across
// several roles, not nested under /admin/ — see that file's own comment) —
// a system_admin visiting it should still see their normal sidebar instead
// of losing it just because the page happens to live outside /admin/*.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';
import { navGroup } from '@/lib/navGroups';

export const ADMIN_NAV_SECTIONS: SidebarSection[] = [
  {
    title: { he: 'ניווט', en: 'Navigation' },
    items: [
      navGroup({
        key: 'group_home',
        icon: '🏠',
        label: { he: 'בית', en: 'Home' },
        tabs: [
          {
            key: 'overview',
            icon: '📊',
            href: '/admin/panel',
            label: { he: 'סקירה', en: 'Dashboard' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && (!sp.get('tab') || sp.get('tab') === 'overview'),
          },
          {
            key: 'statistics',
            icon: '🧮',
            href: '/admin/panel?tab=statistics',
            label: { he: 'סטטיסטיקות', en: 'Statistics' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'statistics',
          },
          {
            key: 'academicCalendar',
            icon: '📅',
            href: '/admin/panel?modal=academicCalendar',
            label: { he: 'לוח שנה', en: 'Academic Calendar' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('modal') === 'academicCalendar',
          },
          {
            key: 'maintenance',
            icon: '🛠️',
            href: '/admin/panel?modal=maintenance',
            label: { he: 'תחזוקה', en: 'Maintenance' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('modal') === 'maintenance',
          },
        ],
      }),
      navGroup({
        key: 'group_people',
        icon: '👥',
        label: { he: 'אנשים', en: 'People' },
        tabs: [
          {
            key: 'users',
            icon: '👥',
            href: '/admin/panel?tab=users',
            label: { he: 'ניהול משתמשים', en: 'User Management' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'users',
          },
          {
            key: 'bulkPermissions',
            icon: '🛡️',
            href: '/bulk-permissions',
            label: { he: 'הרשאות מרוכזות', en: 'Bulk Permissions' },
            isActive: (pathname) => pathname === '/bulk-permissions',
          },
          {
            key: 'staffRanks',
            icon: '🎖️',
            href: '/staff-ranks',
            label: { he: 'תארים ודרגות', en: 'Titles & Ranks' },
            isActive: (pathname) => pathname === '/staff-ranks',
          },
          {
            key: 'standardSupervisors',
            icon: '🧑‍🏫',
            href: '/administrative_coordinator/standard-supervisors',
            label: { he: 'מנחה סטנדרטי', en: 'Standard Supervisor' },
            isActive: (pathname) => pathname === '/administrative_coordinator/standard-supervisors',
          },
          {
            key: 'creditPoints',
            icon: '💰',
            href: '/administrative_coordinator/credit-points',
            label: { he: 'נקודות זכות למנחים', en: 'Supervisor Credit Points' },
            isActive: (pathname) => pathname === '/administrative_coordinator/credit-points',
          },
          {
            key: 'externalExaminers',
            icon: '🧾',
            href: '/administrative_coordinator/external-examiners',
            label: { he: 'פרטי בוחנים חיצוניים', en: 'External Examiners Info' },
            isActive: (pathname) => pathname === '/administrative_coordinator/external-examiners',
          },
          {
            key: 'bulkImport',
            icon: '📥',
            href: '/admin/panel?tab=users&modal=bulkImport',
            label: { he: 'ייבוא/ייצוא', en: 'Import/Export' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('modal') === 'bulkImport',
          },
        ],
      }),
      navGroup({
        key: 'group_students',
        icon: '🧑‍🎓',
        label: { he: 'סטודנטים ודוחות', en: 'Students & Reports' },
        tabs: [
          {
            key: 'studentsReport',
            icon: '📊',
            href: '/administrative_coordinator/dashboard?tab=students',
            label: { he: 'דוח סטודנטים', en: 'Students Report' },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'students',
          },
          {
            key: 'signupRequests',
            icon: '🆕',
            href: '/administrative_coordinator/signup-requests',
            label: { he: 'בקשות הרשמה', en: 'Signup Requests' },
            isActive: (pathname) => pathname === '/administrative_coordinator/signup-requests',
            badgeTargetScreens: ['signup_requests'],
          },
          {
            key: 'studentRoster',
            icon: '📋',
            href: '/admin/panel?tab=studentRoster',
            label: { he: 'רשימת סטודנטים', en: 'Student Roster' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'studentRoster',
          },
          {
            key: 'reports',
            icon: '📈',
            href: '/reports',
            label: { he: 'דוחות', en: 'Reports' },
            isActive: (pathname) => pathname === '/reports',
          },
          {
            key: 'studentStatuses',
            icon: '🏷️',
            href: '/admin/panel?tab=studentRoster&modal=studentStatuses',
            label: { he: 'סטטוסי סטודנטים', en: 'Student Statuses' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('modal') === 'studentStatuses',
          },
        ],
      }),
      navGroup({
        key: 'group_projects',
        icon: '📁',
        label: { he: 'פרויקטים', en: 'Projects' },
        tabs: [
          {
            key: 'projects',
            icon: '📁',
            href: '/admin/panel?tab=projects',
            label: { he: 'פרויקטים', en: 'Projects' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'projects',
          },
          {
            key: 'milestones',
            icon: '🏁',
            href: '/admin/panel?tab=milestones',
            label: { he: 'אבני דרך', en: 'Milestones' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'milestones',
            badgeTargetScreens: ['admin_panel_milestones'],
          },
          {
            key: 'records',
            icon: '📜',
            href: '/admin/records',
            label: { he: 'רישומי פרויקטים', en: 'Project Records' },
            isActive: (pathname) => pathname.startsWith('/admin/records'),
          },
          {
            key: 'archived',
            icon: '🗄️',
            href: '/admin/panel?tab=archived',
            label: { he: 'ארכיון', en: 'Archived' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'archived',
          },
        ],
      }),
      navGroup({
        key: 'group_approvals',
        icon: '✅',
        label: { he: 'אישורים ומעקב', en: 'Approvals & Follow-up' },
        tabs: [
          {
            key: 'signoffs',
            icon: '✅',
            href: '/admin/panel?tab=signoffs',
            label: { he: 'ממתין לאישור ציונים ובוחנים', en: 'Awaiting Grade/Examiner Approval' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'signoffs',
            badgeTargetScreens: ['admin_panel_signoffs'],
          },
          {
            key: 'stuck_milestones',
            icon: '⏳',
            href: '/stuck-milestones',
            label: { he: 'אבני דרך תקועות', en: 'Stuck Milestones' },
            isActive: (pathname) => pathname === '/stuck-milestones',
            badgeTargetScreens: ['stuck_milestones'],
          },
          {
            key: 'committees',
            icon: '🧑‍⚖️',
            href: '/committees',
            label: { he: 'ועדות', en: 'Committees' },
            isActive: (pathname) => pathname === '/committees',
            badgeTargetScreens: ['committees'],
          },
          {
            key: 'defenseAccess',
            icon: '🔑',
            href: '/admin/panel?tab=defenseAccess',
            label: { he: 'גישת הגנה', en: 'Defense Access' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'defenseAccess',
          },
          {
            key: 'decisionRelay',
            icon: '📨',
            href: '/admin/panel?tab=signoffs&modal=decisionRelay',
            label: { he: 'העברת החלטות ועדה', en: 'Committee Decision Relay' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('modal') === 'decisionRelay',
          },
        ],
      }),
      navGroup({
        key: 'group_settings',
        icon: '⚙️',
        label: { he: 'הגדרות', en: 'Settings' },
        tabs: [
          {
            key: 'workflowTemplates',
            icon: '🧬',
            href: '/workflow-templates',
            label: { he: 'תבניות תהליך', en: 'Process Templates' },
            isActive: (pathname) => pathname.startsWith('/workflow-templates'),
          },
          {
            key: 'stuck_limits',
            icon: '⏱️',
            href: '/admin/stuck-limits',
            label: { he: 'מגבלות זמן לאבני דרך', en: 'Milestone Time Limits' },
            isActive: (pathname) => pathname === '/admin/stuck-limits',
          },
          {
            key: 'academicYear',
            icon: '🎓',
            href: '/academic-year',
            label: { he: 'שנת לימודים', en: 'Academic Year' },
            isActive: (pathname) => pathname === '/academic-year',
          },
          {
            key: 'infoFiles',
            icon: '📄',
            href: '/info-files',
            label: { he: 'מסמכי מידע', en: 'Info Files' },
            isActive: (pathname) => pathname === '/info-files',
          },
        ],
      }),
      navGroup({
        key: 'group_system',
        icon: '💓',
        label: { he: 'מערכת', en: 'System' },
        tabs: [
          {
            key: 'health',
            icon: '💓',
            href: '/admin/live-transportation',
            label: { he: 'בריאות המערכת', en: 'System Health' },
            isActive: (pathname) => pathname === '/admin/live-transportation',
          },
          {
            key: 'menuUsage',
            icon: '📈',
            href: '/admin/menu-usage',
            label: { he: 'שימוש בתפריטים', en: 'Menu Usage' },
            isActive: (pathname) => pathname === '/admin/menu-usage',
          },
          {
            key: 'recovery',
            icon: '🛟',
            href: '/admin/recovery',
            label: { he: 'גיבוי ושחזור', en: 'Backup & Recovery' },
            isActive: (pathname) => pathname === '/admin/recovery',
          },
          {
            key: 'feedback',
            icon: '💬',
            href: '/admin/panel?tab=feedback',
            label: { he: 'משוב', en: 'Feedback' },
            isActive: (pathname, sp) => pathname === '/admin/panel' && sp.get('tab') === 'feedback',
            badgeTargetScreens: ['admin_panel_feedback'],
          },
        ],
      }),
      // Every one of these pages' own role guard already lists system_admin
      // alongside its primary role (useRequireRole doesn't auto-bypass for
      // system_admin the way hasPermission() does) — without this group they
      // are reachable only by typing the URL from memory.
      navGroup({
        key: 'group_roleDashboards',
        icon: '🏛️',
        label: { he: 'לוחות תפקידים', en: 'Role Dashboards' },
        tabs: [
          {
            key: 'facultyAdminDashboard',
            icon: '🏛️',
            href: '/faculty_admin/dashboard',
            label: { he: 'לוח מנהל/ת פקולטה', en: 'Faculty Admin Dashboard' },
            isActive: (pathname) => pathname === '/faculty_admin/dashboard',
          },
          {
            key: 'facultyAdminTemplates',
            icon: '🧬',
            href: '/faculty_admin/templates',
            label: { he: 'תבניות מנהל/ת פקולטה', en: 'Faculty Admin Templates' },
            isActive: (pathname) => pathname === '/faculty_admin/templates',
          },
          {
            key: 'coordinatorHome',
            icon: '🧑‍💼',
            href: '/coordinator/home',
            label: { he: 'לוח רכז/ת', en: 'Coordinator Dashboard' },
            isActive: (pathname) => pathname === '/coordinator/home',
          },
          {
            key: 'programHead',
            icon: '🧑‍🏫',
            href: '/program_head/dashboard',
            label: { he: 'לוח ראש תוכנית', en: 'Program Head Dashboard' },
            isActive: (pathname) => pathname === '/program_head/dashboard',
          },
          {
            key: 'gradSchoolHeadDashboard',
            icon: '🎓',
            href: '/grad_school_head/dashboard',
            label: { he: 'לוח ראש בית ספר ללימודים מתקדמים', en: 'Grad School Head Dashboard' },
            isActive: (pathname) => pathname === '/grad_school_head/dashboard',
          },
          {
            key: 'schoolHeadDashboard',
            icon: '🏫',
            href: '/school_head/dashboard',
            label: { he: 'לוח ראש בית ספר', en: 'School Head Dashboard' },
            isActive: (pathname) => pathname === '/school_head/dashboard',
          },
          {
            key: 'divisionHeadDashboard',
            icon: '🏢',
            href: '/division_head/dashboard',
            label: { he: 'לוח ראש חטיבה', en: 'Division Head Dashboard' },
            isActive: (pathname) => pathname === '/division_head/dashboard',
          },
          {
            key: 'deanDashboard',
            icon: '🏫',
            href: '/dean/dashboard',
            label: { he: 'לוח דיקן/ית', en: 'Dean Dashboard' },
            isActive: (pathname) => pathname === '/dean/dashboard',
          },
          {
            key: 'examinerHome',
            icon: '🧑‍⚖️',
            href: '/examinor/home',
            label: { he: 'לוח בוחן/ת פנימי/ת', en: 'Internal Examiner Dashboard' },
            isActive: (pathname) => pathname === '/examinor/home',
          },
        ],
      }),
    ],
  },
];
