'use client';

// app/reports/ReportFiltersBar.tsx
// The Reports screen's filter row and the chips of the filters in use. The
// choices are remembered (see ProjectFirstReportsFlow), hence "Clear filters".

import { Select } from '@/components/ui/Select';
import { FACULTY_LABELS, type FacultyId } from '@/lib/i18n';
import {
  DEGREE_TYPES, PROJECT_TYPES, MILESTONE_TYPES, PROCESS_STATUSES,
  DEGREE_TYPE_LABEL, PROJECT_TYPE_LABEL, MILESTONE_TYPE_LABEL, PROCESS_STATUS_LABEL,
} from './reportFilterOptions';
import { NO_FILTERS, type ReportFilterValues } from './types';

interface ExaminerOption {
  id: string;
  displayName: string;
}

interface ReportFiltersBarProps {
  lang: 'he' | 'en';
  /** Shows the faculty filter — only system_admin has no single pinned
   *  faculty scope, everyone else is filtered server-side already. */
  isSystemAdmin: boolean;
  values: ReportFilterValues;
  onChange: (values: ReportFilterValues) => void;
  examinerOptions: ExaminerOption[];
}

export function ReportFiltersBar({ lang, isSystemAdmin, values, onChange, examinerOptions }: ReportFiltersBarProps) {
  const { startYear, facultyId, degreeType, projectType, milestoneType, processStatus, examinerId, advisorId, overdueOnly } = values;
  const set = (change: Partial<ReportFilterValues>) => onChange({ ...values, ...change });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={startYear}
          onChange={(e) => set({ startYear: e.target.value.replace(/\D/g, '') })}
          placeholder={lang === 'he' ? 'שנת התחלה' : 'Start year'}
          className="w-32 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />

        {isSystemAdmin && (
          <Select
            value={facultyId}
            onChange={(e) => set({ facultyId: e.target.value })}
            className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
          >
            <option value="">{lang === 'he' ? 'כל הפקולטות' : 'All faculties'}</option>
            {(Object.keys(FACULTY_LABELS) as FacultyId[]).filter((id) => id !== 'all').map((id) => (
              <option key={id} value={id}>{FACULTY_LABELS[id][lang]}</option>
            ))}
          </Select>
        )}

        <Select
          value={degreeType}
          onChange={(e) => set({ degreeType: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        >
          <option value="">{lang === 'he' ? 'כל התארים' : 'All degrees'}</option>
          {DEGREE_TYPES.map((v) => (
            <option key={v} value={v}>{DEGREE_TYPE_LABEL[v][lang]}</option>
          ))}
        </Select>

        <Select
          value={projectType}
          onChange={(e) => set({ projectType: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        >
          <option value="">{lang === 'he' ? 'כל המסלולים' : 'All tracks'}</option>
          {PROJECT_TYPES.map((v) => (
            <option key={v} value={v}>{PROJECT_TYPE_LABEL[v][lang]}</option>
          ))}
        </Select>

        <Select
          value={milestoneType}
          onChange={(e) => set({ milestoneType: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        >
          <option value="">{lang === 'he' ? 'כל אבני הדרך' : 'All milestones'}</option>
          {MILESTONE_TYPES.map((v) => (
            <option key={v} value={v}>{MILESTONE_TYPE_LABEL[v][lang]}</option>
          ))}
        </Select>

        <Select
          value={processStatus}
          onChange={(e) => set({ processStatus: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        >
          <option value="">{lang === 'he' ? 'כל הסטטוסים' : 'All statuses'}</option>
          {PROCESS_STATUSES.map((v) => (
            <option key={v} value={v}>{PROCESS_STATUS_LABEL[v][lang]}</option>
          ))}
        </Select>

        {/* "All" differs from a lone examiner (projects may have none yet),
            and an automatic pick here would be saved as the user's own. */}
        <Select
          autoPick={false}
          value={examinerId}
          onChange={(e) => set({ examinerId: e.target.value })}
          className="max-w-[12rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        >
          <option value="">{lang === 'he' ? 'כל הבוחנים' : 'All examiners'}</option>
          {examinerOptions.map((ex) => (
            <option key={ex.id} value={ex.id}>{ex.displayName}</option>
          ))}
        </Select>

        <input
          value={advisorId}
          onChange={(e) => set({ advisorId: e.target.value })}
          placeholder={lang === 'he' ? 'מזהה מנחה' : 'Advisor ID'}
          className="w-36 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none"
        />

        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={overdueOnly} onChange={(e) => set({ overdueOnly: e.target.checked })} className="h-4 w-4 accent-[var(--primary)]" />
          {lang === 'he' ? 'חריגה בלבד' : 'Overdue only'}
        </label>
      </div>

      {(startYear || overdueOnly || degreeType || projectType || milestoneType || processStatus || facultyId || advisorId || examinerId) && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {[
            startYear && { label: startYear, clear: () => set({ startYear: '' }) },
            degreeType && { label: DEGREE_TYPE_LABEL[degreeType][lang], clear: () => set({ degreeType: '' }) },
            projectType && { label: PROJECT_TYPE_LABEL[projectType][lang], clear: () => set({ projectType: '' }) },
            milestoneType && { label: MILESTONE_TYPE_LABEL[milestoneType][lang], clear: () => set({ milestoneType: '' }) },
            processStatus && { label: PROCESS_STATUS_LABEL[processStatus][lang], clear: () => set({ processStatus: '' }) },
            facultyId && { label: FACULTY_LABELS[facultyId as FacultyId]?.[lang] ?? facultyId, clear: () => set({ facultyId: '' }) },
            examinerId && { label: examinerOptions.find((e) => e.id === examinerId)?.displayName ?? examinerId, clear: () => set({ examinerId: '' }) },
            advisorId && { label: advisorId, clear: () => set({ advisorId: '' }) },
            overdueOnly && { label: lang === 'he' ? 'חריגה בלבד' : 'Overdue only', clear: () => set({ overdueOnly: false }) },
          ].filter(Boolean).map((chip: any, i) => (
            <button
              key={i}
              type="button"
              onClick={chip.clear}
              className="rounded-full border border-line bg-paper px-2.5 py-1 text-xs text-muted hover:border-danger hover:text-danger"
            >
              {chip.label} ✕
            </button>
          ))}
          <button type="button" onClick={() => onChange(NO_FILTERS)} className="text-xs font-semibold text-primary hover:underline">
            {lang === 'he' ? 'נקה סינון' : 'Clear filters'}
          </button>
        </div>
      )}
    </>
  );
}
