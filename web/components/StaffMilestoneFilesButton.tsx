'use client';

// components/StaffMilestoneFilesButton.tsx
// "Add earlier submitted files" on one milestone — for the project's
// supervisor and a coordinator in scope, so files a student handed in
// before they were in the system (e.g. a roster in-progress import) can be
// attached to the right milestone. They're stored with the milestone's
// submitted files (POST /api/milestones/:id/staff-files), so they appear
// wherever submission files already appear. The server re-checks who may.

import { useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';

// Same types the server's milestone upload accepts (milestoneController.ts).
const ACCEPT = '.pdf,.doc,.docx,.ppt,.pptx,.zip,.png,.jpg,.jpeg';

export function StaffMilestoneFilesButton({ milestoneId, onUploaded, className }: { milestoneId: string; onUploaded?: () => void; className?: string }) {
  const { lang } = useLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const onFiles = async (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (inputRef.current) inputRef.current.value = '';
    if (files.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiClient.uploadStaffMilestoneFiles(milestoneId, files);
      setMessage({
        ok: true,
        text: lang === 'he'
          ? `${files.length === 1 ? 'הקובץ נוסף' : `${files.length} קבצים נוספו`} לקבצים שהוגשו באבן הדרך`
          : `${files.length === 1 ? 'File added' : `${files.length} files added`} to this milestone's submitted files`,
      });
      onUploaded?.();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : lang === 'he' ? 'ההעלאה נכשלה' : 'Upload failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className} onClick={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => { void onFiles(e.target.files); }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        title={lang === 'he'
          ? 'צירוף קבצים שהסטודנט/ית כבר הגיש/ה בעבר (למשל לפני הכניסה למערכת)'
          : 'Attach files the student already submitted earlier (e.g. before joining the system)'}
        className="text-xs font-medium text-[#00236f] hover:underline disabled:opacity-60"
      >
        📤 {busy
          ? (lang === 'he' ? 'מעלה…' : 'Uploading…')
          : (lang === 'he' ? 'הוספת קבצים שהוגשו בעבר' : 'Add earlier submitted files')}
      </button>
      {message && (
        <p className={`mt-0.5 text-[11px] ${message.ok ? 'text-success' : 'text-danger'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
