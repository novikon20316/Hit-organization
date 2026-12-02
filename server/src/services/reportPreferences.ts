// src/services/reportPreferences.ts
//
// What a user last chose on the Reports screen — filters, report type, and
// the columns per report type — restored the next time they open it, so only
// the projects are left to pick. Also their named saved choices: a set of
// filters + report type + columns they keep and apply with one click. Kept per role, since one person's roles see
// different data, and on the server so web and mobile share it.
// Stored in users/{uid}/private/reportPreferences: server-only, and (unlike
// users/{uid} itself) a save here doesn't wake the live listeners on the
// user's profile.

import { FieldPath } from 'firebase-admin/firestore';
import { db } from '../config/firebase.js';
import { pickColumns } from './reportColumns.js';

const TEXT_FILTERS = [
  'startYear', 'facultyId', 'degreeType', 'projectType', 'milestoneType', 'processStatus', 'examinerId', 'advisorId',
] as const;
type TextFilter = typeof TEXT_FILTERS[number];

type ReportFilterValues = Record<TextFilter, string> & { overdueOnly: boolean };

export const MAX_SAVED_CHOICES = 20;
export const MAX_SAVED_CHOICE_NAME = 60;

/** A named set of choices the user keeps; applying it sets the filters,
 *  report type and that report's columns at once. */
export interface SavedReportChoice {
  id: string;
  name: string;
  filters: ReportFilterValues;
  reportType: string;
  /** Empty = the report's default columns. */
  columns: string[];
}

export interface ReportPreferences {
  /** '' = not filtered. */
  filters: ReportFilterValues;
  reportType: string | null;
  /** Report type → chosen column keys; a type missing here uses its defaults. */
  columns: Record<string, string[]>;
  /** Absent only in a save from an app version that predates saved choices —
   *  then the stored list is kept as it is. */
  saved?: SavedReportChoice[];
}

function readFilters(raw: any): ReportFilterValues {
  const filters = { overdueOnly: raw?.overdueOnly === true } as ReportFilterValues;
  for (const key of TEXT_FILTERS) {
    const v = raw?.[key];
    filters[key] = typeof v === 'string' ? v.slice(0, 200) : '';
  }
  return filters;
}

function readSaved(raw: unknown, reportTypes: readonly string[]): SavedReportChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedReportChoice[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_SAVED_CHOICES) break;
    const id = typeof item?.id === 'string' ? item.id.slice(0, 40) : '';
    const name = typeof item?.name === 'string' ? item.name.replace(/\s+/g, ' ').trim().slice(0, MAX_SAVED_CHOICE_NAME) : '';
    const reportType = typeof item?.reportType === 'string' && reportTypes.includes(item.reportType) ? item.reportType : null;
    if (!id || ids.has(id) || !name || !reportType) continue;
    ids.add(id);
    out.push({
      id, name, reportType,
      filters: readFilters(item.filters),
      columns: pickColumns(reportType, item.columns).map((c) => c.key),
    });
  }
  return out;
}

/** Any stored or submitted value → a complete, known-fields-only shape. */
export function readReportPreferences(raw: unknown, reportTypes: readonly string[]): ReportPreferences {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { filters?: any; reportType?: unknown; columns?: any; saved?: unknown };
  const filters = readFilters(r.filters);
  const columns: Record<string, string[]> = {};
  for (const type of reportTypes) {
    const keys = pickColumns(type, r.columns?.[type]).map((c) => c.key);
    if (keys.length > 0) columns[type] = keys;
  }
  return {
    filters,
    reportType: typeof r.reportType === 'string' && reportTypes.includes(r.reportType) ? r.reportType : null,
    columns,
    ...(Array.isArray(r.saved) ? { saved: readSaved(r.saved, reportTypes) } : {}),
  };
}

const prefsRef = (uid: string) => db.collection('users').doc(uid).collection('private').doc('reportPreferences');

export async function getReportPreferences(uid: string, role: string, reportTypes: readonly string[]): Promise<ReportPreferences> {
  const snap = await prefsRef(uid).get();
  const prefs = readReportPreferences(snap.data()?.[role], reportTypes);
  return { ...prefs, saved: prefs.saved ?? [] };
}

export async function saveReportPreferences(uid: string, role: string, prefs: ReportPreferences): Promise<void> {
  // mergeFields replaces each named field whole (so a reset column pick is
  // really gone) and leaves the user's other roles alone. A save without
  // `saved` (an app version that predates saved choices) leaves that list be.
  const fields = ['filters', 'reportType', 'columns', ...(prefs.saved ? ['saved'] : [])];
  await prefsRef(uid).set({ [role]: prefs }, { mergeFields: fields.map((f) => new FieldPath(role, f)) });
}
