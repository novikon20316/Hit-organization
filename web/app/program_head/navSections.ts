// app/program_head/navSections.ts
// The program_head sidebar's nav content, pulled out of layout.tsx into
// this leaf module so lib/roleChrome.ts can import it too (for any route
// where the signed-in user's activeRole is program_head, not just this
// role's own /program_head/* tree) without a layout-to-layout circular
// import — same split as app/coordinator/navSections.ts.
//
// No "My Projects" item: supervisor content lives only in the supervisor
// portal (a program_head who also supervises switches roles to reach it).
// Still a function of the caller's roles so callers needn't change.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';
import { navGroup } from '@/lib/navGroups';

const DASHBOARD = '/program_head/dashboard';

export function buildProgramHeadNavSections(_roles: string[]): SidebarSection[] {
  return [
    {
      title: { he: 'ניווט', en: 'Navigation' },
      items: [
        {
          key: 'students',
          icon: '🧑‍🎓',
          href: DASHBOARD,
          label: { he: 'סטודנטים', en: 'Students' },
          description: {
            he: 'כל הסטודנטים בתוכנית שלך, כולל המסלול וההתקדמות שלהם.',
            en: 'Every student in your program, with their track and progress.',
          },
          isActive: (pathname, sp) => pathname === DASHBOARD && (!sp.get('tab') || sp.get('tab') === 'students'),
        },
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
              href: `${DASHBOARD}?tab=approvals`,
              label: { he: 'ממתין לאישור', en: 'Approvals' },
              description: {
                he: 'החלטות הממתינות לך — אישורי פרויקט, מנחה או ציון.',
                en: "Decisions waiting on you — project, supervisor, or grade approvals.",
              },
              isActive: (pathname, sp) => pathname === DASHBOARD && sp.get('tab') === 'approvals',
              badgeTargetScreens: ['program_head_approvals'],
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
              isActive: (pathname: string) => pathname === '/committees',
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
            {
              key: 'relay_tasks',
              icon: '📨',
              href: '/relay-tasks',
              label: { he: 'החלטות להעברה', en: 'Decisions to Relay' },
              description: {
                he: 'החלטות ועדה שעלייך להעביר לסטודנט/ית.',
                en: "Committee decisions you're responsible for passing on to the student.",
              },
              isActive: (pathname: string) => pathname === '/relay-tasks',
              // Only shown once the committee has actually routed a decision to
              // this user — see NotificationsContext.tsx's live relayTasks
              // listener. Hidden otherwise, not just empty, so staff who've
              // never been picked don't see a menu item for a feature that
              // doesn't apply to them.
              visible: (_userData, live) => live.hasOpenRelayTasks,
            },
          ],
        }),
        navGroup({
          key: 'group_staff',
          icon: '🧑‍🏫',
          label: { he: 'סגל', en: 'Staff' },
          description: {
            he: 'המנחים וחשבונות הסגל בתוכנית שלך.',
            en: 'The supervisors and staff accounts in your program.',
          },
          tabs: [
            {
              key: 'supervisors',
              icon: '🧑‍🏫',
              href: `${DASHBOARD}?tab=supervisors`,
              label: { he: 'מנחים', en: 'Supervisors' },
              description: {
                he: 'כל מנחה בתוכנית שלך והפרויקטים שהוא מנהל.',
                en: 'Every supervisor in your program and the projects they run.',
              },
              isActive: (pathname, sp) => pathname === DASHBOARD && sp.get('tab') === 'supervisors',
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
              key: 'staff',
              icon: '🧑‍💼',
              href: `${DASHBOARD}?tab=staff`,
              label: { he: 'סגל', en: 'Staff' },
              description: {
                he: 'חשבונות הסגל בתוכנית שלך.',
                en: 'Staff accounts within your program.',
              },
              isActive: (pathname, sp) => pathname === DASHBOARD && sp.get('tab') === 'staff',
            },
          ],
        }),
        navGroup({
          key: 'group_followUp',
          icon: '📁',
          label: { he: 'מעקב פרויקטים', en: 'Project Follow-up' },
          description: {
            he: 'אבני דרך שנתקעו, וארכיון הפרויקטים.',
            en: 'Milestones that got stuck, and the project archive.',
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
              isActive: (pathname: string) => pathname === '/stuck-milestones',
              badgeTargetScreens: ['stuck_milestones'],
            },
            {
              key: 'records',
              icon: '📜',
              href: '/program_head/records',
              label: { he: 'רישומי פרויקטים', en: 'Project Records' },
              description: {
                he: 'ארכיון קבוע לחיפוש של כל פרויקט שטופל בתוכנית שלך.',
                en: 'A permanent, searchable archive of every project handled by your program.',
              },
              isActive: (pathname: string) => pathname.startsWith('/program_head/records'),
            },
          ],
        }),
        {
          key: 'reports',
          icon: '📈',
          href: '/reports',
          label: { he: 'דוחות', en: 'Reports' },
          description: {
            he: 'הפק וייצא דוחות מפורטים על פרויקטים, סטודנטים וציונים בתוכנית שלך.',
            en: 'Generate and export detailed reports across projects, students, and grades in your program.',
          },
          isActive: (pathname: string) => pathname === '/reports',
        },
        {
          key: 'workflowTemplates',
          icon: '🧬',
          href: '/workflow-templates',
          label: { he: 'תבניות תהליך', en: 'Process Templates' },
          description: {
            he: 'שרשראות אבני הדרך והאישורים שבהן פרויקטי התוכנית שלך מתנהלים — ערוך אותן כאן.',
            en: "The milestone/approval chains your program's projects follow — edit them here.",
          },
          isActive: (pathname: string) => pathname === '/workflow-templates',
        },
      ],
    },
  ];
}
