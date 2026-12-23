'use client';

// components/ImportedProjectFixes.tsx
//
// A student imported part-way through their project (the approved-students
// roster's InProgress columns) may come with what the file left out:
//   - a placeholder title ("תזה של …"), which blocks the project's closing
//     final approval until renamed (server/src/services/placeholderTitle.ts);
//   - no start date (the academic calendar wasn't set at import time).
// These pills flag them wherever staff see the project, and open one small
// modal that fixes both. The server allows it to the project's supervisors,
// coordinator-tier roles and heads in scope.

import { useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import { useModalA11y } from '@/hooks/useModalA11y';
import { IsraeliDateInput } from '@/components/IsraeliDateTimeInputs';
import { israelToday } from '@/lib/israelTime';

export interface ImportedProjectFixTarget {
  id: string;
  titleHe: string;
  titleEn: string;
  titleIsPlaceholder?: boolean;
  startDateMissing?: boolean;
}

/** The project id when a server refusal was the closing approval's
 *  placeholder-title block (the refusal carries it), else null. */
export function placeholderBlockedProjectId(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { code?: string; projectId?: string | null } | null;
  return body?.code === 'PLACEHOLDER_TITLE' && body.projectId ? body.projectId : null;
}

const pillCls = 'inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger hover:underline';

export function ImportedProjectPills({ project, onChanged }: { project: ImportedProjectFixTarget; onChanged: () => void }) {
  const { lang } = useLanguage();
  const [open, setOpen] = useState(false);
  if (!project.titleIsPlaceholder && !project.startDateMissing) return null;
  return (
    <>
      <span className="inline-flex flex-wrap gap-1">
        {project.titleIsPlaceholder && (
          <button type="button" className={pillCls} onClick={() => setOpen(true)}
            title={lang === 'he' ? 'שם זמני מהייבוא — יש לעדכן לפני האישור הסופי' : 'Temporary name from the import — rename before the final approval'}>
            ✏️ {lang === 'he' ? 'שם זמני — יש לעדכן' : 'Temporary name — rename'}
          </button>
        )}
        {project.startDateMissing && (
          <button type="button" className={pillCls} onClick={() => setOpen(true)}>
            📅 {lang === 'he' ? 'חסר תאריך התחלה' : 'Start date missing'}
          </button>
        )}
      </span>
      {open && <ImportedProjectFixModal project={project} onClose={() => setOpen(false)} onSaved={onChanged} />}
    </>
  );
}

export function ImportedProjectFixModal({ project, onClose, onSaved }: {
  project: ImportedProjectFixTarget; onClose: () => void; onSaved: () => void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  // A placeholder title starts empty: re-saving it unchanged wouldn't lift the block.
  const [titleHe, setTitleHe] = useState(project.titleIsPlaceholder ? '' : project.titleHe);
  const [titleEn, setTitleEn] = useState(project.titleIsPlaceholder ? '' : project.titleEn);
  const [startDate, setStartDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);

  const today = israelToday();
  const needTitle = !!project.titleIsPlaceholder;
  const needDate = !!project.startDateMissing;
  const canSave = (!needTitle || titleHe.trim()) && (!needDate || startDate) && (titleHe.trim() || startDate);

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await apiClient.fixImportedProject(project.id, {
        ...(needTitle && titleHe.trim() ? { titleHe: titleHe.trim(), titleEn: titleEn.trim() || titleHe.trim() } : {}),
        ...(needDate && startDate ? { projectStartDate: startDate } : {}),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'השמירה נכשלה' : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary';

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true"
        className="w-full max-w-md rounded-xl bg-surface p-6 text-ink shadow-lg outline-none">
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-semibold">{he ? 'השלמת פרטי פרויקט מהייבוא' : 'Complete imported project details'}</h2>
          <button type="button" onClick={onClose} aria-label={he ? 'סגור' : 'Close'}>✕</button>
        </div>
        <div className="mt-4 grid gap-3">
          {needTitle && (
            <>
              <p className="text-xs text-muted">
                {he ? `השם הנוכחי "${project.titleHe}" זמני. אין מועד אחרון, אך האישור הסופי לא יתאפשר עד לעדכון.`
                  : `The current name "${project.titleEn}" is temporary. No deadline, but the final approval is blocked until it's renamed.`}
              </p>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">{he ? 'שם הפרויקט/התזה בעברית *' : 'Hebrew title *'}</span>
                <input dir="rtl" value={titleHe} onChange={(e) => setTitleHe(e.target.value)} className={inputCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">{he ? 'שם באנגלית (ריק = כמו העברית)' : 'English title (empty = same as Hebrew)'}</span>
                <input dir="ltr" value={titleEn} onChange={(e) => setTitleEn(e.target.value)} className={inputCls} />
              </label>
            </>
          )}
          {needDate && (
            <label className="block">
              <span className="mb-1 block text-sm font-medium">{he ? 'תאריך תחילת הפרויקט *' : 'Project start date *'}</span>
              <IsraeliDateInput max={today} value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputCls} />
            </label>
          )}
        </div>
        {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-3.5 py-2 text-sm">{he ? 'ביטול' : 'Cancel'}</button>
          <button type="button" onClick={save} disabled={saving || !canSave}
            className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60">
            {saving ? '…' : he ? 'שמירה' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Inline notice for a closing-approval screen that the server refused
 *  because the title is still the placeholder — with a rename button, so the
 *  approver can fix it on the spot and approve again. */
export function PlaceholderTitleBlockedNotice({ projectId, onRenamed }: { projectId: string; onRenamed: () => void }) {
  const { lang } = useLanguage();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
      {lang === 'he'
        ? 'לפרויקט/לתזה עדיין שם זמני מהייבוא — יש לעדכן את השם לפני האישור הסופי.'
        : 'The project/thesis still has its temporary name from the import — rename it before the final approval.'}{' '}
      <button type="button" className="font-semibold underline" onClick={() => setOpen(true)}>
        {lang === 'he' ? 'עדכון השם' : 'Rename'}
      </button>
      {open && (
        <ImportedProjectFixModal
          project={{ id: projectId, titleHe: '', titleEn: '', titleIsPlaceholder: true }}
          onClose={() => setOpen(false)}
          onSaved={onRenamed}
        />
      )}
    </div>
  );
}
