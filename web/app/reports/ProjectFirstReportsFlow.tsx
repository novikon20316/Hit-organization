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
// Filters, report type and columns are saved as they change and restored on
// the next visit (useSavedPreferences), leaving only the projects to pick.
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
// faculty scope to begin with.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { REPORTS, type ReportFilterValues, type ReportPreferences, type ReportSetup, type SavedReportChoice } from './types';
import { downloadReportExport } from './downloadExport';
import { ReportColumnPicker } from './ReportColumnPicker';
import { ReportFiltersBar } from './ReportFiltersBar';
import { ReportView, type OpenReport } from './ReportView';
import { SavedChoicesBar, rememberChoice } from './SavedChoicesBar';
import { FACULTY_LABELS, type FacultyId } from '@/lib/i18n';
import { DEGREE_TYPE_LABEL, MILESTONE_TYPE_LABEL, PROCESS_STATUS_LABEL, PROJECT_TYPE_LABEL } from './reportFilterOptions';
import { chosenColumns, type ReportRow } from './reportTable';
import { useSavedPreferences } from './useSavedPreferences';

interface ProjectOption {
  id: string;
  projectTitleHe: string;
  projectTitleEn: string;
  advisorName: string;
  startYearHebrew: string | null;
}

interface ProjectFirstReportsFlowProps {
  activeRole: AppRole;
}

export function ProjectFirstReportsFlow({ activeRole }: ProjectFirstReportsFlowProps) {
  const { lang, t } = useLanguage();
  const isSystemAdmin = activeRole === 'system_admin';

  // null until the saved choices arrive, so the project list loads once,
  // already filtered by them, and a save can't overwrite them with blanks.
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [setupError, setSetupError] = useState('');
  const [prefs, setPrefs] = useState<ReportPreferences | null>(null);
  const { save: savePreferences, flush: flushPreferences } = useSavedPreferences(activeRole);

  const [examinerOptions, setExaminerOptions] = useState<Array<{ id: string; displayName: string }>>([]);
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
    updatePrefs({ filters: choice.filters, reportType: choice.reportType, columns });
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
    updateSavedChoices(rememberChoice(prefs.saved ?? [], { filters: prefs.filters, reportType: activeReport, columns: columnKeys }, lang));
  };

  const describeFilters = (f: ReportFilterValues): string[] => [
    f.facultyId && (FACULTY_LABELS[f.facultyId as FacultyId]?.[lang] ?? f.facultyId),
    f.startYear && (lang === 'he' ? `שנת התחלה ${f.startYear}` : `Start year ${f.startYear}`),
    f.degreeType && (DEGREE_TYPE_LABEL[f.degreeType]?.[lang] ?? f.degreeType),
    f.projectType && (PROJECT_TYPE_LABEL[f.projectType]?.[lang] ?? f.projectType),
    f.milestoneType && (MILESTONE_TYPE_LABEL[f.milestoneType]?.[lang] ?? f.milestoneType),
    f.processStatus && (PROCESS_STATUS_LABEL[f.processStatus]?.[lang] ?? f.processStatus),
    f.examinerId && `${lang === 'he' ? 'בוחן' : 'Examiner'}: ${examinerOptions.find((e) => e.id === f.examinerId)?.displayName ?? f.examinerId}`,
    f.advisorId && `${lang === 'he' ? 'מנחה' : 'Advisor'}: ${f.advisorId}`,
    f.overdueOnly && (lang === 'he' ? 'חריגה בלבד' : 'Overdue only'),
  ].filter((x): x is string => !!x);

  const activeReport = prefs?.reportType ?? null;
  const layout = setup && activeReport ? setup.reports[activeReport] : null;
  const columnKeys = layout && activeReport ? prefs?.columns[activeReport] ?? layout.defaults : [];

  const filterValues = prefs?.filters;
  const filters = useMemo(() => filterValues && {
    startYear: filterValues.startYear ? Number(filterValues.startYear) : undefined,
    overdueOnly: filterValues.overdueOnly || undefined,
    degreeType: filterValues.degreeType || undefined,
    projectType: filterValues.projectType || undefined,
    milestoneType: filterValues.milestoneType || undefined,
    processStatus: filterValues.processStatus || undefined,
    facultyId: isSystemAdmin && filterValues.facultyId ? filterValues.facultyId : undefined,
    advisorId: filterValues.advisorId || undefined,
    examinerId: filterValues.examinerId || undefined,
  }, [filterValues, isSystemAdmin]);

  useEffect(() => {
    apiClient.getInternalExaminerList()
      .then((list) => setExaminerOptions((list ?? []).map((u: any) => ({ id: u.id, displayName: u.displayName ?? u.id }))))
      .catch(() => setExaminerOptions([]));
  }, []);

  // Every filter change (including each keystroke in the free-text
  // startYear/advisorId fields — see ReportFiltersBar.tsx) fires a real
  // request immediately, same as before — no debounce, so nothing here
  // makes results arrive any slower than today. What changes is that a
  // fast typist no longer races their own requests: the previous one is
  // aborted before the next fires, so an older, slower response can never
  // land after and overwrite a newer one, and a stale response is never
  // wastefully processed once superseded.
  const loadProjectsAbortRef = useRef<AbortController | null>(null);
  const loadProjects = useCallback(() => {
    if (!filters) return;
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
    loadProjects();
  }, [loadProjects]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!projects) return [];
    if (!q) return projects;
    return projects.filter(
      (p) => p.projectTitleHe.toLowerCase().includes(q) || p.projectTitleEn.toLowerCase().includes(q) || p.advisorName.toLowerCase().includes(q)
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

  const handleShowReport = async () => {
    if (!activeReport || !layout || !filters || selectedIds.size === 0 || columnKeys.length === 0) return;
    const def = REPORTS.find((r) => r.key === activeReport)!;
    const columns = chosenColumns(layout.columns, columnKeys);
    setCreating(true);
    setError('');
    rememberCurrentChoices();
    try {
      const res = await apiClient.getReport(activeReport, { ...filters, projectIds: [...selectedIds].join(',') });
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
    if (!activeReport || !filters || selectedIds.size === 0) return;
    setExporting(true);
    setError('');
    rememberCurrentChoices();
    try {
      await downloadReportExport(activeReport, { ...filters, projectIds: [...selectedIds].join(',') }, columnKeys, lang);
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
        current={{ filters: prefs.filters, reportType: activeReport, columns: columnKeys }}
        describeFilters={describeFilters}
        onApply={applySavedChoice}
        onChange={updateSavedChoices}
      />

      <ReportFiltersBar
        lang={lang}
        isSystemAdmin={isSystemAdmin}
        values={prefs.filters}
        onChange={(values) => updatePrefs({ filters: values })}
        examinerOptions={examinerOptions}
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
            : (lang === 'he' ? 'אין פרויקטים תואמים לסינון' : 'No projects match the current filters')}
        </p>
      ) : (
        // Scrolls on its own so step 3 and the buttons stay within reach
        // under a long project list.
        <div className="mb-6 grid max-h-[28rem] gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {filteredProjects.map((p) => (
            <label
              key={p.id}
              className={`flex cursor-pointer items-start gap-2 rounded-[var(--radius)] border p-3.5 transition-colors ${
                selectedIds.has(p.id) ? 'border-primary bg-primary/5' : 'border-line bg-surface hover:border-primary/40'
              }`}
            >
              <input
                type="checkbox"
                checked={selectedIds.has(p.id)}
                onChange={() => toggleSelected(p.id)}
                className="mt-1 h-4 w-4 accent-[var(--primary)]"
              />
              <span>
                <p className="text-sm font-semibold text-ink">{projectLabel(p)}</p>
                <p className="mt-1 text-xs text-muted">👨‍🏫 {p.advisorName}</p>
                {p.startYearHebrew && <p className="mt-0.5 text-xs text-muted">📅 {p.startYearHebrew}</p>}
              </span>
            </label>
          ))}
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
          disabled={!activeReport || selectedIds.size === 0 || columnKeys.length === 0 || creating}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {creating ? '…' : `📊 ${lang === 'he' ? 'הצג דוח' : 'Show Report'}`}
        </button>
        <button
          type="button"
          onClick={handleExport}
          disabled={!activeReport || selectedIds.size === 0 || columnKeys.length === 0 || exporting}
          title={lang === 'he' ? 'רק הפרויקטים שסימנת' : 'Only the projects you checked'}
          className="rounded-lg bg-success px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          {exporting ? '…' : `📤 ${lang === 'he' ? 'ייצוא הנבחרים לאקסל' : 'Export selected to Excel'}`}
        </button>
      </div>
    </DashboardShell>
  );
}
