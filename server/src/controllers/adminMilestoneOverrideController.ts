// src/controllers/adminMilestoneOverrideController.ts
//
// POST /api/admin/milestones/:milestoneId/override — SYSTEM ADMIN ONLY.
//
// Corrects a student's place in their project by hand: move any milestone's
// due date (whatever its status), and mark a milestone as accomplished or as
// not accomplished. Staff roles deliberately don't get this — the normal
// flow (submit → grade → approve) is how a student moves on, and only the
// system admin repairs it when reality and the system disagree (e.g. a
// milestone done on paper, or approved by mistake).
//
// Body: { reason: string, dueDate?: string, completed?: boolean }
//   - dueDate   → applySingleDueDateOverride (same as every other date
//                 change: 12:00 Israel time, reminders re-armed, student told)
//   - completed → true:  status 'coordinator_approved' (the status every
//                        finished milestone has). The next milestone becomes
//                        current by itself; sequential due dates
//                        (relativeDueDates.ts) re-date it through the
//                        milestone change watcher. The project's last
//                        milestone (or a defense) also closes the project.
//                 false: status 'pending' — waiting for the student to
//                        submit again (the next submission restarts its
//                        approval chain). A project this milestone closed
//                        is reopened.
// Every change is written to the audit log and the project record.

import admin from 'firebase-admin';
import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { applySingleDueDateOverride } from '../services/deadlineOverride.js';
import { logAuditEvent } from '../services/auditLog.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import { recordProjectCompletion, reopenProjectCompletion } from '../services/projectCompletion.js';
import { L } from '../utils/localize.js';

const DONE_STATUSES = new Set(['coordinator_approved', 'completed']);

function isSystemAdmin(req: AuthenticatedRequest): boolean {
  return req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');
}

export const overrideMilestoneByAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!isSystemAdmin(req)) {
    return res.status(403).json({ message: L(req, 'Only a system admin can change this.', 'רק מנהל/ת מערכת יכול/ה לשנות זאת.') });
  }
  const milestoneId = req.params.milestoneId;
  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid milestone.', 'אבן הדרך אינה תקינה.') });
  }
  const { reason, dueDate, completed } = req.body ?? {};
  if (typeof reason !== 'string' || !reason.trim()) {
    return res.status(400).json({ message: L(req, 'Please write a reason for the change.', 'יש לכתוב סיבה לשינוי.') });
  }
  if (dueDate === undefined && completed === undefined) {
    return res.status(400).json({ message: L(req, 'Nothing to change.', 'לא נבחר שינוי.') });
  }
  if (completed !== undefined && typeof completed !== 'boolean') {
    return res.status(400).json({ message: L(req, 'Invalid status.', 'הסטטוס אינו תקין.') });
  }
  let parsedDate: Date | null = null;
  if (dueDate !== undefined) {
    parsedDate = new Date(dueDate);
    if (typeof dueDate !== 'string' || isNaN(parsedDate.getTime())) {
      return res.status(400).json({ message: L(req, 'Invalid date.', 'התאריך אינו תקין.') });
    }
  }

  const ref = db.collection('milestones').doc(milestoneId);
  const snap = await ref.get();
  if (!snap.exists) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  const milestone = snap.data()!;
  const uid = req.user!.uid;
  const cleanReason = reason.trim();

  try {
    if (parsedDate) {
      await applySingleDueDateOverride(milestoneId, parsedDate, cleanReason, uid, 'system_admin');
    }

    if (completed !== undefined) {
      const wasDone = DONE_STATUSES.has(milestone.status);
      if (completed === wasDone) {
        return res.status(409).json({
          message: completed
            ? L(req, 'This milestone is already marked as accomplished.', 'אבן הדרך כבר מסומנת כהושלמה.')
            : L(req, 'This milestone is already not accomplished.', 'אבן הדרך כבר מסומנת כלא הושלמה.'),
        });
      }
      const override = {
        by: uid,
        at: admin.firestore.FieldValue.serverTimestamp(),
        reason: cleanReason,
        previousStatus: milestone.status ?? null,
        to: completed ? 'accomplished' : 'not_accomplished',
      };
      if (completed) {
        await ref.update({
          status: 'coordinator_approved',
          coordinatorApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
          coordinatorId: uid,
          adminStatusOverride: override,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else {
        await ref.update({
          status: 'pending',
          adminStatusOverride: override,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      await logAuditEvent({
        userId: uid,
        userRole: 'system_admin',
        action: 'milestone_status_overridden',
        entityType: 'milestone',
        entityId: milestoneId,
        oldValue: { status: milestone.status ?? null },
        newValue: { status: completed ? 'coordinator_approved' : 'pending' },
        explanation: cleanReason,
      });
      if (milestone.projectId) {
        await logProjectRecordEntry({
          projectId: milestone.projectId,
          type: 'milestone_status_overridden',
          actorId: uid,
          actorRole: 'system_admin',
          data: { milestoneId, milestoneType: milestone.type ?? null, from: milestone.status ?? null, to: completed ? 'coordinator_approved' : 'pending', reason: cleanReason },
        });
      }

      // Project closure follows the milestone: its last milestone (or a
      // defense) finishing closes it; reopening that milestone reopens it.
      if (milestone.projectId) {
        if (completed) {
          const siblings = await db.collection('milestones').where('projectId', '==', milestone.projectId).get();
          const othersDone = siblings.docs.every((d) => d.id === milestoneId || DONE_STATUSES.has(d.data().status));
          if (othersDone || milestone.type === 'defense') {
            await recordProjectCompletion({ milestoneId, milestone: { ...milestone, status: 'coordinator_approved' }, actorId: uid, actorRole: 'system_admin', final: true });
          }
        } else {
          await reopenProjectCompletion({ milestoneId, milestone, actorId: uid, actorRole: 'system_admin', reason: cleanReason });
        }
      }
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('overrideMilestoneByAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Could not update the milestone.', 'עדכון אבן הדרך נכשל.') });
  }
};
