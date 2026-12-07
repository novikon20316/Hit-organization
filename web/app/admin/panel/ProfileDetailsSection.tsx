'use client';

// app/admin/panel/ProfileDetailsSection.tsx
// system_admin: a user's personal details (names, phone, gender, student ID)
// inside EditUserModal, with what's missing highlighted. Loads and saves on
// its own through /api/admin/users/:id/profile-fields — phone is never on
// the readable profile, only the server returns/sets it
// (server/src/controllers/profileFieldsController.ts). Faculty/major/degree/
// year stay on the modal's main form (role-update).

import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { profileFieldLabel, suggestNamesFromDisplayName, type ProfileField } from '@/lib/profileFields';

interface Props {
  userId: string;
  /** The account's generic display name — prefills an empty Hebrew/English
   *  name field (still saved explicitly with "Save details"). */
  displayName?: string;
  /** Called after a successful save, so the Users list can refresh its badges. */
  onSaved?: () => void;
}

type Form = { displayNameHe: string; displayNameEn: string; phoneNumber: string; gender: '' | 'male' | 'female'; studentId: string };

const inputCls =
  'w-full rounded-admin border bg-admin-surface px-3 py-2 text-sm text-admin-on-surface focus:border-admin-primary focus:outline-none';

export function ProfileDetailsSection({ userId, displayName, onSaved }: Props) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [initial, setInitial] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [missing, setMissing] = useState<ProfileField[]>([]);
  const [isStudent, setIsStudent] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getUserProfileFieldsAdmin(userId)
      .then((res) => {
        if (cancelled) return;
        const f: Form = {
          displayNameHe: res.values.displayNameHe ?? '',
          displayNameEn: res.values.displayNameEn ?? '',
          phoneNumber: res.values.phoneNumber ?? '',
          gender: res.values.gender ?? '',
          studentId: res.values.studentId ?? '',
        };
        setInitial(f);
        const sug = suggestNamesFromDisplayName(displayName);
        setForm({ ...f, displayNameHe: f.displayNameHe || sug.he, displayNameEn: f.displayNameEn || sug.en });
        setMissing(res.missing);
        setIsStudent(res.isStudent);
      })
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : he ? 'טעינת הפרטים נכשלה' : 'Failed to load details'));
    return () => {
      cancelled = true;
    };
  }, [userId, he, displayName]);

  if (loadError) return <p className="text-sm text-danger" role="alert">{loadError}</p>;
  if (!form || !initial) return <p className="text-sm text-admin-on-surface-variant">{he ? 'טוען פרטים…' : 'Loading details…'}</p>;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm({ ...form, [k]: v });
    setSavedMsg('');
  };
  const isMissing = (f: ProfileField) => missing.includes(f);
  const borderFor = (f: ProfileField) => (isMissing(f) ? 'border-[var(--warning,#B45309)]' : 'border-admin-outline-variant');

  const dirty: Partial<Form> = {};
  (Object.keys(form) as (keyof Form)[]).forEach((k) => {
    if (form[k].trim() !== initial[k].trim()) (dirty as Record<string, string>)[k] = form[k].trim();
  });
  if (!isStudent) {
    delete dirty.gender;
    delete dirty.studentId;
  }
  const hasChanges = Object.keys(dirty).length > 0;

  const save = async () => {
    setSaving(true);
    setError('');
    setSavedMsg('');
    try {
      const payload: Record<string, string | null> = { ...dirty };
      // Clearing the phone is allowed for the admin; empty names/IDs are not sent.
      for (const k of ['displayNameHe', 'displayNameEn', 'studentId', 'gender'] as const) {
        if (payload[k] === '') delete payload[k];
      }
      const res = await apiClient.updateUserProfileFieldsAdmin(userId, payload as never);
      setMissing(res.missing);
      setInitial(form);
      setSavedMsg(he ? 'הפרטים נשמרו' : 'Details saved');
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const label = (f: ProfileField) => (
    <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-admin-on-surface">
      {profileFieldLabel(f, lang)}
      {isMissing(f) && (
        <span className="rounded-full px-1.5 text-[10px] font-semibold" style={{ backgroundColor: 'var(--warning-bg, #FEF3C7)', color: 'var(--warning, #92400E)' }}>
          {he ? 'חסר' : 'missing'}
        </span>
      )}
    </span>
  );

  return (
    <fieldset className="rounded-admin-lg border border-admin-outline-variant p-3">
      <legend className="px-1 text-sm font-semibold text-admin-on-surface">{he ? 'פרטים אישיים' : 'Personal details'}</legend>
      {missing.length > 0 && (
        <p className="mb-2 text-xs" style={{ color: 'var(--warning, #92400E)' }}>
          ⚠️ {he ? 'חסרים: ' : 'Missing: '}
          {missing.map((f) => profileFieldLabel(f, lang)).join(', ')}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          {label('displayNameHe')}
          <input dir="rtl" value={form.displayNameHe} onChange={(e) => set('displayNameHe', e.target.value)} className={`${inputCls} ${borderFor('displayNameHe')}`} />
        </label>
        <label className="block">
          {label('displayNameEn')}
          <input dir="ltr" value={form.displayNameEn} onChange={(e) => set('displayNameEn', e.target.value)} className={`${inputCls} ${borderFor('displayNameEn')}`} />
        </label>
        <label className="block">
          {label('phoneNumber')}
          <input dir="ltr" type="tel" inputMode="tel" autoComplete="off" placeholder="050-1234567" value={form.phoneNumber} onChange={(e) => set('phoneNumber', e.target.value)} className={`${inputCls} ${borderFor('phoneNumber')}`} />
        </label>
        {isStudent && (
          <label className="block">
            {label('studentId')}
            <input dir="ltr" inputMode="numeric" value={form.studentId} onChange={(e) => set('studentId', e.target.value)} className={`${inputCls} ${borderFor('studentId')}`} />
          </label>
        )}
        {isStudent && (
          <div>
            {label('gender')}
            <div className="flex gap-2">
              {(['male', 'female'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => set('gender', g)}
                  aria-pressed={form.gender === g}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                    form.gender === g ? 'border-admin-primary bg-admin-primary text-admin-on-primary' : `${borderFor('gender')} bg-admin-surface text-admin-on-surface hover:border-admin-primary`
                  }`}
                >
                  {g === 'male' ? (he ? 'זכר' : 'Male') : he ? 'נקבה' : 'Female'}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {((isMissing('displayNameHe') && form.displayNameHe) || (isMissing('displayNameEn') && form.displayNameEn)) && (
        <p className="mt-2 text-xs text-admin-on-surface-variant">
          {he ? 'השם הושלם מתוך שם התצוגה — יש לבדוק ולשמור.' : 'Name filled in from the display name — check it and save.'}
        </p>
      )}
      {missing.some((f) => ['facultyId', 'major', 'degreeType', 'yearOfStudy'].includes(f)) && (
        <p className="mt-2 text-xs text-admin-on-surface-variant">
          {he ? 'פקולטה, מגמה, סוג תואר ושנת לימודים נקבעים בשדות שלמטה ונשמרים בכפתור "שמור".' : 'Faculty, major, degree and year of study are set in the fields below and saved with "Save".'}
        </p>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={!hasChanges || saving}
          className="rounded-admin bg-admin-primary px-4 py-1.5 text-sm font-semibold text-admin-on-primary disabled:opacity-50"
        >
          {saving ? (he ? 'שומר…' : 'Saving…') : he ? 'שמור פרטים' : 'Save details'}
        </button>
        {savedMsg && <span className="text-xs text-success" role="status">{savedMsg}</span>}
        {error && <span className="text-xs text-danger" role="alert">{error}</span>}
      </div>
    </fieldset>
  );
}
