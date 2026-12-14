'use client';

// components/ideas/SupervisorIdeasPanel.tsx
// Supervisor's "Student ideas" list (Applications tab): ideas a student
// brought to them, or that another supervisor forwarded to them. The one
// holding an idea can accept it (a project/thesis is created and the student
// enrolled, with them as supervisor), reject it, or forward it to another
// supervisor of the student's faculty + major. Ideas they already passed on
// or decided stay listed read-only. Server: controllers/ideaController.ts.

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type IdeaSupervisorOption, type StudentIdea } from '@/lib/apiClient';
import { IdeaStatusBadge, ideaTypeLabel } from './SubmitIdeaSection';

type InboxIdea = StudentIdea & { canDecide: boolean };

export function SupervisorIdeasPanel({ onProjectCreated }: { onProjectCreated?: () => void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [ideas, setIdeas] = useState<InboxIdea[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [showHandled, setShowHandled] = useState(false);

  const load = useCallback(async () => {
    try {
      const { ideas } = await apiClient.getIdeaInbox();
      setIdeas(ideas);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ideas');
    } finally {
      setLoaded(true);
    }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState runs after the awaited request
  useEffect(() => { void load(); }, [load]);

  if (!loaded || (ideas.length === 0 && !error)) return null;
  const actionable = ideas.filter((i) => i.canDecide);
  const handled = ideas.filter((i) => !i.canDecide);

  return (
    <section className="mb-6" aria-labelledby="student-ideas-heading">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="student-ideas-heading" className="text-sm font-semibold uppercase tracking-wide text-supervisor-on-surface">
          💡 {he ? 'רעיונות של סטודנטים' : 'Student ideas'}
          {actionable.length > 0 && <span className="ms-2 rounded-full bg-supervisor-primary px-2 py-0.5 text-xs text-supervisor-on-primary">{actionable.length}</span>}
        </h2>
        {handled.length > 0 && (
          <button type="button" onClick={() => setShowHandled((v) => !v)} className="text-xs font-semibold text-supervisor-primary hover:underline">
            {showHandled ? (he ? 'הסתרת רעיונות שטופלו' : 'Hide handled ideas') : (he ? `הצגת רעיונות שטופלו (${handled.length})` : `Show handled ideas (${handled.length})`)}
          </button>
        )}
      </div>
      {error && <p className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
      {actionable.length === 0 && !showHandled && (
        <p className="text-sm text-supervisor-on-surface-variant">{he ? 'אין רעיונות שממתינים להחלטתך.' : 'No ideas waiting for your decision.'}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {[...actionable, ...(showHandled ? handled : [])].map((idea) => (
          <IdeaCard key={idea.id} idea={idea} onChanged={load} onProjectCreated={onProjectCreated} />
        ))}
      </div>
    </section>
  );
}

function IdeaCard({ idea, onChanged, onProjectCreated }: { idea: InboxIdea; onChanged: () => Promise<void>; onProjectCreated?: () => void }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const [mode, setMode] = useState<'none' | 'reject' | 'forward' | 'accept'>('none');
  const [note, setNote] = useState('');
  const [candidates, setCandidates] = useState<IdeaSupervisorOption[] | null>(null);
  const [forwardToId, setForwardToId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const openFile = async () => {
    // Open the tab synchronously so pop-up blockers allow it.
    const win = window.open('', '_blank');
    try {
      const { url } = await apiClient.getIdeaFileUrl(idea.id);
      if (win) win.location.href = url; else window.open(url, '_blank');
    } catch (err) {
      win?.close();
      setError(err instanceof Error ? err.message : 'Failed to open the file');
    }
  };

  const startForward = async () => {
    setMode('forward');
    setError('');
    if (candidates) return;
    try {
      const { supervisors } = await apiClient.getIdeaForwardCandidates(idea.id);
      setCandidates(supervisors);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load supervisors');
    }
  };

  const decide = async (decision: 'accept' | 'reject' | 'forward') => {
    if (decision === 'forward' && !forwardToId) {
      setError(he ? 'יש לבחור למי להעביר.' : 'Choose who to send it to.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiClient.decideIdea(idea.id, { decision, ...(note.trim() ? { note: note.trim() } : {}), ...(decision === 'forward' ? { forwardToId } : {}) });
      setMode('none');
      setNote('');
      await onChanged();
      if (decision === 'accept') onProjectCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const forwardedFrom = [...idea.history].reverse().find((h) => h.action === 'forwarded' && h.toId === idea.currentReviewerId);

  return (
    <article className="rounded-supervisor border border-supervisor-outline-variant bg-supervisor-surface-container-lowest p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-supervisor-on-surface">{idea.studentName}</p>
          {idea.studentEmail && <p className="text-xs text-supervisor-on-surface-variant" dir="ltr">{idea.studentEmail}</p>}
        </div>
        <IdeaStatusBadge status={idea.status} />
      </div>
      <p className="mt-2 text-supervisor-on-surface">
        <span className="font-medium">{idea.title || (he ? '(ללא שם — ייקרא לפי שם הסטודנט/ית)' : '(no name — will be named after the student)')}</span>
        {' · '}{ideaTypeLabel(idea.projectType, lang)}
      </p>
      {idea.canDecide && forwardedFrom && (
        <p className="mt-1 text-xs text-supervisor-on-surface-variant">
          {he ? `הועבר אליך על ידי ${forwardedFrom.byName}` : `Forwarded to you by ${forwardedFrom.byName}`}
          {forwardedFrom.note ? ` — "${forwardedFrom.note}"` : ''}
        </p>
      )}
      {idea.explanation && <p className="mt-2 whitespace-pre-wrap text-supervisor-on-surface-variant">{idea.explanation}</p>}
      {idea.hasFile && (
        <button type="button" onClick={openFile} className="mt-2 text-xs font-semibold text-supervisor-primary hover:underline">
          📄 {idea.fileName || (he ? 'קובץ הרעיון' : 'Idea document')}
        </button>
      )}
      {!idea.canDecide && idea.status === 'pending' && (
        <p className="mt-2 text-xs text-supervisor-on-surface-variant">{he ? `כעת אצל ${idea.currentReviewerName}` : `Now with ${idea.currentReviewerName}`}</p>
      )}

      {error && <p className="mt-2 rounded-md bg-danger-bg px-3 py-2 text-xs text-danger" role="alert">{error}</p>}

      {idea.canDecide && mode === 'none' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => { setMode('accept'); setError(''); }} className="rounded-lg bg-supervisor-primary px-3 py-1.5 text-xs font-semibold text-supervisor-on-primary hover:opacity-90">
            {he ? 'קבלת הרעיון' : 'Accept idea'}
          </button>
          <button type="button" onClick={() => { setMode('reject'); setError(''); }} className="rounded-lg border border-supervisor-outline-variant px-3 py-1.5 text-xs font-semibold text-danger hover:border-danger">
            {he ? 'דחיית הרעיון' : 'Reject idea'}
          </button>
          <button type="button" onClick={startForward} className="rounded-lg border border-supervisor-outline-variant px-3 py-1.5 text-xs font-semibold text-supervisor-on-surface hover:border-supervisor-primary">
            {he ? 'העברה לאיש סגל אחר' : 'Send to another staff member'}
          </button>
        </div>
      )}

      {idea.canDecide && mode !== 'none' && (
        <div className="mt-3 space-y-2 rounded-lg bg-supervisor-surface-container-low p-3">
          {mode === 'accept' && (
            <p className="text-xs text-supervisor-on-surface">
              {he
                ? `ייפתח/תיפתח ${ideaTypeLabel(idea.projectType, lang)} חדש/ה בשם "${idea.title || `${ideaTypeLabel(idea.projectType, lang)} של ${idea.studentName}`}", הסטודנט/ית יירשם/תירשם אליו מיד ואת/ה תהיה/י המנחה.`
                : `A new ${ideaTypeLabel(idea.projectType, lang)} "${idea.title || `${ideaTypeLabel(idea.projectType, lang)} of ${idea.studentName}`}" will be created, the student enrolled in it right away, with you as supervisor.`}
            </p>
          )}
          {mode === 'forward' && (
            <label className="block text-xs font-medium text-supervisor-on-surface">
              {he ? 'להעביר אל' : 'Send to'}
              <select value={forwardToId} onChange={(e) => setForwardToId(e.target.value)} className="mt-1 w-full rounded-lg border border-supervisor-outline-variant bg-transparent px-2 py-1.5 text-sm">
                <option value="">{candidates ? (he ? 'בחירת מנחה…' : 'Choose a supervisor…') : (he ? 'טוען…' : 'Loading…')}</option>
                {(candidates ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{he ? c.nameHe || c.name : c.nameEn || c.name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="block text-xs font-medium text-supervisor-on-surface">
            {mode === 'reject' ? (he ? 'הערה לסטודנט/ית (לא חובה)' : 'Note to the student (optional)')
              : mode === 'forward' ? (he ? 'הערה למנחה (לא חובה)' : 'Note to the supervisor (optional)')
              : (he ? 'הערה (לא חובה)' : 'Note (optional)')}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} className="mt-1 w-full rounded-lg border border-supervisor-outline-variant bg-transparent px-2 py-1.5 text-sm" />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setMode('none'); setError(''); }} disabled={busy} className="rounded-lg border border-supervisor-outline-variant px-3 py-1.5 text-xs font-medium text-supervisor-on-surface">
              {he ? 'ביטול' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => decide(mode)}
              disabled={busy}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60 ${mode === 'reject' ? 'bg-danger text-white' : 'bg-supervisor-primary text-supervisor-on-primary'}`}
            >
              {busy ? '…' : mode === 'accept' ? (he ? 'אישור וקבלה' : 'Confirm & accept') : mode === 'reject' ? (he ? 'דחייה' : 'Reject') : (he ? 'העברה' : 'Send')}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
