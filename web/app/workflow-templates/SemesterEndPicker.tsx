'use client';

// app/workflow-templates/SemesterEndPicker.tsx
// "End of semester" due date: which semester, and which one after the project
// starts — with the real date it gives today (server: semesterCalendar.ts).

import { useEffect, useState } from 'react';
import { Select } from '@/components/ui/Select';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import {
  SEMESTER_CHOICES, SEMESTER_COUNTS, semesterEndExample, semesterEndHelp,
  type SemesterChoice, type SemesterEndOptions, type SemesterEndSpec,
} from '@/lib/semesterEnd';

export function SemesterEndPicker({ value, onChange, className }: { value: SemesterEndSpec; onChange: (v: SemesterEndSpec) => void; className: string }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [data, setData] = useState<SemesterEndOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    // The example date is only a help text — the choice works without it.
    apiClient.getSemesterEnds().then((d) => { if (!cancelled) setData(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Select autoPick={false} aria-label={he ? 'סמסטר' : 'Semester'} value={value.semester} onChange={(e) => onChange({ ...value, semester: e.target.value as SemesterChoice })} className={className}>
          {SEMESTER_CHOICES.map((c) => <option key={c.key} value={c.key}>{c[lang]}</option>)}
        </Select>
        <Select autoPick={false} aria-label={he ? 'איזה סמסטר מתחילת הפרויקט' : 'Which one after the project starts'} value={String(value.count)} onChange={(e) => onChange({ ...value, count: Number(e.target.value) })} className={className}>
          {SEMESTER_COUNTS.map((c, i) => <option key={i} value={String(i + 1)}>{he ? `${c.he} מתחילת הפרויקט` : `${c.en} after start`}</option>)}
        </Select>
      </div>
      {data && <p className="mt-1.5 text-xs font-medium text-ink" aria-live="polite">{semesterEndExample(value, data, lang)}</p>}
      <p className="mt-1 text-xs text-muted">{semesterEndHelp(lang)}</p>
    </>
  );
}
