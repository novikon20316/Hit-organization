// app/reports/downloadExport.ts
// The Reports screen's two Excel downloads, both with the user's chosen
// columns, in the language on screen.

import { downloadAuthenticatedFile } from '@/lib/apiClient';
import { columnsParam, exportRow, type ReportColumn, type ReportLang, type ReportRow } from './reportTable';

/** The checked projects (filters.projectIds), with the chosen columns. */
export function downloadReportExport(
  reportType: string,
  filters: Record<string, string | number | boolean | undefined>,
  columnKeys: string[],
  lang: ReportLang,
): Promise<void> {
  return downloadAuthenticatedFile(
    `/api/reports/${reportType}/export`,
    `${reportType}.xlsx`,
    { ...filters, columns: columnsParam(columnKeys), lang },
  );
}

/** An open report as it's on screen — its filtered, sorted rows. */
export function downloadReportView(
  reportType: string, columns: ReportColumn[], rows: ReportRow[], lang: ReportLang,
): Promise<void> {
  return downloadAuthenticatedFile(`/api/reports/${reportType}/export`, `${reportType}.xlsx`, undefined, {
    columns: columns.map((c) => c.key),
    rows: rows.map((r) => exportRow(r, columns)),
    lang,
  });
}
