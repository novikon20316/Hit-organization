// src/services/reportColumns.ts
//
// The one list of columns each report can show. Both clients get it from
// GET /api/reports/setup (column picker + on-screen table) and the Excel
// export below formats from it, so the picker, the table and the file can't
// drift apart.
//
// A user can also write a column of their own: a header over empty cells, to
// fill in once the report is in Excel. It travels as the key
// "custom:<header>" among the built-in ones, so it's saved and exported with
// them.

import ExcelJS from 'exceljs';
import type { Lang } from '../middleware/language.js';
import { APPROVED_WITHOUT_GRADE, DETAILED_MILESTONE_TYPES } from './reportDetails.js';

export type ReportColumnType = 'text' | 'number' | 'date' | 'boolean' | 'list';

export interface ReportColumn {
  key: string;
  he: string;
  en: string;
  type: ReportColumnType;
  /** Heading it's listed under in the column picker. */
  group: { he: string; en: string };
  /** Row fields holding this column's value, first non-empty one wins.
   *  Omitted = the row field named `key`, in both languages. */
  sources?: { he: string[]; en: string[] };
  /** Display names for coded values; an unlisted value shows as it is. */
  labels?: Record<string, { he: string; en: string }>;
  /** A numeric row field to sort (and order the filter's checklist) by,
   *  instead of the shown text — e.g. the current milestone by its step. */
  sortBy?: string;
}

const GROUP = {
  student: { he: 'סטודנט/ית', en: 'Student' },
  project: { he: 'פרויקט/תזה', en: 'Project/Thesis' },
  staff: { he: 'מנחים', en: 'Advisors' },
  progress: { he: 'התקדמות', en: 'Progress' },
  defense: { he: 'הגנה ובוחנים', en: 'Defense and Examiners' },
  grades: { he: 'ציונים', en: 'Grades' },
  report: { he: 'נתוני הדוח', en: 'Report Data' },
  custom: { he: 'עמודות שהוספתי', en: 'My Columns' },
};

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

const SPECIALIZATION = {
  energy_power_systems: { he: 'תחום אנרגיה ומערכות הספק', en: 'Energy and Power Systems' },
  electro_optics: { he: 'תחום אלקטרואופטיקה', en: 'Electro-Optics' },
  electro_optics_image_processing: { he: 'תחום אלקטרואופטיקה ועיבוד תמונה', en: 'Electro-Optics and Image Processing' },
  bioengineering: { he: 'תחום ביו הנדסה', en: 'Bioengineering' },
  communication_engineering: { he: 'תחום הנדסת תקשורת', en: 'Communication Engineering' },
  micro_nano_electronics: { he: 'תחום מיקרו וננו אלקטרוניקה', en: 'Micro and Nano Electronics' },
};
// Same wording as the administrative coordinator's student page.
const MILESTONE_STATUS = {
  pending: { he: 'טרם הוגש', en: 'Not submitted yet' },
  submitted: { he: 'הוגש, בבדיקה', en: 'Submitted, under review' },
  rejected: { he: 'נדחה', en: 'Rejected' },
  supervisor_graded: { he: 'צוין ע"י מנחה', en: 'Graded by supervisor' },
  graded: { he: 'צוין', en: 'Graded' },
  coordinator_approved: { he: 'אושר', en: 'Approved' },
  examiners_assigned: { he: 'בוחנים שובצו', en: 'Examiners assigned' },
  examiner_graded: { he: 'צוין ע"י בוחן', en: 'Graded by examiner' },
  both_examiners_graded: { he: 'שני הבוחנים ציינו', en: 'Both examiners graded' },
  awaiting_defense_date: { he: 'ממתין למועד הגנה', en: 'Awaiting defense date' },
  date_conflict: { he: 'התנגשות מועדים', en: 'Date conflict' },
  defense_date_coordinator: { he: 'ממתין לקביעת מועד ע״י הרכזת', en: 'Awaiting date from coordinator' },
  defense_date_set: { he: 'מועד הגנה נקבע', en: 'Defense date set' },
  scheduled: { he: 'מתוזמן', en: 'Scheduled' },
  seminar_awaiting_date: { he: 'ממתין למועד סמינר', en: 'Awaiting seminar date' },
  seminar_scheduled: { he: 'מועד סמינר נקבע', en: 'Seminar date set' },
  completed: { he: 'הושלם', en: 'Completed' },
};
const DEFENSE_MODE = {
  in_person: { he: 'פרונטלי', en: 'In person' },
  zoom: { he: 'זום', en: 'Zoom' },
  hybrid: { he: 'היברידי', en: 'Hybrid' },
};
const MILESTONE_NAME: Record<typeof DETAILED_MILESTONE_TYPES[number], { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Research Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress Report' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  poster: { he: 'פוסטר', en: 'Poster' },
};

/** One milestone type's own columns, under its own heading. */
function milestoneColumns(type: typeof DETAILED_MILESTONE_TYPES[number]): ReportColumn[] {
  const group = MILESTONE_NAME[type];
  const column = (field: string, he: string, en: string, columnType: ReportColumnType): ReportColumn => ({
    key: `${type}_${field}`, he: `${group.he} – ${he}`, en: `${group.en} – ${en}`, type: columnType, group,
  });
  return [
    { ...column('status', 'סטטוס', 'Status', 'text'), labels: MILESTONE_STATUS },
    column('due', 'תאריך יעד', 'Due Date', 'date'),
    column('submitted', 'תאריך הגשה', 'Submitted', 'date'),
    column('approved', 'תאריך אישור', 'Approved', 'date'),
    { ...column('grade', 'ציון', 'Grade', 'number'), labels: { [APPROVED_WITHOUT_GRADE]: { he: 'מאושר', en: 'Approved' } } },
  ];
}

// Every report with one row per student (EngagementRecord) offers these. The
// order here is the order in the table and the file.
const ENGAGEMENT_COLUMNS: ReportColumn[] = [
  { key: 'studentName', he: 'סטודנט', en: 'Student', type: 'text', group: GROUP.student },
  { key: 'studentIdNumber', he: 'ת.ז.', en: 'ID', type: 'text', group: GROUP.student },
  { key: 'studentEmail', he: 'אימייל סטודנט', en: 'Student Email', type: 'text', group: GROUP.student },
  {
    key: 'project', he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text', group: GROUP.project,
    sources: { he: ['projectTitleHe', 'projectTitleEn'], en: ['projectTitleEn', 'projectTitleHe'] },
  },
  { key: 'recordNumber', he: 'מספר רישום', en: 'Record Number', type: 'text', group: GROUP.project },
  {
    key: 'faculty', he: 'פקולטה', en: 'Faculty', type: 'text', group: GROUP.student,
    sources: { he: ['facultyNameHe'], en: ['facultyNameEn'] },
  },
  { key: 'degreeType', he: 'תואר', en: 'Degree', type: 'text', group: GROUP.student, labels: DEGREE },
  { key: 'projectType', he: 'מסלול', en: 'Track', type: 'text', group: GROUP.project, labels: TRACK },
  { key: 'major', he: 'חוג', en: 'Major', type: 'text', group: GROUP.student, labels: MAJOR },
  { key: 'specialization', he: 'מגמה', en: 'Specialization', type: 'text', group: GROUP.student, labels: SPECIALIZATION },
  { key: 'yearOfStudy', he: 'שנת לימודים', en: 'Year of Study', type: 'number', group: GROUP.student },
  { key: 'accumulatedCredits', he: 'נקודות זכות שנצברו', en: 'Accumulated Credits', type: 'number', group: GROUP.student },
  { key: 'advisorName', he: 'מנחה', en: 'Advisor', type: 'text', group: GROUP.staff },
  { key: 'advisorEmail', he: 'אימייל מנחה', en: 'Advisor Email', type: 'text', group: GROUP.staff },
  { key: 'secondaryAdvisorName', he: 'מנחה משנה', en: 'Secondary Advisor', type: 'text', group: GROUP.staff },
  { key: 'secondaryAdvisorEmail', he: 'אימייל מנחה משנה', en: 'Secondary Advisor Email', type: 'text', group: GROUP.staff },
  { key: 'startYear', he: 'שנת התחלה', en: 'Start Year', type: 'number', group: GROUP.student },
  { key: 'startYearHebrew', he: 'שנת התחלה (עברית)', en: 'Start Year (Hebrew)', type: 'text', group: GROUP.student },
  { key: 'teammates', he: 'שותפים לפרויקט', en: 'Teammates', type: 'list', group: GROUP.project },
  { key: 'teamSize', he: 'מספר סטודנטים בפרויקט', en: 'Students on Project', type: 'number', group: GROUP.project },
  { key: 'projectStartDate', he: 'תאריך תחילת פרויקט', en: 'Project Start', type: 'date', group: GROUP.project },
  { key: 'projectCompletedAt', he: 'תאריך סגירת פרויקט', en: 'Project Closed', type: 'date', group: GROUP.project },
  { key: 'projectStatus', he: 'סטטוס', en: 'Status', type: 'text', group: GROUP.project, labels: STATUS },
  {
    key: 'milestone', he: 'אבן דרך נוכחית', en: 'Current Milestone', type: 'text', group: GROUP.progress,
    sources: {
      he: ['currentMilestoneNameHe', 'currentMilestoneNameEn', 'currentMilestoneType'],
      en: ['currentMilestoneNameEn', 'currentMilestoneNameHe', 'currentMilestoneType'],
    },
    // By the step the student is on (first milestone first), not A–Z.
    sortBy: 'currentMilestoneOrder',
  },
  { key: 'currentStatus', he: 'סטטוס אבן הדרך הנוכחית', en: 'Current Milestone Status', type: 'text', group: GROUP.progress, labels: MILESTONE_STATUS },
  { key: 'currentDueDate', he: 'תאריך יעד נוכחי', en: 'Current Due Date', type: 'date', group: GROUP.progress },
  { key: 'daysUntilDue', he: 'ימים עד תאריך היעד', en: 'Days Until Due', type: 'number', group: GROUP.progress },
  // Since the previous milestone was finished (or the project started).
  { key: 'daysInStage', he: 'ימים בשלב', en: 'Days in Stage', type: 'number', group: GROUP.progress },
  { key: 'daysInProject', he: 'ימים בתזה/בפרויקט', en: 'Days in Thesis/Project', type: 'number', group: GROUP.progress },
  { key: 'isOverdue', he: 'חריגה', en: 'Overdue', type: 'boolean', group: GROUP.progress },
  // The project is frozen because its student left (studentWithdrawalController.ts).
  {
    key: 'projectFrozen', he: 'פרויקט מוקפא', en: 'Project frozen', type: 'text', group: GROUP.progress,
    labels: {
      withdrew: { he: 'מוקפא — הסטודנט/ית פרש/ה', en: 'Frozen — student withdrew' },
      stopped_studies: { he: 'מוקפא — הסטודנט/ית הפסיק/ה לימודים', en: 'Frozen — student stopped studies' },
    },
  },
  { key: 'isStuck', he: 'תקוע', en: 'Stuck', type: 'boolean', group: GROUP.progress },
  { key: 'milestonesDone', he: 'אבני דרך שהושלמו', en: 'Milestones Done', type: 'number', group: GROUP.progress },
  { key: 'milestonesTotal', he: 'סך אבני הדרך', en: 'Total Milestones', type: 'number', group: GROUP.progress },
  { key: 'progressPercent', he: 'אחוז התקדמות', en: 'Progress (%)', type: 'number', group: GROUP.progress },
  { key: 'lastSubmittedAt', he: 'הגשה אחרונה', en: 'Last Submission', type: 'date', group: GROUP.progress },
  { key: 'timesReturned', he: 'מספר החזרות לתיקון', en: 'Times Returned', type: 'number', group: GROUP.progress },
  {
    key: 'allMilestones', he: 'כל אבני הדרך', en: 'All Milestones', type: 'list', group: GROUP.progress,
    sources: { he: ['allMilestonesHe'], en: ['allMilestonesEn'] },
  },
  ...DETAILED_MILESTONE_TYPES.flatMap(milestoneColumns),
  { key: 'defenseStatus', he: 'סטטוס הגנה', en: 'Defense Status', type: 'text', group: GROUP.defense, labels: MILESTONE_STATUS },
  { key: 'defenseDate', he: 'תאריך הגנה', en: 'Defense Date', type: 'date', group: GROUP.defense },
  { key: 'defenseTime', he: 'שעת הגנה', en: 'Defense Time', type: 'text', group: GROUP.defense },
  { key: 'defenseMode', he: 'אופן ההגנה', en: 'Defense Format', type: 'text', group: GROUP.defense, labels: DEFENSE_MODE },
  { key: 'defenseBuilding', he: 'בניין', en: 'Building', type: 'text', group: GROUP.defense },
  { key: 'defenseRoom', he: 'חדר', en: 'Room', type: 'text', group: GROUP.defense },
  { key: 'examinerNames', he: 'בוחנים', en: 'Examiners', type: 'list', group: GROUP.defense },
  { key: 'finalGrade', he: 'ציון סופי', en: 'Final Grade', type: 'number', group: GROUP.grades },
  { key: 'gradeApproved', he: 'הציון הסופי אושר', en: 'Final Grade Approved', type: 'boolean', group: GROUP.grades },
  { key: 'gradeApprovedAt', he: 'תאריך אישור הציון', en: 'Grade Approved On', type: 'date', group: GROUP.grades },
  { key: 'medianGrade', he: 'חציון ציונים', en: 'Median Grade', type: 'number', group: GROUP.grades },
  {
    key: 'allGrades', he: 'כל הציונים', en: 'All Grades', type: 'list', group: GROUP.grades,
    sources: { he: ['allGradesHe'], en: ['allGradesEn'] },
  },
];

interface ReportLayout {
  columns: ReportColumn[];
  /** Shown until the user picks columns for this report. */
  defaults: string[];
  /** Rows are about the student, so the administrative coordinator's
   *  default keeps the student's name too (see defaultsFor). */
  perStudent?: boolean;
}

/** ENGAGEMENT_COLUMNS with some headers renamed for one report. */
function relabeled(labels: Record<string, { he: string; en: string }>): ReportColumn[] {
  return ENGAGEMENT_COLUMNS.map((c) => ({ ...c, ...labels[c.key] }));
}

// Full status only: where the student stands, including students who are no
// longer active and students who haven't picked a supervisor/project yet
// (reports.ts's fullStatusReport).
const STUDENT_STATUS_COLUMN: ReportColumn = {
  key: 'studentStatus', he: 'סטטוס סטודנט', en: 'Student Status', type: 'text', group: GROUP.student,
  labels: {
    active: { he: 'פעיל', en: 'Active' },
    completed: { he: 'סיים', en: 'Completed' },
    inactive: { he: 'לא פעיל', en: 'Inactive' },
    no_project: { he: 'טרם בחר מנחה/פרויקט/תזה', en: 'No supervisor/project yet' },
    withdrew: { he: 'פרש', en: 'Withdrew' },
    stopped_studies: { he: 'הפסיק לימודים', en: 'Stopped studies' },
  },
};

const LAYOUTS: Record<string, ReportLayout> = {
  'full-status': {
    columns: ENGAGEMENT_COLUMNS.flatMap((c) => (c.key === 'studentName' ? [c, STUDENT_STATUS_COLUMN] : [c])),
    defaults: ['studentName', 'studentStatus', 'faculty', 'advisorName', 'project', 'milestone', 'daysInStage', 'daysInProject', 'isOverdue'],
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
      { key: 'examinerName', he: 'בוחן', en: 'Examiner', type: 'text', group: GROUP.report },
      {
        key: 'examinerType', he: 'סוג', en: 'Type', type: 'text', group: GROUP.report,
        labels: { internal: { he: 'פנימי', en: 'Internal' }, external: { he: 'חיצוני', en: 'External' } },
      },
      ...ENGAGEMENT_COLUMNS.filter((c) => c.key === 'studentName'),
      {
        key: 'project', he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text', group: GROUP.project,
        sources: { he: ['projectTitle'], en: ['projectTitle'] },
      },
      { key: 'invitedAt', he: 'תאריך הזמנה', en: 'Invited', type: 'date', group: GROUP.report },
      { key: 'acceptedAt', he: 'תאריך אישור', en: 'Accepted', type: 'date', group: GROUP.report },
      { key: 'submittedAt', he: 'תאריך הגשה', en: 'Submitted', type: 'date', group: GROUP.report },
      { key: 'daysElapsed', he: 'ימים שחלפו', en: 'Days Elapsed', type: 'number', group: GROUP.report },
      {
        key: 'opinionStatus', he: 'סטטוס חוו"ד', en: 'Opinion Status', type: 'text', group: GROUP.report,
        labels: {
          pending: { he: 'ממתין', en: 'Pending' },
          accepted: { he: 'התקבל', en: 'Accepted' },
          declined: { he: 'נדחה', en: 'Declined' },
          submitted: { he: 'הוגש', en: 'Submitted' },
        },
      },
      {
        key: 'exceptionLevel', he: 'רמת חריגה', en: 'Exception', type: 'text', group: GROUP.report,
        labels: {
          none: { he: 'ללא', en: 'None' },
          warning: { he: 'אזהרה', en: 'Warning' },
          overdue: { he: 'חריגה', en: 'Overdue' },
        },
      },
      ...ENGAGEMENT_COLUMNS.filter((c) => c.key !== 'studentName' && c.key !== 'project'),
    ],
    defaults: ['examinerName', 'examinerType', 'studentName', 'daysElapsed', 'opinionStatus', 'exceptionLevel'],
  },
  'missing-closure': {
    columns: [
      ...ENGAGEMENT_COLUMNS,
      {
        key: 'missing', he: 'חסר', en: 'Missing', type: 'list', group: GROUP.report,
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
      { key: 'programStartDate', he: 'תחילת לימודים', en: 'Program Start', type: 'date', group: GROUP.report },
      { key: 'expectedCompletionDate', he: 'תאריך סיום צפוי', en: 'Expected Completion', type: 'date', group: GROUP.report },
      { key: 'yearsOverdue', he: 'שנות חריגה', en: 'Years Overdue', type: 'number', group: GROUP.report },
    ],
    defaults: ['studentName', 'advisorName', 'expectedCompletionDate', 'yearsOverdue'],
  },
  load: {
    columns: [
      { key: 'personName', he: 'שם', en: 'Name', type: 'text', group: GROUP.report },
      { key: 'email', he: 'אימייל', en: 'Email', type: 'text', group: GROUP.report },
      {
        key: 'role', he: 'תפקיד', en: 'Role', type: 'text', group: GROUP.report,
        labels: { advisor: { he: 'מנחה', en: 'Advisor' }, examiner: { he: 'בוחן', en: 'Examiner' } },
      },
      { key: 'activeCount', he: 'פעילים', en: 'Active', type: 'number', group: GROUP.report },
      { key: 'pendingReviewCount', he: 'ממתינים', en: 'Pending', type: 'number', group: GROUP.report },
      { key: 'studentCount', he: 'מספר סטודנטים', en: 'Students', type: 'number', group: GROUP.report },
      { key: 'projectCount', he: 'מספר פרויקטים ותזות', en: 'Projects and Theses', type: 'number', group: GROUP.report },
      { key: 'bachelorsCount', he: 'סטודנטים בתואר ראשון', en: 'Bachelor’s Students', type: 'number', group: GROUP.report },
      { key: 'mastersCount', he: 'סטודנטים בתואר שני', en: 'Master’s Students', type: 'number', group: GROUP.report },
      { key: 'thesisCount', he: 'סטודנטים בתזה', en: 'Thesis Students', type: 'number', group: GROUP.report },
      { key: 'finalProjectCount', he: 'סטודנטים בפרויקט', en: 'Project Students', type: 'number', group: GROUP.report },
      { key: 'overdueCount', he: 'סטודנטים בחריגה', en: 'Overdue Students', type: 'number', group: GROUP.report },
      { key: 'stuckCount', he: 'סטודנטים תקועים', en: 'Stuck Students', type: 'number', group: GROUP.report },
    ],
    defaults: ['personName', 'role', 'activeCount', 'pendingReviewCount'],
  },
  repository: {
    columns: [
      ...relabeled({ project: { he: 'כותרת', en: 'Title' } }),
      { key: 'completedAt', he: 'תאריך סיום', en: 'Completed', type: 'date', group: GROUP.report },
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
  // Who is due to submit a milestone, who is late, who submitted late
  // (reports.ts's milestoneTrackingReport) — one row per student per milestone.
  'milestone-tracking': {
    columns: [
      ...ENGAGEMENT_COLUMNS.filter((c) => c.key === 'studentName'),
      {
        key: 'trackedMilestone', he: 'אבן דרך', en: 'Milestone', type: 'text', group: GROUP.report,
        sources: { he: ['trackedMilestoneHe', 'trackedMilestoneEn'], en: ['trackedMilestoneEn', 'trackedMilestoneHe'] },
        sortBy: 'trackedMilestoneOrder',
      },
      {
        key: 'trackingStatus', he: 'מצב', en: 'Status', type: 'text', group: GROUP.report,
        labels: {
          due: { he: 'צריך/ה להגיש', en: 'Due to submit' },
          overdue: { he: 'לא הוגש בזמן', en: 'Not submitted on time' },
          late: { he: 'הוגש באיחור', en: 'Submitted late' },
        },
      },
      { key: 'trackedDueDate', he: 'תאריך יעד', en: 'Due Date', type: 'date', group: GROUP.report },
      { key: 'trackedSubmittedAt', he: 'הוגש לראשונה', en: 'First Submitted', type: 'date', group: GROUP.report },
      { key: 'daysLate', he: 'ימי איחור', en: 'Days Late', type: 'number', group: GROUP.report },
      { key: 'daysUntilTrackedDue', he: 'ימים עד תאריך היעד', en: 'Days Until Due', type: 'number', group: GROUP.report },
      ...ENGAGEMENT_COLUMNS.filter((c) => c.key !== 'studentName'),
    ],
    perStudent: true,
    defaults: ['studentName', 'degreeType', 'projectType', 'advisorName', 'trackedMilestone', 'trackingStatus', 'trackedDueDate', 'trackedSubmittedAt', 'daysLate'],
  },
  // Projects/theses per supervisor, a shared one counting 0.5 each
  // (reports.ts's supervisionCountReport).
  'supervision-count': {
    columns: [
      { key: 'personName', he: 'מנחה', en: 'Supervisor', type: 'text', group: GROUP.report },
      { key: 'email', he: 'אימייל', en: 'Email', type: 'text', group: GROUP.report },
      { key: 'mscThesisCount', he: 'תזות — תואר שני', en: 'Master’s Theses', type: 'number', group: GROUP.report },
      { key: 'mscProjectCount', he: 'פרויקטים — תואר שני', en: 'Master’s Projects', type: 'number', group: GROUP.report },
      { key: 'mscTotal', he: 'סה"כ תואר שני', en: 'Master’s Total', type: 'number', group: GROUP.report },
      { key: 'bscProjectCount', he: 'פרויקטים — תואר ראשון', en: 'Bachelor’s Projects', type: 'number', group: GROUP.report },
      { key: 'activeTotal', he: 'סה"כ פעילים', en: 'Active Total', type: 'number', group: GROUP.report },
      { key: 'asPrimaryCount', he: 'כמנחה ראשי', en: 'As Main Supervisor', type: 'number', group: GROUP.report },
      { key: 'asSecondaryCount', he: 'כמנחה משני', en: 'As Secondary Supervisor', type: 'number', group: GROUP.report },
      { key: 'completedTotal', he: 'הסתיימו', en: 'Completed', type: 'number', group: GROUP.report },
      { key: 'activeStudents', he: 'סטודנטים', en: 'Students', type: 'list', group: GROUP.report },
    ],
    defaults: ['personName', 'mscThesisCount', 'mscProjectCount', 'mscTotal', 'activeStudents'],
  },
};

/** The administrative coordinator manages projects, not single students, so
 *  by default her reports name the project where others name the student (a
 *  group project's students would look like repeated rows). She can still
 *  add the student column herself. */
function defaultsFor(layout: ReportLayout, role: string): string[] {
  if (role !== 'administrative_secretary' || layout.perStudent || !layout.defaults.includes('studentName')) return layout.defaults;
  if (layout.defaults.includes('project')) return layout.defaults.filter((k) => k !== 'studentName');
  return layout.defaults.map((k) => (k === 'studentName' ? 'project' : k));
}

/** Every report's columns and this role's default pick. */
export function reportLayoutsFor(role: string): Record<string, ReportLayout> {
  return Object.fromEntries(
    Object.entries(LAYOUTS).map(([type, layout]) => [type, { columns: layout.columns, defaults: defaultsFor(layout, role) }])
  );
}

const CUSTOM_PREFIX = 'custom:';
const MAX_CUSTOM_COLUMNS = 20;
const MAX_CUSTOM_HEADER = 60;

/** The report's columns among `keys`: its own ones in the report's order
 *  (an unknown key, e.g. a column removed since it was saved, is dropped),
 *  then the user's written ones in the order they were added. */
export function pickColumns(reportType: string, keys: unknown): ReportColumn[] {
  const builtIn = Object.prototype.hasOwnProperty.call(LAYOUTS, reportType) ? LAYOUTS[reportType]!.columns : null;
  if (!builtIn || !Array.isArray(keys)) return [];
  const headers = keys
    .filter((k): k is string => typeof k === 'string' && k.startsWith(CUSTOM_PREFIX))
    .map((k) => k.slice(CUSTOM_PREFIX.length).replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM_HEADER))
    .filter(Boolean);
  return [
    ...builtIn.filter((c) => keys.includes(c.key)),
    ...[...new Set(headers)].slice(0, MAX_CUSTOM_COLUMNS).map((header): ReportColumn => ({
      key: CUSTOM_PREFIX + header, he: header, en: header, type: 'text', group: GROUP.custom,
    })),
  ];
}

/** `?columns=` → keys. Commas and percent signs are escaped within each key,
 *  since a written header can contain a comma. */
export function parseColumnsParam(param: string): string[] {
  return param.split(',').map((key) => {
    try {
      return decodeURIComponent(key);
    } catch {
      return key;
    }
  });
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
  if (v == null) return null; // unknown, including for yes/no columns
  if (col.type === 'boolean') return v === true ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No');
  if (col.type === 'number') return typeof v === 'number' ? v : (col.labels?.[String(v)]?.[lang] ?? String(v));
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
