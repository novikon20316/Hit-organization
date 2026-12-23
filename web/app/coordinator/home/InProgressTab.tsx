'use client';

// app/coordinator/home/InProgressTab.tsx
// Ported from mobile/app/coordinator/home.tsx's 'inProgress' tab — per-project
// expandable cards with per-student milestone progress. Data comes from
// getActiveProjects() (GET /api/projects/ActiveProjects), fetched once by
// page.tsx alongside everything else and passed down here.

import { useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { getFacultyColor } from '@/lib/facultyColors';
import { facultyLabel } from '@/lib/i18n';
import { MILESTONE_LABEL, type InProgressProject } from './types';
import { milestoneDisplayName } from '@/lib/milestoneLabel';
import { ClockPauseControl } from '@/components/ClockPauseControl';
import { TrackChangeControl } from '@/components/TrackChangeControl';
import { ProjectStageChain } from '@/components/ProjectStageChain';
import { EditProjectModal } from './EditProjectModal';
import { underADayLeftLabel } from '@/lib/timeLeft';
import { ImportedProjectPills } from '@/components/ImportedProjectFixes';
import { StaffMilestoneFilesButton } from '@/components/StaffMilestoneFilesButton';
import { supervisorsText, yearSemesterText } from '@/lib/projectCardInfo';

interface InProgressTabProps {
  projects: InProgressProject[];
  /** Unused since the "My Projects" filter was removed; kept so callers needn't change. */
  currentUserId?: string;
  onChanged?: () => void;
}

export function InProgressTab({ projects, onChanged }: InProgressTabProps) {
  const { lang } = useLanguage();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [expandedStudents, setExpandedStudents] = useState<Record<string, boolean>>({});
  const [editingProject, setEditingProject] = useState<InProgressProject | null>(null);

  // No "My Projects" filter here: a coordinator who also supervises sees
  // their own projects in the supervisor portal (switch roles), not here.
  const visibleProjects = projects;

  if (projects.length === 0) {
    return <p className="text-sm text-muted">📁 {lang === 'he' ? 'אין פרויקטים פעילים' : 'No projects in progress'}</p>;
  }

  const isMilestoneDone = (status: string) => status === 'coordinator_approved' || status === 'completed';
  const isMilestoneSubmitted = (status: string) => status === 'submitted' || status === 'supervisor_graded' || status === 'graded';

  const statusColor = (status: string) => {
    if (isMilestoneDone(status)) return '#10B981';
    if (isMilestoneSubmitted(status)) return '#F59E0B';
    return '#8899BB';
  };

  const statusBg = (status: string) => {
    if (isMilestoneDone(status)) return '#ECFDF5';
    if (isMilestoneSubmitted(status)) return '#FFFBEB';
    return '#F1F0EC';
  };

  const statusIcon = (status: string) => {
    if (isMilestoneDone(status)) return '✅';
    if (isMilestoneSubmitted(status)) return '📤';
    return '⏳';
  };

  const statusLabel = (m: InProgressProject['students'][number]['milestones'][number]) => {
    if (isMilestoneDone(m.status)) {
      return m.supervisorScore !== null
        ? lang === 'he'
          ? `אושר (${m.supervisorScore})`
          : `Approved (${m.supervisorScore})`
        : lang === 'he'
          ? 'אושר'
          : 'Approved';
    }
    if (isMilestoneSubmitted(m.status)) return lang === 'he' ? 'הוגש' : 'Submitted';
    return lang === 'he' ? 'טרם הוגש' : 'Not submitted yet';
  };

  const formatMilestoneDate = (iso: string | null | undefined) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  // Client-computed (no server field for this tab's per-student milestones)
  // — same thresholds as the supervisor dashboard's project-card urgency
  // color, so a milestone reads the same way everywhere a coordinator sees
  // it (this tab, or DeadlinesTab.tsx's flat list).
  const daysUntilDue = (iso: string | null | undefined) => {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return Math.ceil((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  };

  const urgencyColorFor = (daysLeft: number | null) => {
    if (daysLeft === null) return '#8899BB';
    if (daysLeft > 7) return '#10B981';
    if (daysLeft >= 1) return '#F59E0B';
    return '#EF4444';
  };

  const daysUntilDueLabel = (daysLeft: number) =>
    daysLeft < 0
      ? (lang === 'he' ? `עברו ${-daysLeft} ימים מתאריך היעד` : `${-daysLeft} days since the due date`)
    : lang === 'he'
      ? `${daysLeft} ${Math.abs(daysLeft) === 1 ? 'יום' : 'ימים'} עד תאריך היעד`
      : `${daysLeft} day${Math.abs(daysLeft) === 1 ? '' : 's'} until due date`;

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
      {visibleProjects.map((p) => {
        const facultyColor = getFacultyColor(p.facultyId);
        const isOpen = !!expanded[p.id];
        return (
          <div
            key={p.id}
            className="role-rail rounded-coordinator-lg border border-coordinator-outline-variant bg-coordinator-surface-container-lowest p-4"
            style={{ '--rail-color': facultyColor } as React.CSSProperties}
          >
            <button type="button" onClick={() => setExpanded((prev) => ({ ...prev, [p.id]: !prev[p.id] }))} className="w-full text-start">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-coordinator-on-surface">{lang === 'he' ? p.projectTitleHe : p.projectTitleEn}</p>
                <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: `${facultyColor}1F`, color: facultyColor }}>
                  {facultyLabel(p.facultyId, lang)}
                </span>
              </div>
              <div className="mt-1.5 grid gap-1">
                <p className="text-xs text-coordinator-on-surface-variant">
                  👤 {p.students?.length > 0 ? (lang === 'he' ? `${p.students.length} סטודנטים` : `${p.students.length} students`) : lang === 'he' ? 'אין סטודנטים' : 'No students'}
                </p>
                <p className="text-xs text-coordinator-on-surface-variant">
                  {supervisorsText(p.supervisorNames, p.supervisorName, lang)}
                </p>
                <p className="text-xs text-coordinator-on-surface-variant">{yearSemesterText(p.academicYear, p.semester, lang)}</p>
                {p.projectStartDate && !p.startDateMissing && (
                  <p className="text-xs text-coordinator-on-surface-variant">
                    📅 {lang === 'he' ? 'תאריך התחלה:' : 'Started:'} {new Date(p.projectStartDate).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB')}
                  </p>
                )}
              </div>
            </button>

            {(p.titleIsPlaceholder || p.startDateMissing) && (
              <div className="mt-1.5">
                <ImportedProjectPills
                  project={{ id: p.id, titleHe: p.projectTitleHe, titleEn: p.projectTitleEn, titleIsPlaceholder: p.titleIsPlaceholder, startDateMissing: p.startDateMissing }}
                  onChanged={() => onChanged?.()}
                />
              </div>
            )}
            <ClockPauseControl projectId={p.id} />
            <TrackChangeControl projectId={p.id} />
            <button
              type="button"
              onClick={() => setEditingProject(p)}
              className="mt-2 flex items-center gap-1 text-xs font-medium text-coordinator-primary hover:underline"
            >
              ✏️ {lang === 'he' ? 'עריכת פרויקט (שם, מספר סטודנטים ועוד)' : 'Edit Project (name, student count, etc.)'}
            </button>

            {isOpen && (
              <div className="mt-3 grid gap-3 border-t border-coordinator-outline-variant pt-3">
                {(p.students ?? []).map((student, sIdx) => {
                  const key = `${p.id}-${sIdx}`;
                  const studentOpen = !!expandedStudents[key];
                  return (
                    <div key={key}>
                      <button
                        type="button"
                        onClick={() => setExpandedStudents((prev) => ({ ...prev, [key]: !prev[key] }))}
                        className="flex w-full items-center justify-between gap-3 text-start"
                      >
                        <span className="w-20 shrink-0 text-sm font-semibold text-ink">{student.name}</span>
                        <span className="flex-1">
                          <span className="mb-1 flex items-center justify-between text-[10px] text-muted">
                            <span>{lang === 'he' ? 'התקדמות' : 'Progress'}</span>
                            <span className="font-bold text-accent">{student.progress}%</span>
                          </span>
                          <span className="block h-1.5 overflow-hidden rounded-full bg-paper">
                            <span
                              className="block h-full rounded-full"
                              style={{ width: `${student.progress}%`, backgroundColor: student.progress === 100 ? '#10B981' : 'var(--accent)' }}
                            />
                          </span>
                        </span>
                        <span className="text-xs text-muted">{studentOpen ? '▲' : '▼'}</span>
                      </button>

                      {studentOpen && (
                        <div className="mt-2 rounded-lg bg-paper p-2.5">
                          {(student.milestones ?? []).length === 0 ? (
                            <p className="text-xs text-muted">{lang === 'he' ? 'לא נוצרו אבני דרך לסטודנט זה' : 'No milestones created for this student'}</p>
                          ) : (
                            <div className="grid gap-2">
                              {(() => {
                                const firstIncompleteIdx = student.milestones.findIndex((m) => !isMilestoneDone(m.status));
                                return student.milestones.map((m, mIdx) => {
                                  const done = isMilestoneDone(m.status);
                                  const isCurrent = !done && mIdx === firstIncompleteIdx;
                                  const isFuture = !done && !isCurrent;
                                  const color = statusColor(m.status);
                                  return (
                                    <div
                                      key={mIdx}
                                      className={`role-rail rounded-lg border bg-surface p-2.5 transition-opacity ${
                                        isCurrent ? 'border-2' : 'border-line'
                                      } ${isFuture ? 'opacity-75 hover:opacity-100' : ''}`}
                                      style={
                                        {
                                          '--rail-color': color,
                                          borderColor: isCurrent ? 'var(--primary)' : undefined,
                                        } as React.CSSProperties
                                      }
                                    >
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2">
                                          <span
                                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                                              isFuture ? 'border-2 bg-surface' : 'text-white'
                                            }`}
                                            style={isFuture ? { borderColor: color, color } : { backgroundColor: done ? 'var(--success)' : color }}
                                          >
                                            {done ? '✓' : mIdx + 1}
                                          </span>
                                          <span className="truncate text-xs font-semibold text-ink">{milestoneDisplayName(m, lang, MILESTONE_LABEL)}</span>
                                        </div>
                                        <span
                                          className="shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                                          style={{ backgroundColor: statusBg(m.status), color }}
                                        >
                                          {statusIcon(m.status)} {statusLabel(m)}
                                        </span>
                                      </div>
                                      <div className="mt-2 grid grid-cols-3 gap-2 border-t border-line/60 pt-2">
                                        <div>
                                          <p className="text-[9px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'תאריך יעד' : 'Due'}</p>
                                          <p className="mt-0.5 text-[11px] text-ink">📅 {formatMilestoneDate(m.dueDate)}</p>
                                          {!done && daysUntilDue(m.dueDate) !== null && (
                                            <p className="mt-0.5 text-[11px] font-bold" style={{ color: urgencyColorFor(daysUntilDue(m.dueDate)) }}>
                                              {(m.type !== 'defense' && underADayLeftLabel(m.dueDate, lang)) || daysUntilDueLabel(daysUntilDue(m.dueDate)!)}
                                            </p>
                                          )}
                                        </div>
                                        {m.submittedAt && (
                                          <div>
                                            <p className="text-[9px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'הוגש' : 'Submitted'}</p>
                                            <p className="mt-0.5 text-[11px] text-ink">📤 {formatMilestoneDate(m.submittedAt)}</p>
                                          </div>
                                        )}
                                        {m.supervisorScore !== null && (
                                          <div>
                                            <p className="text-[9px] font-semibold uppercase tracking-wide text-muted">{lang === 'he' ? 'ציון' : 'Score'}</p>
                                            <p className="mt-0.5 text-[11px] font-bold text-ink">🏆 {m.supervisorScore}</p>
                                          </div>
                                        )}
                                      </div>
                                      {m.id && (
                                        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line/60 pt-2">
                                          {(m.fileCount ?? 0) > 0 && (
                                            <span className="text-[11px] text-muted">📎 {lang === 'he' ? (m.fileCount === 1 ? 'קובץ אחד הוגש' : `${m.fileCount} קבצים הוגשו`) : `${m.fileCount} file${m.fileCount === 1 ? '' : 's'} submitted`}</span>
                                          )}
                                          <StaffMilestoneFilesButton milestoneId={m.id} onUploaded={onChanged} />
                                        </div>
                                      )}
                                    </div>
                                  );
                                });
                              })()}
                            </div>
                          )}
                          <ProjectStageChain
                            createdAt={p.createdAt}
                            milestones={student.milestones.map((m) => ({
                              type: m.type,
                              nameHe: m.nameHe ?? undefined,
                              nameEn: m.nameEn ?? undefined,
                              status: m.status,
                              grade: m.supervisorScore,
                              percentOfFinalGrade: m.percentOfFinalGrade,
                              dueDate: m.dueDate,
                              submittedAt: m.submittedAt,
                            }))}
                          />
                        </div>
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

      {editingProject && (
        <EditProjectModal
          key={editingProject.id}
          project={editingProject}
          onClose={() => setEditingProject(null)}
          onSaved={() => onChanged?.()}
        />
      )}
    </div>
  );
}
