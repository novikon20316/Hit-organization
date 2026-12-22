'use client';

// app/administrative_coordinator/dashboard/PersonalDetailsCard.tsx
// A student's personal details with an edit mode — in the Students Report's
// edit window (StudentEditModal.tsx), and on the student's own page for staff
// who don't have that list (StudentDetailView.tsx).

import { useState } from 'react';
import { Select } from '@/components/ui/Select';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { currentHebrewYear } from '@/lib/hebrewYear';
import { confirmLeave, useConfirmSave, useUnsavedChanges } from '@/lib/unsavedChanges';
import { profileFieldLabel } from '@/lib/profileFields';
import { SPECIALIZATION_LABELS } from '@/lib/specialization';
import { majorCellText } from './studentCells';

type StudentDetail = Awaited<ReturnType<typeof apiClient.getStudentDetail>>;

const EDIT_FIELDS = ['displayNameHe', 'displayNameEn', 'studentId', 'phoneNumber', 'gender', 'startSemester', 'specialization'] as const;

const SEMESTER_OPTIONS: Array<[string, { he: string; en: string }]> = [
  ['fall', { he: 'סתיו', en: 'Fall' }],
  ['spring', { he: 'אביב', en: 'Spring' }],
  ['summer', { he: 'קיץ', en: 'Summer' }],
];
type EditField = (typeof EDIT_FIELDS)[number];

/** The student's personal details, with an edit mode. Only what changed is
 *  sent, all in one save (profileFieldsController.ts's
 *  updateStudentDetailsByStaff). Email, faculty, degree, major and year are
 *  set by the system administrator only. */
export function PersonalDetailsCard({ student, onSaved, onClose }: {
  student: StudentDetail['student'];
  onSaved: () => Promise<void>;
  /** Given by the edit window in the Students Report (StudentEditModal):
   *  opens straight in edit mode, and saving or cancelling closes it. */
  onClose?: () => void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [editing, setEditing] = useState(!!onClose);
  const [edits, setEdits] = useState<Partial<Record<EditField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [askSave, confirmSaveDialog] = useConfirmSave();

  const saved: Record<EditField, string> = {
    displayNameHe: student.displayNameHe,
    displayNameEn: student.displayNameEn,
    studentId: student.studentIdNumber,
    phoneNumber: student.phoneNumber ?? '',
    gender: student.gender ?? '',
    specialization: student.specialization ?? '',
    startSemester: student.startSemester ?? '',
  };
  const value = (f: EditField) => edits[f] ?? saved[f];
  const changed = EDIT_FIELDS.filter((f) => value(f).trim() !== saved[f].trim());
  const dirty = changed.length > 0;
  useUnsavedChanges(dirty);

  const label = (f: EditField) => (f === 'specialization' ? (he ? 'תחום התמחות' : 'Specialization') : f === 'startSemester' ? (he ? 'סמסטר תחילת לימודים' : 'Start semester') : profileFieldLabel(f, lang));
  const shown = (f: EditField) => {
    if (f === 'gender') return saved.gender === 'male' ? (he ? 'זכר' : 'Male') : saved.gender === 'female' ? (he ? 'נקבה' : 'Female') : '—';
    if (f === 'specialization') return saved.specialization ? SPECIALIZATION_LABELS[saved.specialization]?.[lang] ?? saved.specialization : '—';
    if (f === 'startSemester') return (SEMESTER_OPTIONS.find(([k]) => k === saved.startSemester)?.[1][lang] ?? '—') + (student.startSemesterIsDefault ? (he ? ' (ברירת מחדל)' : ' (default)') : '');
    return saved[f] || '—';
  };
  const fields = EDIT_FIELDS.filter((f) => f !== 'specialization' || student.specializationOptions.length > 0);

  const close = () => {
    setEdits({});
    setError('');
    if (onClose) onClose();
    else setEditing(false);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const body: Record<string, string | null> = {};
      for (const f of changed) body[f] = f === 'specialization' || f === 'startSemester' ? value(f) || null : value(f).trim();
      await apiClient.updateStudentPersonalDetails(student.id, body);
      await onSaved();
      close();
      setSavedMsg(he ? 'הפרטים נשמרו' : 'Details saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'mt-1 w-full rounded-lg border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-low px-3 py-1.5 text-sm text-administrative-coordinator-on-surface focus:border-administrative-coordinator-primary focus:outline-none';

  const input = (f: EditField) => {
    const onChange = (v: string) => setEdits((prev) => ({ ...prev, [f]: v }));
    if (f === 'gender' || f === 'specialization' || f === 'startSemester') {
      const options = f === 'gender'
        ? [['male', he ? 'זכר' : 'Male'], ['female', he ? 'נקבה' : 'Female']]
        : f === 'startSemester'
          ? SEMESTER_OPTIONS.map(([key, l]) => [key, l[lang]])
          : student.specializationOptions.map((key) => [key, SPECIALIZATION_LABELS[key]?.[lang] ?? key]);
      return (
        <Select value={value(f)} onChange={(e) => onChange(e.target.value)} aria-label={label(f)} className={inputClass}>
          {/* A gender or semester once set can be corrected, not cleared. */}
          {(f === 'specialization' || !saved[f]) && <option value="">{he ? 'לא הוגדר' : 'Not set'}</option>}
          {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </Select>
      );
    }
    return (
      <input
        value={value(f)}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label(f)}
        dir={f === 'displayNameHe' ? 'rtl' : 'ltr'}
        type={f === 'phoneNumber' ? 'tel' : 'text'}
        inputMode={f === 'studentId' ? 'numeric' : undefined}
        autoComplete="off"
        className={inputClass}
      />
    );
  };

  return (
    <div className="rounded-administrative-coordinator border border-administrative-coordinator-outline-variant bg-administrative-coordinator-surface-container-lowest p-5">
      {confirmSaveDialog}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-lg font-semibold text-administrative-coordinator-on-surface">👤 {student.name}</p>
        {!editing && (
          <button
            type="button"
            onClick={() => { setSavedMsg(''); setEditing(true); }}
            className="rounded-lg border border-administrative-coordinator-primary px-3 py-1.5 text-sm font-semibold text-administrative-coordinator-primary hover:bg-administrative-coordinator-primary/10"
          >
            ✏️ {he ? 'עריכת פרטים' : 'Edit details'}
          </button>
        )}
      </div>

      {editing ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f} className="text-xs font-medium text-administrative-coordinator-on-surface-variant">
              {label(f)}
              {input(f)}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2 grid gap-1 text-sm text-administrative-coordinator-on-surface-variant sm:grid-cols-2">
          {fields.map((f) => (
            <span key={f}>{label(f)}: <bdi>{shown(f)}</bdi></span>
          ))}
        </div>
      )}

      <div className="mt-3 grid gap-1 border-t border-administrative-coordinator-outline-variant pt-3 text-sm text-administrative-coordinator-on-surface-variant sm:grid-cols-2">
        <span>🏛️ {he ? 'פקולטה:' : 'Faculty:'} {student.facultyId ? facultyLabel(student.facultyId as FacultyId, lang) : '—'}</span>
        <span>🎓 {he ? 'תואר:' : 'Degree:'} {student.degreeType ? (student.degreeType === 'masters' ? (he ? 'תואר שני' : "Master's") : (he ? 'תואר ראשון' : "Bachelor's")) : '—'}</span>
        <span>📚 {he ? 'מגמה:' : 'Major:'} {majorCellText(student, lang)}</span>
        {/* Year in the program (1/2/3), not the Hebrew academic year — which
            is shown right next to it so the two aren't confused. */}
        <span>📆 {he ? 'שנה בתואר:' : 'Year in program:'} {student.yearOfStudy ?? '—'}</span>
        <span>🗓️ {he ? 'שנת הלימודים הנוכחית:' : 'Current academic year:'} {currentHebrewYear() ?? '—'}</span>
      </div>

      {error && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      {savedMsg && !editing && <p className="mt-3 text-sm text-success" role="status">✅ {savedMsg}</p>}

      {editing && (
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => askSave(save, changed.map(label).join(', '))}
            className="rounded-lg bg-administrative-coordinator-primary px-4 py-1.5 text-sm font-semibold text-administrative-coordinator-on-primary hover:opacity-90 disabled:opacity-60"
          >
            {saving ? '…' : he ? 'שמור שינויים' : 'Save changes'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => (dirty ? confirmLeave(close) : close())}
            className="rounded-lg border border-administrative-coordinator-outline-variant px-4 py-1.5 text-sm font-medium text-administrative-coordinator-on-surface disabled:opacity-60"
          >
            {he ? 'ביטול' : 'Cancel'}
          </button>
        </div>
      )}
    </div>
  );
}
