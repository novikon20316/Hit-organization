'use client';

// app/supervisor/dashboard/EditProjectModal.tsx
import { Select } from '@/components/ui/Select';
import { useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { israelToday } from '@/lib/israelTime';
import { degreeLevelsForFaculty } from '@/lib/permissions';
import { useModalA11y } from '@/hooks/useModalA11y';
import type { MyProject } from './types';
import { InfoTooltip } from '@/components/InfoTooltip';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { newProjectFieldInfo, pickNewProjectSteps } from '@/components/newProjectFieldGuide';
import { PrerequisitesEditor, type PrerequisiteSpec } from '@/components/PrerequisitesEditor';

const EDIT_PROJECT_GUIDE_KEY = 'supervisor-edit-project';
const EDIT_PROJECT_STEPS = pickNewProjectSteps(['title', 'description', 'degreeType', 'projectType', 'skills', 'prerequisites']);

interface EditProjectModalProps {
  project: MyProject;
  onClose: () => void;
  onSaved: () => void;
}

// Rendered by the parent only when a project is selected, keyed by
// project.id — a fresh mount per project, so plain useState from props is
// enough (no reset-on-prop-change effect needed).
export function EditProjectModal({ project, onClose, onSaved }: EditProjectModalProps) {
  const { lang, t } = useLanguage();
  const [titleHe, setTitleHe] = useState(project.titleHe);
  const [titleEn, setTitleEn] = useState(project.titleEn);
  const [descHe, setDescHe] = useState(project.descriptionHe);
  const [descEn, setDescEn] = useState(project.descriptionEn);
  const [degreeType, setDegreeType] = useState(project.degreeType);
  const [projectType, setProjectType] = useState(project.projectType);
  const [skills, setSkills] = useState('');
  const [prerequisites, setPrerequisites] = useState<PrerequisiteSpec[]>(project.prerequisites ?? []);
  const [minAverageGrade, setMinAverageGrade] = useState<number | null>(project.minAverageGrade ?? null);
  const [minCreditPoints, setMinCreditPoints] = useState<number | null>(project.minCreditPoints ?? null);
  // Start date: editable only on a roster-imported project (the import may
  // have defaulted it or left it missing).
  const initialStart = project.projectStartDate ? project.projectStartDate.slice(0, 10) : '';
  const [startDate, setStartDate] = useState(initialStart);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);

  // Some faculties only offer one degree level (e.g. data_science is
  // masters-only) — this project's faculty is fixed, so the choice is
  // narrowed/locked rather than reacted to.
  const degreeOptions = useMemo(() => degreeLevelsForFaculty(project.facultyId), [project.facultyId]);

  const handleSave = async () => {
    if (!titleHe.trim() || !titleEn.trim()) {
      setError(lang === 'he' ? 'כותרת הפרויקט (עברית ואנגלית) לא יכולה להיות ריקה' : 'Project title (Hebrew and English) cannot be empty');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiClient.updateSupervisorProject(project.id, {
        titleHe,
        titleEn,
        descriptionHe: descHe,
        descriptionEn: descEn,
        degreeType,
        projectType,
        requiredSkills: skills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        prerequisites: prerequisites
          .filter((p) => p.subject.trim())
          .map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null ? { minGrade: p.minGrade } : {}) })),
        minAverageGrade,
        minCreditPoints,
        ...(project.importedFromRoster && startDate && (startDate !== initialStart || project.startDateMissing)
          ? { projectStartDate: startDate } : {}),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'העדכון נכשל' : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full rounded-lg border border-supervisor-outline-variant bg-supervisor-surface-container-low px-3 py-2 text-sm text-supervisor-on-surface focus:border-supervisor-primary focus:bg-supervisor-surface-container-lowest focus:outline-none';

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-supervisor bg-supervisor-surface-container-lowest p-6 shadow-lg outline-none"
      >
        <FieldGuideOverlay guideKey={EDIT_PROJECT_GUIDE_KEY} steps={EDIT_PROJECT_STEPS} />
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-semibold text-supervisor-on-surface">{lang === 'he' ? 'עריכת פרויקט' : 'Edit Project'}</h2>
          <button type="button" onClick={onClose} aria-label={lang === 'he' ? 'סגור' : 'Close'} className="text-supervisor-on-surface-variant hover:text-supervisor-on-surface">
            ✕
          </button>
        </div>

        <div className="mt-4 grid gap-3">
          <div data-field-guide-id="title" className="grid gap-3">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'כותרת בעברית *' : 'Hebrew Title *'}
                <InfoTooltip text={newProjectFieldInfo('title')} />
              </span>
              <input dir="rtl" value={titleHe} onChange={(e) => setTitleHe(e.target.value)} className={inputCls} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">{lang === 'he' ? 'כותרת באנגלית *' : 'English Title *'}</span>
              <input dir="ltr" value={titleEn} onChange={(e) => setTitleEn(e.target.value)} className={inputCls} />
            </label>
          </div>
          <div data-field-guide-id="description" className="grid gap-3">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'תיאור בעברית' : 'Hebrew Description'}
                <InfoTooltip text={newProjectFieldInfo('description')} />
              </span>
              <textarea dir="rtl" rows={3} value={descHe} onChange={(e) => setDescHe(e.target.value)} className={inputCls} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">{lang === 'he' ? 'תיאור באנגלית' : 'English Description'}</span>
              <textarea dir="ltr" rows={3} value={descEn} onChange={(e) => setDescEn(e.target.value)} className={inputCls} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label data-field-guide-id="degreeType" className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'תואר' : 'Degree'}
                <InfoTooltip text={newProjectFieldInfo('degreeType')} />
              </span>
              <Select value={degreeType} onChange={(e) => setDegreeType(e.target.value)} className={inputCls} disabled={degreeOptions.length === 1}>
                {degreeOptions.includes('bachelors') && <option value="bachelors">{t('bachelors')}</option>}
                {degreeOptions.includes('masters') && <option value="masters">{t('masters')}</option>}
              </Select>
              {degreeOptions.length === 1 && (
                <p className="mt-1 text-xs text-supervisor-on-surface-variant">
                  {lang === 'he' ? 'לפקולטה זו יש רק תואר אחד' : 'This faculty only offers one degree level'}
                </p>
              )}
            </label>
            <label data-field-guide-id="projectType" className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'סוג' : 'Type'}
                <InfoTooltip text={newProjectFieldInfo('projectType')} />
              </span>
              <Select value={projectType} onChange={(e) => setProjectType(e.target.value)} className={inputCls}>
                <option value="project">{lang === 'he' ? 'פרויקט' : 'Project'}</option>
                <option value="thesis">{lang === 'he' ? 'תזה' : 'Thesis'}</option>
              </Select>
            </label>
          </div>
          <label data-field-guide-id="skills" className="block">
            <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
              {lang === 'he' ? 'כישורים נדרשים (מופרדים בפסיק)' : 'Required Skills (comma-separated)'}
              <InfoTooltip text={newProjectFieldInfo('skills')} />
            </span>
            <input value={skills} onChange={(e) => setSkills(e.target.value)} className={inputCls} placeholder="React, Python, ..." />
            <span className="mt-1.5 block text-xs text-supervisor-on-surface-variant">
              {lang === 'he' ? 'גם ידע מחוץ ללימודים. נבדק מול קורות החיים של הסטודנט/ית.' : "Including knowledge from outside college. Checked against the student's CV."}
            </span>
          </label>
          <div data-field-guide-id="prerequisites">
            <PrerequisitesEditor
              lang={lang}
              value={prerequisites}
              onChange={setPrerequisites}
              minAverageGrade={minAverageGrade}
              onMinAverageGradeChange={setMinAverageGrade}
              minCreditPoints={minCreditPoints}
              onMinCreditPointsChange={setMinCreditPoints}
            />
          </div>
          {project.importedFromRoster && (
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'תאריך תחילת הפרויקט' : 'Project start date'}
                {project.startDateMissing && <span className="text-danger"> · {lang === 'he' ? 'חסר — יש להזין' : 'missing — please enter'}</span>}
              </span>
              <input type="date" max={israelToday()} value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputCls} />
            </label>
          )}
        </div>

        {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-supervisor-outline-variant px-3.5 py-2 text-sm font-medium text-supervisor-on-surface hover:bg-supervisor-surface-container-low">
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !titleHe.trim() || !titleEn.trim()}
            className="rounded-lg bg-supervisor-primary px-3.5 py-2 text-sm font-semibold text-supervisor-on-primary hover:opacity-90 disabled:opacity-60"
          >
            {saving ? '…' : t('save')}
          </button>
        </div>
      </div>
    </div>
  );
}
