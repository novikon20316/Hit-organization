// src/controllers/reportsController.ts
//
// The reports suite (requirements doc section 12). One dispatch endpoint per
// report type, plus an Excel-export variant of each — see services/reports.ts
// for the actual data-gathering logic and services/reportColumns.ts for the
// columns and the Excel file; this file is dispatch + access control, plus
// the fixed-column export older app versions still use.

import { Response } from 'express';
import * as XLSX from 'xlsx';
import { AuthenticatedRequest, getUserRoles, matchedRole } from '../middleware/auth.js';
import {
  ReportFilters,
  fullStatusReport,
  noAdvisorReport,
  proposalDelayReport,
  examinerTrackingReport,
  missingForClosureReport,
  stuckStudentsReport,
  statuteYearExceedanceReport,
  loadReport,
  repositoryReport,
  gradeExportReport,
  projectListReport,
  milestoneTrackingReport,
  supervisionCountReport,
} from '../services/reports.js';
import { buildReportWorkbook, parseColumnsParam, pickColumns, reportLayoutsFor } from '../services/reportColumns.js';
import { getReportPreferences, readReportPreferences, saveReportPreferences } from '../services/reportPreferences.js';
import { effectiveFacultyIds, withinCoordinatorScope, type RoleFacultyField } from '../services/scopeAuthorization.js';
import { L } from '../utils/localize.js';

const REPORT_ROLES = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head', 'system_admin'];

// Which *FacultyIds field each report-viewing role's own scope reads from —
// faculty_admin/program_head/grad_school_head can each view reports for
// their own faculty or any extra one granted for that role (see
// resolveFacultyScope below). coordinator/administrative_secretary have no
// entry here — resolveFacultyScope resolves them directly instead: a real
// single facultyId for 'coordinator', or coordinatorScopes for
// administrative_secretary (whose own facultyId is always the 'all'
// sentinel, never a real faculty — see that function).
const REPORT_ROLE_FACULTY_FIELD: Record<string, RoleFacultyField> = {
  faculty_admin: 'facultyAdminFacultyIds',
  program_head: 'programHeadFacultyIds',
  grad_school_head: 'gradSchoolHeadFacultyIds',
};

export const REPORT_TYPES = [
  'full-status', 'no-advisor', 'proposal-delay', 'examiner-tracking',
  'missing-closure', 'stuck-students', 'statute-exceedance', 'load', 'repository',
  'grade-export', 'milestone-tracking', 'supervision-count',
] as const;
type ReportType = typeof REPORT_TYPES[number];

function parseFilters(req: AuthenticatedRequest, scope: ResolvedScope): ReportFilters {
  const q = req.query as Record<string, string | undefined>;
  return {
    facultyId: scope.facultyId,
    facultyIds: scope.facultyIds,
    projectFilter: scope.projectFilter,
    startYear: q.startYear ? Number(q.startYear) : undefined,
    // A scope-pinned degree (grad_school_head: masters only) overrides
    // whatever the client asked for.
    degreeType: scope.degreeType ?? (q.degreeType || undefined),
    projectType: q.projectType || undefined,
    processStatus: q.processStatus || undefined,
    advisorId: q.advisorId || undefined,
    examinerId: q.examinerId || undefined,
    milestoneType: q.milestoneType || undefined,
    overdueOnly: q.overdueOnly === 'true',
    projectId: q.projectId || undefined,
    // Comma-separated, matching how every other multi-value filter here is
    // passed (see e.g. advisorId/examinerId as plain strings) — sent by
    // SystemAdminReportsFlow.tsx's checkbox selection.
    projectIds: q.projectIds ? q.projectIds.split(',').filter(Boolean) : undefined,
  };
}

async function runReport(type: ReportType, filters: ReportFilters) {
  switch (type) {
    case 'full-status':        return fullStatusReport(filters);
    case 'no-advisor':         return noAdvisorReport(filters);
    case 'proposal-delay':     return proposalDelayReport(filters);
    case 'examiner-tracking':  return examinerTrackingReport(filters);
    case 'missing-closure':    return missingForClosureReport(filters);
    case 'stuck-students':     return stuckStudentsReport(filters);
    case 'statute-exceedance': return statuteYearExceedanceReport(filters);
    case 'load':               return loadReport(filters);
    case 'repository':         return repositoryReport(filters);
    case 'grade-export':       return gradeExportReport(filters);
    case 'milestone-tracking': return milestoneTrackingReport(filters);
    case 'supervision-count':  return supervisionCountReport(filters);
  }
}

/** A report's rows as the clients show them. The full milestone documents
 *  (grades, comments, submissions) stay on the server: no column uses them. */
function withoutMilestones(rows: any[]): Record<string, unknown>[] {
  return rows.map(({ milestones: _milestones, ...row }) => row);
}

function sendWorkbook(res: Response, reportType: string, buffer: Buffer) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${reportType}.xlsx"`);
  return res.status(200).send(buffer);
}

interface ResolvedScope {
  facultyId?: string | undefined;
  facultyIds?: string[] | undefined;
  degreeType?: string | undefined;
  projectFilter?: ReportFilters['projectFilter'];
  error?: { status: number; message: string } | undefined;
}

/** Resolves the effective facultyId scope, or a 403/400 if the request is out of bounds. */
function resolveFacultyScope(req: AuthenticatedRequest): ResolvedScope {
  // The role the Reports screen is open as (?role=) decides the scope — a
  // grad school head acting as administrative coordinator must get the
  // coordinator's faculties, not every faculty of the grad-head role.
  // Older clients send no role: then the first report role held, as before.
  const role = requestedRole(req, req.query.role) ?? matchedRole(req.user, REPORT_ROLES);
  if (!role) {
    return { error: { status: 403, message: L(req, 'You do not have permission to view reports.', 'אין לך הרשאה לצפות בדוחות.') } };
  }
  const requested = (req.query.facultyId as string | undefined) ?? undefined;

  // system_admin: always fully unrestricted, unchanged.
  if (role === 'system_admin') {
    return { facultyId: requested }; // omitted = all faculties
  }

  // faculty_admin/program_head/grad_school_head: may request their own
  // faculty OR any extra faculty granted for that role (see
  // effectiveFacultyIds) — grad_school_head used to be blanket cross-faculty
  // by role alone; it's now scoped the same way as the other two, just
  // against its own field. 'all' (explicit, or a grandfathered legacy
  // account) still means fully unrestricted.
  const field = REPORT_ROLE_FACULTY_FIELD[role];
  if (field) {
    const eff = effectiveFacultyIds(req.user!, field);
    if (requested && eff !== 'all' && !eff.includes(requested)) {
      return { error: { status: 403, message: L(req, 'You may only view reports for your own assigned faculties.', 'ניתן לצפות בדוחות רק לפקולטות המוקצות לך.') } };
    }
    // grad_school_head oversees masters only, across every faculty granted
    // to her (the Reports UI has no faculty picker for this role, so with
    // nothing requested she gets all of them, not just her own facultyId).
    if (role === 'grad_school_head') {
      if (requested || eff === 'all') return { facultyId: requested, degreeType: 'masters' };
      return { facultyIds: eff, degreeType: 'masters' };
    }
    if (eff === 'all') return { facultyId: requested };
    return { facultyId: requested ?? req.user?.facultyId };
  }

  // coordinator/administrative_secretary: administrative_secretary is
  // provisioned with facultyId 'all' (see CROSS_FACULTY_ROLES in
  // userController.ts) — her real scope lives in req.user.coordinatorScopes
  // (same {facultyId, major?} tuples getProjectCoordinatorDashboard already
  // resolves from). Matching on req.user.facultyId directly (the old
  // behavior here) meant querying projects for the literal string 'all',
  // which no real project ever has — so every report silently came back
  // empty for her regardless of which degree she's actually responsible
  // for. 'coordinator' has a real single facultyId already, so this only
  // ever changes behavior for administrative_secretary.
  const scopeFacultyIds = [...new Set(
    (req.user?.coordinatorScopes ?? []).length > 0
      ? req.user!.coordinatorScopes.map((s) => s.facultyId)
      : req.user?.facultyId && req.user.facultyId !== 'all' ? [req.user.facultyId] : []
  )];

  if (scopeFacultyIds.length === 0) {
    // No scope assigned yet — nothing to see, not "everything" (same
    // fail-closed contract as getProjectCoordinatorDashboard's
    // noScopeAssigned and withinCoordinatorScope's 'all'-with-no-scopes
    // fallback).
    return { error: { status: 403, message: L(req, 'No faculty/degree scope is assigned to your account yet.', 'לא הוקצה לחשבונך תחום פקולטה/תואר עדיין.') } };
  }
  // The facultyId query above can't express a scope's major/degree — a
  // coordinator scoped to one major used to get the whole faculty's rows.
  const user = req.user!;
  const projectFilter = (p: FirebaseFirestore.DocumentData) => withinCoordinatorScope(user, {
    facultyId: p.facultyId ?? '',
    major: p.major || undefined,
    degreeLevel: p.degreeType || undefined,
    processType: p.projectType || undefined,
  });
  if (requested) {
    if (!scopeFacultyIds.includes(requested)) {
      return { error: { status: 403, message: L(req, 'You may only view reports for your own assigned faculties.', 'ניתן לצפות בדוחות רק לפקולטות המוקצות לך.') } };
    }
    return { facultyId: requested, projectFilter };
  }
  if (scopeFacultyIds.length === 1) {
    return { facultyId: scopeFacultyIds[0], projectFilter };
  }
  // More than one distinct faculty scope with nothing requested — the
  // Reports UI has no faculty picker for this role, and Firestore's project
  // query below only takes one facultyId at a time. Rather than silently
  // pick one (hiding the other scope's data) or fall back to unrestricted
  // (leaking outside her scope), surface it as a limitation.
  return { error: { status: 400, message: L(req, 'Your account has more than one assigned faculty/degree scope — pass ?facultyId= to pick which one to report on.', 'לחשבונך הוקצה יותר מתחום פקולטה/תואר אחד — יש להעביר ?facultyId= כדי לבחור על איזה מהם להפיק דוח.') } };
}

// ─── GET /api/reports/projects ─────────────────────────────────────────────────
// Feeds the administrative coordinator's project-first Reports flow (see
// web/app/reports/AdminCoordinatorReportsFlow.tsx): she picks one of her own
// projects before picking which of the 10 report types to run for it. Scoped
// identically to every other report endpoint (same resolveFacultyScope), so
// this can't list a project outside her assigned coordinatorScopes.
export const getReportProjects = async (req: AuthenticatedRequest, res: Response) => {
  const scope = resolveFacultyScope(req);
  if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });

  try {
    const filters = parseFilters(req, scope);
    const projects = await projectListReport(filters);
    return res.status(200).json({ projects });
  } catch (error) {
    console.error('getReportProjects error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load projects.', 'טעינת הפרויקטים נכשלה.') });
  }
};

/** The role the Reports screen is open as (a multi-role user switches between
 *  theirs) — only ever a report role the caller really holds. */
function requestedRole(req: AuthenticatedRequest, role: unknown): string | null {
  return typeof role === 'string' && REPORT_ROLES.includes(role) && getUserRoles(req.user).includes(role) ? role : null;
}

// ─── GET /api/reports/setup?role= ──────────────────────────────────────────────
// Everything the Reports screen needs before anything is picked: the columns
// each report offers, and what this user chose last time.
export const getReportSetup = async (req: AuthenticatedRequest, res: Response) => {
  const role = requestedRole(req, req.query.role);
  if (!role) return res.status(403).json({ message: L(req, 'You do not have permission to view reports.', 'אין לך הרשאה לצפות בדוחות.') });
  try {
    const preferences = await getReportPreferences(req.user!.uid, role, REPORT_TYPES);
    return res.status(200).json({ reports: reportLayoutsFor(role), preferences });
  } catch (error) {
    console.error('getReportSetup error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the reports screen.', 'טעינת מסך הדוחות נכשלה.') });
  }
};

// ─── PUT /api/reports/preferences { role, preferences } ────────────────────────
// The caller's own saved choices only; what's stored is always the server's
// normalized shape, never the raw body.
export const updateReportPreferences = async (req: AuthenticatedRequest, res: Response) => {
  const role = requestedRole(req, req.body?.role);
  if (!role) return res.status(403).json({ message: L(req, 'You do not have permission to view reports.', 'אין לך הרשאה לצפות בדוחות.') });
  try {
    await saveReportPreferences(req.user!.uid, role, readReportPreferences(req.body?.preferences, REPORT_TYPES));
    return res.status(200).json({ saved: true });
  } catch (error) {
    console.error('updateReportPreferences error:', error);
    return res.status(500).json({ message: L(req, 'Failed to save your report choices.', 'שמירת הבחירות שלך נכשלה.') });
  }
};

const MAX_EXPORT_ROWS = 10_000;

// ─── POST /api/reports/:reportType/export { columns, rows, lang } ──────────────
// The report exactly as it's open on screen: the client sends back the rows
// left after the user's own filtering and sorting. Reads no data — it only
// turns rows the caller already has into a file, under the report's own
// known columns.
export const exportReportView = async (req: AuthenticatedRequest, res: Response) => {
  const { reportType } = req.params;
  if (!matchedRole(req.user, REPORT_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view reports.', 'אין לך הרשאה לצפות בדוחות.') });
  }
  const columns = typeof reportType === 'string' ? pickColumns(reportType, req.body?.columns) : [];
  const rows = req.body?.rows;
  if (columns.length === 0 || !Array.isArray(rows) || rows.length > MAX_EXPORT_ROWS
    || !rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
    return res.status(400).json({ message: L(req, 'Invalid export request.', 'בקשת הייצוא אינה תקינה.') });
  }
  try {
    const buffer = await buildReportWorkbook(reportType as string, columns, rows, req.body.lang === 'en' ? 'en' : 'he');
    return sendWorkbook(res, reportType as string, buffer);
  } catch (error) {
    console.error(`exportReportView(${reportType}) error:`, error);
    return res.status(500).json({ message: L(req, 'Failed to export report.', 'ייצוא הדוח נכשל.') });
  }
};

// ─── GET /api/reports/:reportType ──────────────────────────────────────────────
export const getReport = async (req: AuthenticatedRequest, res: Response) => {
  const { reportType } = req.params;
  if (!reportType || typeof reportType !== 'string' || !REPORT_TYPES.includes(reportType as ReportType)) {
    return res.status(400).json({ message: L(req, `Unknown report type: ${reportType}`, `סוג דוח לא מוכר: ${reportType}`) });
  }

  const scope = resolveFacultyScope(req);
  if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });

  try {
    const filters = parseFilters(req, scope);
    const result = await runReport(reportType as ReportType, filters);
    const data = Array.isArray(result)
      ? withoutMilestones(result)
      : { ...result, students: withoutMilestones(result.students) };
    return res.status(200).json({ reportType, filters, data });
  } catch (error: any) {
    console.error(`getReport(${reportType}) error:`, error);
    return res.status(500).json({ message: L(req, 'Failed to generate report.', 'הפקת הדוח נכשלה.') });
  }
};

// ─── GET /api/reports/:reportType/export ───────────────────────────────────────
export const exportReport = async (req: AuthenticatedRequest, res: Response) => {
  const { reportType } = req.params;
  if (!reportType || typeof reportType !== 'string' || !REPORT_TYPES.includes(reportType as ReportType)) {
    return res.status(400).json({ message: L(req, `Unknown report type: ${reportType}`, `סוג דוח לא מוכר: ${reportType}`) });
  }

  const scope = resolveFacultyScope(req);
  if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });

  try {
    const filters = parseFilters(req, scope);
    const data = await runReport(reportType as ReportType, filters);
    // Excel export defaults to English (the original behavior for every
    // role); the administrative coordinator's project-first flow
    // (AdminCoordinatorReportsFlow.tsx) sends ?lang=he alongside its Hebrew
    // on-page preview so the downloaded file matches what she already sees.
    const lang: 'he' | 'en' = req.query.lang === 'he' ? 'he' : 'en';

    // The user's own column pick. App versions from before the column picker
    // don't send one and keep getting the fixed-column file below.
    if (typeof req.query.columns === 'string') {
      const columns = pickColumns(reportType, parseColumnsParam(req.query.columns));
      if (columns.length === 0) {
        return res.status(400).json({ message: L(req, 'Choose at least one column.', 'יש לבחור לפחות עמודה אחת.') });
      }
      const tableRows = (Array.isArray(data) ? data : data.students) as unknown as Record<string, unknown>[];
      return sendWorkbook(res, reportType, await buildReportWorkbook(reportType, columns, tableRows, lang));
    }

    const rows = flattenForExport(reportType as ReportType, data, lang);

    const worksheet = XLSX.utils.json_to_sheet(rows);
    if (rows.length > 0) {
      const headers = Object.keys(rows[0]!);
      worksheet['!cols'] = headers.map((h) => ({ wch: Math.max(h.length + 2, 14) }));
    }
    const workbook = XLSX.utils.book_new();
    if (lang === 'he') workbook.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(workbook, worksheet, reportType.slice(0, 31));
    return sendWorkbook(res, reportType, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
  } catch (error: any) {
    console.error(`exportReport(${reportType}) error:`, error);
    return res.status(500).json({ message: L(req, 'Failed to export report.', 'ייצוא הדוח נכשל.') });
  }
};

// Hebrew labels for the handful of raw enum-ish values these reports carry
// (degreeType/projectType/projectStatus/examinerType/opinionStatus/
// exceptionLevel) — mirrors the label maps already defined client-side in
// web/app/reports/page.tsx (DEGREE_TYPE_LABEL etc.), duplicated here since
// the server can't import from web/. Falls back to the raw value for
// anything unmapped rather than dropping it.
const HE_LABELS: Record<string, string> = {
  bachelors: 'תואר ראשון', masters: 'תואר שני',
  project: 'פרויקט', thesis: 'תזה',
  active: 'פעיל', in_progress: 'בתהליך', completed: 'הושלם', withdrawn: 'פרש/ה', admin_closed: 'נסגר מנהלתית',
  internal: 'פנימי', external: 'חיצוני',
  pending: 'ממתין', accepted: 'התקבל', declined: 'נדחה', submitted: 'הוגש',
  none: 'ללא', warning: 'אזהרה', overdue: 'חריגה',
  advisor: 'מנחה', examiner: 'בוחן',
};
const he = (v: unknown): unknown => (typeof v === 'string' ? HE_LABELS[v] ?? v : v);

/** Per-report-type flattening — each report's shape differs, Excel needs flat
 *  rows. `lang` picks which language's column headers AND values to use;
 *  'en' (the default, everyone else's export) keeps the original English-only
 *  behavior byte-for-byte. */
function flattenForExport(type: ReportType, data: any, lang: 'he' | 'en' = 'en'): Record<string, any>[] {
  // Newer reports have no fixed-column file: they're only reached from app
  // versions that send ?columns=, so this is a plain fallback.
  if (type === 'milestone-tracking') {
    return (data as any[]).map((r) => lang === 'he'
      ? { 'סטודנט': r.studentName, 'מנחה': r.advisorName, 'אבן דרך': r.trackedMilestoneHe, 'מצב': r.trackingStatus, 'תאריך יעד': r.trackedDueDate ?? '', 'הוגש לראשונה': r.trackedSubmittedAt ?? '', 'ימי איחור': r.daysLate ?? '' }
      : { Student: r.studentName, Advisor: r.advisorName, Milestone: r.trackedMilestoneEn, Status: r.trackingStatus, DueDate: r.trackedDueDate ?? '', FirstSubmitted: r.trackedSubmittedAt ?? '', DaysLate: r.daysLate ?? '' });
  }
  if (type === 'supervision-count') {
    return (data as any[]).map((r) => lang === 'he'
      ? { 'שם': r.personName, 'תזות (ת"ש)': r.mscThesisCount, 'פרויקטים (ת"ש)': r.mscProjectCount, 'סה"כ תואר שני': r.mscTotal, 'פרויקטים (ת"ר)': r.bscProjectCount }
      : { Name: r.personName, MScTheses: r.mscThesisCount, MScProjects: r.mscProjectCount, MScTotal: r.mscTotal, BScProjects: r.bscProjectCount });
  }
  if (lang === 'en') {
    switch (type) {
      case 'full-status':
      case 'no-advisor':
      case 'proposal-delay':
        return (data as any[]).map((r) => ({
          Student: r.studentName, Faculty: r.facultyNameEn, Degree: r.degreeType, Track: r.projectType,
          Major: r.major, Year: r.yearOfStudy, Advisor: r.advisorName, SecondaryAdvisor: r.secondaryAdvisorName ?? '',
          Topic: r.projectTitleEn || r.projectTitleHe, Status: r.projectStatus,
          CurrentMilestone: r.currentMilestoneNameEn || r.currentMilestoneType, DaysInStage: r.daysInStage,
          Overdue: r.isOverdue ? 'Yes' : 'No', StartYear: r.startYear ?? '',
        }));
      case 'examiner-tracking':
        return (data as any[]).map((r) => ({
          Examiner: r.examinerName, Type: r.examinerType, Student: r.studentName, Project: r.projectTitle,
          InvitedAt: r.invitedAt ?? '', AcceptedAt: r.acceptedAt ?? '', SubmittedAt: r.submittedAt ?? '',
          DaysElapsed: r.daysElapsed ?? '', Status: r.opinionStatus, Exception: r.exceptionLevel,
        }));
      case 'missing-closure':
        return (data as any[]).map((r) => ({
          Student: r.studentName, Faculty: r.facultyNameEn, Advisor: r.advisorName,
          Topic: r.projectTitleEn || r.projectTitleHe, Missing: (r.missing as string[]).join(', '),
        }));
      case 'stuck-students': {
        const d = data as { threshold: number; byMilestone: any[]; students: any[] };
        return d.students.map((r) => ({
          Student: r.studentName, Faculty: r.facultyNameEn, CurrentMilestone: r.currentMilestoneNameEn || r.currentMilestoneType,
          DaysInStage: r.daysInStage, ThresholdDays: d.threshold,
        }));
      }
      case 'statute-exceedance':
        return (data as any[]).map((r) => ({
          Student: r.studentName, Faculty: r.facultyNameEn, Degree: r.degreeType,
          ProgramStart: r.programStartDate ?? '', ExpectedCompletion: r.expectedCompletionDate,
          YearsOverdue: r.yearsOverdue, Advisor: r.advisorName,
        }));
      case 'load':
        return (data as any[]).map((r) => ({
          Name: r.personName, Role: r.role, Active: r.activeCount, Pending: r.pendingReviewCount,
        }));
      case 'repository':
        return (data as any[]).map((r) => ({
          TitleHe: r.projectTitleHe, TitleEn: r.projectTitleEn, Student: r.studentName, Advisor: r.advisorName,
          Faculty: r.facultyNameEn, FinalGrade: r.finalGrade ?? '', CompletedAt: r.completedAt ?? '',
        }));
      case 'grade-export':
        return (data as any[]).map((r) => ({
          FullName: r.studentName, ID: r.studentIdNumber ?? '', ProjectTitle: r.projectTitleEn || r.projectTitleHe,
          Supervisor: r.advisorName, Year: r.startYearHebrew ?? '', Status: r.projectStatus, Grade: r.finalGrade ?? '',
        }));
    }
  }

  switch (type) {
    case 'full-status':
    case 'no-advisor':
    case 'proposal-delay':
      return (data as any[]).map((r) => ({
        'סטודנט': r.studentName, 'פקולטה': r.facultyNameHe, 'תואר': he(r.degreeType), 'מסלול': he(r.projectType),
        'חוג': r.major, 'שנת לימודים': r.yearOfStudy, 'מנחה': r.advisorName, 'מנחה משנה': r.secondaryAdvisorName ?? '',
        'נושא/פרויקט': r.projectTitleHe || r.projectTitleEn, 'סטטוס': he(r.projectStatus),
        'אבן דרך נוכחית': r.currentMilestoneNameHe || r.currentMilestoneType, 'ימים בשלב': r.daysInStage,
        'חריגה': r.isOverdue ? 'כן' : 'לא', 'שנת התחלה': r.startYear ?? '',
      }));
    case 'examiner-tracking':
      return (data as any[]).map((r) => ({
        'בוחן': r.examinerName, 'סוג': he(r.examinerType), 'סטודנט': r.studentName, 'פרויקט/תזה': r.projectTitle,
        'תאריך הזמנה': r.invitedAt ?? '', 'תאריך אישור': r.acceptedAt ?? '', 'תאריך הגשה': r.submittedAt ?? '',
        'ימים שחלפו': r.daysElapsed ?? '', 'סטטוס חוו"ד': he(r.opinionStatus), 'רמת חריגה': he(r.exceptionLevel),
      }));
    case 'missing-closure':
      return (data as any[]).map((r) => ({
        'סטודנט': r.studentName, 'פקולטה': r.facultyNameHe, 'מנחה': r.advisorName,
        'נושא/פרויקט': r.projectTitleHe || r.projectTitleEn, 'חסר': (r.missing as string[]).join(', '),
      }));
    case 'stuck-students': {
      const d = data as { threshold: number; byMilestone: any[]; students: any[] };
      return d.students.map((r) => ({
        'סטודנט': r.studentName, 'פקולטה': r.facultyNameHe, 'אבן דרך': r.currentMilestoneNameHe || r.currentMilestoneType,
        'ימים בשלב': r.daysInStage, 'סף ימים': d.threshold,
      }));
    }
    case 'statute-exceedance':
      return (data as any[]).map((r) => ({
        'סטודנט': r.studentName, 'פקולטה': r.facultyNameHe, 'תואר': he(r.degreeType),
        'תחילת לימודים': r.programStartDate ?? '', 'תאריך סיום צפוי': r.expectedCompletionDate,
        'שנות חריגה': r.yearsOverdue, 'מנחה': r.advisorName,
      }));
    case 'load':
      return (data as any[]).map((r) => ({
        'שם': r.personName, 'תפקיד': he(r.role), 'פעילים': r.activeCount, 'ממתינים': r.pendingReviewCount,
      }));
    case 'repository':
      return (data as any[]).map((r) => ({
        'כותרת': r.projectTitleHe || r.projectTitleEn, 'סטודנט': r.studentName, 'מנחה': r.advisorName,
        'פקולטה': r.facultyNameHe, 'ציון סופי': r.finalGrade ?? '', 'תאריך סיום': r.completedAt ?? '',
      }));
    case 'grade-export':
      return (data as any[]).map((r) => ({
        'שם מלא': r.studentName, 'ת.ז.': r.studentIdNumber ?? '', 'שם פרויקט/תזה': r.projectTitleHe || r.projectTitleEn,
        'שם המנחה': r.advisorName, 'שנה': r.startYearHebrew ?? '', 'סטטוס': he(r.projectStatus), 'ציון': r.finalGrade ?? '',
      }));
  }
}
