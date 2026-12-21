// src/controllers/supervisorsOverviewController.ts
//
// GET /api/project-coordinator/supervisors-overview
//
// Every supervisor who supervises (or supervised) a project/thesis in the
// caller's scope: how many students now, how many before, and who they are —
// the "Supervisors" tab of the grad school head / program head dashboards
// (asked for 2026-12-21, "like the students tab, but for supervisors").
// Scope is the same as the project records (projectRecordsController.ts's
// callerRecordScope / projectWithinScope). Archived projects are left out.

import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { STAFF_RECORD_ROLES, callerRecordScope, projectWithinScope } from './projectRecordsController.js';
import { L } from '../utils/localize.js';

const PAST_STATUSES = new Set(['completed', 'withdrawn', 'admin_closed']);
const HIDDEN_STATUSES = new Set(['archived', 'erased']);

interface SupervisedStudent {
  id: string;
  name: string;
  projectId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  kind: 'thesis' | 'project';
  /** primary = the project's supervisor; secondary = co-supervisor. */
  supervisorRole: 'primary' | 'secondary';
  current: boolean;
  /** withdrew / stopped_studies when the student left. */
  left: string | null;
}

export const getSupervisorsOverview = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?.uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!hasAnyRole(req.user, STAFF_RECORD_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    const scope = callerRecordScope(req.user);
    const projectsSnap = await db.collection('projects').get();
    const projects = projectsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as FirebaseFirestore.DocumentData) }))
      .filter((p: any) => !p.isArchived && !HIDDEN_STATUSES.has(p.status) && projectWithinScope(scope, p))
      .filter((p: any) => (p.enrolledStudentIds ?? []).length > 0);

    const userIds = new Set<string>();
    for (const p of projects as any[]) {
      if (p.supervisorId) userIds.add(p.supervisorId);
      if (p.secondarySupervisorId) userIds.add(p.secondarySupervisorId);
      for (const sid of p.enrolledStudentIds ?? []) userIds.add(sid);
    }
    const ids = [...userIds].filter((id) => typeof id === 'string' && id.length > 0);
    const users: Record<string, FirebaseFirestore.DocumentData> = {};
    for (let i = 0; i < ids.length; i += 300) {
      const snaps = await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection('users').doc(id)));
      for (const s of snaps) if (s.exists) users[s.id] = s.data()!;
    }

    const bySupervisor = new Map<string, SupervisedStudent[]>();
    for (const p of projects as any[]) {
      const current = !PAST_STATUSES.has(p.status) && !p.frozenReason;
      for (const [supId, supervisorRole] of [[p.supervisorId, 'primary'], [p.secondarySupervisorId, 'secondary']] as const) {
        if (!supId) continue;
        const list = bySupervisor.get(supId) ?? [];
        for (const sid of p.enrolledStudentIds ?? []) {
          const st = users[sid];
          list.push({
            id: sid,
            name: st?.displayName ?? '—',
            projectId: p.id,
            projectTitleHe: p.titleHe || p.titleEn || '',
            projectTitleEn: p.titleEn || p.titleHe || '',
            kind: p.projectType === 'thesis' ? 'thesis' : 'project',
            supervisorRole,
            current: current && !st?.studentWithdrawal,
            left: st?.studentWithdrawal?.kind ?? null,
          });
        }
        bySupervisor.set(supId, list);
      }
    }

    const supervisors = [...bySupervisor.entries()].map(([id, students]) => {
      const u = users[id];
      return {
        id,
        name: u?.displayName ?? '—',
        email: u?.email ?? '',
        facultyId: u?.facultyId ?? null,
        isActive: u ? u.isActive !== false : false,
        currentCount: students.filter((s) => s.current).length,
        pastCount: students.filter((s) => !s.current).length,
        students: students.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name, 'he')),
      };
    });

    return res.status(200).json({ supervisors });
  } catch (error: any) {
    console.error('getSupervisorsOverview error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load supervisors.', 'טעינת המנחים נכשלה.') });
  }
};
