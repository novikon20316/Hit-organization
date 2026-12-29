'use client';

// Faculty, title and rank of a staff signup — shared by the signup page and
// the complete-profile page (Google / Apple sign-in).

import { Select } from '@/components/ui/Select';
import { HIT_FACULTIES } from '@/lib/faculties';
import { hasThesisRankRule, STAFF_RANK_LABELS, STAFF_TITLE_LABELS, THESIS_RANK_NOTE, type StaffRank, type StaffTitle } from '@/lib/staffRank';

export interface StaffDetails { facultyId: string; academicTitle: StaffTitle | ''; academicRank: StaffRank | '' }
export const EMPTY_STAFF_DETAILS: StaffDetails = { facultyId: '', academicTitle: '', academicRank: '' };

const inputCls = 'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:bg-surface focus:outline-none disabled:opacity-60';

export function StaffFields({ value, onChange, lang }: { value: StaffDetails; onChange: (next: StaffDetails) => void; lang: 'he' | 'en' }) {
  const he = lang === 'he';
  return (
    <>
      <Row label={he ? 'פקולטה' : 'Faculty'}>
        <Select value={value.facultyId} onChange={(e) => onChange({ ...value, facultyId: e.target.value })} className={inputCls}>
          <option value="">{he ? 'בחר/י פקולטה' : 'Select faculty'}</option>
          {HIT_FACULTIES.map((f) => <option key={f.key} value={f.key}>{f.label[lang]}</option>)}
        </Select>
      </Row>
      <Row label={he ? 'תואר המנחה' : 'Supervisor’s title'}>
        <Select value={value.academicTitle} onChange={(e) => onChange({ ...value, academicTitle: e.target.value as StaffTitle | '' })} className={inputCls}>
          <option value="">{he ? 'בחר/י תואר' : 'Select title'}</option>
          {Object.entries(STAFF_TITLE_LABELS).map(([key, label]) => <option key={key} value={key}>{label[lang]}</option>)}
        </Select>
      </Row>
      <Row label={he ? 'דרגת המנחה' : 'Supervisor’s rank'}>
        <Select value={value.academicRank} onChange={(e) => onChange({ ...value, academicRank: e.target.value as StaffRank | '' })} className={inputCls}>
          <option value="">{he ? 'בחר/י דרגה' : 'Select rank'}</option>
          {Object.entries(STAFF_RANK_LABELS).map(([key, label]) => <option key={key} value={key}>{label[lang]}</option>)}
        </Select>
        {hasThesisRankRule(value.facultyId) && (
          <p className="mt-1.5 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink">⚠️ {THESIS_RANK_NOTE[lang]}</p>
        )}
      </Row>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink">
        {label}
        <span className="text-danger" aria-hidden="true"> *</span>
      </span>
      {children}
    </label>
  );
}
