// src/api/reports.ts
//
// The reports suite (see server/src/services/reports.ts). One JSON fetch
// helper + one Excel-export helper, both parameterized by report type and
// filters so Reports.tsx doesn't need one function per report.

import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { apiClient, getApiBaseUrl } from './apiClient';
import { auth } from '../firebase/firebase';
import { columnsParam, exportRow, type ReportColumn, type ReportLang, type ReportRow } from '../../components/reports/reportTable';

export type ReportType =
  | 'full-status' | 'no-advisor' | 'proposal-delay' | 'examiner-tracking'
  | 'missing-closure' | 'stuck-students' | 'statute-exceedance' | 'load' | 'repository'
  | 'grade-export'
  | 'milestone-tracking'
  | 'supervision-count';

export interface ReportFilters {
  /** The role the Reports screen is open as — the server scopes by it. */
  role?: string;
  facultyId?: string;
  startYear?: number;
  degreeType?: string;
  projectType?: string;
  processStatus?: string;
  advisorId?: string;
  examinerId?: string;
  milestoneType?: string;
  overdueOnly?: boolean;
  /** Narrows to a hand-picked set of projects — the project-first Reports
   *  screen (Reports.tsx) lets the user check off several projects/theses
   *  before running a report. Sent comma-joined (String() on an array does
   *  this automatically), matching the server's parseFilters parsing. */
  projectIds?: string[];
}

/** What the user last chose on the Reports screen, kept on the server per
 *  role and shared with web — see server/src/services/reportPreferences.ts. */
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

/** Each report's columns come from the server
 *  (server/src/services/reportColumns.ts), with this role's default pick. */
export interface ReportSetup {
  reports: Record<ReportType, { columns: ReportColumn[]; defaults: string[] }>;
  preferences: ReportPreferences;
}

export interface ReportProject {
  id: string;
  projectTitleHe: string;
  projectTitleEn: string;
  advisorName: string;
  startYearHebrew: string | null;
  /** Absent from servers older than the project table. */
  studentNames?: string[];
  projectType?: string;
  projectStatus?: string;
}

function buildQuery(filters: ReportFilters & { columns?: string; lang?: ReportLang }): string {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)) params.set(k, String(v));
  });
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export async function fetchReportSetup(role: string): Promise<ReportSetup> {
  const res = await apiClient.get(`/api/reports/setup?role=${encodeURIComponent(role)}`);
  return res.data;
}

export async function saveReportPreferences(role: string, preferences: ReportPreferences): Promise<void> {
  await apiClient.put('/api/reports/preferences', { role, preferences });
}

export async function fetchReport(reportType: ReportType, filters: ReportFilters = {}): Promise<any> {
  const res = await apiClient.get(`/api/reports/${reportType}${buildQuery(filters)}`);
  return res.data.data;
}

/** GET /api/reports/projects — feeds the project-first flow's checklist:
 *  every project/thesis the current role is permitted to see (scoped
 *  server-side, see reportsController.ts's resolveFacultyScope), narrowed by
 *  whichever of the filters above are set. */
export async function fetchReportProjects(filters: ReportFilters = {}): Promise<ReportProject[]> {
  const res = await apiClient.get(`/api/reports/projects${buildQuery(filters)}`);
  return res.data.projects ?? [];
}

async function shareReportFile(uri: string, reportType: ReportType): Promise<void> {
  await Sharing.shareAsync(uri, {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    dialogTitle: `${reportType} report`,
  });
}

/** The checked projects (filters.projectIds), with the chosen columns —
 *  as .xlsx, opened in the native share/save sheet. */
export async function exportReport(
  reportType: ReportType, filters: ReportFilters, columns: string[], lang: ReportLang,
): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Not signed in.');
  const token = await currentUser.getIdToken();

  const destUri = `${FileSystem.cacheDirectory}${reportType}.xlsx`;
  const result = await FileSystem.downloadAsync(
    `${getApiBaseUrl()}/api/reports/${reportType}/export${buildQuery({ ...filters, columns: columnsParam(columns), lang })}`,
    destUri,
    { headers: { Authorization: `Bearer ${token}` } }
  );

  if (result.status !== 200) {
    throw new Error(`Export failed — HTTP ${result.status}`);
  }

  await shareReportFile(result.uri, reportType);
}

/** An open report as it's on screen — its filtered, sorted rows. */
export async function exportReportView(
  reportType: ReportType, columns: ReportColumn[], rows: ReportRow[], lang: ReportLang,
): Promise<void> {
  const res = await apiClient.post<ArrayBuffer>(`/api/reports/${reportType}/export`, {
    columns: columns.map((c) => c.key),
    rows: rows.map((r) => exportRow(r, columns)),
    lang,
  }, { responseType: 'arraybuffer' });

  const file = new File(Paths.cache, `${reportType}.xlsx`);
  file.create({ overwrite: true });
  file.write(new Uint8Array(res.data));
  await shareReportFile(file.uri, reportType);
}
