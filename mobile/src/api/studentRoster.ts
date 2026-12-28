// src/api/studentRoster.ts
//
// Pre-registration student roster: system_admin / coordinators upload a list
// of {studentId, facultyId, degreeType} the institution has vouched for
// (see server/src/services/studentRoster.ts), and signup.tsx checks the
// entered ID + chosen degree against it before a student account can be
// created — see verifyStudentEligibility below.

import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { apiClient, getApiBaseUrl } from './apiClient';
import { auth } from '../firebase/firebase';
import type { ImportExportScope } from './userImportExport';

export interface RosterImportRowResult {
  row: number;
  studentId: string;
  status: 'imported' | 'skipped' | 'failed';
  reason?: string;
}

export interface RosterImportSummary {
  totalRows: number;
  /** Projects/theses created on supervisors' dashboards by this upload. */
  projectsCreated?: number;
  /** Already-registered students placed in their project by this upload. */
  studentsPlaced?: number;
  imported: number;
  skipped: number;
  failed: number;
  details: RosterImportRowResult[];
}

const ROSTER_IMPORT_PATH: Record<ImportExportScope, string> = {
  admin:       '/api/admin/student-roster/import',
  coordinator: '/api/coordinator/student-roster/import',
};

const ROSTER_TEMPLATE_PATH: Record<ImportExportScope, string> = {
  admin:       '/api/admin/student-roster/template',
  coordinator: '/api/coordinator/student-roster/template',
};

/**
 * Downloads the roster import template — built live on the server from the
 * current workflow templates and scoped to the downloader (a coordinator gets
 * their own faculty/programs; a system_admin passes the faculty) — and opens
 * the native share/save sheet. Same flow as userImportExport.ts's exportUsers.
 */
export async function downloadStudentRosterTemplate(scope: ImportExportScope, facultyId?: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Not signed in.');
  const token = await currentUser.getIdToken();
  const query = scope === 'admin' && facultyId ? `?facultyId=${encodeURIComponent(facultyId)}` : '';
  const destUri = `${FileSystem.cacheDirectory}student-roster-${facultyId ?? 'template'}.xlsx`;
  const result = await FileSystem.downloadAsync(`${getApiBaseUrl()}${ROSTER_TEMPLATE_PATH[scope]}${query}`, destUri, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (result.status !== 200) throw new Error(`Template download failed — HTTP ${result.status}`);
  await Sharing.shareAsync(result.uri, { mimeType: EXCEL_MIME_TYPES[0], dialogTitle: 'Student Roster Template' });
}

const EXCEL_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
];

/**
 * Opens the native file picker for an .xlsx/.xls file and uploads it to the
 * student-roster import endpoint for the given scope. Returns null if the
 * user cancels.
 */
export async function pickAndImportStudentRoster(scope: ImportExportScope): Promise<RosterImportSummary | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: EXCEL_MIME_TYPES,
    copyToCacheDirectory: true,
  });

  if (picked.canceled || !picked.assets?.length) return null;
  const file = picked.assets[0];
  if (!file) return null;

  const formData = new FormData();
  formData.append('file', {
    uri:  file.uri,
    name: file.name || 'roster.xlsx',
    type: file.mimeType || EXCEL_MIME_TYPES[0],
  } as any);

  const response = await apiClient.post(ROSTER_IMPORT_PATH[scope], formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });

  return response.data.summary as RosterImportSummary;
}

export interface RosterEntry {
  id: string;
  studentId: string;
  facultyId: string;
  degreeType: 'bachelors' | 'masters';
  major: string | null;
  fullName: string;
  used: boolean;
  usedByUid: string | null;
  usedAt: string | null;
  uploadedBy: string;
  uploadedAt: string;
  /** Uploaded as already part-way through; a supervisorId of null means that
   *  supervisor has no account yet (linked automatically once it exists). */
  inProgress?: {
    projectType: 'project' | 'thesis';
    supervisorEmail: string;
    supervisorId: string | null;
    supervisorName?: string | null;
    secondarySupervisorEmail: string | null;
    secondarySupervisorId: string | null;
    secondarySupervisorName?: string | null;
    completedMilestones: number;
  } | null;
  placedProjectId?: string;
  placementWaitingForSupervisor?: boolean;
  /** uploaded = never signed in (הועלה); free = signed in, not in a
   *  project/thesis (פנוי); in_project = in one with a milestone passed. */
  rosterState?: 'uploaded' | 'free' | 'in_project';
}

/** GET /api/admin/student-roster — system_admin only. Lets an admin actually
 *  see the pre-registration allowlist coordinators/admin upload, instead of
 *  it only ever being written to and read internally at signup time. */
export async function listStudentRoster(filter?: {
  facultyId?: string;
  degreeType?: 'bachelors' | 'masters';
  used?: boolean;
  q?: string;
}): Promise<RosterEntry[]> {
  const response = await apiClient.get('/api/admin/student-roster', { params: filter });
  return response.data.entries as RosterEntry[];
}

/** PATCH /api/admin/student-roster/:docId — edit a roster entry, or set
 *  `used: false` to re-open an ID for registration (e.g. after deleting a
 *  mistakenly-created account). */
export async function updateStudentRosterEntry(
  docId: string,
  updates: Partial<{ fullName: string; major: string | null; used: boolean; facultyId: string; degreeType: 'bachelors' | 'masters'; studentId: string }>
): Promise<void> {
  await apiClient.patch(`/api/admin/student-roster/${encodeURIComponent(docId)}`, updates);
}

export async function deleteStudentRosterEntry(docId: string): Promise<void> {
  await apiClient.delete(`/api/admin/student-roster/${encodeURIComponent(docId)}`);
}

/** POST /api/admin/student-roster — manual single-entry add, the "+" button
 *  counterpart to pickAndImportStudentRoster above. */
export async function createStudentRosterEntry(data: {
  studentId: string;
  facultyId: string;
  degreeType: 'bachelors' | 'masters';
  fullName: string;
  major?: string | null;
}): Promise<RosterEntry> {
  const response = await apiClient.post('/api/admin/student-roster', data);
  return response.data.entry as RosterEntry;
}

export interface EligibilityCheckResult {
  /** Not confirmed by the list, but this faculty reviews such signups when
   *  made with an email of `requestEmailDomain` (src/api/signupRequests.ts). */
  canRequestApproval?: boolean;
  requestEmailDomain?: string;
  eligible: boolean;
  message?: string;
}

/**
 * PUBLIC endpoint — called before any Firebase Auth account exists (see
 * signup.tsx). Fail-fast UX check only; the server re-checks authoritatively
 * before the account is actually created.
 */
export async function verifyStudentEligibility(params: {
  studentId: string;
  facultyId: string;
  degreeType: string;
  major?: string | null;
}): Promise<EligibilityCheckResult> {
  const response = await apiClient.post('/api/users/verify-eligibility', { ...params, acceptsApproval: true });
  return response.data as EligibilityCheckResult;
}
