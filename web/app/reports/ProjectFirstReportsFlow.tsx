'use client';

// app/reports/ProjectFirstReportsFlow.tsx
// The one Reports experience for every report-viewing role (coordinator,
// faculty_admin, program_head, administrative_secretary, grad_school_head,
// system_admin) — supersedes both the old report-type-first + auto-computed
// "every matching row" page body and administrative_secretary's own
// single-project AdminCoordinatorReportsFlow. Project-first for everyone:
// pick a report type, check off the project(s)/thesis you want it for from
// the results list, pick its columns, and "Show Report" opens it (ReportView)
// to filter, sort and export. "Export selected to Excel" downloads the
// checked projects only — never ones the user didn't pick.
//
// No filters before the report: the projects are a plain table (search +
// select all), and every filter is applied inside the open report, on any of
// its columns (ReportView). The full status report can run with nothing
// picked — it then covers every student in scope, including inactive ones
// and those without a supervisor/project yet (server fullStatusReport).
//
// Report type and columns are saved as they change and restored on the next
// visit (useSavedPreferences), leaving only the projects to pick. Saved
// choices from before still carry filters; those are ignored now.
// Every "Show Report" / Excel export is also kept in the user's saved choices
// (SavedChoicesBar), applied again with one click.
// Each report's columns, and each role's defaults, come from the server
// (server/src/services/reportColumns.ts).
//
// Every role sees only the projects its own permissions allow — the server
// (reportsController.ts's resolveFacultyScope) already scopes
// getReportProjects/getReport per role (coordinator/administrative_secretary
// by their coordinatorScopes, faculty_admin/program_head/grad_school_head by
// their granted faculty(s), system_admin unrestricted) — this component adds
// no client-side scoping of its own, it just renders whatever the server
// hands back. The one role-visible difference is the faculty filter, shown
// only for system_admin since she's the only one without a single pinned
// faculty scope to begin with — now a column filter inside the report.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { NO_FILTERS, REPORTS, type ReportPreferences, type ReportSetup, type SavedReportChoice } from './types';
import { downloadReportExport } from './downloadExport';
import { ReportColumnPicker } from './ReportColumnPicker';
import { ReportView, type OpenReport } from './ReportView';
import { SavedChoicesBar, rememberChoice } from './SavedChoicesBar';
import { PROCESS_STATUS_LABEL, PROJECT_TYPE_LABEL } from './reportFilterOptions';
import { chosenColumns, type ReportRow } from './reportTable';
import { useSavedPreferences } from './useSavedPreferences';

interface ProjectOption {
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

// The server already scopes every list and report to the role's own
// permissions; nothing else narrows them before the report is open.
const NO_SERVER_FILTERS: Record<string, string | number | boolean | undefined> = {};

interface ProjectFirstReportsFlowProps {
  activeRole: AppRole;
}

export function ProjectFirstReportsFlow({ activeRole }: ProjectFirstReportsFlowProps) {
  const { lang, t } = useLanguage();
  const isSystemAdmin = activeRole === 'system_admin';
  const filters = NO_SERVER_FILTERS;

  // null until the saved choices arrive, so the project list loads once,
  // already filtered by them, and a save can't overwrite them with blanks.
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [setupError, setSetupError] = useState('');
  const [prefs, setPrefs] = useState<ReportPreferences | null>(null);
  const { save: savePreferences, flush: flushPreferences } = useSavedPreferences(activeRole);

  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [projectsError, setProjectsError] = useState('');

  const [openReport, setOpenReport] = useState<OpenReport | null>(null);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const loadSetup = useCallback(() => {
    apiClient.getReportSetup(activeRole)
      .then((res) => {
        setSetup(res);
        setPrefs(res.preferences);
      })
      .catch((err) => setSetupError(err instanceof Error ? err.message : 'Failed to load'));
  }, [activeRole]);

  useEffect(() => {
    loadSetup();
  }, [loadSetup]);

  const updatePrefs = (change: Partial<ReportPreferences>) => {
    if (!prefs) return;
    const next = { ...prefs, ...change };
    setPrefs(next);
    savePreferences(next);
  };

  const applySavedChoice = (choice: SavedReportChoice) => {
    if (!prefs) return;
    const columns = { ...prefs.columns };
    if (choice.columns.length > 0) columns[choice.reportType] = choice.columns;
    else delete columns[choice.reportType];
    updatePrefs({ filters: NO_FILTERS, reportType: choice.reportType, columns });
  };

  // A saved list change is sent at once, not after the usual pause — it's a
  // deliberate act, and the user may leave right after.
  const updateSavedChoices = (saved: SavedReportChoice[]) => {
    updatePrefs({ saved });
    flushPreferences();
  };

  // Running a report keeps its choices in the saved list (sent right away).
  const rememberCurrentChoices = () => {
    if (!prefs) return;
    updateSavedChoices(rememberChoice(prefs.saved ?? [], { filters: NO_FILTERS, reportType: activeReport, columns: columnKeys }, lang));
  };

  const activeReport = prefs?.reportType ?? null;
  const layout = setup && activeReport ? setup.reports[activeReport] : null;
  const columnKeys = layout && activeReport ? prefs?.columns[activeReport] ?? layout.defaults : [];

  // Aborts a still-running load before the next (e.g. a retry).
  const loadProjectsAbortRef = useRef<AbortController | null>(null);
  const loadProjects = useCallback(() => {
    loadProjectsAbortRef.current?.abort();
    const controller = new AbortController();
    loadProjectsAbortRef.current = controller;
    setProjectsError('');
    apiClient.getReportProjects(filters, controller.signal)
      .then((res) => {
        const list = res.projects ?? [];
        setProjects(list);
        // A filter change can drop a project out of the list out from under
        // an existing checkbox pick — un-check it rather than silently
        // running "Show Report" against a project no longer shown.
        setSelectedIds((prev) => new Set([...prev].filter((id) => list.some((p) => p.id === id))));
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return; // superseded by a newer request
        setProjectsError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת הפרויקטים נכשלה' : 'Failed to load projects');
        setProjects([]);
      });
  }, [filters, lang]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; the list is set when the request resolves
    loadProjects();
  }, [loadProjects]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!projects) return [];
    if (!q) return projects;
    return projects.filter(
      (p) => p.projectTitleHe.toLowerCase().includes(q) || p.projectTitleEn.toLowerCase().includes(q) || p.advisorName.toLowerCase().includes(q)
        || (p.studentNames ?? []).some((n) => n.toLowerCase().includes(q))
    );
  }, [projects, search]);

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Select all / clear all acts on the projects currently shown (after the
  // search box), so a search narrows what gets picked.
  const allShownSelected = filteredProjects.length > 0 && filteredProjects.every((p) => selectedIds.has(p.id));
  const toggleSelectAllShown = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) filteredProjects.forEach((p) => next.delete(p.id));
      else filteredProjects.forEach((p) => next.add(p.id));
      return next;
    });
  };

  // Full status may run with nothing picked: every student in scope.
  const canRunWithoutPick = activeReport === 'full-status';
  const pickReady = selectedIds.size > 0 || canRunWithoutPick;

  const handleShowReport = async () => {
    if (!activeReport || !layout || !pickReady || columnKeys.length === 0) return;
    const def = REPORTS.find((r) => r.key === activeReport)!;
    const columns = chosenColumns(layout.columns, columnKeys);
    setCreating(true);
    setError('');
    rememberCurrentChoices();
    try {
      const res = await apiClient.getReport(activeReport, { ...filters, projectIds: [...selectedIds].join(',') || undefined });
      const data = res.data as ReportRow[] | { students?: ReportRow[]; threshold?: number };
      setOpenReport(Array.isArray(data)
        ? { def, columns, rows: data }
        : { def, columns, rows: data.students ?? [], threshold: data.threshold });
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת הדוח נכשלה' : 'Failed to load the report');
    } finally {
      setCreating(false);
    }
  };

  const handleExport = async () => {
    if (!activeReport || !pickReady) return;
    setExporting(true);
    setError('');
    rememberCurrentChoices();
    try {
      await downloadReportExport(activeReport, { ...filters, projectIds: [...selectedIds].join(',') || undefined }, columnKeys, lang);
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'הייצוא נכשל' : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const projectLabel = (p: ProjectOption) => (lang === 'he' ? p.projectTitleHe || p.projectTitleEn : p.projectTitleEn || p.projectTitleHe);
  const title = lang === 'he' ? 'דוחות' : 'Reports';
  const subtitle = isSystemAdmin
    ? (lang === 'he' ? 'מעקב תהליכים והנחיה בכל הפקולטות' : 'Cross-faculty process and supervision tracking')
    : (lang === 'he' ? 'מעקב תהליכים והנחיה בפקולטה' : 'Process and supervision tracking');

  if (!setup || !prefs) {
    return (
      <DashboardShell title={title} subtitle={subtitle}>
        {setupError ? (
          <div className="flex flex-wrap items-center gap-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
            {setupError}
            <button type="button" onClick={() => { setSetupError(''); loadSetup(); }} className="font-semibold underline">
              {lang === 'he' ? 'נסה/י שוב' : 'Try again'}
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted">{t('loading')}</p>
        )}
      </DashboardShell>
    );
  }

  // The selection below stays in state, so going back returns to it as it was.
  if (openReport) {
    return (
      <DashboardShell title={title} subtitle={subtitle}>
        <ReportView lang={lang} report={openReport} onBack={() => setOpenReport(null)} />
      </DashboardShell>
    );
  }

  return (
    <DashboardShell title={title} subtitle={subtitle}>
      <SavedChoicesBar
        lang={lang}
        saved={prefs.saved ?? []}
        current={{ filters: NO_FILTERS, reportType: activeReport, columns: columnKeys }}
        describeFilters={() => []}
        onApply={applySavedChoice}
        onChange={updateSavedChoices}
      />

      <p className="mb-2 text-sm font-medium text-ink">{lang === 'he' ? '1. בחר/י סוג דוח' : '1. Pick a report type'}</p>
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {REPORTS.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => updatePrefs({ reportType: r.key })}
            className={`rounded-[var(--radius)] border p-3.5 text-start transition-colors ${
              activeReport === r.key ? 'border-primary bg-primary/5' : 'border-line bg-surface hover:border-primary/40'
            }`}
          >
            <p className={`text-sm font-semibold ${activeReport === r.key ? 'text-primary' : 'text-ink'}`}>
              {lang === 'he' ? r.he : r.en}
            </p>
            <p className="mt-1 text-xs text-muted">{lang === 'he' ? r.heDesc : r.enDesc}</p>
          </button>
        ))}
      </div>

      <p className="mb-3 text-sm font-medium text-ink">
        {lang === 'he' ? `2. בחר/י פרויקטים/תזות (${selectedIds.size} נבחרו)` : `2. Pick project(s)/thesis (${selectedIds.size} selected)`}
      </p>
      {canRunWithoutPick && selectedIds.size === 0 && (
        <p className="mb-3 text-xs text-muted">
          {lang === 'he'
            ? 'בלי בחירה, הדוח יכלול את כל הסטודנטים — גם הלא פעילים וגם מי שטרם בחר מנחה/פרויקט או תזה.'
            : 'With nothing picked, the report covers every student — inactive ones and those without a supervisor/project or thesis too.'}
        </p>
      )}
      <p className="mb-3 text-xs text-muted">
        {lang === 'he' ? 'הסינון נעשה בתוך הדוח עצמו, על כל עמודה.' : 'Filtering happens inside the report itself, on any column.'}
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={lang === 'he' ? 'חיפוש פרויקט/תזה או מנחה...' : 'Search project/thesis or advisor...'}
          className="w-full max-w-sm rounded-lg border border-line bg-surface px-3.5 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />
        {filteredProjects.length > 0 && (
          <button
            type="button"
            onClick={toggleSelectAllShown}
            className="rounded-lg border border-primary px-3.5 py-2 text-sm font-semibold text-primary hover:bg-primary/5"
          >
            {allShownSelected
              ? (lang === 'he' ? 'בטל/י בחירת הכל' : 'Clear all')
              : (lang === 'he' ? `בחר/י הכל (${filteredProjects.length})` : `Select all (${filteredProjects.length})`)}
          </button>
        )}
      </div>
      {projectsError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{projectsError}</p>}
      {projects === null ? (
        <p className="text-sm text-muted">{t('loading')}</p>
      ) : filteredProjects.length === 0 ? (
        <p className="text-sm text-muted">
          📭 {search
            ? (lang === 'he' ? 'לא נמצאו פרויקטים תואמים' : 'No matching projects found')
            : (lang === 'he' ? 'אין פרויקטים' : 'No projects')}
        </p>
      ) : (
        // Scrolls on its own so step 3 and the buttons stay within reach
        // under a long project list.
        <div className="mb-6 max-h-[28rem] overflow-auto rounded-[var(--radius)] border border-line">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="bg-paper">
                <th scope="col" className="w-10 border-b border-line px-3 py-2">
                  <input
                    type="checkbox"
                    checked={allShownSelected}
                    onChange={toggleSelectAllShown}
                    aria-label={lang === 'he' ? 'בחר/י הכל' : 'Select all'}
                    className="h-4 w-4 accent-[var(--primary)]"
                  />
                </th>
                {[
                  lang === 'he' ? 'פרויקט/תזה' : 'Project/Thesis',
                  lang === 'he' ? 'סטודנטים' : 'Students',
                  lang === 'he' ? 'מנחה' : 'Advisor',
                  lang === 'he' ? 'מסלול' : 'Track',
                  lang === 'he' ? 'סטטוס' : 'Status',
                  lang === 'he' ? 'שנת התחלה' : 'Start Year',
                ].map((h) => (
                  <th key={h} scope="col" className="border-b border-line px-3 py-2 text-start font-semibold text-ink">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredProjects.map((p) => (
                <tr
                  key={p.id}
                  onClick={() => toggleSelected(p.id)}
                  className={`cursor-pointer ${selectedIds.has(p.id) ? 'bg-primary/5' : 'bg-surface even:bg-paper/40 hover:bg-paper'}`}
                >
                  <td className="border-b border-line px-3 py-2">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(p.id)}
                      onChange={() => toggleSelected(p.id)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={projectLabel(p)}
                      className="h-4 w-4 accent-[var(--primary)]"
                    />
                  </td>
                  <td className="border-b border-line px-3 py-2 font-medium text-ink">{projectLabel(p) || '—'}</td>
                  <td className="border-b border-line px-3 py-2 text-ink">{(p.studentNames ?? []).join(', ') || '—'}</td>
                  <td className="border-b border-line px-3 py-2 text-ink">{p.advisorName || '—'}</td>
                  <td className="border-b border-line px-3 py-2 text-ink">{(p.projectType && PROJECT_TYPE_LABEL[p.projectType]?.[lang]) || p.projectType || '—'}</td>
                  <td className="border-b border-line px-3 py-2 text-ink">{(p.projectStatus && PROCESS_STATUS_LABEL[p.projectStatus]?.[lang]) || p.projectStatus || '—'}</td>
                  <td className="border-b border-line px-3 py-2 text-ink">{p.startYearHebrew || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {layout && activeReport && (
        <>
          <p className="mb-2 text-sm font-medium text-ink">
            {lang === 'he' ? `3. בחר/י עמודות לדוח (${columnKeys.length} נבחרו)` : `3. Pick the report's columns (${columnKeys.length} selected)`}
          </p>
          <ReportColumnPicker
            key={activeReport}
            lang={lang}
            columns={layout.columns}
            selected={columnKeys}
            defaults={layout.defaults}
            onChange={(keys) => updatePrefs({ columns: { ...prefs.columns, [activeReport]: keys } })}
          />
        </>
      )}

      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleShowReport}
          disabled={!activeReport || !pickReady || columnKeys.length === 0 || creating}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {creating ? '…' : `📊 ${lang === 'he' ? 'הצג דוח' : 'Show Report'}`}
        </button>
        <button
          type="button"
          onClick={handleExport}
          disabled={!activeReport || !pickReady || columnKeys.length === 0 || exporting}
          title={lang === 'he' ? 'רק הפרויקטים שסימנת' : 'Only the projects you checked'}
          className="rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {exporting ? '…' : `📤 ${lang === 'he' ? 'ייצוא הנבחרים לאקסל' : 'Export selected to Excel'}`}
        </button>
      </div>
    </DashboardShell>
  );
}
