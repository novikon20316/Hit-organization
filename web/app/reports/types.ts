// app/reports/types.ts

import type { ReportColumn } from './reportTable';

export type ReportType =
  | 'full-status'
  | 'no-advisor'
  | 'proposal-delay'
  | 'examiner-tracking'
  | 'missing-closure'
  | 'stuck-students'
  | 'statute-exceedance'
  | 'load'
  | 'repository'
  | 'grade-export'
  | 'milestone-tracking'
  | 'supervision-count';

/** What the user last chose on this screen, kept on the server per role —
 *  see server/src/services/reportPreferences.ts. */
export interface ReportPreferences {
  /** '' = not filtered. */
  filters: ReportFilterValues;
  reportType: ReportType | null;
  /** A report type missing here uses its default columns. */
  columns: Partial<Record<ReportType, string[]>>;
  /** Named saved choices, newest last. */
  saved: SavedReportChoice[];
}

/** A named set of filters + report type + columns, applied with one click so
 *  only the projects are left to pick. Limits match the server's. */
export interface SavedReportChoice {
  id: string;
  name: string;
  filters: ReportFilterValues;
  reportType: ReportType;
  /** Empty = the report's default columns. */
  columns: string[];
}

export const MAX_SAVED_CHOICES = 20;
export const MAX_SAVED_CHOICE_NAME = 60;

export interface ReportFilterValues {
  startYear: string;
  facultyId: string;
  degreeType: string;
  projectType: string;
  milestoneType: string;
  processStatus: string;
  examinerId: string;
  advisorId: string;
  overdueOnly: boolean;
}

export const NO_FILTERS: ReportFilterValues = {
  startYear: '', facultyId: '', degreeType: '', projectType: '', milestoneType: '',
  processStatus: '', examinerId: '', advisorId: '', overdueOnly: false,
};

/** GET /api/reports/setup — each report's columns come from the server
 *  (server/src/services/reportColumns.ts), with this role's default pick. */
export interface ReportSetup {
  reports: Record<ReportType, { columns: ReportColumn[]; defaults: string[] }>;
  preferences: ReportPreferences;
}

export interface ReportDef {
  key: ReportType;
  he: string;
  en: string;
  /** Short one-line explanation shown on the report's selector block. */
  heDesc: string;
  enDesc: string;
}

export const REPORTS: ReportDef[] = [
  {
    key: 'full-status',
    he: 'דוח סטטוס מלא',
    en: 'Full Status Report',
    heDesc: 'כל הסטודנטים — כולל הלא פעילים ומי שטרם בחר מנחה/פרויקט או תזה — והשלב שלהם',
    enDesc: 'Every student — inactive ones and those without a supervisor/project yet included — and where they stand',
  },
  {
    key: 'no-advisor',
    he: 'ללא מנחה/נושא',
    en: 'No Advisor/Topic',
    heDesc: 'סטודנטים שעדיין לא שובצו למנחה או נושא מעבר לזמן הסביר',
    enDesc: 'Students still without an assigned advisor or topic beyond the normal grace period',
  },
  {
    key: 'proposal-delay',
    he: 'עיכוב בהצעת מחקר',
    en: 'Proposal Delay',
    heDesc: 'סטודנטים שמתעכבים בשלב הצעת המחקר',
    enDesc: 'Students who are delayed at the research-proposal stage',
  },
  {
    key: 'examiner-tracking',
    he: 'מעקב בוחנים',
    en: 'Examiner Tracking',
    heDesc: 'מעקב אחר בוחנים פנימיים וחיצוניים וסטטוס חוות הדעת שלהם',
    enDesc: 'Tracks internal and external examiners and the status of their opinions',
  },
  {
    key: 'missing-closure',
    he: 'חוסרים לסגירת תואר',
    en: 'Missing for Closure',
    heDesc: 'מה חסר לכל סטודנט כדי לסגור את התואר',
    enDesc: 'What’s still missing for each student to close out their degree',
  },
  {
    key: 'stuck-students',
    he: 'סטודנטים תקועים',
    en: 'Stuck Students',
    heDesc: 'סטודנטים שחרגו מסף הזמן הסביר בשלב הנוכחי שלהם',
    enDesc: 'Students who’ve exceeded the normal time threshold at their current stage',
  },
  {
    key: 'statute-exceedance',
    he: 'חריגת שנות תקן',
    en: 'Statute-Year Exceedance',
    heDesc: 'סטודנטים שחרגו ממשך הלימודים התקני לתואר שלהם',
    enDesc: 'Students who’ve exceeded the statutory length of their program',
  },
  {
    key: 'load',
    he: 'עומס הנחיה ובחינה',
    en: 'Advising/Examining Load',
    heDesc: 'עומס ההנחיה והבחינה הנוכחי של כל מנחה ובוחן',
    enDesc: 'Each advisor’s and examiner’s current advising/examining load',
  },
  {
    key: 'repository',
    he: 'מאגר עבודות',
    en: 'Repository',
    heDesc: 'עבודות שהושלמו והציונים הסופיים שלהן',
    enDesc: 'Completed works and their final grades',
  },
  {
    key: 'milestone-tracking',
    he: 'מעקב הגשות לפי אבני דרך',
    en: 'Milestone Submission Tracking',
    heDesc: 'מי צריך להגיש עכשיו (למשל דוח ביניים או ספר פרויקט), מי לא הגיש בזמן ומי הגיש באיחור',
    enDesc: 'Who is due to submit now (e.g. an interim report or project book), who missed the deadline and who submitted late',
  },
  {
    key: 'supervision-count',
    he: 'פרויקטים ותזות לכל מנחה',
    en: 'Projects and Theses per Supervisor',
    heDesc: 'כמה פרויקטים ותזות מנחה כל איש סגל. הנחיה משותפת נספרת 0.5 לכל מנחה',
    enDesc: 'How many projects and theses each staff member supervises; a shared one counts 0.5 for each',
  },
  {
    // PLACEHOLDER — name/description not yet supplied by the user (they said
    // they'll provide it separately). Its default columns are finalized per
    // their spec — see 'grade-export' in server/src/services/reportColumns.ts.
    key: 'grade-export',
    he: 'דוח חדש (שם בהמתנה)',
    en: 'New Report (name pending)',
    heDesc: 'התיאור יתעדכן בהמשך',
    enDesc: 'Description to be added',
  },
];
