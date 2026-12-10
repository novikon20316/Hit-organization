'use client';

// app/student/home/SubmitMilestoneModal.tsx
import { useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import { useModalA11y } from '@/hooks/useModalA11y';
import { MILESTONE_LABEL, type Milestone } from './types';
import { milestoneDisplayName } from '@/lib/milestoneLabel';
import { InfoTooltip } from '@/components/InfoTooltip';
import { MilestoneFormDownload } from '@/components/MilestoneFormDownload';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { SUBMIT_MILESTONE_FIELD_GUIDE, SUBMIT_MILESTONE_GUIDE_KEY } from './fieldGuide';

function submitGuideEntry(key: string) {
  return SUBMIT_MILESTONE_FIELD_GUIDE.find((s) => s.key === key)!;
}

// Mirrors MILESTONE_FILE_TYPES in server/src/services/workflowTemplates.ts —
// this repo's convention is for each screen to keep its own small copy
// rather than share it across unrelated domains (see MILESTONE_LABEL above).
// Used both for the file input's `accept` hint and for a client-side
// pre-check (the server is the real gate — see milestoneController.ts's
// submitMilestone — this just avoids a round trip for the common case).
const MILESTONE_FILE_TYPE_META: Record<string, { he: string; en: string; mimeTypes: string[]; extensions: string[] }> = {
  pdf: { he: 'PDF', en: 'PDF', mimeTypes: ['application/pdf'], extensions: ['pdf'] },
  word: { he: 'Word (‎.doc/.docx)', en: 'Word (.doc/.docx)', mimeTypes: ['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], extensions: ['doc', 'docx'] },
  powerpoint: { he: 'PowerPoint (‎.ppt/.pptx)', en: 'PowerPoint (.ppt/.pptx)', mimeTypes: ['application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], extensions: ['ppt', 'pptx'] },
  image: { he: 'תמונה (PNG/JPG)', en: 'Image (PNG/JPG)', mimeTypes: ['image/png', 'image/jpeg'], extensions: ['png', 'jpg', 'jpeg'] },
  zip: { he: 'ZIP', en: 'ZIP Archive', mimeTypes: ['application/zip'], extensions: ['zip'] },
};

function fileMatchesAllowedTypes(allowedFileTypes: string[] | undefined, file: File): boolean {
  if (!allowedFileTypes || allowedFileTypes.length === 0) return true;
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  return allowedFileTypes.some((key) => {
    const meta = MILESTONE_FILE_TYPE_META[key];
    return !!meta && (meta.mimeTypes.includes(file.type) || meta.extensions.includes(ext));
  });
}

// S7 — mirrors the server's multer limit (milestoneController.ts's
// uploadMiddleware, 20 MB per file); the server stays the real gate.
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Rough page count straight from the PDF bytes (each page object carries
// "/Type /Page"). Good enough for "is this the file I meant?" — null when it
// can't tell (compressed object streams), and never used to block a submit.
async function pdfPageCount(file: File): Promise<number | null> {
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) return null;
  try {
    const text = new TextDecoder('latin1').decode(await file.arrayBuffer());
    const count = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
    return count > 0 ? count : null;
  } catch {
    return null;
  }
}

interface SubmitMilestoneModalProps {
  milestone: Milestone;
  projectId: string;
  onClose: () => void;
  onSubmitted: () => void;
}

export function SubmitMilestoneModal({ milestone, projectId, onClose, onSubmitted }: SubmitMilestoneModalProps) {
  const { lang, t } = useLanguage();
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [pageCounts, setPageCounts] = useState<Map<File, number | null>>(new Map());
  const [dragging, setDragging] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, onClose);

  // Absent (a milestone from before this feature existed) keeps today's
  // actual behavior — both fields shown, both optional — rather than being
  // treated the same as an explicit 'none', which instead hides both
  // entirely (see the empty-state message below).
  const requirement = milestone.submissionRequirement;
  const showFile = requirement !== 'comment' && requirement !== 'none';
  const showNote = requirement !== 'file' && requirement !== 'none';
  const hasFile = files.length > 0;
  const hasNote = note.trim().length > 0;
  const canSubmit =
    requirement === 'file' ? hasFile :
    requirement === 'comment' ? hasNote :
    requirement === 'both' ? hasFile && hasNote :
    true;

  // A file name that reaches the server intact (multer never rejects it —
  // there's no filename-length limit there, and Cloudinary never even sees
  // the original name, since the upload call doesn't pass use_filename) can
  // still break somewhere in the multipart request itself once it's long
  // enough — most commonly a Hebrew name, since Hebrew characters take 2
  // bytes each in UTF-8, so a name that "looks" short in characters can still
  // exceed the ~255-byte filename limit most filesystems/HTTP layers assume.
  // Caught here, before it's ever sent, with a clear message, instead of a
  // confusing generic "upload failed" once it's already attached.
  const MAX_FILENAME_BYTES = 150;
  const tooLongFileName = (name: string): boolean => {
    let bytes = 0;
    for (let i = 0; i < name.length; i++) {
      const code = name.codePointAt(i)!;
      if (code > 0xffff) i++; // surrogate pair — codePointAt already consumed both units
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
      if (bytes > MAX_FILENAME_BYTES) return true;
    }
    return false;
  };

  const allowedFileTypes = milestone.allowedFileTypes;
  const acceptAttr = allowedFileTypes?.length
    ? allowedFileTypes.flatMap((k) => [...(MILESTONE_FILE_TYPE_META[k]?.mimeTypes ?? []), ...(MILESTONE_FILE_TYPE_META[k]?.extensions.map((e) => `.${e}`) ?? [])]).join(',')
    : undefined;
  const allowedTypesLabel = allowedFileTypes?.length
    ? allowedFileTypes.map((k) => MILESTONE_FILE_TYPE_META[k]?.[lang]).filter(Boolean).join(lang === 'he' ? ', ' : ', ')
    : null;

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const incoming = Array.from(list);
    const tooLong = incoming.filter((f) => tooLongFileName(f.name));
    const wrongType = incoming.filter((f) => !tooLongFileName(f.name) && !fileMatchesAllowedTypes(allowedFileTypes, f));
    const tooBig = incoming.filter((f) => !tooLongFileName(f.name) && fileMatchesAllowedTypes(allowedFileTypes, f) && f.size > MAX_FILE_BYTES);
    const ok = incoming.filter((f) => !tooLongFileName(f.name) && fileMatchesAllowedTypes(allowedFileTypes, f) && f.size <= MAX_FILE_BYTES);
    if (tooLong.length > 0) {
      setMessage({
        text: lang === 'he'
          ? `שם הקובץ ארוך מדי (מקסימום כ-${MAX_FILENAME_BYTES} תווים באנגלית, פחות בעברית): ${tooLong.map((f) => f.name).join(', ')}. נא לקצר את שם הקובץ ולנסות שוב.`
          : `File name too long (max ~${MAX_FILENAME_BYTES} characters): ${tooLong.map((f) => f.name).join(', ')}. Please shorten the file name and try again.`,
        ok: false,
      });
    } else if (wrongType.length > 0) {
      setMessage({
        text: lang === 'he'
          ? `סוג קובץ לא נתמך עבור אבן דרך זו: ${wrongType.map((f) => f.name).join(', ')}. סוגים מותרים: ${allowedTypesLabel}.`
          : `Unsupported file type for this milestone: ${wrongType.map((f) => f.name).join(', ')}. Allowed: ${allowedTypesLabel}.`,
        ok: false,
      });
    } else if (tooBig.length > 0) {
      setMessage({
        text: lang === 'he'
          ? `הקובץ גדול מדי (עד 20MB לקובץ): ${tooBig.map((f) => `${f.name} (${formatSize(f.size)})`).join(', ')}.`
          : `File too large (max 20 MB each): ${tooBig.map((f) => `${f.name} (${formatSize(f.size)})`).join(', ')}.`,
        ok: false,
      });
    } else {
      setMessage(null);
    }
    if (ok.length > 0) {
      setFiles((prev) => [...prev, ...ok]);
      ok.forEach((f) => {
        void pdfPageCount(f).then((n) => setPageCounts((prev) => new Map(prev).set(f, n)));
      });
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const formData = new FormData();
      files.forEach((f) => formData.append('files', f));
      formData.append('note', note);
      formData.append('milestoneId', milestone.id);
      formData.append('projectId', projectId);
      await apiClient.submitMilestone(milestone.id, formData);
      setMessage({ text: `✅ ${lang === 'he' ? 'הוגש בהצלחה' : 'Submitted successfully'}`, ok: true });
      setTimeout(() => {
        onSubmitted();
        onClose();
      }, 1200);
    } catch (err) {
      // Prefer the server's per-language variant (see milestoneController.ts's
      // submitMilestone) when it sent one — the server has no per-user
      // language field to localize this itself, so it returns both and the
      // client (which knows the student's actual UI language) picks. Any
      // error without one (an unexpected exception the server never
      // localized) falls back to the translated generic message, NOT the
      // raw (often English-only, sometimes a bare third-party SDK string)
      // server text — showing that verbatim was the whole bug this is
      // fixing, not just for the two validation errors that got messageHe/
      // messageEn, but for anything else the server might ever throw.
      const body = err instanceof ApiError ? (err.body as { messageHe?: string; messageEn?: string } | null) : null;
      const localized = body?.[lang === 'he' ? 'messageHe' : 'messageEn'];
      const text = localized ?? (lang === 'he' ? 'שגיאה בהגשה' : 'Failed to submit');
      setMessage({ text, ok: false });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-student-lg border border-student-outline-variant bg-student-surface-container-lowest p-6 shadow-lg outline-none"
      >
        <FieldGuideOverlay
          guideKey={SUBMIT_MILESTONE_GUIDE_KEY}
          steps={SUBMIT_MILESTONE_FIELD_GUIDE.filter((s) => (s.key === 'files' && showFile) || (s.key === 'note' && showNote))}
        />
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-semibold text-student-on-surface">
            {lang === 'he' ? 'הגשת' : 'Submit'} {milestoneDisplayName(milestone, lang, MILESTONE_LABEL)}
          </h2>
          <button type="button" onClick={onClose} aria-label={lang === 'he' ? 'סגור' : 'Close'} className="rounded-student p-1 text-student-outline transition-colors hover:bg-student-surface-container-low hover:text-student-on-surface">
            ✕
          </button>
        </div>

        {milestone.studentFormTemplate && <MilestoneFormDownload form={milestone.studentFormTemplate} lang={lang} />}

        {showFile && (
          <div data-field-guide-id="files" className="mt-4">
            <span className="mb-1.5 block text-xs font-semibold text-student-on-surface-variant">
              {lang === 'he' ? 'קבצים' : 'Files'}
              {(requirement === 'file' || requirement === 'both') && <span className="text-student-error"> *</span>}
              <InfoTooltip text={submitGuideEntry('files').description} />
            </span>
            {allowedTypesLabel && (
              <p className="mb-1.5 text-xs text-student-on-surface-variant">
                {lang === 'he' ? `סוגי קובץ מותרים: ${allowedTypesLabel}` : `Allowed file types: ${allowedTypesLabel}`}
              </p>
            )}
            <div className="grid gap-1.5">
              {files.map((f, i) => (
                <div key={i} className="flex items-center justify-between rounded-student border border-student-outline-variant bg-student-surface-container-low px-3 py-2 text-sm">
                  <span className="min-w-0 truncate text-student-on-surface">
                    📎 {f.name}
                    <span className="ms-2 text-xs text-student-on-surface-variant">
                      {formatSize(f.size)}
                      {pageCounts.get(f) ? ` · ${pageCounts.get(f)} ${lang === 'he' ? 'עמ׳' : 'pages'}` : ''}
                    </span>
                  </span>
                  <button type="button" onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))} aria-label={`${lang === 'he' ? 'הסר קובץ' : 'Remove file'} ${f.name}`} className="text-student-outline hover:text-student-error">
                    ✕
                  </button>
                </div>
              ))}
            </div>
            <label
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
              className={`relative mt-1.5 block overflow-hidden rounded-student border border-dashed px-3 py-4 text-center text-sm text-student-on-surface hover:border-student-primary ${dragging ? 'border-student-primary bg-student-primary/5' : 'border-student-outline-variant bg-student-surface-container-low'}`}
            >
              + {lang === 'he' ? 'הוסף קובץ או גרור לכאן' : 'Add a file or drag it here'}
              <span className="mt-0.5 block text-xs text-student-on-surface-variant">{lang === 'he' ? 'עד 20MB לקובץ' : 'Up to 20 MB per file'}</span>
              <input type="file" multiple accept={acceptAttr} onChange={(e) => addFiles(e.target.files)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
            </label>
          </div>
        )}

        {showNote && (
          <label data-field-guide-id="note" className="mt-4 block">
            <span className="mb-1.5 block text-xs font-semibold text-student-on-surface-variant">
              {lang === 'he' ? 'הערה' : 'Note'}
              {(requirement === 'comment' || requirement === 'both') && <span className="text-student-error"> *</span>}
              <InfoTooltip text={submitGuideEntry('note').description} />
            </span>
            <textarea
              rows={4}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-student border border-student-outline-variant bg-student-surface-container-low px-3.5 py-2.5 text-sm text-student-on-surface transition-colors focus:border-student-primary focus:bg-student-surface-container-lowest focus:outline-none focus:ring-2 focus:ring-student-primary/15"
            />
          </label>
        )}

        {!showFile && !showNote && (
          <p className="mt-4 text-sm text-student-on-surface-variant">
            {lang === 'he' ? 'אבן דרך זו אינה דורשת קובץ או הערה — ניתן להגיש ישירות.' : 'This milestone requires no file or comment — you can submit directly.'}
          </p>
        )}

        {message && (
          <p
            className={`mt-4 rounded-student px-3 py-2 text-sm ${message.ok ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}
            role={message.ok ? 'status' : 'alert'}
          >{message.text}</p>
        )}

        <button
          type="button"
          onClick={handleSubmit}
          disabled={submitting || !canSubmit}
          className="mt-4 w-full rounded-student-lg bg-student-primary py-2.5 text-sm font-semibold text-student-on-primary shadow-sm transition-colors hover:bg-student-primary-container disabled:opacity-40"
        >
          {submitting ? '…' : t('submit')}
        </button>
      </div>
    </div>
  );
}
