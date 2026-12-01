// src/services/reportPreferences.ts
//
// What a user last chose on the Reports screen — filters, report type, and
// the columns per report type — restored the next time they open it, so only
// the projects are left to pick. Kept per role, since one person's roles see
// different data, and on the server so web and mobile share it.
// Stored in users/{uid}/private/reportPreferences: server-only, and (unlike
// users/{uid} itself) a save here doesn't wake the live listeners on the
// user's profile.

import { db } from '../config/firebase.js';
import { pickColumns } from './reportColumns.js';

const TEXT_FILTERS = [
  'startYear', 'facultyId', 'degreeType', 'projectType', 'milestoneType', 'processStatus', 'examinerId', 'advisorId',
] as const;
type TextFilter = typeof TEXT_FILTERS[number];

export interface ReportPreferences {
  /** '' = not filtered. */
  filters: Record<TextFilter, string> & { overdueOnly: boolean };
  reportType: string | null;
  /** Report type → chosen column keys; a type missing here uses its defaults. */
  columns: Record<string, string[]>;
}

/** Any stored or submitted value → a complete, known-fields-only shape. */
export function readReportPreferences(raw: unknown, reportTypes: readonly string[]): ReportPreferences {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { filters?: any; reportType?: unknown; columns?: any };
  const filters = { overdueOnly: r.filters?.overdueOnly === true } as ReportPreferences['filters'];
  for (const key of TEXT_FILTERS) {
    const v = r.filters?.[key];
    filters[key] = typeof v === 'string' ? v.slice(0, 200) : '';
  }
  const columns: Record<string, string[]> = {};
  for (const type of reportTypes) {
    const keys = pickColumns(type, r.columns?.[type]).map((c) => c.key);
    if (keys.length > 0) columns[type] = keys;
  }
  return {
    filters,
    reportType: typeof r.reportType === 'string' && reportTypes.includes(r.reportType) ? r.reportType : null,
    columns,
  };
}

const prefsRef = (uid: string) => db.collection('users').doc(uid).collection('private').doc('reportPreferences');

export async function getReportPreferences(uid: string, role: string, reportTypes: readonly string[]): Promise<ReportPreferences> {
  const snap = await prefsRef(uid).get();
  return readReportPreferences(snap.data()?.[role], reportTypes);
}

export async function saveReportPreferences(uid: string, role: string, prefs: ReportPreferences): Promise<void> {
  // mergeFields replaces this role's whole entry (so a reset column pick is
  // really gone) and leaves the user's other roles alone.
  await prefsRef(uid).set({ [role]: prefs }, { mergeFields: [role] });
}
