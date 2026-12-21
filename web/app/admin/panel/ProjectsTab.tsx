'use client';

// app/admin/panel/ProjectsTab.tsx
// Ported from the `activeTab === 'projects'` section of mobile's panel.tsx.

import { Select } from '@/components/ui/Select';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { VALID_FACULTY_IDS } from '@/lib/roles';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { NewProjectModal } from './NewProjectModal';
import { AddStudentToProjectModal } from './AddStudentToProjectModal';
import { ScheduleDefenseModal } from './ScheduleDefenseModal';
import { isCompletedStatus } from '@/components/MilestoneTimeline';
import type { MilestoneStatus } from '@/app/student/home/types';
import type { AdminMilestoneRecord, AdminProjectRecord, AdminUserRecord } from './types';
import { supervisorsText, yearSemesterText } from '@/lib/projectCardInfo';

const DISPLAYED_FACULTIES = VALID_FACULTY_IDS.filter((id) => id !== 'all');

interface ProjectsTabProps {
  projects: AdminProjectRecord[];
  milestones: AdminMilestoneRecord[];
  users: AdminUserRecord[];
  onChanged: () => void;
}

export function ProjectsTab({ projects, milestones, users, onChanged }: ProjectsTabProps) {
  const { lang } = useLanguage();
  const [statusFilter, setStatusFilter] = useState('all');
  const [facultyFilter, setFacultyFilter] = useState('all');
  const [showNewProject, setShowNewProject] = useState(false);
  const [addStudentProject, setAddStudentProject] = useState<AdminProjectRecord | null>(null);
  const [defenseProject, setDefenseProject] = useState<AdminProjectRecord | null>(null);
  const [deletingProject, setDeletingProject] = useState<AdminProjectRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const statusOk = statusFilter === 'all' || p.status === statusFilter;
      const facultyOk = facultyFilter === 'all' || p.facultyId === facultyFilter;
      return statusOk && facultyOk;
    });
  }, [projects, statusFilter, facultyFilter]);

  // Same completed/total count the project's milestones page shows in its
  // "Project Progress" bar (components/MilestoneTimeline.tsx) — the dashboard
  // summary already carries every milestone, so no extra request.
  const progressByProject = useMemo(() => {
    const map: Record<string, { completed: number; total: number }> = {};
    for (const m of milestones) {
      const entry = (map[m.projectId] ??= { completed: 0, total: 0 });
      entry.total += 1;
      if (isCompletedStatus(m.status as MilestoneStatus)) entry.completed += 1;
    }
    return map;
  }, [milestones]);

  const statusOptions = useMemo(() => {
    const set = new Set(projects.map((p) => p.status).filter(Boolean));
    return Array.from(set);
  }, [projects]);

  const handleDelete = async () => {
    if (!deletingProject) return;
    setDeleting(true);
    setError('');
    try {
      await apiClient.deleteAdminProject(deletingProject.id);
      setDeletingProject(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : lang === 'he' ? 'מחיקת הפרויקט נכשלה' : 'Failed to delete project');
      setDeletingProject(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={selectCls}>
          <option value="all">{lang === 'he' ? 'כל הסטטוסים' : 'All statuses'}</option>
          {statusOptions.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className={selectCls}>
          <option value="all">{lang === 'he' ? 'כל הפקולטות' : 'All faculties'}</option>
          {DISPLAYED_FACULTIES.map((id) => (
            <option key={id} value={id}>
              {facultyLabel(id, lang)}
            </option>
          ))}
        </Select>
      </div>

      {error && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

      <div className="grid gap-3 pb-20 sm:grid-cols-2">
        {filteredProjects.map((p) => {
          const color = getFacultyColor(p.facultyId);
          const title = lang === 'he' ? p.titleHe : p.titleEn;
          const isActive = p.status.toLowerCase().includes('active');
          const { completed, total } = progressByProject[p.id] ?? { completed: 0, total: 0 };
          const percent = total ? Math.round((completed / total) * 100) : 0;
          // LRI…PDI isolates the count so Hebrew's RTL run doesn't reorder
          // "0 / 4" into "4 / 0".
          const progressLabel = total
            ? lang === 'he'
              ? `${percent}% · \u2066${completed} / ${total}\u2069 אבני דרך הושלמו`
              : `${percent}% · ${completed} / ${total} milestones completed`
            : lang === 'he'
              ? 'עדיין אין אבני דרך'
              : 'No milestones yet';
          return (
            <div
              key={p.id}
              className="role-rail rounded-admin-lg border border-admin-outline-variant bg-admin-surface-container-lowest p-4"
              style={{ '--rail-color': color } as React.CSSProperties}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${color}1F`, color }}>
                  {facultyLabel(p.facultyId as FacultyId, lang)}
                </span>
                <span
                  className={`rounded-admin px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    isActive ? 'bg-[#10b981]/10 text-[#10b981]' : 'bg-admin-surface-container-high text-admin-on-surface-variant'
                  }`}
                >
                  {p.status}
                </span>
              </div>

              <Link
                href={`/admin/projects/${p.id}/milestones`}
                className="mt-2 block text-sm font-semibold text-admin-on-surface hover:text-admin-primary hover:underline"
              >
                {title || '—'}
              </Link>

              <div className="mt-2 grid gap-1">
                <p className="text-xs text-admin-on-surface-variant">
                  {supervisorsText(p.supervisorNames, p.supervisorName === 'Unassigned' ? null : p.supervisorName, lang)}
                </p>
                <p className="text-xs text-admin-on-surface-variant">{yearSemesterText(p.academicYear, p.semester, lang)}</p>
                <p className="text-xs text-admin-on-surface-variant">
                  👥 {p.enrolledStudentIds?.length ?? 0} {lang === 'he' ? 'סטודנטים' : 'students'}
                  {p.enrolledStudentNames?.length ? `: ${p.enrolledStudentNames.join(', ')}` : ''}
                </p>
              </div>

              {/* Hover (or keyboard focus) reveals the exact percentage. */}
              <div
                className="group relative mt-3 py-1 outline-none"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label={progressLabel}
                tabIndex={0}
              >
                <div className="h-2 overflow-hidden rounded-full bg-admin-surface-container-high">
                  <div className="h-full rounded-full transition-all duration-500 ease-out" style={{ width: `${percent}%`, backgroundColor: color }} />
                </div>
                <span
                  className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-admin bg-admin-on-surface px-2 py-1 text-[11px] font-medium text-admin-surface-container-lowest opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  dir={lang === 'he' ? 'rtl' : 'ltr'}
                >
                  {progressLabel}
                </span>
              </div>

              <div className="mt-3 grid gap-1.5 border-t border-admin-outline-variant pt-3">
                <button
                  type="button"
                  onClick={() => setAddStudentProject(p)}
                  className="rounded-admin border border-admin-outline-variant px-3 py-1.5 text-xs font-medium text-admin-on-surface hover:border-admin-primary hover:text-admin-primary"
                >
                  👤➕ {lang === 'he' ? 'הוסף סטודנט' : 'Add Student'}
                </button>
                <button
                  type="button"
                  onClick={() => setDefenseProject(p)}
                  className="rounded-admin border border-admin-outline-variant px-3 py-1.5 text-xs font-medium text-admin-on-surface hover:border-admin-primary hover:text-admin-primary"
                >
                  🛡 {lang === 'he' ? 'תאם הגנה' : 'Schedule Defense'}
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingProject(p)}
                  className="rounded-admin border border-danger px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger-bg"
                >
                  🗑️ {lang === 'he' ? 'מחק' : 'Erase'}
                </button>
              </div>
            </div>
          );
        })}
        {filteredProjects.length === 0 && (
          <p className="text-sm text-admin-on-surface-variant">{lang === 'he' ? 'אין פרויקטים להצגה' : 'No projects to display'}</p>
        )}
      </div>

      <NewProjectModal open={showNewProject} onClose={() => setShowNewProject(false)} onCreated={onChanged} />
      {addStudentProject && (
        <AddStudentToProjectModal
          key={addStudentProject.id}
          project={addStudentProject}
          users={users}
          onClose={() => setAddStudentProject(null)}
          onEnrolled={onChanged}
        />
      )}
      {defenseProject && (
        <ScheduleDefenseModal key={defenseProject.id} project={defenseProject} onClose={() => setDefenseProject(null)} onSaved={onChanged} />
      )}

      <ConfirmDialog
        open={!!deletingProject}
        title={lang === 'he' ? 'העברת פרויקט לארכיון' : 'Archive Project'}
        message={lang === 'he' ? 'הפרויקט יועבר לארכיון וניתן יהיה לשחזרו בכל עת.' : 'The project will be moved to the archive and can be restored at any time.'}
        confirmLabel={lang === 'he' ? 'העבר לארכיון' : 'Archive'}
        cancelLabel={lang === 'he' ? 'ביטול' : 'Cancel'}
        destructive
        busy={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeletingProject(null)}
      />

      <div className="fixed start-0 end-0 bottom-0 z-30 border-t border-line bg-surface px-4 py-3 lg:start-64">
        <div className="mx-auto max-w-6xl">
          <button
            type="button"
            onClick={() => setShowNewProject(true)}
            className="w-full rounded-lg bg-primary py-3 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
          >
            + {lang === 'he' ? 'הוסף פרויקט' : 'Add Project'}
          </button>
        </div>
      </div>
    </div>
  );
}

const selectCls = 'rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink focus:border-primary focus:outline-none';
