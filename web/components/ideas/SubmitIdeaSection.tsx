'use client';

// components/ideas/SubmitIdeaSection.tsx
// "Submit new idea" for a student with no project yet (shown above
// BrowseProjects / BrowseSupervisors). Step 1: pick the supervisor to bring
// the idea to. Step 2: name (optional), Final Project / Thesis, optional
// file, explanation. Below the button, the status of the student's ideas.
// Server: controllers/ideaController.ts.

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError, type IdeaSupervisorOption, type StudentIdea } from '@/lib/apiClient';
import { useModalA11y } from '@/hooks/useModalA11y';

const ACCEPTED_FILE_TYPES = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function ideaTypeLabel(type: string, lang: string): string {
  if (type === 'thesis') return lang === 'he' ? 'תזה' : 'Thesis';
  return lang === 'he' ? 'פרויקט גמר' : 'Final Project';
}

export function SubmitIdeaSection() {
  const { lang } = useLanguage();
  const he = lang === 'he';

  const [ideas, setIdeas] = useState<StudentIdea[]>([]);
  const [listError, setListError] = useState('');
  const loadIdeas = useCallback(async () => {
    try {
      const { ideas } = await apiClient.getMyIdeas();
      setIdeas(ideas);
      setListError('');
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Failed to load your ideas');
    }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount; setState runs after the awaited request
  useEffect(() => { void loadIdeas(); }, [loadIdeas]);

  const openIdea = ideas.find((i) => i.status === 'pending' || i.status === 'processing') ?? null;
  // Show the open idea, plus the most recent decided one so a rejection is seen.
  const visibleIdeas = useMemo(() => {
    const decided = ideas.filter((i) => i.status === 'rejected' || i.status === 'accepted').slice(0, 1);
    return [...(openIdea ? [openIdea] : []), ...decided];
  }, [ideas, openIdea]);

  // ── Wizard ──
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [supervisors, setSupervisors] = useState<IdeaSupervisorOption[]>([]);
  const [allowedTypes, setAllowedTypes] = useState<Array<'project' | 'thesis'>>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [title, setTitle] = useState('');
  const [projectType, setProjectType] = useState<'project' | 'thesis' | ''>('');
  const [file, setFile] = useState<File | null>(null);
  const [explanation, setExplanation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    if (submitting) return;
    setOpen(false);
  }, [submitting]);
  useModalA11y(dialogRef, open, close);

  const startWizard = async () => {
    setOpen(true);
    setStep(1);
    setSupervisorId('');
    setTitle('');
    setFile(null);
    setExplanation('');
    setSearch('');
    setFormError('');
    setSuccessMessage('');
    setOptionsLoading(true);
    try {
      const res = await apiClient.getIdeaOptions();
      setSupervisors(res.supervisors);
      setAllowedTypes(res.allowedTypes);
      setProjectType(res.allowedTypes.length === 1 ? res.allowedTypes[0]! : '');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to load supervisors');
    } finally {
      setOptionsLoading(false);
    }
  };

  const filteredSupervisors = useMemo(() => {
    const q = search.trim().toLowerCase();
    // On a thesis-only track, only those who may supervise one.
    const able = allowedTypes.includes('project') ? supervisors : supervisors.filter((s) => s.thesis !== false);
    if (!q) return able;
    return able.filter((s) => [s.name, s.nameHe, s.nameEn].some((n) => n.toLowerCase().includes(q)));
  }, [supervisors, allowedTypes, search]);
  const chosen = supervisors.find((s) => s.id === supervisorId);
  const noThesis = chosen?.thesis === false;
  const chosenName = chosen ? (he ? chosen.nameHe || chosen.name : chosen.nameEn || chosen.name) : '';

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    if (f && f.size > 10 * 1024 * 1024) {
      setFormError(he ? 'הקובץ גדול מהמותר — עד 10MB.' : 'File too large — the limit is 10MB.');
      e.target.value = '';
      return;
    }
    setFormError('');
    setFile(f);
  };

  const submit = async () => {
    setFormError('');
    if (!projectType) {
      setFormError(he ? 'יש לבחור פרויקט גמר או תזה.' : 'Please choose Final Project or Thesis.');
      return;
    }
    if (!file && !explanation.trim()) {
      setFormError(he ? 'יש להעלות קובץ או לכתוב הסבר על הרעיון.' : 'Upload a file or write an explanation of your idea.');
      return;
    }
    setSubmitting(true);
    try {
      let uploaded: { url: string; fileName: string } | null = null;
      if (file) uploaded = await apiClient.uploadIdeaFile(file);
      await apiClient.submitIdea({
        supervisorId,
        title: title.trim(),
        projectType,
        fileUrl: uploaded?.url ?? null,
        fileName: uploaded?.fileName ?? null,
        explanation: explanation.trim(),
      });
      setOpen(false);
      setSuccessMessage(he ? `הרעיון נשלח אל ${chosenName}. תקבל/י הודעה כשתתקבל החלטה.` : `Your idea was sent to ${chosenName}. You'll be notified when a decision is made.`);
      await loadIdeas();
    } catch (err) {
      setFormError(err instanceof ApiError || err instanceof Error ? err.message : 'Failed to submit');
    } finally {
      setSubmitting(false);
    }
  };

  const withdraw = async (ideaId: string) => {
    if (!window.confirm(he ? 'לבטל את הרעיון שהגשת?' : 'Withdraw the idea you submitted?')) return;
    try {
      await apiClient.withdrawIdea(ideaId);
      await loadIdeas();
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Failed to withdraw');
    }
  };

  return (
    <section className="mb-6 rounded-student-lg border border-student-outline-variant bg-student-surface-container-lowest p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-student-on-surface">{he ? 'יש לך רעיון משלך?' : 'Have an idea of your own?'}</h2>
          <p className="mt-0.5 text-sm text-student-on-surface-variant">
            {he
              ? 'הציעו נושא לפרויקט או לתזה למנחה שתבחרו. המנחה יוכל לקבל, לדחות או להעביר לאיש סגל אחר.'
              : 'Propose your own project or thesis topic to a supervisor you choose. They can accept it, reject it, or pass it to another staff member.'}
          </p>
        </div>
        <button
          type="button"
          onClick={startWizard}
          disabled={!!openIdea}
          title={openIdea ? (he ? 'כבר יש לך רעיון שממתין להחלטה' : 'You already have an idea waiting for a decision') : undefined}
          className="shrink-0 rounded-lg bg-student-primary px-4 py-2 text-sm font-semibold text-student-on-primary hover:bg-student-primary-container disabled:opacity-50"
        >
          💡 {he ? 'הגשת רעיון חדש' : 'Submit new idea'}
        </button>
      </div>

      {successMessage && <p className="mt-3 rounded-md bg-[var(--success-bg)] px-3 py-2 text-sm text-[#3F6B4C]" role="status">{successMessage}</p>}
      {listError && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{listError}</p>}

      {visibleIdeas.length > 0 && (
        <ul className="mt-4 space-y-2">
          {visibleIdeas.map((idea) => (
            <li key={idea.id} className="rounded-lg border border-student-outline-variant px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-student-on-surface">
                  {idea.title || (he ? '(ללא שם)' : '(no name)')} · {ideaTypeLabel(idea.projectType, lang)}
                </span>
                <IdeaStatusBadge status={idea.status} />
              </div>
              {(idea.status === 'pending' || idea.status === 'processing') && (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-student-on-surface-variant">
                  <span>
                    {he ? `ממתין להחלטה של ${idea.currentReviewerName}` : `Waiting for ${idea.currentReviewerName} to decide`}
                    {idea.currentReviewerId !== idea.requestedSupervisorId && (he ? ` (הועבר מ־${idea.requestedSupervisorName})` : ` (passed on from ${idea.requestedSupervisorName})`)}
                  </span>
                  {idea.status === 'pending' && (
                    <button type="button" onClick={() => withdraw(idea.id)} className="text-xs font-semibold text-danger hover:underline">
                      {he ? 'ביטול הרעיון' : 'Withdraw'}
                    </button>
                  )}
                </div>
              )}
              {idea.status === 'rejected' && (() => {
                const last = [...idea.history].reverse().find((h) => h.action === 'rejected');
                return (
                  <p className="mt-1 text-student-on-surface-variant">
                    {he ? `נדחה על ידי ${last?.byName ?? ''}.` : `Rejected by ${last?.byName ?? ''}.`}
                    {last?.note ? ` ${he ? 'הערה' : 'Note'}: ${last.note}` : ''}
                  </p>
                );
              })()}
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="submit-idea-title"
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-student-lg bg-student-surface-container-lowest p-6 shadow-lg outline-none"
          >
            <div className="flex items-start justify-between">
              <h2 id="submit-idea-title" className="text-lg font-semibold text-student-on-surface">
                {he ? 'הגשת רעיון חדש' : 'Submit new idea'} <span className="text-sm font-normal text-student-on-surface-variant">({step}/2)</span>
              </h2>
              <button type="button" onClick={close} aria-label={he ? 'סגור' : 'Close'} className="text-student-on-surface-variant hover:text-student-on-surface">✕</button>
            </div>

            {step === 1 && (
              <>
                <p className="mt-1 text-sm text-student-on-surface-variant">
                  {he ? 'לאיזה מנחה להביא את הרעיון? אם יקבל אותו, הוא יהיה המנחה שלך.' : 'Which supervisor do you want to bring your idea to? If they accept it, they become your supervisor.'}
                </p>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={he ? 'חיפוש מנחה…' : 'Search supervisors…'}
                  aria-label={he ? 'חיפוש מנחה' : 'Search supervisors'}
                  className="mt-4 w-full rounded-lg border border-student-outline-variant bg-transparent px-3 py-2 text-sm"
                />
                <div className="mt-3 max-h-72 space-y-1 overflow-y-auto" role="radiogroup" aria-label={he ? 'מנחים' : 'Supervisors'}>
                  {optionsLoading && <p className="text-sm text-student-on-surface-variant">{he ? 'טוען…' : 'Loading…'}</p>}
                  {!optionsLoading && filteredSupervisors.length === 0 && (
                    <p className="text-sm text-student-on-surface-variant">{he ? 'לא נמצאו מנחים בפקולטה ובמגמה שלך.' : 'No supervisors found for your faculty and major.'}</p>
                  )}
                  {filteredSupervisors.map((s) => (
                    <label
                      key={s.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${supervisorId === s.id ? 'border-student-primary bg-student-surface-container-low' : 'border-student-outline-variant'}`}
                    >
                      <input type="radio" name="ideaSupervisor" checked={supervisorId === s.id} onChange={() => { setSupervisorId(s.id); if (s.thesis === false && projectType === 'thesis') setProjectType(''); }} />
                      <span className="text-student-on-surface">{he ? s.nameHe || s.name : s.nameEn || s.name}</span>
                    </label>
                  ))}
                </div>
                {formError && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{formError}</p>}
                <div className="mt-5 flex justify-end gap-2">
                  <button type="button" onClick={close} className="rounded-lg border border-student-outline-variant px-3.5 py-2 text-sm font-medium text-student-on-surface hover:bg-student-surface-container-low">
                    {he ? 'ביטול' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setFormError(''); setStep(2); }}
                    disabled={!supervisorId}
                    className="rounded-lg bg-student-primary px-3.5 py-2 text-sm font-semibold text-student-on-primary hover:bg-student-primary-container disabled:opacity-50"
                  >
                    {he ? 'הבא' : 'Next'}
                  </button>
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <p className="mt-1 text-sm text-student-on-surface-variant">{he ? `נשלח אל: ${chosenName}` : `Sending to: ${chosenName}`}</p>

                <label className="mt-4 block text-sm font-medium text-student-on-surface" htmlFor="idea-title">
                  {he ? 'שם הפרויקט' : 'Project name'}
                </label>
                <input
                  id="idea-title"
                  value={title}
                  maxLength={200}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-student-outline-variant bg-transparent px-3 py-2 text-sm"
                />
                <p className="mt-1 text-xs text-student-on-surface-variant">
                  {he
                    ? 'אפשר להשאיר ריק — אז השם יהיה "פרויקט גמר של <שמך>" או "תזה של <שמך>".'
                    : 'You can leave it blank — it will then be named "Final Project of <your name>" or "Thesis of <your name>".'}
                </p>

                <fieldset className="mt-4">
                  <legend className="mb-1.5 text-sm font-medium text-student-on-surface">{he ? 'פרויקט גמר / תזה *' : 'Final Project / Thesis *'}</legend>
                  <div className="flex gap-4">
                    {(['project', 'thesis'] as const).map((tp) => {
                      const disabled = !allowedTypes.includes(tp) || (tp === 'thesis' && noThesis);
                      return (
                        <label key={tp} className={`flex items-center gap-1.5 text-sm text-student-on-surface ${disabled ? 'opacity-40' : ''}`}>
                          <input type="radio" name="ideaType" checked={projectType === tp} disabled={disabled} onChange={() => setProjectType(tp)} />
                          {ideaTypeLabel(tp, lang)}
                        </label>
                      );
                    })}
                  </div>
                  {allowedTypes.length === 1 && (
                    <p className="mt-1 text-xs text-student-on-surface-variant">
                      {he ? 'המסלול שלך מאפשר רק אפשרות זו.' : 'Your track allows only this option.'}
                    </p>
                  )}
                  {noThesis && allowedTypes.includes('thesis') && (
                    <p className="mt-1 text-xs text-student-on-surface-variant">{he ? 'המנחה שנבחר/ה אינו/ה מנחה תזות.' : 'This supervisor does not supervise theses.'}</p>
                  )}
                </fieldset>

                <p className="mt-4 text-sm font-medium text-student-on-surface">{he ? 'קובץ הרעיון (לא חובה)' : 'Idea document (optional)'}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-3">
                  <input id="idea-file" ref={fileInputRef} type="file" accept={ACCEPTED_FILE_TYPES} onChange={onFile} className="peer sr-only" />
                  <label
                    htmlFor="idea-file"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-student-primary px-3.5 py-2 text-sm font-semibold text-student-primary hover:bg-student-surface-container-low peer-focus-visible:ring-2 peer-focus-visible:ring-student-primary"
                  >
                    📎 {file ? (he ? 'החלפת קובץ' : 'Change file') : (he ? 'בחירת קובץ' : 'Choose file')}
                  </label>
                  {file ? (
                    <span className="flex min-w-0 items-center gap-1.5 text-sm text-student-on-surface">
                      <span className="truncate">📄 {file.name}</span>
                      <button
                        type="button"
                        onClick={() => { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }}
                        aria-label={he ? 'הסרת הקובץ' : 'Remove file'}
                        className="text-student-on-surface-variant hover:text-danger"
                      >
                        ✕
                      </button>
                    </span>
                  ) : (
                    <span className="text-sm text-student-on-surface-variant">{he ? 'לא נבחר קובץ' : 'No file chosen'}</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-student-on-surface-variant">PDF / Word, {he ? 'עד' : 'up to'} 10MB</p>

                <label className="mt-4 block text-sm font-medium text-student-on-surface" htmlFor="idea-explanation">
                  {he ? 'הסבר על הרעיון' : 'Explanation'}{!file ? ' *' : ''}
                </label>
                <textarea
                  id="idea-explanation"
                  value={explanation}
                  maxLength={5000}
                  rows={5}
                  onChange={(e) => setExplanation(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-student-outline-variant bg-transparent px-3 py-2 text-sm"
                />
                <p className="mt-1 text-xs text-student-on-surface-variant">
                  {he ? 'חובה אם לא צירפת קובץ.' : 'Required if you did not attach a file.'}
                </p>

                {formError && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{formError}</p>}
                <div className="mt-5 flex justify-between gap-2">
                  <button type="button" onClick={() => setStep(1)} disabled={submitting} className="rounded-lg border border-student-outline-variant px-3.5 py-2 text-sm font-medium text-student-on-surface hover:bg-student-surface-container-low">
                    {he ? 'חזרה' : 'Back'}
                  </button>
                  <button
                    type="button"
                    onClick={submit}
                    disabled={submitting}
                    className="rounded-lg bg-student-primary px-3.5 py-2 text-sm font-semibold text-student-on-primary hover:bg-student-primary-container disabled:opacity-60"
                  >
                    {submitting ? '…' : he ? 'שליחה' : 'Submit'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function IdeaStatusBadge({ status }: { status: StudentIdea['status'] }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const map: Record<StudentIdea['status'], { he: string; en: string; cls: string }> = {
    pending: { he: 'ממתין להחלטה', en: 'Waiting for decision', cls: 'bg-amber-100 text-amber-800' },
    processing: { he: 'בטיפול', en: 'Processing', cls: 'bg-amber-100 text-amber-800' },
    accepted: { he: 'התקבל', en: 'Accepted', cls: 'bg-green-100 text-green-800' },
    rejected: { he: 'נדחה', en: 'Rejected', cls: 'bg-red-100 text-red-800' },
    withdrawn: { he: 'בוטל', en: 'Withdrawn', cls: 'bg-gray-100 text-gray-700' },
    closed: { he: 'נסגר', en: 'Closed', cls: 'bg-gray-100 text-gray-700' },
  };
  const m = map[status];
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${m.cls}`}>{he ? m.he : m.en}</span>;
}
