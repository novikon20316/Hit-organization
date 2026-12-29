// app/dean/navSections.ts
// dean's sidebar content — a deliberately minimal single-item menu, mirrors
// app/division_head/navSections.ts. This role's only job today is the
// terminal sign-off on the Electrical Engineering research-proposal chain.

import type { SidebarSection } from '@/components/dashboard/SidebarShell';

export const DEAN_NAV_SECTIONS: SidebarSection[] = [
  {
    title: { he: 'ניווט', en: 'Navigation' },
    items: [
      {
        key: 'dashboard',
        icon: '✅',
        href: '/dean/dashboard',
        label: { he: 'ממתין לאישורי', en: 'Pending Approvals' },
        description: {
          he: 'הצעות מחקר הממתינות לאישור דיקן הפקולטה.',
          en: "Research proposals awaiting the Dean's sign-off.",
        },
        isActive: (pathname) => pathname === '/dean/dashboard',
        badgeTargetScreens: ['dean_pending'],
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
        key: 'records',
        icon: '📜',
        href: '/dean/records',
        label: { he: 'רישומי פרויקטים', en: 'Project Records' },
        description: {
          he: 'ארכיון קבוע לחיפוש של כל פרויקט שטופל בפקולטה שלך.',
          en: 'A permanent, searchable archive of every project handled by your faculty.',
        },
        isActive: (pathname) => pathname.startsWith('/dean/records'),
      },
    ],
  },
];
