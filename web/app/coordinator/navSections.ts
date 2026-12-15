// app/coordinator/navSections.ts
// The coordinator sidebar's nav content, pulled out of layout.tsx into this
// leaf module so app/administrative_coordinator/layout.tsx can import it too
// (for a plain `coordinator` who lands on the nested student-detail page —
// see that file's own comment) without a layout-to-layout circular import.

import type { AppRole } from '@/lib/roles';
import type { SidebarNavItem, SidebarSection } from '@/components/dashboard/SidebarShell';
import { navGroup } from '@/lib/navGroups';

export function buildCoordinatorNavSections(activeRole: AppRole | undefined): SidebarSection[] {
  return [
    {
      title: { he: 'ניווט', en: 'Navigation' },
      items: [
        {
          key: 'home',
          icon: '🏠',
          href: '/coordinator/home',
          label: { he: 'בית', en: 'Home' },
          description: {
            he: 'לוח הבקרה של הפקולטה שלך — תמונת מצב של כל מה שדורש את תשומת ליבך כרגע.',
            en: "Your faculty's dashboard — a snapshot of everything that needs your attention right now.",
          },
          isActive: (pathname, sp) => pathname === '/coordinator/home' && (!sp.get('tab') || sp.get('tab') === 'overview'),
        },
        navGroup({
          key: 'group_projects',
          icon: '📁',
          label: { he: 'פרויקטים', en: 'Projects' },
          description: {
            he: 'הפרויקטים של הפקולטה: פעילים, מועדי הגשה, ארכיון ורישומים.',
            en: 'Your faculty’s projects: active ones, deadlines, the archive and past records.',
          },
          tabs: [
            {
              key: 'inProgress',
              icon: '🚧',
              href: '/coordinator/home?tab=inProgress',
              label: { he: 'פרויקטים פעילים', en: 'In Progress' },
              description: {
                he: 'כל הפרויקטים הפעילים בפקולטה שלך, עם התקדמות אבני הדרך של כל סטודנט רשום.',
                en: "Every active project in your faculty, with each enrolled student's milestone progress.",
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'inProgress',
            },
            {
              key: 'deadlines',
              icon: '⏰',
              href: '/coordinator/home?tab=deadlines',
              label: { he: 'מועדי הגשה', en: 'Deadlines' },
              description: {
                he: 'מועדי הגשה קרובים ומועדים שחלפו, בכל הפקולטה.',
                en: 'Upcoming and overdue milestone deadlines across your faculty.',
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'deadlines',
              badgeTargetScreens: ['coordinator_deadlines'],
            },
            // Erasure/archive protocol is coordinator + system_admin only —
            // administrative_secretary shares this route but not this tab.
            ...(activeRole !== 'administrative_secretary'
              ? [
                  {
                    key: 'archived',
                    icon: '🗄️',
                    href: '/coordinator/home?tab=archived',
                    label: { he: 'ארכיון', en: 'Archived' },
                    description: {
                      he: 'פרויקטים שנמחקו או הועברו לארכיון — שחזר פרויקט אם הוסר בטעות.',
                      en: 'Projects that were erased or archived — restore one if it was removed by mistake.',
                    },
                    isActive: (pathname: string, sp: URLSearchParams) => pathname === '/coordinator/home' && sp.get('tab') === 'archived',
                    badgeTargetScreens: ['coordinator_archived'],
                  } satisfies SidebarNavItem,
                ]
              : []),
            {
              key: 'records',
              icon: '📜',
              href: '/coordinator/records',
              label: { he: 'רישומי פרויקטים', en: 'Project Records' },
              description: {
                he: 'ארכיון קבוע לחיפוש של כל פרויקט שטופל בפקולטה שלך.',
                en: 'A permanent, searchable archive of every project handled by your faculty.',
              },
              isActive: (pathname) => pathname.startsWith('/coordinator/records'),
            },
          ],
        }),
        navGroup({
          key: 'group_approvals',
          icon: '✅',
          label: { he: 'אישורים', en: 'Approvals' },
          description: {
            he: 'כל מה שממתין להחלטה שלך: הגשות, ציונים ובוחנים, ועדות והחלטות להעברה.',
            en: 'Everything waiting on you: submissions, grades and examiners, committees and decisions to relay.',
          },
          tabs: [
            {
              key: 'pending',
              icon: '⏳',
              href: '/coordinator/home?tab=pending',
              label: { he: 'הגשות ממתינות לבדיקה', en: 'Submissions Pending Review' },
              description: {
                he: 'הגשות (הצעות, דוחות ועוד) הממתינות לבדיקה ואישור שלך.',
                en: 'Submissions (proposals, reports, and more) waiting for your review and approval.',
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'pending',
              badgeTargetScreens: ['coordinator_pending'],
            },
            {
              key: 'signoffs',
              icon: '✅',
              href: '/coordinator/home?tab=signoffs',
              label: { he: 'ממתין לאישור ציונים ובוחנים', en: 'Awaiting Grade/Examiner Approval' },
              description: {
                he: 'ציונים ומינויי בוחנים שכבר דורגו וממתינים לאישור סופי שלך.',
                en: 'Grades and examiner assignments already graded that still need your final approval.',
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'signoffs',
              badgeTargetScreens: ['coordinator_signoffs'],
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
              // listener. Hidden otherwise, not just empty, so staff who've
              // never been picked don't see a menu item for a feature that
              // doesn't apply to them.
              visible: (_userData, live) => live.hasOpenRelayTasks,
            },
          ],
        }),
        navGroup({
          key: 'group_defenses',
          icon: '🎓',
          label: { he: 'הגנות', en: 'Defenses' },
          description: {
            he: 'הקצאת בוחנים, המלצות בוחנים וקביעת מועדי הגנה.',
            en: 'Assign examiners, review examiner recommendations and set defense dates.',
          },
          tabs: [
            {
              key: 'defense',
              icon: '🎓',
              href: '/coordinator/home?tab=defense',
              label: { he: 'הגנות', en: 'Defenses' },
              description: {
                he: 'פרויקטים שהגיעו לשלב ההגנה — הקצה בוחנים ואשר את הרכב הוועדה.',
                en: "Projects that have reached their defense stage — assign examiners and confirm the panel.",
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'defense',
              badgeTargetScreens: ['coordinator_defense'],
            },
            {
              key: 'recommendations',
              icon: '🧑‍⚖️',
              href: '/coordinator/home?tab=recommendations',
              label: { he: 'המלצות בוחנים', en: 'Examiner Recommendations' },
              description: {
                he: 'המלצות בוחנים מהמנחים, הממתינות לאישור או להחלפה שלך.',
                en: "Examiner suggestions from supervisors, waiting for you to confirm or replace.",
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'recommendations',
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
            he: 'דוח הסטודנטים, וייבוא או ייצוא מקובץ אקסל.',
            en: 'The students report, plus import and export from an Excel file.',
          },
          tabs: [
            {
              key: 'studentsReport',
              icon: '🧑‍🎓',
              href: '/coordinator/home?tab=studentsReport',
              label: { he: 'דוח סטודנטים', en: 'Students Report' },
              description: {
                he: 'דוח על כל סטודנט בפקולטה שלך — הסטטוס וההתקדמות הנוכחיים שלו, כולל סטודנטים שעדיין לא נרשמו לפרויקט.',
                en: "A report of every student in your faculty — their current status and progress, including students who haven't enrolled in a project yet.",
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'studentsReport',
            },
            {
              key: 'bulkImport',
              icon: '📥',
              href: '/coordinator/home?tab=studentsReport&modal=bulkImport',
              label: { he: 'ייבוא/ייצוא', en: 'Import/Export' },
              isAction: true,
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('modal') === 'bulkImport',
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
              href: '/coordinator/home?tab=statistics',
              label: { he: 'סטטיסטיקות', en: 'Statistics' },
              description: {
                he: 'נתונים מצטברים על פרויקטים, אבני דרך ומתן ציונים בפקולטה שלך.',
                en: 'Aggregate numbers on projects, milestones, and grading across your faculty.',
              },
              isActive: (pathname, sp) => pathname === '/coordinator/home' && sp.get('tab') === 'statistics',
            },
          ],
        }),
        navGroup({
          key: 'group_templatesFiles',
          icon: '🧬',
          label: { he: 'תבניות ומסמכים', en: 'Templates & Files' },
          description: {
            he: 'תבניות התהליך ומסמכי המידע של הפקולטה.',
            en: 'Your faculty’s process templates and info files.',
          },
          tabs: [
            {
              key: 'workflowTemplates',
              icon: '🧬',
              href: '/workflow-templates',
              label: { he: 'תבניות תהליך', en: 'Process Templates' },
              description: {
                he: 'שרשראות אבני הדרך והאישורים שבהן פרויקטי הפקולטה מתנהלים — ערוך אותן כאן.',
                en: "The milestone/approval chains your faculty's projects follow — edit them here.",
              },
              isActive: (pathname) => pathname === '/workflow-templates',
            },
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
        }),
      ],
    },
  ];
}
