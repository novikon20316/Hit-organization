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
// Filters, report type and columns are saved as they change (shared with web)
// and restored on the next visit, leaving only the projects to pick.

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, TextInput, Alert, Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { auth } from '../../src/firebase/firebase';
import type { Lang } from '../../components/i18n';
import { TopBar } from '../../components/shared';
import { apiClient } from '../../src/api/apiClient';
import {
  fetchReport, fetchReportProjects, fetchReportSetup, exportReport, NO_FILTERS,
  type ReportFilterValues, type ReportPreferences, type ReportProject, type ReportSetup, type ReportType, type SavedReportChoice,
} from '../../src/api/reports';
import ReportColumnPicker from '../../components/reports/ReportColumnPicker';
import { chosenColumns } from '../../components/reports/reportTable';
import ReportView, { type OpenReport } from '../../components/reports/ReportView';
import { useSavedPreferences } from '../../components/reports/useSavedPreferences';
import { SavedChoicesBar, rememberChoice } from '../../components/reports/SavedChoicesBar';
import { useActiveRole } from '@/contexts/ActiveRoleContext';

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
    heDesc: 'כל הסטודנטים הפעילים, השלב הנוכחי שלהם וכמה זמן הם נמצאים בו',
    enDesc: 'Every active student, their current stage, and how long they’ve been there',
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

// ─── Extra filters (backend already supports all of these — see
// services/reports.ts's ReportFilters) — kept behind a "More filters" toggle
// so the default screen stays compact. ──────────────────────────────────────
const DEGREE_TYPES = ['bachelors', 'masters'] as const;
const PROJECT_TYPES = ['project', 'thesis'] as const;
const MILESTONE_TYPES = ['research_proposal', 'progress_report', 'final_report', 'defense'] as const;
const PROCESS_STATUSES = ['active', 'in_progress', 'completed', 'withdrawn', 'admin_closed'] as const;

const DEGREE_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  bachelors: { he: 'תואר ראשון', en: 'Bachelor’s' },
  masters: { he: 'תואר שני', en: 'Master’s' },
};
const PROJECT_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  project: { he: 'פרויקט', en: 'Project' },
  thesis: { he: 'תזה', en: 'Thesis' },
};
const MILESTONE_TYPE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר', en: 'Proposal' },
  progress_report: { he: 'דו"ח התקדמות', en: 'Progress' },
  final_report: { he: 'דו"ח מסכם', en: 'Final Report' },
  defense: { he: 'הגנה', en: 'Defense' },
};
const PROCESS_STATUS_LABEL: Record<string, { he: string; en: string }> = {
  active: { he: 'פעיל', en: 'Active' },
  in_progress: { he: 'בתהליך', en: 'In Progress' },
  completed: { he: 'הושלם', en: 'Completed' },
  withdrawn: { he: 'פרש/ה', en: 'Withdrawn' },
  admin_closed: { he: 'נסגר מנהלתית', en: 'Admin Closed' },
};
const FACULTY_LABEL: Record<string, { he: string; en: string }> = {
  sciences: { he: 'מדעים', en: 'Sciences' },
  electrical: { he: 'הנדסת חשמל', en: 'Electrical Eng.' },
  industrial: { he: 'הנדסת תעשייה', en: 'Industrial Eng.' },
  learning_tech: { he: 'טכנולוגיות למידה', en: 'Learning Tech' },
  medical_tech: { he: 'טכנולוגיות רפואיות', en: 'Medical Tech' },
  design: { he: 'עיצוב', en: 'Design' },
  data_science: { he: 'מדעי הנתונים', en: 'Data Science' },
};

function FilterPillRow({
  options, value, onChange, labelFor,
}: {
  options: readonly string[];
  value: string;
  onChange: (v: string) => void;
  labelFor: (v: string) => string;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: 8 }}>
      {options.map((opt) => (
        <Pressable
          key={opt}
          onPress={() => onChange(value === opt ? '' : opt)}
          style={{
            borderWidth: 1.5, borderColor: value === opt ? '#2E86FF' : '#D0DEFF',
            backgroundColor: value === opt ? '#2E86FF' : '#fff',
            borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, marginRight: 6,
          }}
          accessibilityRole="button"
          accessibilityState={{ selected: value === opt }}
        >
          <Text style={{ color: value === opt ? '#fff' : '#2E86FF', fontWeight: '600', fontSize: 12 }}>
            {labelFor(opt)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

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

  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [examinerOptions, setExaminerOptions] = useState<Array<{ id: string; displayName: string }>>([]);
  const [search, setSearch] = useState('');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [projects, setProjects] = useState<ReportProject[] | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [openReport, setOpenReport] = useState<OpenReport | null>(null);
  const closeReport = useCallback(() => setOpenReport(null), []);

  const uid = auth.currentUser?.uid;
  // The faculty filter is system_admin-only — every other report-viewing
  // role (coordinator, administrative_secretary, faculty_admin,
  // grad_school_head) is dedicated to a single faculty/scope, so the server
  // already pins their facultyId itself (see reportsController.ts's
  // resolveFacultyScope) and there's nothing left for them to filter by.
  const isSystemAdmin = activeRole === 'system_admin';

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
      // A restored filter must never be hidden behind the closed section.
      const { startYear: _year, overdueOnly: _overdue, ...more } = res.preferences.filters;
      if (Object.values(more).some((v) => v !== '')) setShowMoreFilters(true);
    } catch {
      if (setupRole.current === activeRole) setSetupFailed(true);
    }
  }, [uid, activeRole]);

  useEffect(() => { loadSetup(); }, [loadSetup]);

  const updatePrefs = (change: Partial<ReportPreferences>) => {
    if (!prefs) return;
    const next = { ...prefs, ...change };
    setPrefs(next);
    savePreferences(next);
  };

  const filterValues = prefs?.filters ?? NO_FILTERS;
  const { startYear, overdueOnly, degreeType, projectType, milestoneType, processStatus, facultyId, advisorId, examinerId } = filterValues;
  const setFilter = (change: Partial<ReportFilterValues>) => updatePrefs({ filters: { ...filterValues, ...change } });
  const hasFilters = Object.values(filterValues).some((v) => v !== '' && v !== false);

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
    updatePrefs({ filters: choice.filters, reportType: choice.reportType, columns });
    // An applied filter must never be hidden behind the closed section.
    const { startYear: _year, overdueOnly: _overdue, ...more } = choice.filters;
    if (Object.values(more).some((v) => v !== '')) setShowMoreFilters(true);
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
    updateSavedChoices(rememberChoice(prefs.saved ?? [], { filters: filterValues, reportType: activeReport, columns: columnKeys }, reportName(activeReport)));
  };

  const describeFilters = (f: ReportFilterValues): string[] => [
    f.facultyId && (FACULTY_LABEL[f.facultyId]?.[lang] ?? f.facultyId),
    f.startYear && (lang === 'he' ? `שנת התחלה ${f.startYear}` : `Start year ${f.startYear}`),
    f.degreeType && (DEGREE_TYPE_LABEL[f.degreeType]?.[lang] ?? f.degreeType),
    f.projectType && (PROJECT_TYPE_LABEL[f.projectType]?.[lang] ?? f.projectType),
    f.milestoneType && (MILESTONE_TYPE_LABEL[f.milestoneType]?.[lang] ?? f.milestoneType),
    f.processStatus && (PROCESS_STATUS_LABEL[f.processStatus]?.[lang] ?? f.processStatus),
    f.examinerId && `${lang === 'he' ? 'בוחן' : 'Examiner'}: ${examinerOptions.find((e) => e.id === f.examinerId)?.displayName ?? f.examinerId}`,
    f.advisorId && `${lang === 'he' ? 'מנחה' : 'Advisor'}: ${f.advisorId}`,
    f.overdueOnly && (lang === 'he' ? 'חריגה בלבד' : 'Overdue only'),
  ].filter((x): x is string => !!x);

  // Examiner dropdown source — internal examiners only (external examiners
  // have no uid to filter defense.examinerIds by, see services/reports.ts).
  useEffect(() => {
    if (!uid) return;
    apiClient.get('/api/examiner/get-list')
      .then(res => setExaminerOptions((res.data ?? []).map((u: any) => ({ id: u.id, displayName: u.displayName ?? u.id }))))
      .catch(() => setExaminerOptions([]));
  }, [uid]);

  const filters = useMemo(() => ({
    startYear: startYear ? Number(startYear) : undefined,
    overdueOnly: overdueOnly || undefined,
    degreeType: degreeType || undefined,
    projectType: projectType || undefined,
    milestoneType: milestoneType || undefined,
    processStatus: processStatus || undefined,
    facultyId: isSystemAdmin && facultyId ? facultyId : undefined,
    advisorId: advisorId || undefined,
    examinerId: examinerId || undefined,
  }), [startYear, overdueOnly, degreeType, projectType, milestoneType, processStatus, facultyId, advisorId, examinerId, isSystemAdmin]);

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

  useEffect(() => { loadProjects(); }, [loadProjects]);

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
    if (!activeReport || !layout || selectedIds.size === 0 || columnKeys.length === 0) return;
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
    if (!activeReport || columnKeys.length === 0 || selectedIds.size === 0) return;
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

  const canShow = !!activeReport && selectedIds.size > 0 && columnKeys.length > 0 && !creating;
  const canExport = !!activeReport && selectedIds.size > 0 && columnKeys.length > 0 && !exporting;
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
          current={{ filters: filterValues, reportType: activeReport, columns: columnKeys }}
          describeFilters={describeFilters}
          reportName={reportName}
          onApply={applySavedChoice}
          onChange={updateSavedChoices}
        />

        {/* Filter bar */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, gap: 12 }}>
          <TextInput
            style={{ borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, width: 110, backgroundColor: '#fff' }}
            value={startYear}
            onChangeText={(v) => setFilter({ startYear: v.replace(/\D/g, '') })}
            keyboardType="numeric"
            placeholder={lang === 'he' ? 'שנת התחלה' : 'Start year'}
            accessibilityLabel={lang === 'he' ? 'שנת התחלה' : 'Start year'}
          />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={{ fontSize: 13, color: '#445' }}>{lang === 'he' ? 'חריגה בלבד' : 'Overdue only'}</Text>
            <Switch value={overdueOnly} onValueChange={(v) => setFilter({ overdueOnly: v })} trackColor={{ true: '#2E86FF' }} />
          </View>
        </View>

        <Pressable
          onPress={() => setShowMoreFilters(v => !v)}
          style={{ paddingHorizontal: 16, paddingTop: 8 }}
          accessibilityRole="button"
          accessibilityState={{ expanded: showMoreFilters }}
        >
          <Text style={{ fontSize: 12, fontWeight: '600', color: '#2E86FF' }}>
            {showMoreFilters ? (lang === 'he' ? '▲ פחות מסננים' : '▲ Fewer filters') : (lang === 'he' ? '▼ עוד מסננים' : '▼ More filters')}
          </Text>
        </Pressable>

        {showMoreFilters && (
          <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            {isSystemAdmin && (
              <FilterPillRow
                options={Object.keys(FACULTY_LABEL)}
                value={facultyId}
                onChange={(v) => setFilter({ facultyId: v })}
                labelFor={(v) => FACULTY_LABEL[v]?.[lang] ?? v}
              />
            )}
            <FilterPillRow options={DEGREE_TYPES} value={degreeType} onChange={(v) => setFilter({ degreeType: v })} labelFor={(v) => DEGREE_TYPE_LABEL[v]?.[lang] ?? v} />
            <FilterPillRow options={PROJECT_TYPES} value={projectType} onChange={(v) => setFilter({ projectType: v })} labelFor={(v) => PROJECT_TYPE_LABEL[v]?.[lang] ?? v} />
            <FilterPillRow options={MILESTONE_TYPES} value={milestoneType} onChange={(v) => setFilter({ milestoneType: v })} labelFor={(v) => MILESTONE_TYPE_LABEL[v]?.[lang] ?? v} />
            <FilterPillRow options={PROCESS_STATUSES} value={processStatus} onChange={(v) => setFilter({ processStatus: v })} labelFor={(v) => PROCESS_STATUS_LABEL[v]?.[lang] ?? v} />
            {examinerOptions.length > 0 && (
              <FilterPillRow
                options={examinerOptions.map((e) => e.id)}
                value={examinerId}
                onChange={(v) => setFilter({ examinerId: v })}
                labelFor={(id) => examinerOptions.find((e) => e.id === id)?.displayName ?? id}
              />
            )}
            <TextInput
              style={{ borderWidth: 1.5, borderColor: '#D0DEFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff' }}
              value={advisorId}
              onChangeText={(v) => setFilter({ advisorId: v })}
              placeholder={lang === 'he' ? 'מזהה מנחה' : 'Advisor ID'}
              accessibilityLabel={lang === 'he' ? 'מזהה מנחה' : 'Advisor ID'}
            />
          </View>
        )}

        {hasFilters && (
          <Pressable
            onPress={() => updatePrefs({ filters: NO_FILTERS })}
            style={{ paddingHorizontal: 16, paddingTop: 10 }}
            accessibilityRole="button"
          >
            <Text style={{ fontSize: 12, fontWeight: '600', color: '#DC2626' }}>✕ {lang === 'he' ? 'נקה סינון' : 'Clear filters'}</Text>
          </Pressable>
        )}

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
                : (lang === 'he' ? 'אין פרויקטים תואמים לסינון' : 'No projects match the current filters')}
            </Text>
          </View>
        ) : (
          <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 8 }}>
            {filteredProjects.map((p) => {
              const selected = selectedIds.has(p.id);
              return (
                <Pressable
                  key={p.id}
                  onPress={() => toggleSelected(p.id)}
                  style={{
                    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
                    borderWidth: 1.5, borderColor: selected ? '#2E86FF' : '#E0E8FF',
                    backgroundColor: selected ? '#EAF2FF' : '#fff',
                    borderRadius: 12, padding: 12,
                  }}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                >
                  <View style={{
                    width: 20, height: 20, borderRadius: 5, marginTop: 2,
                    borderWidth: 1.5, borderColor: selected ? '#2E86FF' : '#B9C6E8',
                    backgroundColor: selected ? '#2E86FF' : '#fff',
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                    {selected && <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>✓</Text>}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#111' }}>{projectLabel(p)}</Text>
                    <Text style={{ fontSize: 11, color: '#8899BB', marginTop: 2 }}>👨‍🏫 {p.advisorName}</Text>
                    {p.startYearHebrew && <Text style={{ fontSize: 11, color: '#8899BB', marginTop: 1 }}>📅 {p.startYearHebrew}</Text>}
                  </View>
                </Pressable>
              );
            })}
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
