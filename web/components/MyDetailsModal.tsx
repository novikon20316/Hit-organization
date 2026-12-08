'use client';

// components/MyDetailsModal.tsx
// The signed-in user's own personal details — fill in what's missing.
// Server rules (server/src/services/profileFields.ts):
//   • phone and (students) gender: the user may set or change them;
//   • Hebrew/English name: the user may fill them only while missing;
//     after that, only system_admin changes them;
//   • student ID, faculty, major, degree, year: admin-only — listed here as
//     "your administrator will add" when missing, never editable.
// Saves through PUT /api/users/me/profile-fields (uid from the token).

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/apiClient';
import { useModalA11y } from '@/hooks/useModalA11y';
import { EmailsSection } from '@/components/EmailsSection';
import {
  profileFieldLabel, isSelfEditableField, suggestNamesFromDisplayName,
  type MyProfileFieldsResponse, type SelfEditableField, type ProfileField,
} from '@/lib/profileFields';

interface Props {
  onClose: () => void;
  /** Called with the fresh state after a successful save. */
  onSaved?: (res: MyProfileFieldsResponse) => void;
}

type Form = { displayNameHe: string; displayNameEn: string; phoneNumber: string; gender: '' | 'male' | 'female' };

const inputBase = 'w-full rounded-lg border bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none disabled:opacity-70';

export function MyDetailsModal({ onClose, onSaved }: Props) {
  const { lang } = useLanguage();
  const { userData } = useAuth();
  const displayName = userData?.displayName;
  const he = lang === 'he';
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(modalRef, true, onClose);

  const [state, setState] = useState<MyProfileFieldsResponse | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getMyProfileFields()
      .then((res) => {
        if (cancelled) return;
        setState(res);
        // An empty, still-editable name starts from the display name.
        const sug = suggestNamesFromDisplayName(displayName);
        setForm({
          ...res.values,
          displayNameHe: res.values.displayNameHe || (res.editable.includes('displayNameHe') ? sug.he : ''),
          displayNameEn: res.values.displayNameEn || (res.editable.includes('displayNameEn') ? sug.en : ''),
          gender: res.values.gender ?? '',
        });
      })
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : he ? 'טעינת הפרטים נכשלה' : 'Failed to load your details'));
    return () => {
      cancelled = true;
    };
  }, [he, displayName]);

  const editable = new Set<SelfEditableField>(state?.editable ?? []);
  const missing = new Set<ProfileField>(state?.missing ?? []);
  const adminMissing = (state?.missing ?? []).filter((f) => !isSelfEditableField(f));

  const changedFields = (): Partial<Form> => {
    if (!state || !form) return {};
    const out: Partial<Form> = {};
    (['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender'] as const).forEach((k) => {
      if (!editable.has(k)) return;
      const now = form[k].trim();
      const was = (state.values[k] ?? '').toString().trim();
      if (now && now !== was) (out as Record<string, string>)[k] = now;
    });
    return out;
  };
  const changes = changedFields();
  const hasChanges = Object.keys(changes).length > 0;

  const save = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await apiClient.updateMyProfileFields(changes as never);
      setState(res);
      setForm({ ...res.values, gender: res.values.gender ?? '' });
      setSaved(true);
      onSaved?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const fieldLabel = (f: ProfileField) => (
    <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-ink">
      {profileFieldLabel(f, lang)}
      {missing.has(f) && (
        <span className="rounded-full px-1.5 text-[10px] font-semibold" style={{ backgroundColor: 'var(--warning-bg, #FEF3C7)', color: 'var(--warning, #92400E)' }}>
          {he ? 'חסר' : 'missing'}
        </span>
      )}
    </span>
  );
  const border = (f: ProfileField) => (missing.has(f) ? 'border-[var(--warning,#B45309)]' : 'border-line');

  return (
    <div className="fixed inset-0 z-[95] flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4" dir={he ? 'rtl' : 'ltr'}>
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-details-title"
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[var(--radius)] bg-surface p-6 shadow-lg outline-none"
      >
        <h2 id="my-details-title" className="text-lg font-semibold text-ink">{he ? 'הפרטים האישיים שלי' : 'My details'}</h2>
        <p className="mt-1 text-xs text-muted">
          {he ? 'משמשים לפנייה אליך (SMS/וואטסאפ) ולטפסים רשמיים. הטלפון גלוי רק למערכת.' : 'Used to contact you (SMS/WhatsApp) and on official forms. Your phone is kept private.'}
        </p>

        {loadError ? (
          <p className="mt-4 text-sm text-danger" role="alert">{loadError}</p>
        ) : !state || !form ? (
          <p className="mt-4 text-sm text-muted">{he ? 'טוען…' : 'Loading…'}</p>
        ) : (
          <div className="mt-4 grid gap-4">
            <label className="block">
              {fieldLabel('displayNameHe')}
              <input dir="rtl" value={form.displayNameHe} disabled={!editable.has('displayNameHe')} onChange={(e) => setForm({ ...form, displayNameHe: e.target.value })} className={`${inputBase} ${border('displayNameHe')}`} />
            </label>
            <label className="block">
              {fieldLabel('displayNameEn')}
              <input dir="ltr" value={form.displayNameEn} disabled={!editable.has('displayNameEn')} onChange={(e) => setForm({ ...form, displayNameEn: e.target.value })} className={`${inputBase} ${border('displayNameEn')}`} />
            </label>
            {(!editable.has('displayNameHe') || !editable.has('displayNameEn')) && (
              <p className="-mt-2 text-xs text-muted">{he ? 'לתיקון שם קיים יש לפנות למנהל המערכת.' : 'To correct an existing name, contact the system administrator.'}</p>
            )}
            <label className="block">
              {fieldLabel('phoneNumber')}
              <input dir="ltr" type="tel" inputMode="tel" autoComplete="tel" placeholder="050-1234567" value={form.phoneNumber} onChange={(e) => setForm({ ...form, phoneNumber: e.target.value })} className={`${inputBase} ${border('phoneNumber')}`} />
            </label>
            {editable.has('gender') && (
              <div>
                {fieldLabel('gender')}
                <div className="flex gap-2">
                  {(['male', 'female'] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      aria-pressed={form.gender === g}
                      onClick={() => setForm({ ...form, gender: g })}
                      className={`rounded-full border px-4 py-1.5 text-sm font-medium ${form.gender === g ? 'border-primary bg-primary text-primary-ink' : `${border('gender')} text-ink hover:border-primary`}`}
                    >
                      {g === 'male' ? (he ? 'זכר' : 'Male') : he ? 'נקבה' : 'Female'}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted">{he ? 'לפנייה נכונה בטפסים רשמיים ("מר" / "גברת").' : 'For correct wording on official forms ("Mr." / "Ms.").'}</p>
              </div>
            )}
            {adminMissing.length > 0 && (
              <p className="rounded-lg border border-line p-2 text-xs text-muted">
                {he ? 'חסרים גם: ' : 'Also missing: '}
                <strong>{adminMissing.map((f) => profileFieldLabel(f, lang)).join(', ')}</strong>
                {he ? ' — אלה יושלמו על ידי מנהל המערכת.' : ' — these are added by the system administrator.'}
              </p>
            )}
          </div>
        )}

        {error && <p className="mt-3 text-sm text-danger" role="alert">{error}</p>}
        {saved && !error && <p className="mt-3 text-sm text-success" role="status">{he ? 'הפרטים נשמרו' : 'Your details were saved'}</p>}

        <EmailsSection />

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-sm font-medium text-ink hover:border-primary">
            {he ? 'סגירה' : 'Close'}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={!hasChanges || saving}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-50"
          >
            {saving ? (he ? 'שומר…' : 'Saving…') : he ? 'שמירה' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
