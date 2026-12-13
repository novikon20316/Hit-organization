'use client';

// app/admin/panel/StudentRosterTab.tsx
// Lets system_admin actually see the pre-registration student allowlist
// coordinators/admin upload via BulkImportModal (see
// server/src/services/studentRoster.ts) — until now that roster was
// write-only: uploaded once, then only ever read internally at signup time,
// with no way to look up an entry, fix a typo, or reopen an ID that got
// mistakenly locked (`used: true`) after its account was deleted.

import { Select } from '@/components/ui/Select';
import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { VALID_FACULTY_IDS } from '@/lib/roles';
import { InfoTooltip } from '@/components/InfoTooltip';
import { AddRosterEntryModal } from './AddRosterEntryModal';
import { rosterLinkStatus, ROSTER_STATE_LABEL, type RosterEntry, type RosterLinkStatus, type RosterState } from './types';

// Roster cards are titled by name, not by ID number: an ID number pins down
// exactly one real person, so it isn't put on screen in full — only its last
// 3 digits, enough to tell two same-named students apart. The full number is
// still searchable and shown in the edit form.
function maskIdNumber(id: string): string {
  const digits = String(id ?? '');
  return digits.length <= 3 ? '•••' : '••••••' + digits.slice(-3);
}

const selectCls = 'rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none';
const inputCls = 'rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none';

// Mirrors server/src/services/studentRoster.ts's importApprovedStudentsFromBuffer
// column parsing exactly — keep in sync if that function's expected columns change.
// The column headers and FacultyId values are literal tokens the parser
// matches on and can't be translated (raw.studentid / raw.facultyid etc., and
// VALID_FACULTIES in userImportExport.ts) — the Hebrew copy says so
// explicitly instead of silently mixing in untranslated English, and adds
// each faculty's Hebrew name next to its code (same names as facultyLabel).
const IMPORT_FORMAT_HELP = {
  he:
    'כותרות העמודות בשורה הראשונה של הקובץ חייבות להיות באנגלית, בדיוק כפי שמופיע כאן — הן ערכים טכניים קבועים ולא טקסט לתרגום:\n\n' +
    '• StudentId — מספר ת.ז., 9 ספרות\n' +
    '• FullName — שם מלא (חובה. שורה בלי שם תידחה, כי הסטודנט נבדק מול השם הזה בהרשמה)\n' +
    "• DegreeType — bachelors או masters (ניתן גם 'תואר ראשון' / 'תואר שני')\n" +
    '• Major — מגמה (אופציונלי)\n' +
    '• FacultyId — קוד הפקולטה, בדיוק כך:\n' +
    '   sciences (מדעים), electrical (חשמל ואלקטרוניקה), industrial (תעשייה וניהול טכנולוגיה),\n' +
    '   learning_tech (טכנולוגיות למידה), medical_tech (טכנולוגיות רפואיות), design (עיצוב), data_science (מדעי הנתונים)',
  en:
    'The header row must use these exact English column names — they\'re fixed technical tokens the parser matches on:\n\n' +
    '• StudentId — 9-digit ID number\n' +
    '• FullName — full name (required. A row without a name is rejected, because signup checks the student against it)\n' +
    "• DegreeType — bachelors or masters (Hebrew 'תואר ראשון' / 'תואר שני' also accepted)\n" +
    '• Major — optional\n' +
    '• FacultyId — the faculty code, exactly as shown:\n' +
    '   sciences, electrical, industrial, learning_tech, medical_tech, design, data_science',
};
const DEGREE_LABEL = { bachelors: { he: "תואר ראשון", en: "Bachelor's" }, masters: { he: 'תואר שני', en: "Master's" } };

export function StudentRosterTab() {
  const { lang } = useLanguage();

  const [facultyFilter, setFacultyFilter] = useState<'all' | FacultyId>('all');
  const [degreeFilter, setDegreeFilter] = useState<'all' | 'bachelors' | 'masters'>('all');
  // הועלה / פנוי / בפרויקט־תזה — the server computes rosterState; filtered here.
  const [usedFilter, setUsedFilter] = useState<'all' | RosterState>('all');
  // Supervisor link of in-progress rows — filtered here, the list is already loaded.
  const [linkFilter, setLinkFilter] = useState<'all' | RosterLinkStatus>('all');
  const [search, setSearch] = useState('');

  const [entries, setEntries] = useState<RosterEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editStudentId, setEditStudentId] = useState('');
  const [editFullName, setEditFullName] = useState('');
  const [editMajor, setEditMajor] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importSummary, setImportSummary] = useState<{ imported: number; skipped: number; failed: number; totalRows: number; details?: Array<{ status: string; reason?: string }> } | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await apiClient.listStudentRoster({
        facultyId: facultyFilter === 'all' ? undefined : facultyFilter,
        degreeType: degreeFilter === 'all' ? undefined : degreeFilter,
        q: search.trim() || undefined,
      });
      setEntries((res.entries ?? []) as RosterEntry[]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'טעינת רשימת הסטודנטים נכשלה' : 'Failed to load the student roster');
    } finally {
      setLoading(false);
    }
  }, [lang, facultyFilter, degreeFilter, search]);

  // Debounced so typing in the search box doesn't refetch on every keystroke.
  useEffect(() => {
    const id = setTimeout(fetchEntries, 300);
    return () => clearTimeout(id);
  }, [fetchEntries]);

  const startEdit = (entry: RosterEntry) => {
    setEditingId(entry.id);
    setEditStudentId(entry.studentId);
    setEditFullName(entry.fullName ?? '');
    setEditMajor(entry.major ?? '');
    setRowError('');
    setConfirmDeleteId(null);
  };

  const saveEdit = async (entry: RosterEntry) => {
    const trimmedId = editStudentId.trim();
    if (!/^\d{9}$/.test(trimmedId)) {
      setRowError(lang === 'he' ? 'מספר ת.ז. חייב להיות בן 9 ספרות' : 'Student ID must be exactly 9 digits');
      return;
    }
    if (!editFullName.trim()) {
      setRowError(lang === 'he' ? 'שם מלא הוא שדה חובה' : 'Full name is required');
      return;
    }
    setSavingId(entry.id);
    setRowError('');
    try {
      await apiClient.updateStudentRosterEntry(entry.id, { studentId: trimmedId, fullName: editFullName.trim(), major: editMajor.trim() || null });
      setEditingId(null);
      await fetchEntries();
    } catch (err) {
      setRowError(err instanceof Error ? err.message : lang === 'he' ? 'השמירה נכשלה' : 'Save failed');
    } finally {
      setSavingId(null);
    }
  };

  const handleReopen = async (entry: RosterEntry) => {
    setSavingId(entry.id);
    setRowError('');
    try {
      await apiClient.updateStudentRosterEntry(entry.id, { used: false });
      await fetchEntries();
    } catch (err) {
      setRowError(err instanceof Error ? err.message : lang === 'he' ? 'הפעולה נכשלה' : 'Action failed');
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (entry: RosterEntry) => {
    setSavingId(entry.id);
    setRowError('');
    try {
      await apiClient.deleteStudentRosterEntry(entry.id);
      setConfirmDeleteId(null);
      setEntries((prev) => prev.filter((e) => e.id !== entry.id));
    } catch (err) {
      setRowError(err instanceof Error ? err.message : lang === 'he' ? 'המחיקה נכשלה' : 'Delete failed');
    } finally {
      setSavingId(null);
    }
  };

  const pickExcelFile = (): Promise<File | null> =>
    new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.click();
    });

  const handleImportFile = async () => {
    const file = await pickExcelFile();
    if (!file) return;
    setImporting(true);
    setImportError('');
    setImportSummary(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiClient.importStudentRosterExcel('admin', formData);
      setImportSummary(res.summary);
      await fetchEntries();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : lang === 'he' ? 'ייבוא הקובץ נכשל' : 'Failed to import the file');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div>
      <p className="mb-4 text-sm text-muted">
        {lang === 'he'
          ? 'רשימת הסטודנטים המאושרים שהועלתה על ידי רכזי הפקולטות (או המערכת) — נבדקת בעת הרשמת סטודנט חדש.'
          : "The approved-students allowlist uploaded by faculty coordinators (or system-wide) — checked against on every new student signup."}
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleImportFile}
          disabled={importing}
          className="rounded-lg border border-line px-3.5 py-2 text-sm font-medium text-ink hover:border-primary hover:text-primary disabled:opacity-60"
        >
          {importing ? (lang === 'he' ? 'מעלה ומעבד...' : 'Uploading & processing…') : `📤 ${lang === 'he' ? 'ייבוא מקובץ Excel' : 'Import from Excel'}`}
        </button>
        <InfoTooltip
          text={IMPORT_FORMAT_HELP}
          label={lang === 'he' ? 'מידע על מבנה קובץ הייבוא' : 'Import file format info'}
        />
        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
        >
          + {lang === 'he' ? 'הוסף סטודנט' : 'Add Student'}
        </button>
      </div>

      {importError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{importError}</p>}

      {importSummary && (
        <div className="mb-4 rounded-lg bg-paper p-3.5">
          <p className="text-sm font-semibold text-ink">{lang === 'he' ? '🎓 תוצאות ייבוא' : '🎓 Import results'}</p>
          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <SummaryStat label={lang === 'he' ? 'נוספו' : 'Added'} value={importSummary.imported} />
            <SummaryStat label={lang === 'he' ? 'דולגו' : 'Skipped'} value={importSummary.skipped} />
            <SummaryStat label={lang === 'he' ? 'נכשלו' : 'Failed'} value={importSummary.failed} />
            <SummaryStat label={lang === 'he' ? 'סה"כ שורות' : 'Total rows'} value={importSummary.totalRows} />
          </div>
          {(() => {
            const waiting = (importSummary.details ?? []).filter((d) => d.status === 'imported' && d.reason).length;
            return waiting > 0 ? (
              <p className="mt-2 text-xs text-muted">
                {lang === 'he'
                  ? `מתוכם ${waiting} ממתינים לחשבון מנחה — יקושרו אוטומטית כשהחשבון ייפתח (ראו הסינון "ממתינים למנחה" למטה).`
                  : `${waiting} of them are waiting for a supervisor account — linked automatically once it exists (see the "Waiting for supervisor" filter below).`}
              </p>
            ) : null;
          })()}
        </div>
      )}

      {showAddModal && (
        <AddRosterEntryModal
          onClose={() => setShowAddModal(false)}
          onCreated={fetchEntries}
        />
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={lang === 'he' ? 'חפש לפי ת.ז. או שם...' : 'Search by ID or name...'}
          className={`${inputCls} w-full max-w-sm`}
        />
        <Select value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value as typeof facultyFilter)} className={selectCls}>
          <option value="all">{lang === 'he' ? 'כל הפקולטות' : 'All faculties'}</option>
          {VALID_FACULTY_IDS.filter((id) => id !== 'all').map((id) => (
            <option key={id} value={id}>
              {facultyLabel(id as FacultyId, lang)}
            </option>
          ))}
        </Select>
        <Select value={degreeFilter} onChange={(e) => setDegreeFilter(e.target.value as typeof degreeFilter)} className={selectCls}>
          <option value="all">{lang === 'he' ? 'כל התארים' : 'All degrees'}</option>
          <option value="bachelors">{DEGREE_LABEL.bachelors[lang]}</option>
          <option value="masters">{DEGREE_LABEL.masters[lang]}</option>
        </Select>
        <Select value={usedFilter} onChange={(e) => setUsedFilter(e.target.value as typeof usedFilter)} className={selectCls} aria-label={lang === 'he' ? 'מצב' : 'Status'}>
          <option value="all">{lang === 'he' ? 'כל המצבים' : 'Any status'}</option>
          {(['uploaded', 'free', 'in_project'] as const).map((s) => (
            <option key={s} value={s}>{ROSTER_STATE_LABEL[s][lang]}</option>
          ))}
        </Select>
        <Select value={linkFilter} onChange={(e) => setLinkFilter(e.target.value as typeof linkFilter)} className={selectCls} aria-label={lang === 'he' ? 'קישור למנחה' : 'Supervisor link'}>
          <option value="all">{lang === 'he' ? 'כל מצבי המנחה' : 'Any supervisor status'}</option>
          <option value="waiting">{lang === 'he' ? 'ממתינים למנחה' : 'Waiting for supervisor'}</option>
          <option value="linked">{lang === 'he' ? 'מקושרים למנחה' : 'Linked to supervisor'}</option>
          <option value="not_in_progress">{lang === 'he' ? 'לא באמצע פרויקט' : 'Not in progress'}</option>
        </Select>
      </div>

      {/* What each status badge means — right under the filters. */}
      <dl className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-xs" aria-label={lang === 'he' ? 'מקרא מצבים' : 'Status legend'}>
        {(['uploaded', 'free', 'in_project'] as const).map((s) => (
          <div key={s} className="flex items-center gap-1.5">
            <dt className={`rounded-full px-2 py-0.5 font-medium ${ROSTER_STATE_LABEL[s].cls}`}>{ROSTER_STATE_LABEL[s][lang]}</dt>
            <dd className="text-muted">{lang === 'he' ? ROSTER_STATE_LABEL[s].explainHe : ROSTER_STATE_LABEL[s].explainEn}</dd>
          </div>
        ))}
      </dl>

      {(() => {
        const inProgress = entries.filter((e) => e.inProgress);
        if (!inProgress.length) return null;
        const waiting = inProgress.filter((e) => rosterLinkStatus(e) === 'waiting');
        const waitingEmails = new Set(waiting.flatMap((e) => [
          !e.inProgress!.supervisorId ? e.inProgress!.supervisorEmail : null,
          e.inProgress!.secondarySupervisorEmail && !e.inProgress!.secondarySupervisorId ? e.inProgress!.secondarySupervisorEmail : null,
        ]).filter(Boolean));
        return (
          <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-lg bg-paper p-3 sm:grid-cols-4">
            <SummaryStat label={lang === 'he' ? 'באמצע פרויקט/תזה' : 'In progress'} value={inProgress.length} />
            <SummaryStat label={lang === 'he' ? 'מקושרים למנחה' : 'Linked to supervisor'} value={inProgress.length - waiting.length} />
            <SummaryStat label={lang === 'he' ? 'ממתינים למנחה' : 'Waiting for supervisor'} value={waiting.length} />
            <SummaryStat label={lang === 'he' ? 'מנחים בלי חשבון' : 'Supervisors without account'} value={waitingEmails.size} />
          </div>
        );
      })()}

      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}

      {loading ? (
        <p className="text-sm text-muted">…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted">{lang === 'he' ? 'לא נמצאו רשומות' : 'No entries found'}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {entries
            .filter((e) => linkFilter === 'all' || rosterLinkStatus(e) === linkFilter)
            .filter((e) => usedFilter === 'all' || (e.rosterState ?? 'uploaded') === usedFilter)
            .map((entry) => (
            <div key={entry.id} className="rounded-[var(--radius)] border border-line bg-surface p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{entry.fullName || '—'}</p>
                  <p className="text-xs text-muted">
                    {lang === 'he' ? 'ת.ז.' : 'ID'} <span dir="ltr">{maskIdNumber(entry.studentId)}</span>
                  </p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${ROSTER_STATE_LABEL[entry.rosterState ?? 'uploaded'].cls}`}>
                  {ROSTER_STATE_LABEL[entry.rosterState ?? 'uploaded'][lang]}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-muted">
                <span className="rounded-full bg-paper px-2 py-0.5">{facultyLabel(entry.facultyId, lang)}</span>
                <span className="rounded-full bg-paper px-2 py-0.5">{DEGREE_LABEL[entry.degreeType]?.[lang] ?? entry.degreeType}</span>
                {entry.major && <span className="rounded-full bg-paper px-2 py-0.5">{entry.major}</span>}
              </div>

              {entry.inProgress && <RosterProgressInfo entry={entry} lang={lang} />}

              {editingId === entry.id ? (
                <div className="mt-3 grid gap-2">
                  <input
                    dir="ltr"
                    value={editStudentId}
                    onChange={(e) => setEditStudentId(e.target.value)}
                    placeholder={lang === 'he' ? 'מספר ת.ז.' : 'Student ID'}
                    maxLength={9}
                    className={`${inputCls} w-full`}
                  />
                  <input
                    value={editFullName}
                    onChange={(e) => setEditFullName(e.target.value)}
                    placeholder={lang === 'he' ? 'שם מלא *' : 'Full name *'}
                    required
                    className={`${inputCls} w-full`}
                  />
                  <input
                    value={editMajor}
                    onChange={(e) => setEditMajor(e.target.value)}
                    placeholder={lang === 'he' ? 'מגמה (אופציונלי)' : 'Major (optional)'}
                    className={`${inputCls} w-full`}
                  />
                  {rowError && <p className="text-xs text-danger" role="alert">{rowError}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => saveEdit(entry)}
                      disabled={savingId === entry.id}
                      className="flex-1 rounded-lg bg-primary py-1.5 text-xs font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60"
                    >
                      {savingId === entry.id ? '…' : lang === 'he' ? 'שמור' : 'Save'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                    >
                      {lang === 'he' ? 'ביטול' : 'Cancel'}
                    </button>
                  </div>
                </div>
              ) : confirmDeleteId === entry.id ? (
                <div className="mt-3 grid gap-2">
                  <p className="text-xs text-danger">
                    {lang === 'he' ? 'למחוק את הרשומה הזו לצמיתות?' : 'Permanently delete this entry?'}
                  </p>
                  {rowError && <p className="text-xs text-danger" role="alert">{rowError}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleDelete(entry)}
                      disabled={savingId === entry.id}
                      className="flex-1 rounded-lg bg-danger py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      {savingId === entry.id ? '…' : lang === 'he' ? 'מחק' : 'Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                    >
                      {lang === 'he' ? 'ביטול' : 'Cancel'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => startEdit(entry)}
                    className="flex-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary"
                  >
                    ✏️ {lang === 'he' ? 'ערוך' : 'Edit'}
                  </button>
                  {entry.used && (
                    <button
                      type="button"
                      onClick={() => handleReopen(entry)}
                      disabled={savingId === entry.id}
                      className="flex-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:border-primary hover:text-primary disabled:opacity-60"
                      title={lang === 'he' ? 'פתח מחדש לרישום (למשל אחרי מחיקת חשבון בטעות)' : 'Reopen for registration (e.g. after deleting a mistaken account)'}
                    >
                      {savingId === entry.id ? '…' : `🔓 ${lang === 'he' ? 'פתח מחדש' : 'Reopen'}`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(entry.id)}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-danger hover:border-danger"
                  >
                    🗑️
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** In-progress row: track, milestones done, and each supervisor — linked
 *  (name) or still waiting for an account (email) — plus placement state. */
function RosterProgressInfo({ entry, lang }: { entry: RosterEntry; lang: 'he' | 'en' }) {
  const ip = entry.inProgress!;
  const he = lang === 'he';
  const sup = (label: string, email: string, id: string | null, name?: string | null) => (
    <p className="flex flex-wrap items-center gap-1">
      <span className="text-muted">{label}:</span>
      {id ? (
        <>
          <span className="font-medium text-success">✓ {name || email}</span>
          {name && <span dir="ltr" className="text-muted">({email})</span>}
        </>
      ) : (
        <>
          <span className="font-semibold text-[var(--warning,#B45309)]">⏳ {he ? 'ממתין לחשבון' : 'waiting for account'}</span>
          <span dir="ltr" className="text-muted">{email}</span>
        </>
      )}
    </p>
  );
  return (
    <div className="mt-2 grid gap-1 rounded-lg border border-line p-2 text-xs">
      <p className="text-muted">
        {ip.projectType === 'thesis' ? (he ? 'תזה' : 'Thesis') : he ? 'פרויקט' : 'Project'}
        {' · '}
        {he ? `${ip.completedMilestones} אבני דרך הושלמו` : `${ip.completedMilestones} milestone(s) done`}
      </p>
      {sup(he ? 'מנחה' : 'Supervisor', ip.supervisorEmail, ip.supervisorId, ip.supervisorName)}
      {ip.secondarySupervisorEmail && sup(he ? 'מנחה משני' : 'Second supervisor', ip.secondarySupervisorEmail, ip.secondarySupervisorId, ip.secondarySupervisorName)}
      {entry.placedProjectId ? (
        <p className="text-success">{he ? '✓ נרשם/ה והוצב/ה בפרויקט' : '✓ Signed up and placed in the project'}</p>
      ) : entry.placementWaitingForSupervisor ? (
        <p className="font-semibold text-[var(--warning,#B45309)]">{he ? 'נרשם/ה — הפרויקט ייפתח כשלמנחה יהיה חשבון' : 'Signed up — project opens once the supervisor has an account'}</p>
      ) : null}
    </div>
  );
}

function SummaryStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between rounded-md bg-surface px-2.5 py-1.5 text-xs">
      <span className="text-muted">{label}</span>
      <span className="font-semibold text-ink">{value}</span>
    </div>
  );
}
