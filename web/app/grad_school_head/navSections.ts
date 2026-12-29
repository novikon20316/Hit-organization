// app/grad_school_head/navSections.ts
// The grad_school_head sidebar's nav content, pulled out of layout.tsx into
// this leaf module so lib/roleChrome.ts can import it too (for any route
// where the signed-in user's activeRole is grad_school_head, not just this
// role's own /grad_school_head/* tree) without a layout-to-layout circular
// import — same split as app/coordinator/navSections.ts.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';
import { withinCoordinatorScope, CS_MASTERS_SCOPE } from '@/lib/permissions';
import { navGroup } from '@/lib/navGroups';

export const GRAD_SCHOOL_HEAD_NAV_SECTIONS: SidebarSection[] = [
  {
    title: { he: 'ניווט', en: 'Navigation' },
    items: [
      navGroup({
        key: 'group_home',
        icon: '🏠',
        label: { he: 'בית', en: 'Home' },
        description: {
          he: 'תמונת מצב של כל מה שדורש את תשומת ליבך, ופרסום פרויקט חדש.',
          en: 'A snapshot of everything that needs your attention, plus posting a new project.',
        },
        tabs: [
          {
            key: 'overview',
            icon: '📊',
            href: '/grad_school_head/dashboard',
            label: { he: 'סקירה כללית', en: 'Overview' },
            description: {
              he: 'תמונת מצב חוצת-פקולטות של כל מה שדורש את תשומת ליבך כרגע.',
              en: 'A cross-faculty snapshot of everything that needs your attention right now.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && (!sp.get('tab') || sp.get('tab') === 'overview'),
          },
          {
            key: 'newProject',
            icon: '📁',
            href: '/grad_school_head/dashboard?modal=newProject',
            label: { he: 'פרסום פרויקט חדש', en: 'Post New Project' },
            isAction: true,
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('modal') === 'newProject',
          },
        ],
      }),
      navGroup({
        key: 'group_approvals',
        icon: '✅',
        label: { he: 'אישורים', en: 'Approvals' },
        description: {
          he: 'החלטות, ועדות ובחינות תזה הממתינות לך.',
          en: 'Decisions, committees and thesis exams waiting on you.',
        },
        tabs: [
          {
            key: 'approvals',
            icon: '✅',
            href: '/grad_school_head/dashboard?tab=approvals',
            label: { he: 'ממתין לאישורי', en: 'Approvals' },
            description: {
              he: 'החלטות הממתינות לך ברמת בית הספר ללימודי מוסמך — מנחים, בוחנים, הצעות וציונים.',
              en: 'Decisions waiting on you at the grad-school level — supervisors, examiners, proposals, and grades.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'approvals',
            badgeTargetScreens: ['grad_school_head_approvals'],
          },
          {
            key: 'committees',
            icon: '🧑‍⚖️',
            href: '/committees',
            label: { he: 'ועדות', en: 'Committees' },
            description: {
              he: 'ועדות שאתה חבר/ה בהן, וסקירות הממתינות לך.',
              en: "Committees you're a member of, and any reviews waiting on you.",
            },
            isActive: (pathname) => pathname === '/committees',
            // Shown to every coordinator-and-above role (not gated on
            // membership), with a badge for new review requests — see
            // committeeReviewController.ts's onEnterCommitteeStage.
            badgeTargetScreens: ['committees'],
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
        key: 'group_students',
        icon: '🧑‍🎓',
        label: { he: 'סטודנטים', en: 'Students' },
        description: {
          he: 'רשימת הסטודנטים והציונים שאושרו.',
          en: 'The students list and their approved grades.',
        },
        tabs: [
          {
            key: 'students',
            icon: '🎓',
            href: '/grad_school_head/dashboard?tab=students',
            label: { he: 'רשימת סטודנטים', en: 'Students List' },
            description: {
              he: 'רשימה מלאה של הסטודנטים בכל הפקולטות.',
              en: 'The full list of students across every faculty.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'students',
          },
          {
            key: 'supervisors',
            icon: '👨‍🏫',
            href: '/grad_school_head/dashboard?tab=supervisors',
            label: { he: 'רשימת מנחים', en: 'Supervisors List' },
            description: {
              he: 'כל המנחים: מי מנחה כעת ומי בעבר, כמה ואת מי.',
              en: 'Every supervisor: who supervises now or before, how many and whom.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'supervisors',
          },
          {
            key: 'grades',
            icon: '🎓',
            href: '/grad_school_head/dashboard?tab=grades',
            label: { he: 'ציונים מאושרים', en: 'Approved Grades' },
            description: {
              he: 'ציונים סופיים שהשלימו את תהליך האישור ברמת בית הספר ללימודי מוסמך.',
              en: 'Final grades that have completed grad-school approval.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'grades',
          },
          {
            key: 'ungraded',
            icon: '📝',
            href: '/grad_school_head/dashboard?tab=ungraded',
            label: { he: 'סטודנטים ללא ציון ממוצע', en: 'Students Without a Grade Average' },
            description: {
              he: 'סטודנטים ללא ציון ממוצע מחושב — סקור או טפל בהם כאן.',
              en: 'Students without a computed grade average — review or resolve them here.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'ungraded',
            // Only ever lists computer_science master's students (see
            // UngradedCsMastersTab.tsx) — a grad_school_head not scoped to that
            // population (e.g. a different faculty) shouldn't see the link.
            // Mirrors the CS_MASTERS_SCOPE check the page itself re-verifies.
            visible: (userData) => withinCoordinatorScope(userData, CS_MASTERS_SCOPE),
          },
        ],
      }),
      navGroup({
        key: 'group_followUp',
        icon: '⏳',
        label: { he: 'מעקב', en: 'Follow-up' },
        description: {
          he: 'סטודנטים ואבני דרך שנתקעו, וארכיון הפרויקטים.',
          en: 'Stuck students and milestones, and the project archive.',
        },
        tabs: [
          {
            key: 'stuck',
            icon: '🚧',
            href: '/grad_school_head/dashboard?tab=stuck',
            label: { he: 'סטודנטים תקועים', en: 'Stuck Students' },
            description: {
              he: 'פרויקטים שנתקעו ללא התקדמות לאחרונה, בכל הפקולטות.',
              en: 'Projects that have stalled with no recent progress, across every faculty.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'stuck',
          },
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
            href: '/grad_school_head/records',
            label: { he: 'רישומי פרויקטים', en: 'Project Records' },
            description: {
              he: 'ארכיון קבוע לחיפוש של כל פרויקט בכל הפקולטות.',
              en: 'A permanent, searchable archive of every project across every faculty.',
            },
            isActive: (pathname) => pathname.startsWith('/grad_school_head/records'),
          },
        ],
      }),
      navGroup({
        key: 'group_staff',
        icon: '🧑‍🏫',
        label: { he: 'סגל ובוחנים', en: 'Staff & Examiners' },
        description: {
          he: 'חשבונות הסגל, עומס הבוחנים והרשאות.',
          en: 'Staff accounts, examiner workload and permissions.',
        },
        tabs: [
          {
            key: 'staff',
            icon: '🧑‍💼',
            href: '/grad_school_head/dashboard?tab=staff',
            label: { he: 'סגל', en: 'Staff' },
            description: {
              he: 'חשבונות סגל בכל הפקולטות.',
              en: 'Staff accounts across every faculty.',
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'staff',
          },
          {
            key: 'examiners',
            icon: '🧑‍⚖️',
            href: '/grad_school_head/dashboard?tab=examiners',
            label: { he: 'עומס בוחנים', en: 'Examiners' },
            description: {
              he: 'עומס העבודה הנוכחי של כל בוחן, כדי לעזור לאזן הקצאות חדשות.',
              en: "Each examiner's current workload, to help balance new assignments.",
            },
            isActive: (pathname, sp) => pathname === '/grad_school_head/dashboard' && sp.get('tab') === 'examiners',
            badgeTargetScreens: ['grad_school_head_examiners'],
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
            key: 'bulkPermissions',
            icon: '🛡️',
            href: '/bulk-permissions',
            label: { he: 'הרשאות מרוכזות', en: 'Bulk Permissions' },
            description: {
              he: 'הענק או שלול הרשאות ספציפיות להרבה חשבונות סגל בבת אחת, בכל הפקולטות.',
              en: 'Grant or revoke specific permissions for many staff accounts at once, across faculties.',
            },
            isActive: (pathname) => pathname === '/bulk-permissions',
          },
        ],
      }),
      {
        key: 'reports',
        icon: '📈',
        href: '/reports',
        label: { he: 'דוחות', en: 'Reports' },
        description: {
          he: 'הפק וייצא דוחות מפורטים על כל הפקולטות.',
          en: 'Generate and export detailed reports across every faculty.',
        },
        isActive: (pathname) => pathname === '/reports',
      },
      {
        key: 'workflowTemplates',
        icon: '🧬',
        href: '/workflow-templates',
        label: { he: 'תבניות תהליך', en: 'Process Templates' },
        description: {
          he: 'שרשראות אבני הדרך והאישורים שבהן פרויקטים מתנהלים בכל הפקולטות — ערוך אותן כאן.',
          en: 'The milestone/approval chains projects follow across every faculty — edit them here.',
        },
        isActive: (pathname) => pathname === '/workflow-templates',
      },
    ],
  },
];
