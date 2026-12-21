// src/controllers/studentWithdrawalController.ts
//
// POST   /api/project-coordinator/students/:studentId/withdrawal   { kind, reason? }
// DELETE /api/project-coordinator/students/:studentId/withdrawal   (undo)
//
// Marks a student as "withdrew" (פרש) or "stopped studies" (הפסיק לימודים),
// as the user decided (2026-12-21):
//   - the student's login is disabled (same as deactivating the account);
//   - the project stays exactly where it is (same milestone, same progress)
//     but is frozen: its deadline clock is paused with the withdrawal as the
//     reason, so days-in-stage stops counting, nothing turns overdue or
//     stuck, and no deadline reminders go out (milestones get
//     frozenByWithdrawal);
//   - reports tell the two kinds apart (studentStatus withdrew /
//     stopped_studies, see services/reports.ts).
// Undo re-enables the login, unfreezes the project and moves its open due
// dates forward by the time it was frozen.
//
// In a group project the project is frozen only once every student in it has
// left — the other students keep working.
//
// Who: administrative_secretary, grad_school_head, program_head,
// faculty_admin (and system_admin), each within the students they can open
// (canAccessStudentRecord).

import { Response } from 'express';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { canAccessStudentRecord } from '../services/scopeAuthorization.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import { blockSignIn, allowSignInUnlessLocked } from '../services/accountSignIn.js';
import { deadlineReminderResetFields } from '../services/notificationScheduler.js';
import { L } from '../utils/localize.js';

const WITHDRAWAL_ROLES = ['administrative_secretary', 'grad_school_head', 'program_head', 'faculty_admin', 'system_admin'];
export const WITHDRAWAL_KINDS = ['withdrew', 'stopped_studies'] as const;
export type WithdrawalKind = (typeof WITHDRAWAL_KINDS)[number];
const DONE_STATUSES = new Set(['coordinator_approved', 'completed']);

function isWithdrawalKind(v: unknown): v is WithdrawalKind {
  return typeof v === 'string' && (WITHDRAWAL_KINDS as readonly string[]).includes(v);
}

async function loadStudent(req: AuthenticatedRequest, res: Response) {
  if (!req.user?.uid) { res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') }); return null; }
  if (!hasAnyRole(req.user, WITHDRAWAL_ROLES)) {
    res.status(403).json({ message: L(req, 'You may not change this student\'s study status.', 'אין לך הרשאה לשנות את סטטוס הלימודים של הסטודנט.') });
    return null;
  }
  const { studentId } = req.params;
  if (!isValidDocId(studentId)) { res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') }); return null; }
  const ref = db.collection('users').doc(studentId);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.role !== 'student') {
    res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    return null;
  }
  const student = snap.data()!;
  if (!(await canAccessStudentRecord(req.user, student))) {
    res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });
    return null;
  }
  return { studentId, ref, student };
}

async function actorName(uid: string): Promise<string | undefined> {
  return (await db.collection('users').doc(uid).get()).data()?.displayName ?? undefined;
}

export const setStudentWithdrawal = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const loaded = await loadStudent(req, res);
    if (!loaded) return;
    const { studentId, ref, student } = loaded;
    const { kind } = req.body ?? {};
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
    if (!isWithdrawalKind(kind)) {
      return res.status(400).json({ message: L(req, 'kind must be withdrew or stopped_studies.', 'יש לבחור "פרש" או "הפסיק לימודים".') });
    }
    if (student.studentWithdrawal) {
      return res.status(409).json({ message: L(req, 'This student is already marked as having left.', 'הסטודנט/ית כבר מסומן/ת כמי שעזב/ה.') });
    }

    const byName = await actorName(req.user!.uid);
    const now = admin.firestore.Timestamp.now();
    const withdrawal = { kind, reason: reason || null, at: now, by: req.user!.uid, byName: byName ?? null, projectId: null as string | null, projectFrozen: false };

    // Freeze the project, unless other students in it are still studying.
    const projectId: string | null = student.hasActiveProject && typeof student.activeProjectId === 'string' ? student.activeProjectId : null;
    if (projectId && isValidDocId(projectId)) {
      withdrawal.projectId = projectId;
      const projectRef = db.collection('projects').doc(projectId);
      const project = (await projectRef.get()).data();
      if (project) {
        const others: string[] = (project.enrolledStudentIds ?? []).filter((id: string) => id !== studentId);
        const otherSnaps = others.length ? await db.getAll(...others.map((id) => db.collection('users').doc(id))) : [];
        const othersStillStudying = otherSnaps.some((s) => s.exists && !s.data()?.studentWithdrawal);
        if (!othersStillStudying) {
          withdrawal.projectFrozen = true;
          const batch = db.batch();
          batch.update(projectRef, {
            // An existing pause (e.g. reserve duty) is closed and the
            // withdrawal freeze takes over.
            ...(project.activeClockPause
              ? { clockPauseHistory: admin.firestore.FieldValue.arrayUnion({ ...project.activeClockPause, resumedAt: now, resumedBy: req.user!.uid }) }
              : {}),
            activeClockPause: {
              id: db.collection('_').doc().id,
              reason: kind,
              note: reason || null,
              pausedBy: req.user!.uid,
              pausedAt: now,
              resumedBy: null,
              resumedAt: null,
            },
            frozenReason: kind,
            frozenAt: now,
          });
          const milestones = await db.collection('milestones').where('projectId', '==', projectId).get();
          for (const m of milestones.docs) {
            if (!DONE_STATUSES.has(m.data().status)) batch.update(m.ref, { frozenByWithdrawal: true });
          }
          await batch.commit();
        }
      }
    }

    await ref.update({ studentWithdrawal: withdrawal, isActive: false, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    try {
      await blockSignIn(studentId);
    } catch (err: any) {
      // A roster student who never signed up has no login to block.
      if (err?.code !== 'auth/user-not-found') throw err;
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      userDisplayName: byName,
      action: 'student_withdrawal_set',
      entityType: 'user',
      entityId: studentId,
      newValue: { kind, projectId: withdrawal.projectId, projectFrozen: withdrawal.projectFrozen },
      explanation: reason || undefined,
    });

    return res.status(200).json({ success: true, projectFrozen: withdrawal.projectFrozen });
  } catch (error: any) {
    console.error('setStudentWithdrawal error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update the study status.', 'עדכון סטטוס הלימודים נכשל.') });
  }
};

export const clearStudentWithdrawal = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const loaded = await loadStudent(req, res);
    if (!loaded) return;
    const { studentId, ref, student } = loaded;
    const current = student.studentWithdrawal;
    if (!current) {
      return res.status(409).json({ message: L(req, 'This student is not marked as having left.', 'הסטודנט/ית אינו/ה מסומן/ת כמי שעזב/ה.') });
    }

    const now = admin.firestore.Timestamp.now();
    let frozenDays = 0;
    const projectId: string | null = typeof current.projectId === 'string' ? current.projectId : null;
    if (projectId && isValidDocId(projectId)) {
      const projectRef = db.collection('projects').doc(projectId);
      const project = (await projectRef.get()).data();
      const pause = project?.activeClockPause;
      if (project && pause && isWithdrawalKind(pause.reason)) {
        const frozenMs = Math.max(0, now.toMillis() - (pause.pausedAt?.toMillis?.() ?? now.toMillis()));
        frozenDays = Math.round(frozenMs / 86_400_000);
        const batch = db.batch();
        batch.update(projectRef, {
          activeClockPause: null,
          clockPauseHistory: admin.firestore.FieldValue.arrayUnion({ ...pause, resumedAt: now, resumedBy: req.user!.uid }),
          frozenReason: admin.firestore.FieldValue.delete(),
          frozenAt: admin.firestore.FieldValue.delete(),
        });
        // Same milestone, same progress: open due dates move forward by the
        // time the project was frozen, so nothing is overdue on return.
        const milestones = await db.collection('milestones').where('projectId', '==', projectId).get();
        for (const m of milestones.docs) {
          const d = m.data();
          if (d.frozenByWithdrawal !== true) continue;
          const due: Date | null = d.dueDate?.toDate?.() ?? null;
          batch.update(m.ref, {
            frozenByWithdrawal: admin.firestore.FieldValue.delete(),
            ...(due && frozenMs > 0 && !DONE_STATUSES.has(d.status)
              ? { dueDate: admin.firestore.Timestamp.fromMillis(due.getTime() + frozenMs), ...deadlineReminderResetFields() }
              : {}),
          });
        }
        await batch.commit();
      }
    }

    await ref.update({
      studentWithdrawal: admin.firestore.FieldValue.delete(),
      studentWithdrawalHistory: admin.firestore.FieldValue.arrayUnion({ ...current, clearedAt: now, clearedBy: req.user!.uid }),
      isActive: true,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    let signInRestored = true;
    try {
      signInRestored = await allowSignInUnlessLocked(studentId);
    } catch (err: any) {
      if (err?.code !== 'auth/user-not-found') throw err;
    }

    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      userDisplayName: await actorName(req.user!.uid),
      action: 'student_withdrawal_cleared',
      entityType: 'user',
      entityId: studentId,
      oldValue: { kind: current.kind, projectId },
      newValue: { frozenDays },
    });

    return res.status(200).json({ success: true, frozenDays, signInRestored });
  } catch (error: any) {
    console.error('clearStudentWithdrawal error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update the study status.', 'עדכון סטטוס הלימודים נכשל.') });
  }
};
