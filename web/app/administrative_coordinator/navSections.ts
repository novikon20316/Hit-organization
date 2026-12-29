// app/administrative_coordinator/navSections.ts
// The administrative_secretary sidebar's nav content, pulled out of
// layout.tsx into this leaf module so app/coordinator/layout.tsx can import
// it too (for an administrative_secretary who lands on /coordinator/home,
// a route she shares with coordinator/system_admin — see that file's own
// comment) without a layout-to-layout circular import.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';
import { withinCoordinatorScope, CS_MASTERS_SCOPE } from '@/lib/permissions';
import { navGroup } from '@/lib/navGroups';

export const ADMINISTRATIVE_COORDINATOR_NAV_SECTIONS: SidebarSection[] = [
  {
    title: { he: 'ניווט', en: 'Navigation' },
    items: [
      {
        key: 'home',
        icon: '🏠',
        href: '/administrative_coordinator/dashboard',
        label: { he: 'בית', en: 'Home' },
        description: {
          he: 'לוח הבקרה שלך — תמונת מצב של כל מה שדורש את תשומת ליבך כרגע.',
          en: "Your dashboard — a snapshot of everything that needs your attention right now.",
        },
        isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && (!sp.get('tab') || sp.get('tab') === 'groups'),
      },
      navGroup({
        key: 'group_students',
        icon: '🧑‍🎓',
        label: { he: 'סטודנטים', en: 'Students' },
        description: {
          he: 'כל הסטודנטים שבתחום האחריות שלך — דוח התקדמות, רשימת משתמשים ואיפוס סיסמה.',
          en: 'Every student in your scope — the progress report, the user list and password resets.',
        },
        tabs: [
          {
            key: 'students',
            icon: '🧑‍🎓',
            href: '/administrative_coordinator/dashboard?tab=students',
            label: { he: 'דוח סטודנטים', en: 'Students Report' },
            description: {
              he: 'דוח על כל סטודנט והסטטוס וההתקדמות הנוכחיים שלו.',
              en: 'A report of every student and their current status and progress.',
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'students',
          },
          {
            key: 'signupRequests',
            icon: '🆕',
            href: '/administrative_coordinator/signup-requests',
            label: { he: 'בקשות הרשמה', en: 'Signup Requests' },
            description: {
              he: 'סטודנטים שנרשמו ואינם ברשימת הסטודנטים המאושרים — אישור או דחייה.',
              en: 'Students who signed up without being on the approved students list — approve or reject.',
            },
            isActive: (pathname) => pathname === '/administrative_coordinator/signup-requests',
            badgeTargetScreens: ['signup_requests'],
          },
          {
            key: 'users',
            icon: '👥',
            href: '/administrative_coordinator/dashboard?tab=users',
            label: { he: 'משתמשים', en: 'Users' },
            description: {
              he: 'רשימת הסטודנטים בתחום האחריות שלך, כולל איפוס סיסמה.',
              en: 'The students in your scope, including password reset.',
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'users',
          },
          {
            key: 'ungraded',
            icon: '📝',
            href: '/administrative_coordinator/dashboard?tab=ungraded',
            label: { he: 'סטודנטים ללא ציון ממוצע', en: 'Students Without a Grade Average' },
            description: {
              he: 'סטודנטים שעדיין אין להם ציון ממוצע מחושב — סקור או טפל בהם כאן.',
              en: "Students who don't yet have a computed grade average — review or resolve them here.",
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'ungraded',
            // This tab only ever shows computer_science master's students (see
            // UngradedCsMastersTab.tsx) — an administrative coordinator scoped to
            // a different faculty/major (e.g. data_science) has no business with
            // that population, so the link itself must not be dangled in front
            // of them. Mirrors the same CS_MASTERS_SCOPE check the page itself
            // re-verifies before rendering the tab.
            visible: (userData) => withinCoordinatorScope(userData, CS_MASTERS_SCOPE),
          },
        ],
      }),
      navGroup({
        key: 'group_approvals',
        icon: '✅',
        label: { he: 'אישורים', en: 'Approvals' },
        description: {
          he: 'כל מה שממתין להחלטה או לטיפול שלך: ציונים סופיים, החלפת חבר ועדה, טפסי סיום והחלטות להעברה.',
          en: 'Everything waiting on you: final grades, committee replacements, closing forms and decisions to relay.',
        },
        tabs: [
          {
            key: 'overrides',
            icon: '✅',
            href: '/administrative_coordinator/dashboard?tab=overrides',
            label: { he: 'אישור ציונים סופיים', en: 'Final Grade Approvals' },
            description: {
              he: 'ציונים סופיים הממתינים לאישורך לפני העברתם למכלול.',
              en: 'Final grades waiting for your approval before they get transferred to Maklol.',
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'overrides',
            badgeTargetScreens: ['admin_coordinator_overrides'],
          },
          {
            key: 'committeeConflicts',
            icon: '🔁',
            href: '/administrative_coordinator/dashboard?tab=committeeConflicts',
            label: { he: 'החלפת חבר ועדה', en: 'Replace Committee Member' },
            description: {
              he: 'פרויקטים בהם המנחה הוא גם חבר בוועדה שתבחן אותו — יש להחליף אותו.',
              en: "Projects where the supervisor is also on the committee reviewing them — replace them.",
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'committeeConflicts',
            badgeTargetScreens: ['admin_coordinator_committee_conflicts'],
            // Only makes sense for a coordinator narrowed to a specific major —
            // a whole-faculty coordinator has no single committee this scopes
            // its conflict list to. Mirrors the page's own re-check.
            visible: (userData) => (userData?.coordinatorScopes ?? []).some((s: { major?: string }) => s.major),
          },
          {
            key: 'thesisClosingForms',
            icon: '📄',
            href: '/thesis-closing-form',
            label: { he: 'טפסי מעקב בסיום תזה', en: 'Thesis Closing Forms' },
            description: {
              he: 'טפסי הסיכום שמנחי התזה בהנדסת חשמל מילאו וחתמו לאחר האישור הסופי של הציון.',
              en: 'The closing forms Electrical Engineering thesis supervisors filled in and signed after the final grade approval.',
            },
            isActive: (pathname) => pathname === '/thesis-closing-form',
            badgeTargetScreens: ['thesis_closing_form'],
            // Only the Electrical M.Sc. thesis has this form.
            visible: (userData) => withinCoordinatorScope(userData, { facultyId: 'electrical', major: 'electrical_engineering', degreeLevel: 'masters', processType: 'thesis' }),
          },
          {
            key: 'relay_tasks',
            icon: '📨',
            href: '/relay-tasks',
            label: { he: 'החלטות להעברה', en: 'Decisions to Relay' },
            description: {
              he: 'החלטות ועדה שעלייך להעביר לסטודנט/ית.',
              en: "Committee decisions you're responsible for passing on to the student.",
            },
            isActive: (pathname) => pathname === '/relay-tasks',
            // Only shown once the committee has actually routed a decision to
            // this user — see NotificationsContext.tsx's live relayTasks
            // listener. Hidden otherwise, not just empty, so staff who've never
            // been picked don't see a menu item for a feature that doesn't
            // apply to them.
            visible: (_userData, live) => live.hasOpenRelayTasks,
          },
        ],
      }),
      navGroup({
        key: 'group_defenses',
        icon: '🎓',
        label: { he: 'הגנות וסמינרים', en: 'Defenses & Seminars' },
        description: {
          he: 'הקצאת בוחנים וקביעת מועדים להגנות, לסמינרים ולבחינות תזה.',
          en: 'Assign examiners and set dates for defenses, seminars and thesis exams.',
        },
        tabs: [
          {
            key: 'defenses',
            icon: '🎓',
            // The Defenses tab is shared with the coordinator (/coordinator/home —
            // administrative_secretary is one of its roles; see that file's
            // COORDINATOR_ROLES). A project lands here once its student has
            // finished every milestone before the defense.
            href: '/coordinator/home?tab=defense',
            label: { he: 'הגנות', en: 'Defenses' },
            description: {
              he: 'סטודנטים שהגיעו לאבן הדרך האחרונה — הקצאת בוחנים, קביעת מועד הגנה ופרטי ההגנה.',
              en: 'Students who reached the last milestone — assign examiners, set the defense date and its details.',
            },
            isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'defense',
          },
          {
            key: 'seminars',
            icon: '🎤',
            href: '/administrative_coordinator/dashboard?tab=seminars',
            label: { he: 'סמינרים', en: 'Seminars' },
            description: {
              he: 'לוח הסמינרים — קביעת מועד לסטודנטים שהמנחה אישר ואישור ביצוע הסמינר.',
              en: 'The seminar calendar — set dates for students their supervisor approved, and confirm the seminar took place.',
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'seminars',
            badgeTargetScreens: ['admin_coordinator_seminars'],
            // Only Computer Science has seminar milestones so far (the template's
            // seminarScheduling flag). Mirrors the page's own re-check.
            visible: (userData) => withinCoordinatorScope(userData, CS_MASTERS_SCOPE),
          },
          {
            key: 'thesis_exam',
            icon: '🎓',
            href: '/thesis-exam',
            label: { he: 'בחינת תזה', en: 'Thesis Exam' },
            description: {
              he: 'מינוי בוחנים, בחירת תאריכים, אישורים וטופס הבחינה.',
              en: 'Examiner nomination, date picking, approvals and the exam form.',
            },
            isActive: (pathname: string) => pathname === '/thesis-exam',
            badgeTargetScreens: ['thesis_exam'],
            // Only for people taking part in a CS thesis exam (NotificationsContext).
            visible: (_userData, live) => live.hasThesisExams,
          },
        ],
      }),
      navGroup({
        key: 'group_followUp',
        icon: '📁',
        label: { he: 'מעקב פרויקטים', en: 'Project Follow-up' },
        description: {
          he: 'אבני דרך שנתקעו, וארכיון קבוע של כל הפרויקטים.',
          en: 'Milestones that got stuck, and the permanent archive of every project.',
        },
        tabs: [
          {
            key: 'stuck_milestones',
            icon: '⏳',
            href: '/stuck-milestones',
            label: { he: 'אבני דרך תקועות', en: 'Stuck Milestones' },
            description: {
              he: 'אבני דרך שממתינות בשלב אחד יותר מהמגבלה שנקבעה — שלחו תזכורת לגורם המעכב.',
              en: 'Milestones waiting on one step longer than their limit — remind whoever is holding them up.',
            },
            isActive: (pathname) => pathname === '/stuck-milestones',
            badgeTargetScreens: ['stuck_milestones'],
          },
          {
            key: 'records',
            icon: '📜',
            href: '/administrative_coordinator/records',
            label: { he: 'רישומי פרויקטים', en: 'Project Records' },
            description: {
              he: 'ארכיון קבוע לחיפוש של כל פרויקט שטופל.',
              en: 'A permanent, searchable archive of every handled project.',
            },
            isActive: (pathname) => pathname.startsWith('/administrative_coordinator/records'),
          },
        ],
      }),
      navGroup({
        key: 'group_supervisorsExaminers',
        icon: '🧑‍🏫',
        label: { he: 'מנחים ובוחנים', en: 'Supervisors & Examiners' },
        description: {
          he: 'כשירות ונקודות זכות של מנחים, ופרטי התשלום של בוחנים חיצוניים.',
          en: 'Supervisor qualification and credit points, and external examiners’ payment details.',
        },
        tabs: [
          {
            key: 'standardSupervisors',
            icon: '🧑‍🏫',
            href: '/administrative_coordinator/standard-supervisors',
            label: { he: 'מנחה סטנדרטי', en: 'Standard Supervisor' },
            description: {
              he: 'סימון אילו מנחים כשירים לפתוח פרויקט גמר/תזה בעצמם, ללא מנחה נוסף.',
              en: 'Mark which supervisors are qualified to open a final project/thesis alone, without a co-supervisor.',
            },
            isActive: (pathname) => pathname === '/administrative_coordinator/standard-supervisors',
          },
          {
            key: 'staffRanks',
            icon: '🎖️',
            href: '/staff-ranks',
            label: { he: 'תארים ודרגות', en: 'Titles & Ranks' },
            description: {
              he: 'צפייה ועריכה של התואר והדרגה של המנחים בפקולטה.',
              en: 'View and edit the title and rank of the faculty’s supervisors.',
            },
            isActive: (pathname) => pathname === '/staff-ranks',
          },
          {
            key: 'creditPoints',
            icon: '💰',
            href: '/administrative_coordinator/credit-points',
            label: { he: 'נקודות זכות למנחים', en: 'Supervisor Credit Points' },
            description: {
              he: 'מפתח נקודות התשלום למנחים לכל פקולטה וסוג פרויקט, וסך הנקודות שצבר כל מנחה.',
              en: 'The per-faculty/category supervisor payment-point key, and each supervisor’s accrued points.',
            },
            isActive: (pathname) => pathname === '/administrative_coordinator/credit-points',
          },
          {
            key: 'externalExaminers',
            icon: '🧾',
            href: '/administrative_coordinator/external-examiners',
            label: { he: 'פרטי בוחנים חיצוניים', en: 'External Examiners Info' },
            description: {
              he: 'פרטי הבוחנים החיצוניים, הערכותיהם ומסמכי התשלום שלהם — לרבות פרטי חשבון בנק חסויים.',
              en: 'External examiners’ details, evaluations, and payment documents — including confidential bank details.',
            },
            isActive: (pathname) => pathname === '/administrative_coordinator/external-examiners',
          },
        ],
      }),
      navGroup({
        key: 'group_reports',
        icon: '📈',
        label: { he: 'דוחות', en: 'Reports' },
        description: {
          he: 'הפקת דוחות מפורטים ונתונים מצטברים.',
          en: 'Detailed reports and aggregate numbers.',
        },
        tabs: [
          {
            key: 'reports',
            icon: '📈',
            href: '/reports',
            label: { he: 'דוחות', en: 'Reports' },
            description: {
              he: 'הפק וייצא דוחות מפורטים על פרויקטים, סטודנטים וציונים.',
              en: 'Generate and export detailed reports across projects, students, and grades.',
            },
            isActive: (pathname) => pathname === '/reports',
          },
          {
            key: 'statistics',
            icon: '🧮',
            href: '/administrative_coordinator/dashboard?tab=statistics',
            label: { he: 'סטטיסטיקות', en: 'Statistics' },
            description: {
              he: 'נתונים מצטברים על סטודנטים, מתן ציונים ואישורים.',
              en: 'Aggregate numbers on students, grading, and approvals.',
            },
            isActive: (pathname, sp) => pathname === '/administrative_coordinator/dashboard' && sp.get('tab') === 'statistics',
          },
        ],
      }),
      navGroup({
        key: 'group_settings',
        icon: '⚙️',
        label: { he: 'הגדרות', en: 'Settings' },
        description: {
          he: 'תבניות התהליך ושנת הלימודים.',
          en: 'Process templates and the academic year.',
        },
        tabs: [
          {
            key: 'workflowTemplates',
            icon: '🧬',
            href: '/workflow-templates',
            label: { he: 'תבניות תהליך', en: 'Process Templates' },
            description: {
              he: 'שרשראות אבני הדרך והאישורים שבהן פרויקטים מתנהלים — ערוך אותן כאן.',
              en: 'The milestone/approval chains projects follow — edit them here.',
            },
            isActive: (pathname) => pathname === '/workflow-templates',
          },
          {
            key: 'academicYear',
            icon: '🎓',
            href: '/academic-year',
            label: { he: 'שנת לימודים', en: 'Academic Year' },
            description: {
              he: 'הגדר את שנת הלימודים הנוכחית ואת התאריכים המרכזיים שלה.',
              en: 'Configure the current academic year and its key dates.',
            },
            isActive: (pathname) => pathname === '/academic-year',
          },
        ],
      }),
    ],
  },
];
