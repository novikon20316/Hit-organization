// app/supervisor/navSections.ts
// The supervisor sidebar's nav content, pulled out of layout.tsx into this
// leaf module so lib/roleChrome.ts can import it too (for any route where
// the signed-in user's activeRole is supervisor/secondary_supervisor, not
// just this role's own /supervisor/* tree) without a layout-to-layout
// circular import — same split as app/coordinator/navSections.ts.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';
import { isSupervisorWithoutHigherRole } from '@/lib/roles';
import { navGroup } from '@/lib/navGroups';

export const SUPERVISOR_NAV_SECTIONS: SidebarSection[] = [
  {
    title: { he: 'ניווט', en: 'Navigation' },
    items: [
      navGroup({
        key: 'group_projects',
        icon: '📁',
        label: { he: 'הפרויקטים שלי', en: 'My Projects' },
        description: {
          he: 'הפרויקטים שאתה מנחה, ורישומים של כל פרויקט שהנחית.',
          en: 'The projects you supervise, and records of every project you’ve supervised.',
        },
        tabs: [
          {
            key: 'home',
            icon: '📁',
            href: '/supervisor/dashboard',
            label: { he: 'הפרויקטים שלי', en: 'My Projects' },
            description: {
              he: 'כל הפרויקטים שאתה מנחה — הסטודנטים הרשומים, ההתקדמות באבני הדרך ומתן הציונים.',
              en: 'Every project you supervise — enrolled students, milestone progress, and grading.',
            },
            isActive: (pathname, sp) => pathname === '/supervisor/dashboard' && (!sp.get('tab') || sp.get('tab') === 'projects'),
            badgeTargetScreens: ['supervisor_projects'],
          },
          {
            key: 'records',
            icon: '📜',
            href: '/supervisor/records',
            label: { he: 'רישומי פרויקטים', en: 'Project Records' },
            description: {
              he: 'ארכיון לחיפוש של כל פרויקט שהנחית, כולל פרויקטים שהסתיימו.',
              en: "A searchable archive of every project you've supervised, including completed ones.",
            },
            isActive: (pathname) => pathname.startsWith('/supervisor/records'),
          },
        ],
      }),
      {
        key: 'applications',
        icon: '📨',
        href: '/supervisor/dashboard?tab=applications',
        label: { he: 'מועמדויות', en: 'Applications' },
        description: {
          he: 'מועמדויות של סטודנטים לפרויקטים הפתוחים שלך — אשר או דחה אותן כאן.',
          en: 'Student applications to your open projects — review, approve, or decline them here.',
        },
        isActive: (pathname, sp) => pathname === '/supervisor/dashboard' && sp.get('tab') === 'applications',
        badgeTargetScreens: ['supervisor_applications'],
      },
      navGroup({
        key: 'group_approvals',
        icon: '✅',
        label: { he: 'אישורים', en: 'Approvals' },
        description: {
          he: 'ציונים ובוחנים הממתינים לאישור, בחינות תזה, ועדות והחלטות להעברה.',
          en: 'Grades and examiners awaiting approval, thesis exams, committees and decisions to relay.',
        },
        tabs: [
          {
            key: 'signoffs',
            icon: '✅',
            href: '/supervisor/dashboard?tab=signoffs',
            label: { he: 'ממתין לאישור ציונים ובוחנים', en: 'Awaiting Grade/Examiner Approval' },
            description: {
              he: 'ציונים ומינויי בוחנים שהגשת, שעדיין ממתינים לאישור הרכז או בית הספר ללימודי מוסמך.',
              en: "Grades and examiner assignments you've submitted that are still waiting on coordinator or grad-school approval.",
            },
            isActive: (pathname, sp) => pathname === '/supervisor/dashboard' && sp.get('tab') === 'signoffs',
            badgeTargetScreens: ['supervisor_signoffs'],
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
          {
            key: 'committees',
            icon: '🧑‍⚖️',
            href: '/committees',
            label: { he: 'ועדות', en: 'Committees' },
            description: {
              he: 'בדיקות ועדה שבהן מונית כמחליף/ה לחבר ועדה.',
              en: "Committee reviews you've been substituted onto.",
            },
            isActive: (pathname) => pathname === '/committees',
            badgeTargetScreens: ['committees'],
            // Committees are a coordinator-and-above tab. The one exception: a
            // supervisor with no higher role who was substituted onto a
            // committee (conflict-of-interest swap) — otherwise they'd have no
            // menu path to the review they were asked to do.
            visible: (userData, live) => live.isCommitteeSubstitute && isSupervisorWithoutHigherRole(userData),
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
      {
        key: 'infoFiles',
        icon: '📄',
        href: '/info-files',
        label: { he: 'מסמכי מידע', en: 'Info Files' },
        description: {
          he: 'מסמכי מידע והנחיות משותפים לפקולטה שלך.',
          en: 'Shared reference documents and guidelines for your faculty.',
        },
        isActive: (pathname) => pathname === '/info-files',
      },
    ],
  },
];
