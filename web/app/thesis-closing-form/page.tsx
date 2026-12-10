'use client';

// app/thesis-closing-form/page.tsx
// "טופס מעקב בסיום תזה" — Electrical M.Sc. thesis closing form (server:
// services/thesisClosingForm.ts).
//   ?projectId=…  the form: the supervisor fills and signs it once the
//                 thesis's final grade got its final approval; the
//                 administrative coordinator and system admins read it.
//   (no param)    staff: the list of submitted forms in their scope.
// The server enforces who may read or submit; this page only follows it.

import { useCallback, useEffect, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient, type ThesisClosingFormListItem, type ThesisClosingFormView } from '@/lib/apiClient';
import { VALID_ROLES } from '@/lib/roles';
import { ThesisClosingFormPanel } from './ThesisClosingFormPanel';

export default function ThesisClosingFormPage() {
  const { loading: guardLoading, isAllowed } = useRequireRole(VALID_ROLES);
  const { lang } = useLanguage();
  const he = lang === 'he';
  // Read once from window.location (no useSearchParams → no Suspense
  // boundary needed for this static page).
  const [projectId, setProjectId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot read of the URL
    setProjectId(new URLSearchParams(window.location.search).get('projectId'));
  }, []);

  if (guardLoading || !isAllowed || projectId === undefined) {
    return <div className="flex min-h-screen items-center justify-center bg-paper"><p className="text-sm text-muted">…</p></div>;
  }

  return (
    <DashboardShell
      title={he ? 'טופס מעקב בסיום תזה' : 'Thesis Closing Form'}
      subtitle={he ? 'סיכום וסגירת עבודת תזה — הנדסת חשמל, תואר שני' : 'Thesis summary and closing — Electrical Engineering M.Sc.'}
    >
      {projectId ? <FormLoader projectId={projectId} lang={lang} /> : <StaffList lang={lang} />}
    </DashboardShell>
  );
}

function FormLoader({ projectId, lang }: { projectId: string; lang: 'he' | 'en' }) {
  const he = lang === 'he';
  const [view, setView] = useState<ThesisClosingFormView | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await apiClient.getThesisClosingForm(projectId));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : he ? 'הטעינה נכשלה' : 'Failed to load');
    }
  }, [projectId, he]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
    void load();
  }, [load]);

  if (error) return <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  if (!view) return <p className="text-sm text-muted">…</p>;
  if (view.status === 'not_available') {
    return (
      <p className="rounded-md bg-surface px-3 py-2 text-sm text-muted">
        {he
          ? 'הטופס ייפתח לאחר שהרכזת האדמיניסטרטיבית תיתן את האישור הסופי לציון התזה.'
          : "The form opens once the administrative coordinator gives the thesis's final grade its final approval."}
      </p>
    );
  }
  return <ThesisClosingFormPanel view={view} lang={lang} onSubmitted={load} />;
}

function StaffList({ lang }: { lang: 'he' | 'en' }) {
  const he = lang === 'he';
  const [forms, setForms] = useState<ThesisClosingFormListItem[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    apiClient.listThesisClosingForms()
      .then((res) => setForms(res.forms))
      .catch((err) => setError(err instanceof Error ? err.message : he ? 'הטעינה נכשלה' : 'Failed to load'));
  }, [he]);

  if (error) return <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>;
  if (!forms) return <p className="text-sm text-muted">…</p>;

  const q = query.trim().toLowerCase();
  const shown = q
    ? forms.filter((f) => [f.thesisTitle, ...f.studentNames, ...f.supervisorNames].some((s) => s.toLowerCase().includes(q)))
    : forms;

  return (
    <div className="grid gap-3">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={he ? 'חיפוש לפי סטודנט/ית, מנחה או נושא' : 'Search by student, supervisor or title'}
        aria-label={he ? 'חיפוש טפסים' : 'Search forms'}
        className="w-full max-w-md rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink"
      />
      {shown.length === 0 ? (
        <p className="text-sm text-muted">{he ? 'אין טפסי מעקב בסיום תזה שהוגשו.' : 'No thesis closing forms have been submitted.'}</p>
      ) : (
        <ul className="grid gap-2">
          {shown.map((f) => (
            <li key={f.projectId}>
              {/* Plain link (full load): the page reads projectId once on mount. */}
              <a
                href={`/thesis-closing-form?projectId=${encodeURIComponent(f.projectId)}`}
                className="block rounded-xl border border-line bg-surface p-3 hover:border-primary"
              >
                <p className="font-semibold text-ink">{f.thesisTitle || '—'}</p>
                <p className="text-xs text-muted">
                  {f.studentNames.join(', ')} · {he ? 'מנחה' : 'Supervisor'}: {f.supervisorNames.join(', ')}
                  {f.finalGrade != null ? ` · ${he ? 'ציון סופי' : 'Final grade'}: ${f.finalGrade}` : ''}
                  {f.submittedAt ? ` · ${he ? 'הוגש' : 'Submitted'} ${new Date(f.submittedAt).toLocaleDateString(he ? 'he-IL' : 'en-GB')}` : ''}
                </p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
