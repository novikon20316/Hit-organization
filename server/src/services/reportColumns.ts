// src/services/reportColumns.ts
//
// The one list of columns each report can show. Both clients get it from
// GET /api/reports/setup (column picker + on-screen table) and the Excel
// export below formats from it, so the picker, the table and the file can't
// drift apart.

import ExcelJS from 'exceljs';
import type { Lang } from '../middleware/language.js';

export type ReportColumnType = 'text' | 'number' | 'date' | 'boolean' | 'list';

export interface ReportColumn {
  key: string;
  he: string;
  en: string;
  type: ReportColumnType;
  /** Row fields holding this column's value, first non-empty one wins.
   *  Omitted = the row field named `key`, in both languages. */
  sources?: { he: string[]; en: string[] };
  /** Display names for coded values; an unlisted value shows as it is. */
  labels?: Record<string, { he: string; en: string }>;
}

const DEGREE = {
  bachelors: { he: 'תואר ראשון', en: 'Bachelor’s' },
  masters: { he: 'תואר שני', en: 'Master’s' },
};
const TRACK = {
  project: { he: 'פרויקט', en: 'Project' },
  thesis: { he: 'תזה', en: 'Thesis' },
};
const STATUS = {
  active: { he: 'פעיל', en: 'Active' },
  in_progress: { he: 'בתהליך', en: 'In Progress' },
  completed: { he: 'הושלם', en: 'Completed' },
  withdrawn: { he: 'פרש/ה', en: 'Withdrawn' },
  admin_closed: { he: 'נסגר מנהלתית', en: 'Admin Closed' },
};
// Same names as web/lib/faculties.ts's HIT_FACULTIES, without the degree
// prefix (the degree has its own column).
const MAJOR = {
  computer_science: { he: 'מדעי המחשב', en: 'Computer Science' },
  applied_mathematics: { he: 'מתמטיקה שימושית', en: 'Applied Mathematics' },
  electrical_engineering: { he: 'הנדסת חשמל ואלקטרוניקה', en: 'Electrical and Electronics Engineering' },
  industrial_engineering_management: { he: 'הנדסת תעשייה וניהול', en: 'Industrial Engineering and Management' },
  technology_management: { he: 'ניהול טכנולוגיה', en: 'Technology Management' },
  instructional_technologies: { he: 'טכנולוגיות למידה', en: 'Instructional Technologies' },
  digital_medical_technologies: { he: 'טכנולוגיות דיגיטליות ברפואה', en: 'Digital Medical Technologies' },
  industrial_design: { he: 'עיצוב תעשייתי', en: 'Industrial Design' },
  interior_design: { he: 'עיצוב פנים', en: 'Interior Design' },
  visual_communication_design: { he: 'עיצוב תקשורת חזותית', en: 'Visual Communication Design' },
  design_for_technological_environment: { he: 'עיצוב לסביבה טכנולוגית', en: 'Design for Technological Environment' },
  data_science: { he: 'מדעי הנתונים', en: 'Data Science' },
};

// Every report with one row per student (EngagementRecord) offers these.
const ENGAGEMENT_COLUMNS: ReportColumn[] = [
  { key: 'studentName', he: 'סטודנט', en: 'Student', type: 'text' },
  { key: 'studentIdNumber', he: 'ת.ז.', en: 'ID', type: 'text' },
  {
    key: 'project', he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text',
    sources: { he: ['projectTitleHe', 'projectTitleEn'], en: ['projectTitleEn', 'projectTitleHe'] },
  },
  {
    key: 'faculty', he: 'פקולטה', en: 'Faculty', type: 'text',
    sources: { he: ['facultyNameHe'], en: ['facultyNameEn'] },
  },
  { key: 'degreeType', he: 'תואר', en: 'Degree', type: 'text', labels: DEGREE },
  { key: 'projectType', he: 'מסלול', en: 'Track', type: 'text', labels: TRACK },
  { key: 'major', he: 'חוג', en: 'Major', type: 'text', labels: MAJOR },
  { key: 'yearOfStudy', he: 'שנת לימודים', en: 'Year of Study', type: 'number' },
  { key: 'advisorName', he: 'מנחה', en: 'Advisor', type: 'text' },
  { key: 'secondaryAdvisorName', he: 'מנחה משנה', en: 'Secondary Advisor', type: 'text' },
  { key: 'startYear', he: 'שנת התחלה', en: 'Start Year', type: 'number' },
  { key: 'startYearHebrew', he: 'שנת התחלה (עברית)', en: 'Start Year (Hebrew)', type: 'text' },
  { key: 'projectStatus', he: 'סטטוס', en: 'Status', type: 'text', labels: STATUS },
  {
    key: 'milestone', he: 'אבן דרך נוכחית', en: 'Current Milestone', type: 'text',
    sources: {
      he: ['currentMilestoneNameHe', 'currentMilestoneNameEn', 'currentMilestoneType'],
      en: ['currentMilestoneNameEn', 'currentMilestoneNameHe', 'currentMilestoneType'],
    },
  },
  { key: 'daysInStage', he: 'ימים בשלב', en: 'Days in Stage', type: 'number' },
  { key: 'isOverdue', he: 'חריגה', en: 'Overdue', type: 'boolean' },
  { key: 'isStuck', he: 'תקוע', en: 'Stuck', type: 'boolean' },
  { key: 'finalGrade', he: 'ציון סופי', en: 'Final Grade', type: 'number' },
];

interface ReportLayout {
  columns: ReportColumn[];
  /** Shown until the user picks columns for this report. */
  defaults: string[];
}

/** ENGAGEMENT_COLUMNS with some headers renamed for one report. */
function relabeled(labels: Record<string, { he: string; en: string }>): ReportColumn[] {
  return ENGAGEMENT_COLUMNS.map((c) => ({ ...c, ...labels[c.key] }));
}

const LAYOUTS: Record<string, ReportLayout> = {
  'full-status': {
    columns: ENGAGEMENT_COLUMNS,
    defaults: ['studentName', 'faculty', 'advisorName', 'milestone', 'daysInStage', 'isOverdue'],
  },
  'no-advisor': {
    columns: ENGAGEMENT_COLUMNS,
    defaults: ['studentName', 'faculty', 'daysInStage'],
  },
  'proposal-delay': {
    columns: ENGAGEMENT_COLUMNS,
    defaults: ['studentName', 'advisorName', 'daysInStage', 'isOverdue'],
  },
  'examiner-tracking': {
    columns: [
      { key: 'examinerName', he: 'בוחן', en: 'Examiner', type: 'text' },
      {
        key: 'examinerType', he: 'סוג', en: 'Type', type: 'text',
        labels: { internal: { he: 'פנימי', en: 'Internal' }, external: { he: 'חיצוני', en: 'External' } },
      },
      { key: 'studentName', he: 'סטודנט', en: 'Student', type: 'text' },
      {
        key: 'project', he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text',
        sources: { he: ['projectTitle'], en: ['projectTitle'] },
      },
      { key: 'invitedAt', he: 'תאריך הזמנה', en: 'Invited', type: 'date' },
      { key: 'acceptedAt', he: 'תאריך אישור', en: 'Accepted', type: 'date' },
      { key: 'submittedAt', he: 'תאריך הגשה', en: 'Submitted', type: 'date' },
      { key: 'daysElapsed', he: 'ימים שחלפו', en: 'Days Elapsed', type: 'number' },
      {
        key: 'opinionStatus', he: 'סטטוס חוו"ד', en: 'Opinion Status', type: 'text',
        labels: {
          pending: { he: 'ממתין', en: 'Pending' },
          accepted: { he: 'התקבל', en: 'Accepted' },
          declined: { he: 'נדחה', en: 'Declined' },
          submitted: { he: 'הוגש', en: 'Submitted' },
        },
      },
      {
        key: 'exceptionLevel', he: 'רמת חריגה', en: 'Exception', type: 'text',
        labels: {
          none: { he: 'ללא', en: 'None' },
          warning: { he: 'אזהרה', en: 'Warning' },
          overdue: { he: 'חריגה', en: 'Overdue' },
        },
      },
    ],
    defaults: ['examinerName', 'examinerType', 'studentName', 'daysElapsed', 'opinionStatus', 'exceptionLevel'],
  },
  'missing-closure': {
    columns: [
      ...ENGAGEMENT_COLUMNS,
      {
        key: 'missing', he: 'חסר', en: 'Missing', type: 'list',
        labels: {
          final_grade: { he: 'ציון סופי', en: 'Final grade' },
          grade_approval: { he: 'אישור ציון', en: 'Grade approval' },
          michlol_transfer: { he: 'העברה למכלול', en: 'Michlol transfer' },
          coordinator_closure: { he: 'סגירת רכז/ת', en: 'Coordinator closure' },
        },
      },
    ],
    defaults: ['studentName', 'advisorName', 'missing'],
  },
  'stuck-students': {
    columns: ENGAGEMENT_COLUMNS,
    defaults: ['studentName', 'faculty', 'milestone', 'daysInStage'],
  },
  'statute-exceedance': {
    columns: [
      ...ENGAGEMENT_COLUMNS,
      { key: 'programStartDate', he: 'תחילת לימודים', en: 'Program Start', type: 'date' },
      { key: 'expectedCompletionDate', he: 'תאריך סיום צפוי', en: 'Expected Completion', type: 'date' },
      { key: 'yearsOverdue', he: 'שנות חריגה', en: 'Years Overdue', type: 'number' },
    ],
    defaults: ['studentName', 'advisorName', 'expectedCompletionDate', 'yearsOverdue'],
  },
  load: {
    columns: [
      { key: 'personName', he: 'שם', en: 'Name', type: 'text' },
      {
        key: 'role', he: 'תפקיד', en: 'Role', type: 'text',
        labels: { advisor: { he: 'מנחה', en: 'Advisor' }, examiner: { he: 'בוחן', en: 'Examiner' } },
      },
      { key: 'activeCount', he: 'פעילים', en: 'Active', type: 'number' },
      { key: 'pendingReviewCount', he: 'ממתינים', en: 'Pending', type: 'number' },
    ],
    defaults: ['personName', 'role', 'activeCount', 'pendingReviewCount'],
  },
  repository: {
    columns: [
      ...relabeled({ project: { he: 'כותרת', en: 'Title' } }),
      { key: 'completedAt', he: 'תאריך סיום', en: 'Completed', type: 'date' },
    ],
    defaults: ['project', 'studentName', 'advisorName', 'finalGrade'],
  },
  // These columns and headers were specified by the user — name and
  // description are still pending (see REPORTS in web/app/reports/types.ts).
  'grade-export': {
    columns: relabeled({
      studentName: { he: 'שם מלא', en: 'Full Name' },
      project: { he: 'שם פרויקט/תזה', en: 'Project/Thesis Name' },
      advisorName: { he: 'שם המנחה', en: 'Supervisor’s Name' },
      startYearHebrew: { he: 'שנה', en: 'Year' },
      finalGrade: { he: 'ציון', en: 'Grade' },
    }),
    defaults: ['studentName', 'studentIdNumber', 'project', 'advisorName', 'startYearHebrew', 'projectStatus', 'finalGrade'],
  },
};

/** The administrative coordinator manages projects, not single students, so
 *  by default her reports name the project where others name the student (a
 *  group project's students would look like repeated rows). She can still
 *  add the student column herself. */
function defaultsFor(layout: ReportLayout, role: string): string[] {
  if (role !== 'administrative_secretary' || !layout.defaults.includes('studentName')) return layout.defaults;
  if (layout.defaults.includes('project')) return layout.defaults.filter((k) => k !== 'studentName');
  return layout.defaults.map((k) => (k === 'studentName' ? 'project' : k));
}

/** Every report's columns and this role's default pick. */
export function reportLayoutsFor(role: string): Record<string, ReportLayout> {
  return Object.fromEntries(
    Object.entries(LAYOUTS).map(([type, layout]) => [type, { columns: layout.columns, defaults: defaultsFor(layout, role) }])
  );
}

/** The report's known columns among `keys`, in the report's own order —
 *  unknown keys (e.g. a column removed since it was saved) are dropped. */
export function pickColumns(reportType: string, keys: unknown): ReportColumn[] {
  if (!Array.isArray(keys)) return [];
  return (LAYOUTS[reportType]?.columns ?? []).filter((c) => keys.includes(c.key));
}

// ─── Excel ───────────────────────────────────────────────────────────────────

function rawValue(col: ReportColumn, row: Record<string, unknown>, lang: Lang): unknown {
  for (const field of col.sources?.[lang] ?? [col.key]) {
    const v = row[field];
    if (v != null && v !== '') return v;
  }
  return null;
}

const ISRAEL_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit',
});

function excelValue(col: ReportColumn, row: Record<string, unknown>, lang: Lang): string | number | Date | null {
  const v = rawValue(col, row, lang);
  if (col.type === 'boolean') return v === true ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No');
  if (v == null) return null;
  if (col.type === 'number') return typeof v === 'number' ? v : String(v);
  if (col.type === 'date') {
    const d = new Date(String(v));
    // Excel dates have no time zone and exceljs writes the UTC day, so the
    // Israel calendar day is rebuilt as a UTC midnight.
    return Number.isNaN(d.getTime()) ? String(v) : new Date(`${ISRAEL_DATE.format(d)}T00:00:00Z`);
  }
  const label = (x: unknown) => col.labels?.[String(x)]?.[lang] ?? String(x);
  return Array.isArray(v) ? v.map(label).join(', ') : label(v);
}

/** The report as a real Excel table: bold frozen header with Excel's own
 *  filter arrows on every column, right-to-left in Hebrew. */
export async function buildReportWorkbook(
  reportType: string, columns: ReportColumn[], rows: Record<string, unknown>[], lang: Lang,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'HIT Final Projects system';
  const ws = wb.addWorksheet(reportType.slice(0, 31), {
    views: [{ rightToLeft: lang === 'he', state: 'frozen', ySplit: 1 }],
  });

  const body = rows.map((row) => columns.map((c) => excelValue(c, row, lang)));
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    const longest = body.reduce((max, r) => Math.max(max, r[i] instanceof Date ? 10 : String(r[i] ?? '').length), 0);
    // + room for the filter arrow
    col.width = Math.min(60, Math.max(12, c[lang].length + 5, longest + 2));
    if (c.type === 'date') col.numFmt = 'dd/mm/yyyy';
  });

  const header = ws.addRow(columns.map((c) => c[lang]));
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4E1D8' } };
  });
  ws.addRows(body);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + body.length, column: columns.length } };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
