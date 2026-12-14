// app/(tabs)/Reports.tsx
//
// The reports suite (requirements doc section 12) — see
// server/src/services/reports.ts / reportsController.ts. Mirrors web's
// ProjectFirstReportsFlow.tsx: pick a report type, check off the
// project(s)/thesis you want it for from a permission-scoped results list
// (server already restricts this per role — see resolveFacultyScope in
// reportsController.ts), pick its columns, and "Show Report" opens it
// (components/reports/ReportView) to filter, sort and export. "Export
// selected" downloads only the checked projects.
// No filters before the report: the projects are a table (search + select
// all) and every filter is inside the open report, per column. Full status
// can run with nothing picked — every student in scope, inactive ones and
// those without a supervisor/project included. Report type and columns are
// saved as they change (shared with web); filters in older saved choices
// are ignored.

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, TextInput, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { auth } from '../../src/firebase/firebase';
import type { Lang } from '../../components/i18n';
import { TopBar } from '../../components/shared';
import { apiClient } from '../../src/api/apiClient';
import {
  fetchReport, fetchReportProjects, fetchReportSetup, exportReport, NO_FILTERS,
  type ReportPreferences, type ReportProject, type ReportSetup, type ReportType, type SavedReportChoice,
} from '../../src/api/reports';
import ReportColumnPicker from '../../components/reports/ReportColumnPicker';
import { chosenColumns } from '../../components/reports/reportTable';
import ReportView, { type OpenReport } from '../../components/reports/ReportView';
import { useSavedPreferences } from '../../components/reports/useSavedPreferences';
import { SavedChoicesBar, rememberChoice } from '../../components/reports/SavedChoicesBar';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import DataTable, { Cell } from '../../components/ui/DataTable';

// ─── Report type catalog ───────────────────────────────────────────────────────

interface ReportDef {
  key: ReportType;
  he: string;
  en: string;
  /** Short one-line explanation shown on the report's selector block. */
  heDesc: string;
  enDesc: string;
}

const REPORTS: ReportDef[] = [
  {
    key: 'full-status', he: 'דוח סטטוס מלא', en: 'Full Status Report',
    heDesc: 'כל הסטודנטים — כולל הלא פעילים ומי שטרם בחר מנחה/פרויקט או תזה — והשלב שלהם',
    enDesc: 'Every student — inactive ones and those without a supervisor/project yet included — and where they stand',
  },
  {
    key: 'no-advisor', he: 'ללא מנחה/נושא', en: 'No Advisor/Topic',
    heDesc: 'סטודנטים שעדיין לא שובצו למנחה או נושא מעבר לזמן הסביר',
    enDesc: 'Students still without an assigned advisor or topic beyond the normal grace period',
  },
  {
    key: 'proposal-delay', he: 'עיכוב בהצעת מחקר', en: 'Proposal Delay',
    heDesc: 'סטודנטים שמתעכבים בשלב הצעת המחקר',
    enDesc: 'Students who are delayed at the research-proposal stage',
  },
  {
    key: 'examiner-tracking', he: 'מעקב בוחנים', en: 'Examiner Tracking',
    heDesc: 'מעקב אחר בוחנים פנימיים וחיצוניים וסטטוס חוות הדעת שלהם',
    enDesc: 'Tracks internal and external examiners and the status of their opinions',
  },
  {
    key: 'missing-closure', he: 'חוסרים לסגירת תואר', en: 'Missing for Closure',
    heDesc: 'מה חסר לכל סטודנט כדי לסגור את התואר',
    enDesc: 'What’s still missing for each student to close out their degree',
  },
  {
    key: 'stuck-students', he: 'סטודנטים תקועים', en: 'Stuck Students',
    heDesc: 'סטודנטים שחרגו מסף הזמן הסביר בשלב הנוכחי שלהם',
    enDesc: 'Students who’ve exceeded the normal time threshold at their current stage',
  },
  {
    key: 'statute-exceedance', he: 'חריגת שנות תקן', en: 'Statute-Year Exceedance',
    heDesc: 'סטודנטים שחרגו ממשך הלימודים התקני לתואר שלהם',
    enDesc: 'Students who’ve exceeded the statutory length of their program',
  },
  {
    key: 'load', he: 'עומס הנחיה ובחינה', en: 'Advising/Examining Load',
    heDesc: 'עומס ההנחיה והבחינה הנוכחי של כל מנחה ובוחן',
    enDesc: 'Each advisor’s and examiner’s current advising/examining load',
  },
  {
    key: 'repository', he: 'מאגר עבודות', en: 'Repository',
    heDesc: 'עבודות שהושלמו והציונים הסופיים שלהן',
    enDesc: 'Completed works and their final grades',
  },
  {
    // PLACEHOLDER — name/description not yet supplied by the user (they said
    // they'll provide it separately). Keep in sync with web/app/reports/types.ts.
    key: 'grade-export', he: 'דוח חדש (שם בהמתנה)', en: 'New Report (name pending)',
    heDesc: 'התיאור יתעדכן בהמשך',
    enDesc: 'Description to be added',
  },
];

const PROJECT_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  project: { he: 'פרויקט', en: 'Project' },
  thesis: { he: 'תזה', en: 'Thesis' },
};
const PROCESS_STATUS_LABEL: Record<string, { he: string; en: string }> = {
  active: { he: 'פעיל', en: 'Active' },
  in_progress: { he: 'בתהליך', en: 'In Progress' },
  completed: { he: 'הושלם', en: 'Completed' },
  withdrawn: { he: 'פרש/ה', en: 'Withdrawn' },
  admin_closed: { he: 'נסגר מנהלתית', en: 'Admin Closed' },
};

// The server scopes every list and report to the role; nothing else narrows
// them before the report is open.
const NO_SERVER_FILTERS = {};

// ─── Component ────────────────────────────────────────────────────────────────

export default function Reports() {
  const [lang, setLang] = useState<Lang>('he');
  const isRtl = lang === 'he';

  const [userName, setUserName] = useState('');
  const { activeRole } = useActiveRole();

  // null until the saved choices arrive, so the project list loads once,
  // already filtered by them, and a save can't overwrite them with blanks.
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [prefs, setPrefs] = useState<ReportPreferences | null>(null);
  const { save: savePreferences, flush: flushPreferences } = useSavedPreferences(activeRole);

  const [search, setSearch] = useState('');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [projects, setProjects] = useState<ReportProject[] | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [openReport, setOpenReport] = useState<OpenReport | null>(null);
  const closeReport = useCallback(() => setOpenReport(null), []);

  const uid = auth.currentUser?.uid;

  useEffect(() => {
    if (!uid) return;
    (async () => {
      try {
        const res = await apiClient.get('/api/users/profile');
        setUserName(res.data.displayName || '');
      } catch {}
    })();
  }, [uid]);

  // Each role has its own saved choices, so switching roles starts the
  // screen over with that role's; an answer for a role since left is ignored.
  const setupRole = useRef<string | undefined>(undefined);
  const loadSetup = useCallback(async () => {
    if (!uid || !activeRole) return;
    setupRole.current = activeRole;
    setSetup(null);
    setPrefs(null);
    setSetupFailed(false);
    setProjects(null);
    setSelectedIds(new Set());
    setOpenReport(null);
    try {
      const res = await fetchReportSetup(activeRole);
      if (setupRole.current !== activeRole) return;
      setSetup(res);
      setPrefs(res.preferences);
    } catch {
      if (setupRole.current === activeRole) setSetupFailed(true);
    }
  }, [uid, activeRole]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { loadSetup(); }, [loadSetup]);

  const updatePrefs = (change: Partial<ReportPreferences>) => {
    if (!prefs) return;
    const next = { ...prefs, ...change };
    setPrefs(next);
    savePreferences(next);
  };

  const activeReport = prefs?.reportType ?? null;
  const layout = setup && activeReport ? setup.reports[activeReport] : null;
  const columnKeys = layout && activeReport ? prefs?.columns[activeReport] ?? layout.defaults : [];
  const setColumns = (keys: string[]) => {
    if (prefs && activeReport) updatePrefs({ columns: { ...prefs.columns, [activeReport]: keys } });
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

  const reportName = (type: ReportType) => {
    const def = REPORTS.find((r) => r.key === type);
    return def ? (lang === 'he' ? def.he : def.en) : type;
  };

  // Running a report keeps its choices in the saved list (sent right away).
  const rememberCurrentChoices = () => {
    if (!prefs || !activeReport) return;
    updateSavedChoices(rememberChoice(prefs.saved ?? [], { filters: NO_FILTERS, reportType: activeReport, columns: columnKeys }, reportName(activeReport)));
  };

  const filters = NO_SERVER_FILTERS;

  const prefsReady = prefs !== null;
  const loadProjects = useCallback(async () => {
    if (!uid || !prefsReady) return;
    setProjectsLoading(true);
    try {
      const list = await fetchReportProjects(filters);
      setProjects(list);
      // A filter change can drop a project out of the list out from under an
      // existing checkbox pick — un-check it rather than silently running
      // "Show Report" against a project no longer shown.
      setSelectedIds((prev) => new Set([...prev].filter((id) => list.some((p) => p.id === id))));
    } catch (err) {
      setProjects([]);
    } finally {
      setProjectsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, prefsReady, filters]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount; state is set as the request runs
  useEffect(() => { loadProjects(); }, [loadProjects]);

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
    setCreating(true);
    rememberCurrentChoices();
    try {
      const data = await fetchReport(activeReport, { ...filters, projectIds: [...selectedIds] });
      setOpenReport({
        type: def.key,
        title: { he: def.he, en: def.en },
        columns: chosenColumns(layout.columns, columnKeys),
        rows: Array.isArray(data) ? data : data.students ?? [],
        threshold: data.threshold,
      });
    } catch {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'טעינת הדוח נכשלה' : 'Failed to load the report');
    } finally {
      setCreating(false);
    }
  };

  const handleExport = async () => {
    if (!activeReport || columnKeys.length === 0 || !pickReady) return;
    setExporting(true);
    rememberCurrentChoices();
    try {
      await exportReport(activeReport, { ...filters, projectIds: [...selectedIds] }, columnKeys, lang);
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.message || (lang === 'he' ? 'הייצוא נכשל' : 'Export failed'));
    } finally {
      setExporting(false);
    }
  };

  const canShow = !!activeReport && pickReady && columnKeys.length > 0 && !creating;
  const canExport = !!activeReport && pickReady && columnKeys.length > 0 && !exporting;
  const projectLabel = (p: ReportProject) => (lang === 'he' ? p.projectTitleHe || p.projectTitleEn : p.projectTitleEn || p.projectTitleHe);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#F0F4FF' }}>
      <TopBar
        name={userName}
        role={activeRole ?? 'coordinator'}
        lang={lang}
        isRtl={isRtl}
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
      />

      {openReport ? (
        // The selection stays in state, so going back returns to it as it was.
        <ReportView lang={lang} report={openReport} onBack={closeReport} />
      ) : setupFailed ? (
        <View style={{ padding: 24, alignItems: 'center', gap: 12 }}>
          <Text style={{ fontSize: 13, color: '#DC2626' }} accessibilityRole="alert">
            {lang === 'he' ? 'טעינת מסך הדוחות נכשלה' : 'Failed to load the reports screen'}
          </Text>
          <Pressable onPress={loadSetup} style={{ backgroundColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 }} accessibilityRole="button">
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{lang === 'he' ? 'נסה/י שוב' : 'Try again'}</Text>
          </Pressable>
        </View>
      ) : !prefsReady ? (
        <ActivityIndicator size="large" color="#2E86FF" style={{ marginTop: 40 }} />
      ) : (
      <ScrollView contentContainerStyle={{ paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        <SavedChoicesBar
          lang={lang}
          saved={prefs?.saved ?? []}
          current={{ filters: NO_FILTERS, reportType: activeReport, columns: columnKeys }}
          describeFilters={() => []}
          reportName={reportName}
          onApply={applySavedChoice}
          onChange={updateSavedChoices}
        />

        {/* Step 1 — report type selector */}
        <Text style={{ paddingHorizontal: 16, paddingTop: 14, fontSize: 13, fontWeight: '700', color: '#111' }}>
          {lang === 'he' ? '1. בחר/י סוג דוח' : '1. Pick a report type'}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 16, paddingTop: 8, gap: 10 }}>
          {REPORTS.map((r) => (
            <Pressable
              key={r.key}
              style={{
                width: '47%',
                borderWidth: 1.5, borderColor: activeReport === r.key ? '#2E86FF' : '#D0DEFF',
                backgroundColor: activeReport === r.key ? '#EAF2FF' : '#fff',
                borderRadius: 14, padding: 12,
              }}
              onPress={() => updatePrefs({ reportType: r.key })}
              accessibilityRole="button"
              accessibilityState={{ selected: activeReport === r.key }}
            >
              <Text style={{ color: activeReport === r.key ? '#2E86FF' : '#111', fontWeight: '700', fontSize: 13 }}>
                {lang === 'he' ? r.he : r.en}
              </Text>
              <Text style={{ color: '#8899BB', fontSize: 11, marginTop: 4 }}>
                {lang === 'he' ? r.heDesc : r.enDesc}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Step 2 — project checklist */}
        <Text style={{ paddingHorizontal: 16, paddingTop: 16, fontSize: 13, fontWeight: '700', color: '#111' }}>
          {lang === 'he' ? `2. בחר/י פרויקטים/תזות (${selectedIds.size} נבחרו)` : `2. Pick project(s)/thesis (${selectedIds.size} selected)`}
        </Text>
        {canRunWithoutPick && selectedIds.size === 0 && (
          <Text style={{ paddingHorizontal: 16, paddingTop: 4, fontSize: 11, color: '#5B6B8C' }}>
            {lang === 'he'
              ? 'בלי בחירה, הדוח יכלול את כל הסטודנטים — גם הלא פעילים וגם מי שטרם בחר מנחה/פרויקט או תזה.'
              : 'With nothing picked, the report covers every student — inactive ones and those without a supervisor/project or thesis too.'}
          </Text>
        )}
        <Text style={{ paddingHorizontal: 16, paddingTop: 4, fontSize: 11, color: '#5B6B8C' }}>
          {lang === 'he' ? 'הסינון נעשה בתוך הדוח עצמו, על כל עמודה.' : 'Filtering happens inside the report itself, on any column.'}
        </Text>
        <TextInput
          style={{ marginHorizontal: 16, marginTop: 8, borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff' }}
          value={search}
          onChangeText={setSearch}
          placeholder={lang === 'he' ? 'חיפוש פרויקט/תזה או מנחה...' : 'Search project/thesis or advisor...'}
          accessibilityLabel={lang === 'he' ? 'חיפוש פרויקט' : 'Search projects'}
        />
        {!projectsLoading && filteredProjects.length > 0 && (
          <Pressable
            onPress={toggleSelectAllShown}
            style={{ alignSelf: 'flex-start', marginHorizontal: 16, marginTop: 8, borderWidth: 1.5, borderColor: '#2E86FF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 }}
            accessibilityRole="button"
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF' }}>
              {allShownSelected
                ? (lang === 'he' ? 'בטל/י בחירת הכל' : 'Clear all')
                : (lang === 'he' ? `בחר/י הכל (${filteredProjects.length})` : `Select all (${filteredProjects.length})`)}
            </Text>
          </Pressable>
        )}

        {projectsLoading ? (
          <ActivityIndicator size="small" color="#2E86FF" style={{ marginTop: 16 }} />
        ) : filteredProjects.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: 24 }}>
            <Text style={{ fontSize: 28, marginBottom: 6 }}>📭</Text>
            <Text style={{ fontSize: 13, color: '#8899BB' }}>
              {search
                ? (lang === 'he' ? 'לא נמצאו פרויקטים תואמים' : 'No matching projects found')
                : (lang === 'he' ? 'אין פרויקטים' : 'No projects')}
            </Text>
          </View>
        ) : (
          <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
            <DataTable
              isRtl={isRtl}
              rows={filteredProjects}
              keyOf={(p) => p.id}
              checkbox={{
                checked: (p) => selectedIds.has(p.id),
                onToggle: (p) => toggleSelected(p.id),
                allChecked: allShownSelected,
                onToggleAll: toggleSelectAllShown,
              }}
              columns={[
                { key: 'title', title: lang === 'he' ? 'פרויקט/תזה' : 'Project/Thesis', width: 200, render: (p) => <Cell isRtl={isRtl} bold>{projectLabel(p) || '—'}</Cell> },
                { key: 'students', title: lang === 'he' ? 'סטודנטים' : 'Students', width: 150, render: (p) => <Cell isRtl={isRtl}>{(p.studentNames ?? []).join(', ') || '—'}</Cell> },
                { key: 'advisor', title: lang === 'he' ? 'מנחה' : 'Advisor', width: 130, render: (p) => <Cell isRtl={isRtl}>{p.advisorName || '—'}</Cell> },
                { key: 'track', title: lang === 'he' ? 'מסלול' : 'Track', width: 80, render: (p) => <Cell isRtl={isRtl} muted>{(p.projectType && PROJECT_TYPE_LABEL[p.projectType]?.[lang]) || p.projectType || '—'}</Cell> },
                { key: 'status', title: lang === 'he' ? 'סטטוס' : 'Status', width: 100, render: (p) => <Cell isRtl={isRtl} muted>{(p.projectStatus && PROCESS_STATUS_LABEL[p.projectStatus]?.[lang]) || p.projectStatus || '—'}</Cell> },
                { key: 'year', title: lang === 'he' ? 'שנת התחלה' : 'Start Year', width: 90, render: (p) => <Cell isRtl={isRtl} muted>{p.startYearHebrew || '—'}</Cell> },
              ]}
            />
          </View>
        )}

        {/* Step 3 — columns */}
        {layout && (
          <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#111' }}>
              {lang === 'he' ? `3. בחר/י עמודות לדוח (${columnKeys.length} נבחרו)` : `3. Pick the report's columns (${columnKeys.length} selected)`}
            </Text>
            <ReportColumnPicker
              key={activeReport}
              lang={lang}
              columns={layout.columns}
              selected={columnKeys}
              defaults={layout.defaults}
              onChange={setColumns}
            />
          </View>
        )}

        {/* Show Report + Export */}
        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 16, marginTop: 16 }}>
          <Pressable
            style={{
              flex: 1, backgroundColor: '#2E86FF', borderRadius: 10, paddingVertical: 10, alignItems: 'center',
              opacity: canShow ? 1 : 0.5,
            }}
            onPress={handleShowReport}
            disabled={!canShow}
            accessibilityRole="button"
          >
            {creating
              ? <ActivityIndicator color="#fff" />
              : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>📊 {lang === 'he' ? 'הצג דוח' : 'Show Report'}</Text>
            }
          </Pressable>
          <Pressable
            style={{
              flex: 1, backgroundColor: '#10B981', borderRadius: 10, paddingVertical: 10, alignItems: 'center',
              opacity: canExport ? 1 : 0.5,
            }}
            onPress={handleExport}
            disabled={!canExport}
            accessibilityRole="button"
          >
            {exporting
              ? <ActivityIndicator color="#fff" />
              : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>📤 {lang === 'he' ? 'ייצוא הנבחרים' : 'Export selected'}</Text>
            }
          </Pressable>
        </View>
      </ScrollView>
      )}
    </SafeAreaView>
  );
}
