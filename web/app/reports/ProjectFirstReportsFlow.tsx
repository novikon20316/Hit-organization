'use client';

// app/reports/ProjectFirstReportsFlow.tsx
// The one Reports experience for every report-viewing role (coordinator,
// faculty_admin, program_head, administrative_secretary, grad_school_head,
// system_admin). Pick a report type and "Create Report": it opens with every
// project/thesis the role may see. Everything else happens inside the open
// report (ReportView): search, a filter on every column, sorting,
// adding/removing columns, removing projects/thesis from it, and Excel export
// of exactly what's on screen.
//
// Report type and columns are saved as they change and restored on the next
// visit (useSavedPreferences); every created report is also kept in the
// user's saved choices (SavedChoicesBar), applied again with one click.
// Each report's columns, and each role's defaults, come from the server
// (server/src/services/reportColumns.ts).
//
// Every role sees only the projects its own permissions allow — the server
// (reportsController.ts's resolveFacultyScope) scopes getReport per role
// (coordinator/administrative_secretary by their coordinatorScopes,
// faculty_admin/program_head/grad_school_head by their granted faculty(s),
// system_admin unrestricted); with no projectIds it returns all of them.
// This component adds no client-side scoping of its own.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { StudentDetailView } from '@/app/administrative_coordinator/dashboard/StudentDetailView';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';
import { NO_FILTERS, REPORTS, type ReportPreferences, type ReportSetup, type SavedReportChoice } from './types';
import { ReportView, type OpenReport } from './ReportView';
import { SavedChoicesBar, rememberChoice } from './SavedChoicesBar';
import type { ReportRow } from './reportTable';
import { useSavedPreferences } from './useSavedPreferences';

interface ProjectFirstReportsFlowProps {
  activeRole: AppRole;
}

/** A student's personal page (?student=<id>, from a name in the report) shows
 *  over the report, which stays mounted: going back finds its search,
 *  filters, sorting and removed rows as they were left. */
export function ProjectFirstReportsFlow({ activeRole }: ProjectFirstReportsFlowProps) {
  const studentId = useSearchParams().get('student');
  const scrollY = useRef(0);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (studentId) return;
    const onScroll = () => { if (!wasOpen.current) scrollY.current = window.scrollY; };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [studentId]);
  useLayoutEffect(() => {
    if (studentId) window.scrollTo({ top: 0 });
    else if (wasOpen.current) window.scrollTo({ top: scrollY.current });
    wasOpen.current = !!studentId;
  }, [studentId]);

  return (
    <>
      <div hidden={!!studentId}>
        <ReportsFlow activeRole={activeRole} />
      </div>
      {studentId && (
        <StudentDetailView
          key={studentId}
          studentId={studentId}
          back={{ href: '/reports', he: '← חזרה לדוח', en: '← Back to the report' }}
        />
      )}
    </>
  );
}

function ReportsFlow({ activeRole }: ProjectFirstReportsFlowProps) {
  const { lang, t } = useLanguage();
  const isSystemAdmin = activeRole === 'system_admin';

  // null until the saved choices arrive, so the project list loads once,
  // already filtered by them, and a save can't overwrite them with blanks.
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [setupError, setSetupError] = useState('');
  const [prefs, setPrefs] = useState<ReportPreferences | null>(null);
  const { save: savePreferences, flush: flushPreferences } = useSavedPreferences(activeRole);

  const [openReport, setOpenReport] = useState<OpenReport | null>(null);
  const [creating, setCreating] = useState(false);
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

  const handleShowReport = async () => {
    if (!activeReport || !layout) return;
    const def = REPORTS.find((r) => r.key === activeReport)!;
    setCreating(true);
    setError('');
    rememberCurrentChoices();
    try {
      // No projectIds: every project/thesis the role may see.
      const res = await apiClient.getReport(activeReport, { role: activeRole });
      const data = res.data as ReportRow[] | { students?: ReportRow[]; threshold?: number };
      setOpenReport(Array.isArray(data)
        ? { def, rows: data }
        : { def, rows: data.students ?? [], threshold: data.threshold });
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת הדוח נכשלה' : 'Failed to load the report');
    } finally {
      setCreating(false);
    }
  };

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
        <ReportView
          lang={lang}
          report={openReport}
          allColumns={setup.reports[openReport.def.key].columns}
          columnKeys={prefs.columns[openReport.def.key] ?? setup.reports[openReport.def.key].defaults}
          defaultColumnKeys={setup.reports[openReport.def.key].defaults}
          onColumnsChange={(keys) => updatePrefs({ columns: { ...prefs.columns, [openReport.def.key]: keys } })}
          onBack={() => setOpenReport(null)}
        />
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

      <p className="mb-2 text-sm font-medium text-ink">{lang === 'he' ? 'בחר/י סוג דוח' : 'Pick a report type'}</p>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {REPORTS.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => updatePrefs({ reportType: r.key })}
            aria-pressed={activeReport === r.key}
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

      <p className="mb-3 text-xs text-muted">
        {lang === 'he'
          ? 'הדוח ייווצר עם כל הפרויקטים והתזות שבהרשאתך. בתוך הדוח אפשר לסנן, למיין, להוסיף/להסיר עמודות ולהסיר פרויקטים/תזות.'
          : 'The report is created with every project and thesis you have access to. Inside it you can filter, sort, add/remove columns and remove projects/theses.'}
      </p>

      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      <button
        type="button"
        onClick={handleShowReport}
        disabled={!activeReport || creating}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
      >
        {creating ? '…' : `📊 ${lang === 'he' ? 'צור דוח' : 'Create Report'}`}
      </button>
    </DashboardShell>
  );
}
