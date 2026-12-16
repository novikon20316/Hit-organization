'use client';

// app/administrative_coordinator/dashboard/StudentEditModal.tsx
// Opened by the pencil on a Students Report row: edits the student's personal
// details without leaving the list. The page rendering it also renders
// <UnsavedChangesGuard />, which asks before unsaved edits are dropped.

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useModalA11y } from '@/hooks/useModalA11y';
import { apiClient } from '@/lib/apiClient';
import { confirmLeave } from '@/lib/unsavedChanges';
import { PersonalDetailsCard } from './PersonalDetailsCard';
import { trackText } from './studentCells';

type Student = Awaited<ReturnType<typeof apiClient.getStudentDetail>>['student'];

export function StudentEditModal({ studentId, track, onSaved, onClose }: {
  studentId: string;
  track: 'project' | 'thesis' | null;
  onSaved: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [student, setStudent] = useState<Student | null>(null);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, true, () => confirmLeave(onClose));

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getStudentDetail(studentId)
      .then((res) => { if (!cancelled) setStudent(res.student); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load'); });
    return () => { cancelled = true; };
  }, [studentId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={he ? 'עריכת פרטי סטודנט' : 'Edit student details'}
        className="w-full max-w-2xl rounded-administrative-coordinator bg-administrative-coordinator-surface p-4 shadow-lg outline-none"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-administrative-coordinator-on-surface">{he ? 'עריכת פרטי סטודנט' : 'Edit student details'}</h2>
          <button type="button" onClick={() => confirmLeave(onClose)} aria-label={he ? 'סגור' : 'Close'} className="px-2 text-administrative-coordinator-on-surface-variant hover:text-administrative-coordinator-on-surface">✕</button>
        </div>
        {error ? (
          <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>
        ) : !student ? (
          <p className="text-sm text-administrative-coordinator-on-surface-variant" role="status">{he ? 'טוען…' : 'Loading…'}</p>
        ) : (
          <>
            <PersonalDetailsCard student={student} onSaved={() => onSaved(student.name)} onClose={onClose} />
            <div className="mt-3 grid gap-1 px-1 text-xs text-administrative-coordinator-on-surface-variant">
              <p>✉️ {he ? 'אימייל:' : 'Email:'} <bdi>{student.email || '—'}</bdi> · {he ? 'משמש לכניסה למערכת, ולכן רק מנהל המערכת יכול לשנות אותו' : 'used to sign in, so only the system administrator can change it'}</p>
              <p>🧭 {he ? 'מסלול:' : 'Track:'} {trackText(track, lang)} · {he ? 'נקבע לפי הפרויקט/התזה והזכאות, ולא נערך כאן' : 'set by the project/thesis and eligibility, not edited here'}</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
