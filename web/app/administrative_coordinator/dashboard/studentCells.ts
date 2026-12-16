// app/administrative_coordinator/dashboard/studentCells.ts
// Small text helpers shared by the Students Report and the student page.

import { majorsForFaculty } from '@/lib/permissions';
import { specializationLabel } from '@/lib/specialization';
import { HIT_FACULTIES } from '@/lib/faculties';

/** Thesis / project / not decided yet. */
export function trackText(track: 'project' | 'thesis' | null | undefined, lang: 'he' | 'en'): string {
  if (track === 'thesis') return lang === 'he' ? 'תזה' : 'Thesis';
  if (track === 'project') return lang === 'he' ? 'פרויקט' : 'Project';
  return lang === 'he' ? 'טרם הוחלט' : 'Not decided yet';
}

export function genderText(gender: string | null | undefined, lang: 'he' | 'en'): string {
  if (gender === 'male') return lang === 'he' ? 'זכר' : 'Male';
  if (gender === 'female') return lang === 'he' ? 'נקבה' : 'Female';
  return '—';
}

// The Major column only makes sense for a faculty that actually splits into
// more than one major (e.g. sciences: computer_science vs applied_math) — a
// single-major faculty would just repeat the same value on every row, so
// that student's cell shows '—' instead.
//
// majorsForFaculty() dedupes by slug and strips the degree prefix (a
// bachelor's and master's program can share one slug, e.g. Computer Science)
// — that's the right shape for pickers where degree level is chosen
// separately, but here it would make a B.Sc and M.Sc Computer Science
// student look identical. So once we know the faculty has more than one
// major, look the student's exact program back up in the raw (undeduped)
// HIT_FACULTIES data using both `major` and `degreeType`, which keeps the
// degree prefix in the returned label and disambiguates the two.
//
// A student who picked a specialization at signup (e.g. M.Sc Electrical
// Engineering) shows that instead — it's the more specific answer.
export function majorCellText(row: { facultyId: string | null; major: string | null; degreeType: 'bachelors' | 'masters' | null; specialization?: string | null }, lang: 'he' | 'en'): string {
  const spec = specializationLabel(row.specialization, lang);
  if (spec) return spec;
  if (!row.facultyId) return '—';
  const majors = majorsForFaculty(row.facultyId);
  if (majors.length <= 1) return '—';
  const faculty = HIT_FACULTIES.find((f) => f.key === row.facultyId);
  const program =
    faculty?.programs.find((p) => p.slug === row.major && p.level === row.degreeType) ??
    faculty?.programs.find((p) => p.slug === row.major);
  if (program) return program.label[lang];
  const match = majors.find((m) => m.slug === row.major);
  return match ? match.label[lang] : '—';
}
