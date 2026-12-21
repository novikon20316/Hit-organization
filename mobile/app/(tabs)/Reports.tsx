// app/(tabs)/Reports.tsx
//
// The reports suite (requirements doc section 12) — see
// server/src/services/reports.ts / reportsController.ts. Mirrors web's
// ProjectFirstReportsFlow.tsx: pick a report type and "Create Report" — it
// opens with every project/thesis the role may see (the server scopes it per
// role — see resolveFacultyScope in reportsController.ts). Filtering,
// sorting, adding/removing columns, removing projects/thesis and export all
// happen inside the open report (components/reports/ReportView). Report type
// and columns are saved as they change (shared with web).

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { auth } from '../../src/firebase/firebase';
import { TopBar } from '../../components/shared';
import { apiClient } from '../../src/api/apiClient';
import {
  fetchReport, fetchReportSetup, NO_FILTERS,
  type ReportPreferences, type ReportSetup, type ReportType, type SavedReportChoice,
} from '../../src/api/reports';
import ReportView, { type OpenReport } from '../../components/reports/ReportView';
import { useSavedPreferences } from '../../components/reports/useSavedPreferences';
import { SavedChoicesBar, rememberChoice } from '../../components/reports/SavedChoicesBar';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import { useScreenLang } from '@/hooks/useScreenLang';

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
    key: 'milestone-tracking', he: 'מעקב הגשות לפי אבני דרך', en: 'Milestone Submission Tracking',
    heDesc: 'מי צריך להגיש עכשיו (למשל דוח ביניים או ספר פרויקט), מי לא הגיש בזמן ומי הגיש באיחור',
    enDesc: 'Who is due to submit now (e.g. an interim report or project book), who missed the deadline and who submitted late',
  },
  {
    key: 'supervision-count', he: 'פרויקטים ותזות לכל מנחה', en: 'Projects and Theses per Supervisor',
    heDesc: 'כמה פרויקטים ותזות מנחה כל איש סגל. הנחיה משותפת נספרת 0.5 לכל מנחה',
    enDesc: 'How many projects and theses each staff member supervises; a shared one counts 0.5 for each',
  },
  {
    // PLACEHOLDER — name/description not yet supplied by the user (they said
    // they'll provide it separately). Keep in sync with web/app/reports/types.ts.
    key: 'grade-export', he: 'דוח חדש (שם בהמתנה)', en: 'New Report (name pending)',
    heDesc: 'התיאור יתעדכן בהמשך',
    enDesc: 'Description to be added',
  },
];

// ─── Component ────────────────────────────────────────────────────────────────

export default function Reports() {
  const [lang, setLang] = useScreenLang();
  const isRtl = lang === 'he';

  const [userName, setUserName] = useState('');
  const { activeRole } = useActiveRole();

  // null until the saved choices arrive, so the project list loads once,
  // already filtered by them, and a save can't overwrite them with blanks.
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [prefs, setPrefs] = useState<ReportPreferences | null>(null);
  const { save: savePreferences, flush: flushPreferences } = useSavedPreferences(activeRole);

  const [creating, setCreating] = useState(false);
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
  const setColumns = (type: ReportType, keys: string[]) => {
    if (prefs) updatePrefs({ columns: { ...prefs.columns, [type]: keys } });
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

  const prefsReady = prefs !== null;

  const handleShowReport = async () => {
    if (!activeReport || !layout) return;
    const def = REPORTS.find((r) => r.key === activeReport)!;
    setCreating(true);
    rememberCurrentChoices();
    try {
      // No projectIds: every project/thesis the role may see.
      const data = await fetchReport(activeReport, { role: activeRole ?? undefined });
      setOpenReport({
        type: def.key,
        title: { he: def.he, en: def.en },
        rows: Array.isArray(data) ? data : data.students ?? [],
        threshold: data.threshold,
      });
    } catch {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'טעינת הדוח נכשלה' : 'Failed to load the report');
    } finally {
      setCreating(false);
    }
  };

  const canShow = !!activeReport && !creating;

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
        <ReportView
          lang={lang}
          report={openReport}
          allColumns={setup!.reports[openReport.type].columns}
          columnKeys={prefs?.columns[openReport.type] ?? setup!.reports[openReport.type].defaults}
          defaultColumnKeys={setup!.reports[openReport.type].defaults}
          onColumnsChange={(keys) => setColumns(openReport.type, keys)}
          onBack={closeReport}
        />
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

        {/* Report type selector */}
        <Text style={{ paddingHorizontal: 16, paddingTop: 14, fontSize: 13, fontWeight: '700', color: '#111' }}>
          {lang === 'he' ? 'בחר/י סוג דוח' : 'Pick a report type'}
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

        <Text style={{ paddingHorizontal: 16, paddingTop: 12, fontSize: 11, color: '#5B6B8C' }}>
          {lang === 'he'
            ? 'הדוח ייווצר עם כל הפרויקטים והתזות שבהרשאתך. בתוך הדוח אפשר לסנן, למיין, להוסיף/להסיר עמודות ולהסיר פרויקטים/תזות.'
            : 'The report is created with every project and thesis you have access to. Inside it you can filter, sort, add/remove columns and remove projects/theses.'}
        </Text>

        <Pressable
          style={{
            marginHorizontal: 16, marginTop: 16, backgroundColor: '#2E86FF', borderRadius: 10, paddingVertical: 12, alignItems: 'center',
            opacity: canShow ? 1 : 0.5,
          }}
          onPress={handleShowReport}
          disabled={!canShow}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canShow }}
        >
          {creating
            ? <ActivityIndicator color="#fff" />
            : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>📊 {lang === 'he' ? 'צור דוח' : 'Create Report'}</Text>
          }
        </Pressable>
      </ScrollView>
      )}
    </SafeAreaView>
  );
}
