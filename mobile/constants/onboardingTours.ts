// constants/onboardingTours.ts
// Step content for the one-time, first-login onboarding tour
// (contexts/OnboardingTourContext.tsx / components/onboarding/
// OnboardingTourOverlay.tsx), per role. A step spotlights the <TourTarget>
// registered under its `targetKey` (its own `key` if not given). Roles with
// grouped menus (components/roleMenu.ts) get one step per menu entry, all
// pointing at the ☰ button that opens it.
// system_admin is intentionally absent (never shown the tour).
import type { AppRole } from '../components/i18n';

export interface OnboardingTourStep {
  key: string;
  targetKey?: string;
  title: { he: string; en: string };
  body: { he: string; en: string };
}

const MENU_STEP: OnboardingTourStep = {
  key: 'menu',
  title: { he: 'תפריט', en: 'Menu' },
  body: {
    he: 'כל המסכים שלך נמצאים כאן. פריט שכולל כמה מסכים מציג אותם כלשוניות בראש המסך.',
    en: 'All your screens are here. An item that covers several screens shows them as tabs at the top.',
  },
};

export const ONBOARDING_TOURS: Partial<Record<AppRole, OnboardingTourStep[]>> = {
  // No in-page tab switcher exists on student/home.tsx today — these two
  // steps fall back to the overlay's centered (non-spotlighted) card, since
  // neither key is ever registered by a <TourTarget>. Still useful as a
  // plain "here's what each screen is for" walkthrough.
  student: [
    {
      key: 'home',
      title: { he: 'בית', en: 'Home' },
      body: {
        he: 'סקירת הפרויקט שלך — הסטטוס הנוכחי, שם המנחה, והמשימה הבאה שממתינה לך.',
        en: "Your project overview — current status, your supervisor, and what's due next.",
      },
    },
    {
      key: 'milestones',
      title: { he: 'אבני דרך', en: 'Milestones' },
      body: {
        he: 'כל אבני הדרך בתהליך הפרויקט שלך, מועדי ההגשה וההיסטוריה של ההגשות שלך.',
        en: "Every milestone in your project's workflow, its due date, and your submission history.",
      },
    },
  ],

  // app/supervisor/dashboard.tsx
  supervisor: [
    MENU_STEP,
    {
      key: 'group_projects',
      targetKey: 'menu',
      title: { he: 'הפרויקטים שלי', en: 'My Projects' },
      body: {
        he: 'הפרויקטים שאתה מנחה, אבני דרך שממתינות לציון שלך, המלצה על בוחנים ורישומים של כל פרויקט שהנחית.',
        en: "The projects you supervise, milestones waiting for your grade, examiner recommendations, and records of every project you've supervised.",
      },
    },
    {
      key: 'applications',
      targetKey: 'menu',
      title: { he: 'מועמדויות', en: 'Applications' },
      body: {
        he: 'מועמדויות של סטודנטים לפרויקטים הפתוחים שלך — סקור ואשר או דחה אותן.',
        en: 'Student applications to your open projects — review, approve, or decline them.',
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'ציונים ובוחנים שהגשת וממתינים לאישור, והחלטות להעברה.',
        en: "Grades and examiners you've submitted that are awaiting approval, and decisions to relay.",
      },
    },
  ],
  secondary_supervisor: [], // filled in below — identical to supervisor's

  // mobile/app/examinor/home.tsx — tabs: projects, schedule
  internal_examiner: [
    {
      key: 'projects',
      title: { he: 'הגנות לבחינה', en: 'Defenses' },
      body: {
        he: 'הגנות שהוקצו לך לבחינה — כאן תדרג/י את העבודה הכתובה ואת ההגנה עצמה.',
        en: "Defenses you've been assigned to examine — grade the written work and the defense itself here.",
      },
    },
    {
      key: 'schedule',
      title: { he: 'לוח זמנים', en: 'Schedule' },
      body: {
        he: 'מועדי ההגנות הקרובים שלך, והמקום להגיש בו את התאריכים שבהם את/ה פנוי/ה.',
        en: "Your upcoming defense dates, and where to submit the dates you're available for.",
      },
    },
  ],

  // app/coordinator/home.tsx
  coordinator: [
    MENU_STEP,
    {
      key: 'overview',
      targetKey: 'menu',
      title: { he: 'בית', en: 'Home' },
      body: {
        he: 'לוח הבקרה של הפקולטה שלך — תמונת מצב של כל מה שדורש את תשומת ליבך כרגע.',
        en: "Your faculty's dashboard — a snapshot of everything that needs your attention right now.",
      },
    },
    {
      key: 'group_projects',
      targetKey: 'menu',
      title: { he: 'פרויקטים', en: 'Projects' },
      body: {
        he: 'הפרויקטים של הפקולטה: פעילים, אבני דרך, מועדי הגשה, ארכיון ורישומים.',
        en: "Your faculty's projects: active ones, milestones, deadlines, the archive and past records.",
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'כל מה שממתין להחלטה שלך: הגשות, ציונים ובוחנים, ועדות והחלטות להעברה.',
        en: 'Everything waiting on you: submissions, grades and examiners, committees and decisions to relay.',
      },
    },
    {
      key: 'group_defenses',
      targetKey: 'menu',
      title: { he: 'הגנות', en: 'Defenses' },
      body: {
        he: 'הקצאת בוחנים, המלצות בוחנים וקביעת מועדי הגנה.',
        en: 'Assign examiners, review examiner recommendations and set defense dates.',
      },
    },
    {
      key: 'studentsReport',
      targetKey: 'menu',
      title: { he: 'דוח סטודנטים', en: 'Students Report' },
      body: {
        he: 'כל הסטודנטים בפקולטה שלך, עם הסטטוס וההתקדמות שלהם.',
        en: 'Every student in your faculty, with their status and progress.',
      },
    },
    {
      key: 'reports',
      targetKey: 'menu',
      title: { he: 'דוחות ותבניות', en: 'Reports & Templates' },
      body: {
        he: 'הפקת דוחות מפורטים, ותבניות התהליך של הפקולטה.',
        en: "Detailed reports, and your faculty's process templates.",
      },
    },
  ],

  // app/faculty_admin/dashboard.tsx
  faculty_admin: [
    MENU_STEP,
    {
      key: 'overview',
      targetKey: 'menu',
      title: { he: 'בית', en: 'Home' },
      body: {
        he: 'לוח הבקרה של הפקולטה שלך — תמונת מצב של כל מה שדורש את תשומת ליבך כרגע.',
        en: "Your faculty's dashboard — a snapshot of everything that needs your attention right now.",
      },
    },
    {
      key: 'group_people',
      targetKey: 'menu',
      title: { he: 'משתמשים וסטודנטים', en: 'Users & Students' },
      body: {
        he: 'חשבונות הסגל, רשימת הסטודנטים והרשאות.',
        en: 'Staff accounts, the students list and permissions.',
      },
    },
    {
      key: 'group_projects',
      targetKey: 'menu',
      title: { he: 'פרויקטים', en: 'Projects' },
      body: {
        he: 'מועדי הגשה, רישומי פרויקטים ופתיחת פרויקט חדש.',
        en: 'Deadlines, project records and creating a new project.',
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'ציונים ובוחנים הממתינים לאישור שלך, וועדות.',
        en: 'Grades and examiners waiting for your approval, and committees.',
      },
    },
    {
      key: 'group_templates',
      targetKey: 'menu',
      title: { he: 'תבניות ודוחות', en: 'Templates & Reports' },
      body: {
        he: 'תבניות הפרויקט והתהליך של הפקולטה, והפקת דוחות.',
        en: "Your faculty's project and process templates, and reports.",
      },
    },
  ],

  // app/program_head/program_head_dashboard.tsx
  program_head: [
    MENU_STEP,
    {
      key: 'students',
      targetKey: 'menu',
      title: { he: 'סטודנטים', en: 'Students' },
      body: {
        he: 'כל הסטודנטים בתוכנית שלך, כולל המסלול וההתקדמות שלהם.',
        en: 'Every student in your program, with their track and progress.',
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'החלטות, ועדות והחלטות להעברה הממתינות לך.',
        en: 'Decisions, committees and relays waiting on you.',
      },
    },
    {
      key: 'group_staff',
      targetKey: 'menu',
      title: { he: 'סגל', en: 'Staff' },
      body: {
        he: 'המנחים וחשבונות הסגל בתוכנית שלך.',
        en: 'The supervisors and staff accounts in your program.',
      },
    },
    {
      key: 'group_followUp',
      targetKey: 'menu',
      title: { he: 'מעקב פרויקטים', en: 'Project Follow-up' },
      body: {
        he: 'אבני דרך שנתקעו, וארכיון הפרויקטים.',
        en: 'Milestones that got stuck, and the project archive.',
      },
    },
  ],

  // app/administrative_coordinator/administrative_coordinator_dashboard.tsx
  administrative_secretary: [
    MENU_STEP,
    {
      key: 'group_home',
      targetKey: 'menu',
      title: { he: 'בית', en: 'Home' },
      body: {
        he: 'קבוצות הפרויקט שבתחום האחריות שלך, פרסום פרויקט חדש ועדכון תאריכי יעד מרוכז.',
        en: 'The project groups in your scope, posting a new project and updating due dates in bulk.',
      },
    },
    {
      key: 'students',
      targetKey: 'menu',
      title: { he: 'דוח סטודנטים', en: 'Students Report' },
      body: {
        he: 'דוח על כל סטודנט והסטטוס וההתקדמות הנוכחיים שלו.',
        en: 'A report of every student and their current status and progress.',
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'כל מה שממתין להחלטה או לטיפול שלך: ציונים סופיים והחלטות להעברה.',
        en: 'Everything waiting on you: final grades and decisions to relay.',
      },
    },
    {
      key: 'group_followUp',
      targetKey: 'menu',
      title: { he: 'מעקב פרויקטים', en: 'Project Follow-up' },
      body: {
        he: 'אבני דרך שנתקעו, וארכיון קבוע של כל הפרויקטים.',
        en: 'Milestones that got stuck, and the permanent archive of every project.',
      },
    },
    {
      key: 'group_supervisors',
      targetKey: 'menu',
      title: { he: 'מנחים', en: 'Supervisors' },
      body: {
        he: 'כשירות ונקודות זכות של מנחים.',
        en: 'Supervisor qualification and credit points.',
      },
    },
    {
      key: 'reports',
      targetKey: 'menu',
      title: { he: 'דוחות והגדרות', en: 'Reports & Settings' },
      body: {
        he: 'הפקת דוחות, תבניות התהליך ושנת הלימודים.',
        en: 'Reports, process templates and the academic year.',
      },
    },
  ],

  // app/grad_school_head/grad_school_head_dashboard.tsx
  grad_school_head: [
    MENU_STEP,
    {
      key: 'group_home',
      targetKey: 'menu',
      title: { he: 'בית', en: 'Home' },
      body: {
        he: 'תמונת מצב חוצת-פקולטות של כל מה שדורש את תשומת ליבך, ופרסום פרויקט חדש.',
        en: 'A cross-faculty snapshot of everything that needs your attention, plus posting a new project.',
      },
    },
    {
      key: 'group_approvals',
      targetKey: 'menu',
      title: { he: 'אישורים', en: 'Approvals' },
      body: {
        he: 'החלטות וועדות הממתינות לך.',
        en: 'Decisions and committees waiting on you.',
      },
    },
    {
      key: 'group_students',
      targetKey: 'menu',
      title: { he: 'סטודנטים', en: 'Students' },
      body: {
        he: 'רשימת הסטודנטים והציונים שאושרו.',
        en: 'The students list and their approved grades.',
      },
    },
    {
      key: 'group_followUp',
      targetKey: 'menu',
      title: { he: 'מעקב', en: 'Follow-up' },
      body: {
        he: 'סטודנטים ואבני דרך שנתקעו, וארכיון הפרויקטים.',
        en: 'Stuck students and milestones, and the project archive.',
      },
    },
    {
      key: 'group_staff',
      targetKey: 'menu',
      title: { he: 'סגל ובוחנים', en: 'Staff & Examiners' },
      body: {
        he: 'חשבונות הסגל, עומס הבוחנים והרשאות.',
        en: 'Staff accounts, examiner workload and permissions.',
      },
    },
    {
      key: 'reports',
      targetKey: 'menu',
      title: { he: 'דוחות ותבניות', en: 'Reports & Templates' },
      body: {
        he: 'הפקת דוחות מפורטים, ותבניות התהליך.',
        en: 'Detailed reports, and process templates.',
      },
    },
  ],
};

// secondary_supervisor shares supervisor's dashboard screen/tabs exactly.
ONBOARDING_TOURS.secondary_supervisor = ONBOARDING_TOURS.supervisor;
