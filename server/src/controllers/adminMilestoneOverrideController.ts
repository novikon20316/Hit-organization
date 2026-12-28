// src/controllers/adminMilestoneOverrideController.ts
//
// POST /api/admin/milestones/:milestoneId/override
//   - system admin: everything below, on any milestone.
//   - administrative coordinator: "completed" only, for projects in her
//     scope and within services/manualCompletion.ts's rules (since
//     2026-12-28 — a milestone finished outside the system).
//
// Corrects a student's place in their project by hand: move any milestone's
// due date (whatever its status), and mark a milestone as accomplished or as
// not accomplished. The normal flow (submit → grade → approve) is how a
// student moves on; this repairs it when reality and the system disagree
// (e.g. a milestone done on paper, or approved by mistake).
//
// Body: { reason: string, dueDate?: string, completed?: boolean, grade?: number }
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
//   - grade     → with completed: true, the grade it got outside the system.
//                 Left out, it can be entered later (importedGradeController.ts).
// Every change is written to the audit log and the project record.

import admin from 'firebase-admin';
import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { applySingleDueDateOverride } from '../services/deadlineOverride.js';
import { logAuditEvent } from '../services/auditLog.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import { recordProjectCompletion, reopenProjectCompletion } from '../services/projectCompletion.js';
import { completionBlock, canUndoCompletion, type CompletionBlock } from '../services/manualCompletion.js';
import { milestoneTakesGrade } from '../services/projectEnrollment.js';
import { resolveProjectTemplateMilestones } from '../services/workflowTemplates.js';
import { resolveMilestoneScope, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import { maybeOpenThesisExamForProject } from '../services/thesisExam.js';
import { isValidDocId } from '../services/idValidation.js';
import { L } from '../utils/localize.js';

const DONE_STATUSES = new Set(['coordinator_approved', 'completed']);

function isSystemAdmin(req: AuthenticatedRequest): boolean {
  return req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');
}

const BLOCK_MESSAGE: Record<CompletionBlock, [string, string]> = {
  not_open: ['This milestone was already submitted — it finishes through its approval process.', 'אבן הדרך כבר הוגשה — היא מסתיימת בתהליך האישור שלה.'],
  earlier_open: ['An earlier milestone is still open. Complete it first.', 'יש אבן דרך קודמת שעדיין פתוחה. יש להשלים אותה קודם.'],
  closes_project: ['This milestone ends the project, so only a system admin can mark it completed.', 'אבן הדרך הזו מסיימת את הפרויקט, ולכן רק מנהל/ת מערכת יכול/ה לסמן אותה כהושלמה.'],
};

/** Does this milestone end in a number? Its template says so; the doc's own
 *  snapshot is the fallback when the template no longer has it. */
async function takesGrade(milestone: FirebaseFirestore.DocumentData): Promise<boolean> {
  const project = milestone.projectId ? (await db.collection('projects').doc(milestone.projectId).get()).data() : null;
  const spec = project ? (await resolveProjectTemplateMilestones(project)).find((t) => t.type === milestone.type) : null;
  return milestoneTakesGrade((spec ?? milestone) as Parameters<typeof milestoneTakesGrade>[0], milestone.routing ?? []);
}

export const overrideMilestoneByAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const asAdmin = isSystemAdmin(req);
  if (!asAdmin && !hasAnyRole(req.user, ['administrative_secretary'])) {
    return res.status(403).json({ message: L(req, 'Only a system admin or an administrative coordinator can change this.', 'רק מנהל/ת מערכת או רכז/ת מינהלי/ת יכולים לשנות זאת.') });
  }
  const milestoneId = req.params.milestoneId;
  if (typeof milestoneId !== 'string' || !isValidDocId(milestoneId)) {
    return res.status(400).json({ message: L(req, 'Invalid milestone.', 'אבן הדרך אינה תקינה.') });
  }
  const { reason, dueDate, completed, grade } = req.body ?? {};
  if (typeof reason !== 'string' || !reason.trim()) {
    return res.status(400).json({ message: L(req, 'Please write a reason for the change.', 'יש לכתוב סיבה לשינוי.') });
  }
  if (dueDate === undefined && completed === undefined) {
    return res.status(400).json({ message: L(req, 'Nothing to change.', 'לא נבחר שינוי.') });
  }
  if (completed !== undefined && typeof completed !== 'boolean') {
    return res.status(400).json({ message: L(req, 'Invalid status.', 'הסטטוס אינו תקין.') });
  }
  if (!asAdmin && dueDate !== undefined) {
    return res.status(403).json({ message: L(req, 'Only a system admin can change the date here.', 'רק מנהל/ת מערכת יכול/ה לשנות כאן תאריך.') });
  }
  if (grade !== undefined && (completed !== true || typeof grade !== 'number' || !Number.isFinite(grade) || grade < 0 || grade > 100)) {
    return res.status(400).json({ message: L(req, 'Grade must be a number from 0 to 100.', 'הציון חייב להיות מספר בין 0 ל-100.') });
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
  const actorRole = asAdmin ? 'system_admin' : 'administrative_secretary';
  if (!asAdmin) {
    const scope = await resolveMilestoneScope(milestoneId);
    if (!scope || !withinCoordinatorScope(req.user, scope)) {
      return res.status(403).json({ message: L(req, 'This student is not in your scope.', 'הסטודנט/ית אינו/ה בתחום האחריות שלך.') });
    }
  }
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
      const siblings = milestone.projectId
        ? (await db.collection('milestones').where('projectId', '==', milestone.projectId).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as Record<string, any> & { id: string })
        : [];
      if (!asAdmin) {
        const self = { ...milestone, id: milestoneId };
        if (completed) {
          const block = completionBlock(self, siblings);
          if (block) return res.status(409).json({ message: L(req, ...BLOCK_MESSAGE[block]) });
        } else if (!canUndoCompletion(self, siblings)) {
          return res.status(409).json({ message: L(req, 'This can no longer be undone here. Please ask a system admin.', 'לא ניתן לבטל זאת כאן. יש לפנות למנהל/ת המערכת.') });
        }
      }
      const graded = completed ? await takesGrade(milestone) : false;
      if (grade !== undefined && !graded) {
        return res.status(400).json({ message: L(req, 'This milestone is approve/reject only — it has no grade.', 'אבן דרך זו היא אישור/דחייה בלבד — אין לה ציון.') });
      }
      // Finished outside the system (nothing submitted here, no grade yet):
      // same state as a milestone the roster import marked done, so staff can
      // enter its grade and it isn't counted as a late submission.
      const hasGrade = milestone.finalGrade != null || Object.keys(milestone.finalGradeByStudent ?? {}).length > 0;
      const outside = grade !== undefined || (['pending', 'rejected'].includes(milestone.status) && !hasGrade);
      const remove = admin.firestore.FieldValue.delete();
      const gradeFields = grade !== undefined ? {
        finalGrade: grade,
        supervisorScore: grade,
        importedGrade: {
          enteredBy: uid,
          enteredByName: req.user?.displayName ?? null,
          enteredAt: admin.firestore.FieldValue.serverTimestamp(),
          comment: cleanReason,
        },
      } : {};
      const override = {
        byRole: actorRole,
        by: uid,
        at: admin.firestore.FieldValue.serverTimestamp(),
        reason: cleanReason,
        previousStatus: milestone.status ?? null,
        to: completed ? 'accomplished' : 'not_accomplished',
      };
      // The status may have moved since it was read (the student submitted).
      const saved = await db.runTransaction(async (tx) => {
        const fresh = (await tx.get(ref)).data();
        if (!fresh || fresh.status !== milestone.status) return false;
        if (completed) tx.update(ref, {
          status: 'coordinator_approved',
          coordinatorApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
          coordinatorId: uid,
          adminStatusOverride: override,
          ...(outside ? { importedAsDone: true, ...(graded ? {} : { importedApprovalOnly: true }) } : {}),
          ...gradeFields,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        else tx.update(ref, {
          status: 'pending',
          adminStatusOverride: override,
          // Back to the normal flow, without a grade typed in by hand.
          importedAsDone: remove,
          importedApprovalOnly: remove,
          ...(milestone.importedGrade ? { importedGrade: remove, finalGrade: null, supervisorScore: null } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (!saved) {
        return res.status(409).json({ message: L(req, 'The milestone changed in the meantime. Refresh and try again.', 'אבן הדרך השתנתה בינתיים. יש לרענן ולנסות שוב.') });
      }

      await logAuditEvent({
        userId: uid,
        userRole: actorRole,
        action: 'milestone_status_overridden',
        entityType: 'milestone',
        entityId: milestoneId,
        oldValue: { status: milestone.status ?? null },
        newValue: { status: completed ? 'coordinator_approved' : 'pending', ...(grade !== undefined ? { finalGrade: grade } : {}) },
        explanation: cleanReason,
      });
      if (milestone.projectId) {
        await logProjectRecordEntry({
          projectId: milestone.projectId,
          type: 'milestone_status_overridden',
          actorId: uid,
          actorRole,
          data: { milestoneId, milestoneType: milestone.type ?? null, from: milestone.status ?? null, to: completed ? 'coordinator_approved' : 'pending', reason: cleanReason, ...(grade !== undefined ? { finalGrade: grade } : {}) },
        });
      }

      // Project closure follows the milestone: its last milestone (or a
      // defense) finishing closes it; reopening that milestone reopens it.
      if (milestone.projectId) {
        if (completed) {
          const othersDone = siblings.every((m) => m.id === milestoneId || DONE_STATUSES.has(m.status));
          if (othersDone || milestone.type === 'defense') {
            await recordProjectCompletion({ milestoneId, milestone: { ...milestone, status: 'coordinator_approved' }, actorId: uid, actorRole, final: true });
          }
          // The CS thesis exam opens once everything before it is approved.
          await maybeOpenThesisExamForProject(milestone.projectId).catch((err) => console.error('manual completion: thesis exam open failed:', err));
        } else {
          await reopenProjectCompletion({ milestoneId, milestone, actorId: uid, actorRole, reason: cleanReason });
        }
      }
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('overrideMilestoneByAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Could not update the milestone.', 'עדכון אבן הדרך נכשל.') });
  }
};
