'use client';

// app/supervisor/dashboard/NewProjectModal.tsx
// Ported from mobile's NewProjectModal (components/modals/NewProjectModal.tsx)
// as used from supervisor/dashboard.tsx — same field set as EditProjectModal
// (title HE/EN, description HE/EN, degree, type, skills) plus creation-only
// fields: NumberOfStudents and prerequisites. facultyId is the supervisor's
// own — read-only here, exactly like mobile's "locked" faculty badge for
// supervisors (no faculty/program picker, since that's an admin-only concern
// this project's web port doesn't need yet). Calls the already-existing
// apiClient.createSupervisorProject. Grading criteria now lives solely in
// the workflow-templates screen, not per-project.
//
// Degree type and project type are checkboxes (multi-select) — a supervisor
// can post a project open to more than one degree/track at once. Faculty
// stays locked/single (supervisor isn't one of the multi-faculty roles).
// Every selected combination must resolve to an approved workflow template
// — see WorkflowTemplatePreview.

import { Select } from '@/components/ui/Select';
import { useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useModalA11y } from '@/hooks/useModalA11y';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel } from '@/lib/i18n';
import { apiClient } from '@/lib/apiClient';
import { majorsForFaculty, degreeLevelsForFaculty } from '@/lib/permissions';
import type { FacultyId } from '@/lib/i18n';
import { WorkflowTemplatePreview } from '@/components/WorkflowTemplatePreview';
import { PrerequisitesEditor, type PrerequisiteSpec } from '@/components/PrerequisitesEditor';
import { TeamSizeField } from '@/components/TeamSizeField';
import { InfoTooltip } from '@/components/InfoTooltip';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { NEW_PROJECT_FORM_GUIDE_KEY, newProjectFieldInfo, pickNewProjectSteps } from '@/components/newProjectFieldGuide';

const FIELD_GUIDE_STEPS = pickNewProjectSteps([
  'title', 'description', 'major', 'teamSize', 'degreeType', 'projectType', 'skills', 'prerequisites',
]);

interface NewProjectModalProps {
  facultyId: FacultyId;
  onClose: () => void;
  /** Called with the freshly-created project's id/title (He/En) — lets the
   *  caller immediately open the examiner-recommendation modal for it (see
   *  supervisor/dashboard/page.tsx) without a second Firestore round trip.
   *  Every other existing caller (CreateOwnProjectButton.tsx and the various
   *  dashboards' "create own project" entry points) still compiles fine
   *  with a plain `() => void` handler — TS's function-parameter
   *  bivariance means the extra argument is simply ignored there. */
  onCreated: (project: { id: string; titleHe: string; titleEn: string }) => void;
}

export function NewProjectModal({ facultyId, onClose, onCreated }: NewProjectModalProps) {
  const { lang, t } = useLanguage();
  const { userData } = useAuth();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);
  const [titleHe, setTitleHe] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [descHe, setDescHe] = useState('');
  const [descEn, setDescEn] = useState('');
  // Some faculties only offer one degree level (e.g. data_science is
  // masters-only) — seed with whatever this supervisor's (fixed) faculty
  // actually offers instead of always defaulting to bachelors.
  const degreeOptions = useMemo(() => degreeLevelsForFaculty(facultyId), [facultyId]);
  const [degreeTypes, setDegreeTypes] = useState<('bachelors' | 'masters')[]>(() =>
    degreeOptions.includes('bachelors') ? ['bachelors'] : degreeOptions
  );
  const [projectTypes, setProjectTypes] = useState<('project' | 'thesis')[]>(['project']);
  const [skills, setSkills] = useState('');
  const [prerequisites, setPrerequisites] = useState<PrerequisiteSpec[]>([]);
  const [minAverageGrade, setMinAverageGrade] = useState<number | null>(null);
  const [minCreditPoints, setMinCreditPoints] = useState<number | null>(null);
  const [numberOfStudents, setNumberOfStudents] = useState(1);
  const [major, setMajor] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // The signed-in supervisor's own restriction (see lib/roles.ts's UserDoc)
  // — empty/unset means unrestricted, matching the backend's default.
  const ownAssignedMajors = useMemo(() => userData?.assignedMajors ?? [], [userData?.assignedMajors]);
  const isMajorRestricted = ownAssignedMajors.length > 0;
  const majorOptions = useMemo(() => {
    const all = majorsForFaculty(facultyId);
    return isMajorRestricted ? all.filter((m) => ownAssignedMajors.includes(m.slug)) : all;
  }, [facultyId, isMajorRestricted, ownAssignedMajors]);

  const toggleDegreeType = (d: 'bachelors' | 'masters') => {
    setDegreeTypes((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  };
  const toggleProjectType = (t: 'project' | 'thesis') => {
    setProjectTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const handleCreate = async () => {
    setError('');
    if (!titleHe.trim() || !titleEn.trim()) {
      setError(lang === 'he' ? 'כותרת בשתי השפות היא שדה חובה' : 'Title in both languages is required');
      return;
    }
    if (isMajorRestricted && !major) {
      setError(lang === 'he' ? 'יש לבחור מגמה' : 'Please select a major');
      return;
    }
    if (degreeTypes.length === 0 || projectTypes.length === 0) {
      setError(lang === 'he' ? 'יש לבחור לפחות סוג תואר אחד וסוג פרויקט אחד' : 'Select at least one degree type and one project type');
      return;
    }
    setSaving(true);
    try {
      const result = await apiClient.createSupervisorProject({
        titleHe,
        titleEn,
        descriptionHe: descHe,
        descriptionEn: descEn,
        degreeTypes,
        projectTypes,
        requiredSkills: skills.split(',').map((s) => s.trim()).filter(Boolean),
        prerequisites: prerequisites
          .filter((p) => p.subject.trim())
          .map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null ? { minGrade: p.minGrade } : {}) })),
        ...(minAverageGrade != null ? { minAverageGrade } : {}),
        ...(minCreditPoints != null ? { minCreditPoints } : {}),
        NumberOfStudents: numberOfStudents,
        facultyId,
        ...(major ? { major } : {}),
      });
      onCreated({ id: result.projectId, titleHe, titleEn });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'פרסום הפרויקט נכשל' : 'Failed to create the project');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full rounded-lg border border-supervisor-outline-variant bg-supervisor-surface-container-low px-3 py-2 text-sm text-supervisor-on-surface focus:border-supervisor-primary focus:bg-supervisor-surface-container-lowest focus:outline-none';
  const facultyColor = getFacultyColor(facultyId);

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-supervisor bg-supervisor-surface-container-lowest p-6 shadow-lg outline-none"
      >
        <FieldGuideOverlay guideKey={NEW_PROJECT_FORM_GUIDE_KEY} steps={FIELD_GUIDE_STEPS} />
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-semibold text-supervisor-on-surface">{lang === 'he' ? 'פרסום פרויקט חדש' : 'Post New Project'}</h2>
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

          <div>
            <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">{lang === 'he' ? 'פקולטה' : 'Faculty'}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium" style={{ backgroundColor: `${facultyColor}1F`, color: facultyColor }}>
              🔒 {facultyLabel(facultyId, lang)}
            </span>
          </div>

          <label data-field-guide-id="major" className="block">
            <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
              {lang === 'he' ? `מגמה / תוכנית${isMajorRestricted ? ' *' : ' (אופציונלי)'}` : `Major/Program${isMajorRestricted ? ' *' : ' (optional)'}`}
              <InfoTooltip text={newProjectFieldInfo('major')} />
            </span>
            <Select value={major} onChange={(e) => setMajor(e.target.value)} className={inputCls} required={isMajorRestricted}>
              {!isMajorRestricted && (
                <option value="">{lang === 'he' ? 'ללא הגבלה — כל המגמות' : 'No restriction — all majors'}</option>
              )}
              {isMajorRestricted && !major && <option value="">{lang === 'he' ? 'בחר מגמה' : 'Select major'}</option>}
              {majorOptions.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.label[lang]}
                </option>
              ))}
            </Select>
            {isMajorRestricted && (
              <p className="mt-1 text-xs text-supervisor-on-surface-variant">
                {lang === 'he' ? 'אתה מוגבל למגמות מסוימות בפקולטה שלך.' : "You're restricted to specific majors in your faculty."}
              </p>
            )}
          </label>

          <div data-field-guide-id="teamSize">
            <TeamSizeField value={numberOfStudents} onChange={setNumberOfStudents} lang={lang} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div data-field-guide-id="degreeType">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'תואר' : 'Degree'}
                <InfoTooltip text={newProjectFieldInfo('degreeType')} />
              </span>
              <div className="flex gap-3">
                {degreeOptions.includes('bachelors') && (
                  <label className="flex items-center gap-1.5 text-sm text-supervisor-on-surface">
                    <input type="checkbox" checked={degreeTypes.includes('bachelors')} onChange={() => toggleDegreeType('bachelors')} className="h-4 w-4" />
                    {t('bachelors')}
                  </label>
                )}
                {degreeOptions.includes('masters') && (
                  <label className="flex items-center gap-1.5 text-sm text-supervisor-on-surface">
                    <input type="checkbox" checked={degreeTypes.includes('masters')} onChange={() => toggleDegreeType('masters')} className="h-4 w-4" />
                    {t('masters')}
                  </label>
                )}
              </div>
              {degreeOptions.length === 1 && (
                <p className="mt-1 text-xs text-supervisor-on-surface-variant">
                  {lang === 'he' ? 'לפקולטה שלך יש רק תואר אחד' : 'Your faculty only offers one degree level'}
                </p>
              )}
            </div>
            <div data-field-guide-id="projectType">
              <span className="mb-1.5 block text-sm font-medium text-supervisor-on-surface">
                {lang === 'he' ? 'סוג' : 'Type'}
                <InfoTooltip text={newProjectFieldInfo('projectType')} />
              </span>
              <div className="flex gap-3">
                <label className="flex items-center gap-1.5 text-sm text-supervisor-on-surface">
                  <input type="checkbox" checked={projectTypes.includes('project')} onChange={() => toggleProjectType('project')} className="h-4 w-4" />
                  {lang === 'he' ? 'פרויקט' : 'Project'}
                </label>
                <label className="flex items-center gap-1.5 text-sm text-supervisor-on-surface">
                  <input type="checkbox" checked={projectTypes.includes('thesis')} onChange={() => toggleProjectType('thesis')} className="h-4 w-4" />
                  {lang === 'he' ? 'תזה' : 'Thesis'}
                </label>
              </div>
            </div>
          </div>

          <WorkflowTemplatePreview facultyIds={[facultyId]} degreeTypes={degreeTypes} projectTypes={projectTypes} major={major || undefined} />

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
        </div>

        {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-supervisor-outline-variant px-3.5 py-2 text-sm font-medium text-supervisor-on-surface hover:bg-supervisor-surface-container-low">
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={saving}
            className="rounded-lg bg-supervisor-primary px-3.5 py-2 text-sm font-semibold text-supervisor-on-primary hover:opacity-90 disabled:opacity-60"
          >
            {saving ? '…' : lang === 'he' ? 'פרסם פרויקט' : 'Publish Project'}
          </button>
        </div>
      </div>
    </div>
  );
}
