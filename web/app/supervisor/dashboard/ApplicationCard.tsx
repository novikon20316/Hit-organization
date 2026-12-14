'use client';

// app/supervisor/dashboard/ApplicationCard.tsx
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { openApplicationDocument } from '@/lib/openApplicationDocument';
import type { Application } from './types';

const STATUS_LABEL: Record<string, { he: string; en: string }> = {
  applied: { he: 'ממתין', en: 'Pending' },
  approved: { he: 'אושר', en: 'Approved' },
  meeting_requested: { he: 'תואמה פגישה', en: 'Set-Meeting' },
  meeting_proposed: { he: 'ממתין לבחירת מועד', en: 'Awaiting time pick' },
  meeting_confirmed: { he: 'פגישה נקבעה', en: 'Meeting set' },
  rejected: { he: 'נדחה', en: 'Rejected' },
};

// Label for the reviewedAt date, tailored to which decision it records.
const REVIEWED_LABEL: Record<string, { he: string; en: string }> = {
  approved: { he: 'אושר בתאריך:', en: 'Approved:' },
  rejected: { he: 'נדחה בתאריך:', en: 'Rejected:' },
  meeting_requested: { he: 'פגישה נקבעה בתאריך:', en: 'Meeting requested:' },
};

export const SCREENING_STYLE: Record<string, { bg: string; text: string }> = {
  strong_fit: { bg: 'var(--success-bg)', text: 'var(--success)' },
  partial_fit: { bg: '#FBF3E3', text: 'var(--accent)' },
  weak_fit: { bg: 'var(--danger-bg)', text: 'var(--danger)' },
  unable_to_assess: { bg: '#F1F0EC', text: '#6B7280' },
};

export const SCREENING_LABEL: Record<string, { he: string; en: string }> = {
  strong_fit: { he: 'התאמה גבוהה', en: 'Strong fit' },
  partial_fit: { he: 'התאמה חלקית', en: 'Partial fit' },
  weak_fit: { he: 'התאמה חלשה', en: 'Weak fit' },
  unable_to_assess: { he: 'לא ניתן להעריך', en: 'Unable to assess' },
};

export const RECOMMENDATION_STYLE: Record<string, { bg: string; text: string }> = {
  approve: { bg: 'var(--success-bg)', text: 'var(--success)' },
  meeting: { bg: '#FBF3E3', text: 'var(--accent)' },
  reject: { bg: 'var(--danger-bg)', text: 'var(--danger)' },
};

export const RECOMMENDATION_LABEL: Record<string, { he: string; en: string }> = {
  approve: { he: '✓ מומלץ לאשר', en: '✓ Recommend approving' },
  meeting: { he: '📅 מומלץ לתאם פגישה', en: '📅 Recommend a meeting' },
  reject: { he: '✕ מומלץ לדחות', en: '✕ Recommend rejecting' },
};

interface ApplicationCardProps {
  application: Application;
  onDecided: () => void;
  /** Opens the parent page's ProposeMeetingModal for this application —
   *  scheduling needs a form (candidate slots), unlike the plain
   *  approve/reject one-click decisions this card handles itself. */
  onProposeMeeting: () => void;
  /** True when this is the specific application a notification's deep link
   *  pointed at (see app/supervisor/dashboard/page.tsx's deepLinkProjectId
   *  handling) — starts expanded and gets a highlight ring so the
   *  supervisor lands on the actual application, not just its tab. */
  highlighted?: boolean;
}

export function ApplicationCard({ application: app, onDecided, onProposeMeeting, highlighted = false }: ApplicationCardProps) {
  const { lang } = useLanguage();
  const router = useRouter();
  const [expanded, setExpanded] = useState(highlighted);
  const [busy, setBusy] = useState(false);
  const [messaging, setMessaging] = useState(false);
  const [error, setError] = useState('');

  // Backend already permits supervisor<->applicant messaging the moment an
  // application exists (chatController.ts's getEligiblePartnerIds) — no
  // project/application context is carried by the chat doc itself, so this
  // just opens (or resumes) the same plain 1:1 thread the global Notifications
  // "+" inbox would produce, from directly where the context actually is.
  // L8: the CV/transcript link is fetched on click (access-checked server-side).
  const openDocument = async (kind: 'cv' | 'transcript') => {
    setError('');
    if (!(await openApplicationDocument(app.id, kind))) {
      setError(lang === 'he' ? 'פתיחת הקובץ נכשלה' : 'Failed to open the file');
    }
  };

  const messageStudent = async () => {
    setMessaging(true);
    setError('');
    try {
      const { chatId } = await apiClient.findOrCreateDirectChat(app.studentId);
      router.push(`/message/${chatId}?otherName=${encodeURIComponent(app.studentName)}&otherRole=${encodeURIComponent('student')}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'פתיחת השיחה נכשלה' : 'Failed to open chat');
      setMessaging(false);
    }
  };

  const submittedDate = (() => {
    if (!app.submittedAt) return null;
    const ms = typeof app.submittedAt === 'object' ? app.submittedAt.seconds * 1000 : new Date(app.submittedAt).getTime();
    return new Date(ms).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US');
  })();

  const reviewedDate = (() => {
    if (!app.reviewedAt) return null;
    const ms = typeof app.reviewedAt === 'object' ? app.reviewedAt.seconds * 1000 : new Date(app.reviewedAt).getTime();
    return new Date(ms).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US');
  })();
  const reviewedLabel = REVIEWED_LABEL[app.status];

  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(true);
    setError('');
    try {
      await apiClient.handleApplicationDecision({ applicationId: app.id, decision });
      onDecided();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process decision');
    } finally {
      setBusy(false);
    }
  };

  const screening = app.aiScreening ? SCREENING_STYLE[app.aiScreening.verdict] : null;

  return (
    <div
      id={`application-${app.id}`}
      className={`rounded-supervisor border bg-supervisor-surface-container-lowest p-4 ${
        highlighted ? 'border-supervisor-primary ring-2 ring-supervisor-primary' : 'border-supervisor-outline-variant'
      }`}
    >
      <button type="button" onClick={() => setExpanded((v) => !v)} className="w-full text-start">
        <p className="text-sm font-semibold text-supervisor-on-surface">📁 {lang === 'he' ? app.projectTitleHe : app.projectTitleEn}</p>
        <div className="mt-2 flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-supervisor-primary text-xs font-semibold text-supervisor-on-primary">
            {app.studentName?.charAt(0)?.toUpperCase() ?? 'S'}
          </span>
          <div className="flex-1">
            <p className="text-sm text-supervisor-on-surface">{app.studentName || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')}</p>
            <p className="text-xs text-supervisor-on-surface-variant" dir="ltr">
              {app.studentEmail}
            </p>
          </div>
          <span className="rounded-full bg-supervisor-surface-container-low px-2 py-0.5 text-xs font-medium text-supervisor-on-surface">
            {STATUS_LABEL[app.status]?.[lang] ?? app.status}
          </span>
        </div>
      </button>

      {app.autoClosedReason === 'accepted_elsewhere' && (
        <p className="mt-2 rounded-lg bg-[#FBF3E3] px-2.5 py-1.5 text-xs text-accent">
          🔒 {lang === 'he'
            ? 'נסגר אוטומטית — הסטודנט/ית התקבל/ה לפרויקט אחר'
            : 'Auto-closed — the student was accepted into another project'}
        </p>
      )}

      {expanded && (
        <div className="mt-3 grid gap-2.5 border-t border-supervisor-outline-variant pt-3">
          {submittedDate && (
            <p className="text-xs text-supervisor-on-surface-variant">
              🗓 {lang === 'he' ? 'הוגש ב:' : 'Submitted:'} {submittedDate}
            </p>
          )}

          {reviewedDate && reviewedLabel && !app.autoClosedReason && (
            <p className="text-xs text-supervisor-on-surface-variant">
              ✅ {reviewedLabel[lang]} {reviewedDate}
            </p>
          )}

          {app.coverNote ? (
            <p className="rounded-lg bg-supervisor-surface-container-low p-2.5 text-xs text-supervisor-on-surface">{app.coverNote}</p>
          ) : (
            <p className="text-xs italic text-supervisor-on-surface-variant">{lang === 'he' ? 'אין מכתב מוטיבציה' : 'No cover note provided'}</p>
          )}

          <div className="flex flex-wrap gap-1.5">
            {app.transcriptUrl && (
              <button
                type="button"
                onClick={() => openDocument('transcript')}
                className="rounded-full border border-supervisor-outline-variant bg-supervisor-surface-container-low px-2.5 py-1 text-xs font-medium text-supervisor-on-surface hover:border-supervisor-primary hover:text-supervisor-primary"
              >
                📄 {lang === 'he' ? 'גיליון ציונים' : 'Transcript'}
              </button>
            )}
            {app.cvUrl && (
              <button
                type="button"
                onClick={() => openDocument('cv')}
                className="rounded-full border border-supervisor-outline-variant bg-supervisor-surface-container-low px-2.5 py-1 text-xs font-medium text-supervisor-on-surface hover:border-supervisor-primary hover:text-supervisor-primary"
              >
                📋 {lang === 'he' ? 'קורות חיים' : 'CV'}
              </button>
            )}
            <button
              type="button"
              onClick={messageStudent}
              disabled={messaging}
              className="rounded-full border border-supervisor-outline-variant bg-supervisor-surface-container-low px-2.5 py-1 text-xs font-medium text-supervisor-on-surface hover:border-supervisor-primary hover:text-supervisor-primary disabled:opacity-60"
            >
              💬 {messaging ? '…' : lang === 'he' ? 'שלח הודעה' : 'Message'}
            </button>
          </div>

          {app.aiScreening && screening && (
            <div className="rounded-lg p-2.5" style={{ backgroundColor: screening.bg }}>
              <p className="text-xs font-semibold" style={{ color: screening.text }}>
                🤖 {lang === 'he' ? 'התאמת קורות חיים לדרישות:' : 'CV-vs-prerequisites fit:'} {SCREENING_LABEL[app.aiScreening.verdict][lang]}
              </p>
              <p className="mt-1 text-xs text-supervisor-on-surface">{app.aiScreening.reasoning}</p>
            </div>
          )}

          {app.aiReview && (
            <div className="rounded-lg p-2.5" style={{ backgroundColor: RECOMMENDATION_STYLE[app.aiReview.recommendation].bg }}>
              <p className="text-xs font-semibold" style={{ color: RECOMMENDATION_STYLE[app.aiReview.recommendation].text }}>
                🤖 {lang === 'he' ? 'בדיקת AI:' : 'AI review:'} {RECOMMENDATION_LABEL[app.aiReview.recommendation][lang]}
              </p>
              <div className="mt-1.5 grid gap-1">
                {app.aiReview.checks.map((c) => (
                  <p key={c.id} className="text-xs text-supervisor-on-surface">
                    {c.passed === true ? '✅' : c.passed === false ? '❌' : '❓'} {lang === 'he' ? c.labelHe : c.labelEn}
                    {c.reasoning ? ` — ${c.reasoning}` : ''}
                  </p>
                ))}
              </div>
            </div>
          )}

          {error && <p className="rounded-md bg-danger-bg px-2.5 py-1.5 text-xs text-danger" role="alert">{error}</p>}

          {app.status === 'meeting_proposed' && app.meetingSlots && app.meetingSlots.length > 0 && (
            <div className="rounded-lg border border-accent bg-[#FBF3E3] p-2.5 text-xs text-supervisor-on-surface">
              📅 {lang === 'he' ? 'המועדים שהוצעו — ממתין לבחירת הסטודנט/ית:' : 'Proposed times — awaiting the student\'s pick:'}
              <ul className="mt-1 list-inside list-disc">
                {app.meetingSlots.map((slot) => (
                  <li key={slot}>{new Date(slot).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}</li>
                ))}
              </ul>
            </div>
          )}

          {app.status === 'meeting_confirmed' && app.meetingDate && (
            <p className="rounded-lg border border-[#3F6B4C] bg-[var(--success-bg)] p-2.5 text-xs text-supervisor-on-surface">
              ✅ {lang === 'he' ? 'נקבעה פגישה בתאריך' : 'Meeting confirmed for'}{' '}
              {new Date(app.meetingDate).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'full', timeStyle: 'short' })}
            </p>
          )}

          {['applied', 'meeting_requested', 'meeting_proposed', 'meeting_confirmed'].includes(app.status) && (
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('approved')}
                className="flex-1 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                ✓ {lang === 'he' ? 'אשר' : 'Approve'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onProposeMeeting}
                className="flex-1 rounded-lg border border-accent px-3 py-2 text-xs font-semibold text-accent hover:bg-[#FBF3E3] disabled:opacity-60"
              >
                📅 {app.status === 'meeting_proposed' || app.status === 'meeting_confirmed'
                  ? (lang === 'he' ? 'הצע מועדים חדשים' : 'Propose New Times')
                  : (lang === 'he' ? 'הצע פגישה' : 'Propose Meeting')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('rejected')}
                className="flex-1 rounded-lg border border-danger px-3 py-2 text-xs font-semibold text-danger hover:bg-danger-bg disabled:opacity-60"
              >
                ✕ {lang === 'he' ? 'דחה' : 'Reject'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
