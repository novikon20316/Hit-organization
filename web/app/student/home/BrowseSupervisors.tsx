'use client';

// app/student/home/BrowseSupervisors.tsx
// Shown instead of BrowseProjects when the student's faculty+degree's
// approved workflow-template configured firstStepMode: 'choose_supervisor'
// (see useStudentData.ts, server's workflowTemplates.ts's
// resolveFirstStepMode). Supervisor-grouped view of the same eligible-project
// data BrowseProjects shows flat — the student still ends up applying to (or
// being enrolled in) one of the supervisor's existing projects, just
// discovered this way instead.

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, ApiError } from '@/lib/apiClient';
import { formatPrerequisite, missingPrerequisitesNote, normalizePrerequisites, type CompletedCourse, type PrerequisiteSpec } from '@/lib/prerequisites';
import { ApplicationStatusCard } from './ApplicationStatusCard';
import { useModalA11y } from '@/hooks/useModalA11y';
import type { DegreeType, PendingApplication } from './types';
import { InfoTooltip } from '@/components/InfoTooltip';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { APPLY_PROJECT_FIELD_GUIDE, APPLY_PROJECT_GUIDE_KEY } from './fieldGuide';
import { translateApplyError } from '@/lib/applyErrorMessages';

function applyGuideEntry(key: string) {
  return APPLY_PROJECT_FIELD_GUIDE.find((s) => s.key === key)!;
}

interface BrowseSupervisorProject {
  id: string;
  titleHe: string;
  titleEn: string;
  descriptionHe: string;
  descriptionEn: string;
  projectTypes: string[];
  major: string | null;
  remainingCapacity: number;
  prerequisites?: PrerequisiteSpec[];
  requiredSkills?: string[];
}

interface BrowseSupervisorEntry {
  supervisorId: string;
  supervisorName: string;
  projects: BrowseSupervisorProject[];
}

interface BrowseSupervisorsProps {
  studentFaculty: string;
  studentDegree: DegreeType;
  // The one track this student may actually apply under (their trackPolicy
  // is fixed — see lib/studentTrack.ts) — used to restrict the track picker
  // below to a choice the server will actually accept.
  studentEffectiveTrack: 'project' | 'thesis';
  pendingApplications: PendingApplication[];
  completedCourses?: CompletedCourse[];
  supervisorSelectionRequiresApproval: boolean;
  onApplicationsChanged: () => void;
}

export function BrowseSupervisors({ studentFaculty, studentDegree, studentEffectiveTrack, pendingApplications, completedCourses = [], supervisorSelectionRequiresApproval, onApplicationsChanged }: BrowseSupervisorsProps) {
  const { lang, t } = useLanguage();
  const appliedProjectIds = useMemo(() => pendingApplications.map((a) => a.projectId), [pendingApplications]);

  // Someone joining directly attaches no gradesheet, so the note leaves that part out.
  const missingNote = (p: BrowseSupervisorProject) =>
    missingPrerequisitesNote(p.prerequisites, completedCourses, lang, supervisorSelectionRequiresApproval);

  const [supervisors, setSupervisors] = useState<BrowseSupervisorEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [expandedSupervisorId, setExpandedSupervisorId] = useState<string | null>(null);

  // Apply modal (approval-required path) — same shape as BrowseProjects.tsx's.
  const [applyTarget, setApplyTarget] = useState<{ supervisorId: string; project: BrowseSupervisorProject } | null>(null);
  const [coverNote, setCoverNote] = useState('');
  const [transcriptFile, setTranscriptFile] = useState<File | null>(null);
  const [cvFile, setCvFile] = useState<File | null>(null);
  const [lastTranscriptUrl, setLastTranscriptUrl] = useState('');
  const [lastCvUrl, setLastCvUrl] = useState('');
  // L8: what "View file" opens — a protected stored URL doesn't open on its own.
  const [lastViewUrls, setLastViewUrls] = useState<{ transcript: string; cv: string }>({ transcript: '', cv: '' });
  const [selectedProjectType, setSelectedProjectType] = useState<'project' | 'thesis' | ''>('');
  const [submitting, setSubmitting] = useState(false);
  const [applyMessage, setApplyMessage] = useState<{ text: string; ok: boolean } | null>(null);

  // Direct-join confirm (no-approval path).
  const [joinTarget, setJoinTarget] = useState<BrowseSupervisorProject | null>(null);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState('');

  const applyDialogRef = useRef<HTMLDivElement>(null);
  const joinDialogRef = useRef<HTMLDivElement>(null);

  const fetchSupervisors = () => {
    setLoading(true);
    setLoadError('');
    apiClient
      .getBrowseSupervisors()
      .then((res) => setSupervisors(res.supervisors ?? []))
      .catch(() => setLoadError(lang === 'he' ? 'טעינת המנחים נכשלה' : 'Failed to load supervisors'))
      .finally(() => setLoading(false));
  };

  // Re-runs fetchSupervisors (the REST aggregation — supervisor grouping,
  // remaining capacity, major/track eligibility) whenever a project matching
  // this student's faculty+degree changes, instead of only on mount. Same
  // query shape as getBrowseSupervisors (studentController.ts) and as
  // useStudentData.ts's browse-projects listener for the flat (non-
  // supervisor-grouped) BrowseProjects screen — this is the one first-step
  // mode ('choose_supervisor') that screen doesn't cover. The listener is
  // used purely as a change signal; onSnapshot's own first callback (fired
  // immediately with the current matching docs) doubles as the initial load,
  // so there's no separate fetch-on-mount effect.
  useEffect(() => {
    if (!studentFaculty || !studentDegree) return;
    const q = query(
      collection(db, 'projects'),
      where('status', '==', 'active'),
      where('facultyId', '==', studentFaculty),
      where('degreeTypes', 'array-contains', studentDegree)
    );
    const unsub = onSnapshot(
      q,
      () => fetchSupervisors(),
      (err) => {
        if ((err as { code?: string }).code === 'permission-denied') return;
      }
    );
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchSupervisors is redefined every render but behaviorally stable; only faculty/degree should resubscribe
  }, [studentFaculty, studentDegree]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    if (!q) return supervisors;
    return supervisors
      .map((s) => ({
        ...s,
        projects: s.projects.filter(
          (p) =>
            s.supervisorName.toLowerCase().includes(q) ||
            (lang === 'he' ? p.titleHe : p.titleEn)?.toLowerCase().includes(q)
        ),
      }))
      .filter((s) => s.projects.length > 0 || s.supervisorName.toLowerCase().includes(q));
  }, [supervisors, search, lang]);

  const projectTypeLabel = (tp: string) => (tp === 'project' ? (lang === 'he' ? 'פרויקט' : 'Project') : lang === 'he' ? 'תזה' : 'Thesis');

  const openApply = (supervisorId: string, project: BrowseSupervisorProject) => {
    setApplyTarget({ supervisorId, project });
    // The track picker below only ever offers this student's own
    // studentEffectiveTrack — auto-select it whenever the project offers it
    // (the browse-supervisors endpoint already only returns projects that
    // do), falling back to the single-type case for a project with just one.
    setSelectedProjectType(
      project.projectTypes.includes(studentEffectiveTrack)
        ? studentEffectiveTrack
        : project.projectTypes.length === 1
          ? (project.projectTypes[0] as 'project' | 'thesis')
          : ''
    );
    setApplyMessage(null);
    setCoverNote('');
    setTranscriptFile(null);
    setCvFile(null);
    setLastTranscriptUrl('');
    setLastCvUrl('');
    apiClient
      .getLastUploadedFiles()
      .then(({ transcriptUrl, cvUrl, transcriptViewUrl, cvViewUrl }) => {
        setLastTranscriptUrl(transcriptUrl);
        setLastCvUrl(cvUrl);
        setLastViewUrls({ transcript: transcriptViewUrl || transcriptUrl, cv: cvViewUrl || cvUrl });
      })
      .catch(() => {});
  };

  const closeApply = () => {
    setApplyTarget(null);
    setApplyMessage(null);
  };

  useModalA11y(applyDialogRef, !!applyTarget, closeApply);
  useModalA11y(joinDialogRef, !!joinTarget, () => setJoinTarget(null));

  const handleApply = async () => {
    if (!applyTarget || (!transcriptFile && !lastTranscriptUrl) || (!cvFile && !lastCvUrl)) {
      setApplyMessage({ text: lang === 'he' ? 'אנא העלה גיליון ציונים וקורות חיים' : 'Please upload transcript and CV', ok: false });
      return;
    }
    if (applyTarget.project.projectTypes.length > 1 && !selectedProjectType) {
      setApplyMessage({ text: lang === 'he' ? 'פרויקט זה מציע יותר ממסלול אחד — יש לבחור מסלול' : 'This project offers more than one track — please choose one', ok: false });
      return;
    }
    setSubmitting(true);
    setApplyMessage(null);
    try {
      const [transcriptUrl, cvUrl] = await Promise.all([
        transcriptFile ? apiClient.uploadApplicationDocument(transcriptFile) : Promise.resolve(lastTranscriptUrl),
        cvFile ? apiClient.uploadApplicationDocument(cvFile) : Promise.resolve(lastCvUrl),
      ]);
      await apiClient.applyToProject({
        projectId: applyTarget.project.id,
        transcriptUrl,
        cvUrl,
        notes: coverNote,
        ...(selectedProjectType ? { selectedProjectType } : {}),
      });
      setApplyMessage({ text: `✅ ${lang === 'he' ? 'המועמדות הוגשה בהצלחה' : 'Application submitted successfully'}`, ok: true });
      onApplicationsChanged();
      setTimeout(closeApply, 1500);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setApplyMessage({ text: lang === 'he' ? '⚠️ כבר הגשת מועמדות לפרויקט זה' : '⚠️ You already applied to this project', ok: false });
      } else {
        setApplyMessage({ text: translateApplyError(e instanceof ApiError ? e.message : undefined, lang), ok: false });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinDirect = async () => {
    if (!joinTarget) return;
    setJoining(true);
    setJoinError('');
    try {
      await apiClient.joinProjectDirect(joinTarget.id);
      setJoinTarget(null);
      onApplicationsChanged();
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : lang === 'he' ? 'ההצטרפות נכשלה' : 'Failed to join');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div>
      {pendingApplications.length > 0 && (
        <div className="mb-4">
          <p className="mb-2 text-sm font-semibold text-student-on-surface">
            {lang === 'he' ? 'הבקשות שלי' : 'My Applications'} ({pendingApplications.length})
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {pendingApplications.map((app) => (
              <ApplicationStatusCard key={app.id} application={app} onWithdrawn={onApplicationsChanged} />
            ))}
          </div>
        </div>
      )}

      <p className="mb-2 text-xs text-student-on-surface-variant">
        {lang === 'he'
          ? 'בחר/י מנחה כדי לראות את הפרויקטים/תזות הפתוחים שלו/שלה.'
          : 'Choose a supervisor to see their open projects/theses.'}
      </p>

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={lang === 'he' ? 'חיפוש לפי שם מנחה או פרויקט...' : 'Search by supervisor or project name...'}
        className="w-full max-w-sm rounded-lg border border-student-outline-variant bg-student-surface-container-lowest px-3.5 py-2 text-sm text-student-on-surface focus:border-student-primary focus:outline-none"
      />

      {loading ? (
        <p className="mt-4 text-sm text-student-on-surface-variant">{t('loading')}</p>
      ) : loadError ? (
        <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>
      ) : (
        <>
          <p className="mt-3 text-xs text-student-on-surface-variant">
            {filtered.length} {lang === 'he' ? 'מנחים' : 'supervisors'}
          </p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {filtered.length === 0 && <p className="text-sm text-student-on-surface-variant">{lang === 'he' ? '📭 לא נמצאו מנחים' : '📭 No supervisors found'}</p>}
            {filtered.map((s) => {
              const isExpanded = expandedSupervisorId === s.supervisorId;
              return (
                <div key={s.supervisorId} className="rounded-student-lg border border-student-outline-variant bg-student-surface-container-lowest p-4">
                  <button
                    type="button"
                    onClick={() => setExpandedSupervisorId(isExpanded ? null : s.supervisorId)}
                    className="flex w-full items-center justify-between text-start"
                  >
                    <div>
                      <p className="text-sm font-semibold text-student-on-surface">👨‍🏫 {s.supervisorName}</p>
                      <p className="mt-1 text-xs text-student-on-surface-variant">
                        {s.projects.length} {lang === 'he' ? 'פרויקטים/תזות פתוחים' : 'open projects/theses'}
                      </p>
                    </div>
                    <span className="text-xs text-student-on-surface-variant">{isExpanded ? '▲' : '▼'}</span>
                  </button>

                  {isExpanded && (
                    <div className="mt-3 grid gap-2 border-t border-student-outline-variant pt-3">
                      {s.projects.map((p) => {
                        const alreadyApplied = appliedProjectIds.includes(p.id);
                        return (
                          <div key={p.id} className="rounded-lg border border-student-outline-variant bg-student-surface-container-low p-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {p.projectTypes.map((tp) => (
                                <span key={tp} className="rounded-full bg-student-surface-container-lowest px-2 py-0.5 text-xs font-medium text-student-on-surface">
                                  {projectTypeLabel(tp)}
                                </span>
                              ))}
                            </div>
                            <p className="mt-1.5 text-sm font-medium text-student-on-surface">{lang === 'he' ? p.titleHe : p.titleEn}</p>
                            <p className="mt-1 text-xs text-student-on-surface-variant">{lang === 'he' ? p.descriptionHe : p.descriptionEn}</p>
                            <p className="mt-1 text-xs text-student-on-surface-variant">
                              👥 {lang === 'he' ? 'מקומות פנויים:' : 'Open seats:'} {p.remainingCapacity}
                            </p>
                            {normalizePrerequisites(p.prerequisites).length > 0 && (
                              <p className="mt-1 text-xs text-student-on-surface-variant">
                                📚 {lang === 'he' ? 'דרישות קדם:' : 'Prerequisites:'}{' '}
                                {normalizePrerequisites(p.prerequisites).map((pr) => formatPrerequisite(pr, lang)).join(', ')}
                              </p>
                            )}
                            {(p.requiredSkills ?? []).length > 0 && (
                              <p className="mt-1 text-xs text-student-on-surface-variant">
                                🛠️ {lang === 'he' ? 'כישורים נדרשים:' : 'Required skills:'} {(p.requiredSkills ?? []).join(', ')}
                              </p>
                            )}
                            {!alreadyApplied && missingNote(p) && (
                              <p className="mt-2 rounded-student bg-amber-100 px-3 py-2 text-xs text-amber-900">⚠️ {missingNote(p)}</p>
                            )}

                            {alreadyApplied ? (
                              <span className="mt-2 inline-block rounded-lg bg-[#F59E0B] px-3 py-2 text-center text-xs font-semibold text-white">
                                {lang === 'he' ? '✓ בקשה נשלחה' : '✓ Sent Application'}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  supervisorSelectionRequiresApproval
                                    ? openApply(s.supervisorId, p)
                                    : setJoinTarget(p)
                                }
                                className="mt-2 rounded-lg bg-student-primary px-3 py-2 text-xs font-semibold text-student-on-primary hover:bg-student-primary-container"
                              >
                                {supervisorSelectionRequiresApproval
                                  ? lang === 'he' ? 'הגש מועמדות' : 'Apply'
                                  : lang === 'he' ? 'הצטרף/י' : 'Join'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {applyTarget && (
        <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
          <div
            ref={applyDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-student-lg bg-student-surface-container-lowest p-6 shadow-lg outline-none"
          >
            <FieldGuideOverlay
              guideKey={APPLY_PROJECT_GUIDE_KEY}
              steps={APPLY_PROJECT_FIELD_GUIDE.filter((s) => s.key !== 'track' || applyTarget.project.projectTypes.length > 1)}
            />
            <div className="flex items-start justify-between">
              <h2 className="text-lg font-semibold text-student-on-surface">{lang === 'he' ? 'הגשת מועמדות' : 'Apply to Project'}</h2>
              <button type="button" onClick={closeApply} aria-label={lang === 'he' ? 'סגור' : 'Close'} className="text-student-on-surface-variant hover:text-student-on-surface">
                ✕
              </button>
            </div>
            <p className="mt-1 text-sm text-student-on-surface-variant">{lang === 'he' ? applyTarget.project.titleHe : applyTarget.project.titleEn}</p>
            {missingNote(applyTarget.project) && (
              <p className="mt-3 rounded-student bg-amber-100 px-3 py-2 text-xs text-amber-900">⚠️ {missingNote(applyTarget.project)}</p>
            )}

            {applyTarget.project.projectTypes.length > 1 && (
              <div data-field-guide-id="track" className="mt-4">
                <span className="mb-1.5 block text-sm font-medium text-student-on-surface">
                  {lang === 'he' ? 'מסלול *' : 'Track *'}
                  <InfoTooltip text={applyGuideEntry('track').description} />
                </span>
                <div className="flex gap-3">
                  {applyTarget.project.projectTypes.map((tp) => {
                    // Only studentEffectiveTrack is actually selectable — a
                    // student's track is fixed by their trackPolicy
                    // (lib/studentTrack.ts), so the other option is shown
                    // (for context on what the project offers) but disabled
                    // rather than a real choice the server would reject.
                    const disabled = tp !== studentEffectiveTrack;
                    return (
                      <label key={tp} className={`flex items-center gap-1.5 text-sm text-student-on-surface ${disabled ? 'opacity-40' : ''}`}>
                        <input
                          type="radio"
                          name="applyProjectType"
                          checked={selectedProjectType === tp}
                          disabled={disabled}
                          onChange={() => setSelectedProjectType(tp as 'project' | 'thesis')}
                          className="h-4 w-4"
                        />
                        {projectTypeLabel(tp)}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1 text-[11px] text-student-on-surface-variant">
                  {lang === 'he' ? 'המסלול נקבע לפי הגדרות התואר שלך' : "The track is fixed by your degree's settings"}
                </p>
              </div>
            )}

            <label data-field-guide-id="coverNote" className="mt-4 block">
              <span className="mb-1.5 block text-sm font-medium text-student-on-surface">
                {lang === 'he' ? 'הודעה למנחה (אופציונלי)' : 'Cover note (optional)'}
                <InfoTooltip text={applyGuideEntry('coverNote').description} />
              </span>
              <textarea
                rows={4}
                value={coverNote}
                onChange={(e) => setCoverNote(e.target.value)}
                className="w-full rounded-lg border border-student-outline-variant bg-student-surface-container-low px-3 py-2 text-sm text-student-on-surface focus:border-student-primary focus:bg-student-surface-container-lowest focus:outline-none"
              />
            </label>

            <div data-field-guide-id="transcript">
              <FileField
                label={`${lang === 'he' ? 'גיליון ציונים' : 'Transcript'} *`}
                file={transcriptFile}
                onChange={setTranscriptFile}
                lang={lang}
                reuseUrl={lastTranscriptUrl}
                reuseViewUrl={lastViewUrls.transcript}
                onClearReuse={() => setLastTranscriptUrl('')}
                info={applyGuideEntry('transcript').description}
              />
            </div>
            <div data-field-guide-id="cv">
              <FileField
                label={`${lang === 'he' ? 'קורות חיים' : 'CV'} *`}
                file={cvFile}
                onChange={setCvFile}
                lang={lang}
                reuseUrl={lastCvUrl}
                reuseViewUrl={lastViewUrls.cv}
                onClearReuse={() => setLastCvUrl('')}
                info={applyGuideEntry('cv').description}
              />
            </div>

            {applyMessage && (
              <p
                className={`mt-4 rounded-md px-3 py-2 text-sm ${applyMessage.ok ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'}`}
                role={applyMessage.ok ? 'status' : 'alert'}
              >
                {applyMessage.text}
              </p>
            )}

            <button
              type="button"
              onClick={handleApply}
              disabled={submitting}
              className="mt-4 w-full rounded-lg bg-student-primary py-2.5 text-sm font-semibold text-student-on-primary hover:bg-student-primary-container disabled:opacity-60"
            >
              {submitting ? '…' : t('submit')}
            </button>
          </div>
        </div>
      )}

      {joinTarget && (
        <div className="fixed inset-0 z-50 flex items-center-safe justify-center overflow-y-auto bg-black/40 p-4">
          <div
            ref={joinDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-student-lg bg-student-surface-container-lowest p-5 shadow-lg outline-none"
          >
            <h2 className="text-base font-semibold text-student-on-surface">{lang === 'he' ? 'הצטרפות לפרויקט' : 'Join Project'}</h2>
            <p className="mt-2 text-sm text-student-on-surface-variant">
              {lang === 'he'
                ? `האם להצטרף ל"${joinTarget.titleHe}"? הצטרפות זו מיידית וללא צורך באישור.`
                : `Join "${joinTarget.titleEn}"? This enrolls you immediately, no approval needed.`}
            </p>
            {missingNote(joinTarget) && (
              <p className="mt-3 rounded-student bg-amber-100 px-3 py-2 text-xs text-amber-900">⚠️ {missingNote(joinTarget)}</p>
            )}
            {joinError && <p className="mt-3 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{joinError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setJoinTarget(null)}
                disabled={joining}
                className="rounded-lg border border-student-outline-variant px-3.5 py-2 text-sm font-medium text-student-on-surface hover:bg-student-surface-container-low"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleJoinDirect}
                disabled={joining}
                className="rounded-lg bg-student-primary px-3.5 py-2 text-sm font-semibold text-student-on-primary hover:bg-student-primary-container disabled:opacity-60"
              >
                {joining ? '…' : lang === 'he' ? 'הצטרף/י' : 'Join'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

function FileField({
  label,
  file,
  onChange,
  lang,
  reuseUrl,
  reuseViewUrl,
  onClearReuse,
  info,
}: {
  label: string;
  file: File | null;
  onChange: (f: File | null) => void;
  lang: 'he' | 'en';
  reuseUrl?: string;
  reuseViewUrl?: string;
  onClearReuse?: () => void;
  info?: { he: string; en: string };
}) {
  const [error, setError] = useState(false);
  const reusing = !file && !!reuseUrl;

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] ?? null;
    if (picked && !isPdfFile(picked)) {
      setError(true);
      onChange(null);
      e.target.value = '';
      return;
    }
    setError(false);
    onChange(picked);
  };

  return (
    <label className="relative mt-4 block">
      <span className="mb-1.5 block text-sm font-medium text-student-on-surface">
        {label}
        {info && <InfoTooltip text={info} />}
      </span>
      <div className="relative flex items-center justify-between overflow-hidden rounded-lg border border-dashed border-student-outline-variant bg-student-surface-container-low px-3 py-2.5 text-sm">
        <span className={file || reusing ? 'text-success' : 'text-student-on-surface-variant'}>
          {file
            ? `✓ ${file.name}`
            : reusing
              ? `✓ ${lang === 'he' ? 'נעשה שימוש בקובץ שהגשת לאחרונה' : 'Using the file from your last application'}`
              : `📄 ${lang === 'he' ? 'לחץ להעלאה' : 'Tap to upload'}`}
        </span>
        <input
          type="file"
          accept="application/pdf"
          onChange={handleChange}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>
      {reusing && (
        <div className="mt-1 flex items-center gap-3 text-xs">
          <a href={reuseViewUrl || reuseUrl} target="_blank" rel="noopener noreferrer" className="text-student-primary hover:underline">
            {lang === 'he' ? 'צפייה בקובץ' : 'View file'}
          </a>
          <span className="text-student-on-surface-variant">{lang === 'he' ? 'לחץ למעלה כדי להחליף' : 'Click above to replace it'}</span>
          <button type="button" onClick={onClearReuse} className="text-danger hover:opacity-70">
            {lang === 'he' ? 'הסר' : 'Remove'}
          </button>
        </div>
      )}
      {error && (
        <p className="mt-1 text-xs text-danger" role="alert">{lang === 'he' ? 'ניתן להעלות קובצי PDF בלבד' : 'Only PDF files can be uploaded'}</p>
      )}
    </label>
  );
}
