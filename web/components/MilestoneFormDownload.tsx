'use client';

// components/MilestoneFormDownload.tsx
//
// A milestone's blank form (server/src/services/workflowTemplates.ts's
// studentFormTemplate): the instructions and a download link. The server
// only accepts the submission when it holds this form, filled in — see
// server/src/services/studentFormCheck.ts.

export interface MilestoneFormTemplate {
  mode?: 'filled_form' | 'example' | 'cover_page';
  fileUrl: string;
  fileName: string;
  instructionsHe?: string;
  instructionsEn?: string;
}

export function MilestoneFormDownload({ form, lang }: { form: MilestoneFormTemplate; lang: 'he' | 'en' }) {
  const instructions = (lang === 'he' ? form.instructionsHe : form.instructionsEn) || form.instructionsHe || form.instructionsEn;
  return (
    <div className="mt-3 rounded-student border border-student-outline-variant bg-student-surface-container-low p-3 text-xs text-student-on-surface">
      {instructions && <p className="whitespace-pre-wrap">{instructions}</p>}
      <a
        href={form.fileUrl}
        download={form.fileName}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex items-center gap-1 font-semibold text-student-primary underline"
      >
        ⬇️ {form.mode === 'example' || form.mode === 'cover_page' ? (lang === 'he' ? 'הורדת הדוגמה' : 'Download the example') : (lang === 'he' ? 'הורדת הטופס' : 'Download the form')}: {form.fileName}
      </a>
    </div>
  );
}
