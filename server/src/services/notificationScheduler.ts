// src/services/notificationScheduler.ts
//
// Activates two sets of notifications that already existed as data/templates
// but nothing ever triggered:
//   1. milestone_deadline_7d / milestone_deadline_1d — EMAIL_TEMPLATES has
//      carried these since emailTemplates.ts was written, but no code path
//      ever called sendNotificationEmail with them.
//   2. External-examiner review-window reminders + coordinator escalation —
//      examinerTrackingReport (services/reports.ts) computes a passive
//      'warning'/'overdue' exceptionLevel for display, but nothing acts on
//      it (no reminder sent, nobody alerted).
//
// Run on a schedule (see index.ts) — same in-process setInterval pattern as
// services/accountDeletion.ts's purgeDueAccounts/flagGraduatedStudents.
// Dedup flags on the milestone/examinerTokens docs keep repeated runs
// idempotent (no duplicate reminders on every sweep).

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { sendNotificationEmail } from './emailService.js';
import { promoteNextExaminer } from './examinerEscalation.js';
import { notifyUser } from './notify.js';
import { resolveStaffForScope } from './scopeAuthorization.js';

const DAY_MS = 24 * 60 * 60 * 1000;

async function notifyStudentOfDeadline(
  studentId: string,
  milestone: FirebaseFirestore.DocumentData,
  milestoneId: string,
  kind: '7d' | '1d',
): Promise<void> {
  const type = kind === '7d' ? 'milestone_deadline_7d' : 'milestone_deadline_1d';
  try {
    await notifyUser({
      recipientId: studentId,
      type,
      titleHe: kind === '7d' ? '⏰ תזכורת: 7 ימים לסיום אבן הדרך' : '🚨 מחר הוא המועד האחרון!',
      titleEn: kind === '7d' ? '⏰ Reminder: 7 Days Until Milestone Deadline' : '🚨 Tomorrow Is the Deadline!',
      bodyHe: `נותרו ${kind === '7d' ? '7 ימים' : 'פחות מ-24 שעות'} להגשת "${milestone.nameHe ?? milestone.type}".`,
      bodyEn: `${kind === '7d' ? '7 days' : 'Less than 24 hours'} left to submit "${milestone.nameEn ?? milestone.type}".`,
      relatedProjectId: milestone.projectId ?? null,
      relatedMilestoneId: milestoneId,
      emailData: {
        milestoneTitle: {
          he: milestone.nameHe ?? milestone.type ?? '',
          en: milestone.nameEn ?? milestone.type ?? '',
        },
      },
    });
  } catch (err) {
    console.error(`notifyStudentOfDeadline(${kind}): failed for student ${studentId} on milestone ${milestoneId}:`, err);
  }
}

async function notifyStudentOfOverdue(
  studentId: string,
  milestone: FirebaseFirestore.DocumentData,
  milestoneId: string,
  daysLate: number,
): Promise<void> {
  try {
    await notifyUser({
      recipientId: studentId,
      type: 'milestone_overdue',
      titleHe: '⏰ אבן הדרך שלך באיחור',
      titleEn: '⏰ Your Milestone Is Overdue',
      bodyHe: `אבן הדרך "${milestone.nameHe ?? milestone.type}" באיחור של ${daysLate} ${daysLate === 1 ? 'יום' : 'ימים'}. אנא הגש/י בהקדם האפשרי.`,
      bodyEn: `Your milestone "${milestone.nameEn ?? milestone.type}" is ${daysLate} day(s) overdue. Please submit as soon as possible.`,
      relatedProjectId: milestone.projectId ?? null,
      relatedMilestoneId: milestoneId,
      emailData: {
        milestoneTitle: {
          he: milestone.nameHe ?? milestone.type ?? '',
          en: milestone.nameEn ?? milestone.type ?? '',
        },
        daysLate: String(daysLate),
      },
    });
  } catch (err) {
    console.error(`notifyStudentOfOverdue: failed for student ${studentId} on milestone ${milestoneId}:`, err);
  }
}

/** A supervisor hears about a late student on the first late day, then once a
 *  week while it stays late — the student gets the daily reminder. */
const SUPERVISOR_OVERDUE_REPEAT_DAYS = 7;

/** Whether today's overdue sweep should also alert the supervisor(s), given
 *  how late the milestone is and how late it was at the last alert. */
export function supervisorOverdueAlertDue(daysLate: number, lastAlertDaysLate: number | undefined): boolean {
  if (daysLate < 1) return false;
  if (typeof lastAlertDaysLate !== 'number' || daysLate < lastAlertDaysLate) return true;
  return daysLate - lastAlertDaysLate >= SUPERVISOR_OVERDUE_REPEAT_DAYS;
}

async function notifySupervisorsOfOverdue(
  milestone: FirebaseFirestore.DocumentData,
  milestoneId: string,
  daysLate: number,
): Promise<void> {
  const project = milestone.projectId
    ? (await db.collection('projects').doc(milestone.projectId).get()).data() ?? {}
    : {};
  const supervisorIds = [...new Set([
    milestone.supervisorId ?? project.supervisorId,
    milestone.secondarySupervisorId ?? project.secondarySupervisorId,
  ].filter((id): id is string => typeof id === 'string' && id !== ''))];
  if (supervisorIds.length === 0) return;

  const studentIds: string[] = milestone.studentIds ?? [];
  const students = await Promise.all(studentIds.map((id) => db.collection('users').doc(id).get()));
  const studentNames = students.map((s) => (s.data()?.displayName as string | undefined) ?? '').filter(Boolean).join(', ')
    || 'הסטודנט/ית';
  const nameHe = milestone.nameHe ?? milestone.type;
  const nameEn = milestone.nameEn ?? milestone.type;
  const dueHe = milestone.dueDate?.toDate?.()?.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }) ?? '';
  const dueEn = milestone.dueDate?.toDate?.()?.toLocaleDateString('en-GB', { timeZone: 'Asia/Jerusalem' }) ?? '';
  const bodyHe = `אבן הדרך "${nameHe}" של ${studentNames} באיחור של ${daysLate} ${daysLate === 1 ? 'יום' : 'ימים'} (מועד ההגשה: ${dueHe}) ועדיין לא הוגשה. כדאי ליצור קשר עם הסטודנט/ית.`;
  const bodyEn = `${studentNames}'s milestone "${nameEn}" is ${daysLate} day${daysLate === 1 ? '' : 's'} late (due ${dueEn}) and still hasn't been submitted. You may want to get in touch.`;

  await Promise.all(supervisorIds.map((recipientId) => notifyUser({
    recipientId,
    type: 'supervisor_student_overdue',
    titleHe: '⏰ סטודנט/ית שלך באיחור באבן דרך',
    titleEn: '⏰ Your student is late on a milestone',
    bodyHe,
    bodyEn,
    relatedProjectId: milestone.projectId ?? null,
    relatedMilestoneId: milestoneId,
    emailData: { message: { he: bodyHe, en: bodyEn } },
    taskKind: 'milestone_action',
    taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
  }).catch((err) => {
    console.error(`notifySupervisorsOfOverdue: failed for supervisor ${recipientId} on milestone ${milestoneId}:`, err);
  })));
}

/**
 * Fields to merge into a milestone update whenever its dueDate is moved, so
 * the 7d/1d/overdue reminders fire again for the NEW date instead of staying
 * "already sent" from the old one. sendMilestoneDeadlineReminders also
 * detects a moved date on its own (via deadlineRemindersDueDateMs), but
 * milestones reminded before that field existed only get reset through here.
 */
export function deadlineReminderResetFields(): Record<string, FirebaseFirestore.FieldValue> {
  const del = admin.firestore.FieldValue.delete();
  return {
    deadlineReminder7dSentAt: del,
    deadlineReminder1dSentAt: del,
    lastOverdueReminderDate: del,
    supervisorOverdueAlertDaysLate: del,
    deadlineRemindersDueDateMs: del,
  };
}

/** Run on a schedule (see index.ts). */
export async function sendMilestoneDeadlineReminders(): Promise<void> {
  const now = Date.now();
  const snap = await db.collection('milestones').where('status', '==', 'pending').get();

  for (const doc of snap.docs) {
    const data = doc.data();
    const dueDate: Date | null = data.dueDate?.toDate?.() ?? null;
    if (!dueDate) continue;
    // Sequential due date not started yet (relativeDueDates.ts): the stored
    // date is provisional — no deadline reminders until it's really set.
    if (data.dueDateWaitsForPrevious) continue;

    const studentIds: string[] = data.studentIds ?? [];
    if (studentIds.length === 0) continue;

    const daysLeft = (dueDate.getTime() - now) / DAY_MS;
    const dueMs = dueDate.getTime();

    // The sent-flags belong to the due date they were sent for. If the date
    // has moved since (extension, track change, template re-apply, ...),
    // they're stale — treat them as unsent so the student is reminded again
    // for the new date. Docs reminded before this field existed have no
    // recorded date; those are reset by deadlineReminderResetFields() on an
    // explicit override instead.
    const recordedMs: number | undefined = data.deadlineRemindersDueDateMs;
    const stale = typeof recordedMs === 'number' && recordedMs !== dueMs;
    const sent7d = !stale && !!data.deadlineReminder7dSentAt;
    const sent1d = !stale && !!data.deadlineReminder1dSentAt;
    const lastOverdue = stale ? null : data.lastOverdueReminderDate;
    const lastSupervisorAlert: number | undefined = stale ? undefined : data.supervisorOverdueAlertDaysLate;
    const resetIfStale = stale ? deadlineReminderResetFields() : {};

    try {
      if (daysLeft <= 7 && daysLeft > 1 && !sent7d) {
        await Promise.all(studentIds.map((sid) => notifyStudentOfDeadline(sid, data, doc.id, '7d')));
        await doc.ref.update({ ...resetIfStale, deadlineReminder7dSentAt: admin.firestore.FieldValue.serverTimestamp(), deadlineRemindersDueDateMs: dueMs });
      } else if (daysLeft <= 1 && daysLeft > -1 && !sent1d) {
        await Promise.all(studentIds.map((sid) => notifyStudentOfDeadline(sid, data, doc.id, '1d')));
        await doc.ref.update({ ...resetIfStale, deadlineReminder1dSentAt: admin.firestore.FieldValue.serverTimestamp(), deadlineRemindersDueDateMs: dueMs });
      } else if (daysLeft <= -1) {
        // Overdue — fire once when it first crosses into "late", then once
        // per additional calendar day late (not once per hourly sweep),
        // gated by a UTC date-string compared against the last reminder.
        const today = new Date().toISOString().slice(0, 10);
        if (lastOverdue !== today) {
          const daysLate = Math.floor(-daysLeft);
          await Promise.all(studentIds.map((sid) => notifyStudentOfOverdue(sid, data, doc.id, daysLate)));
          const alertSupervisors = supervisorOverdueAlertDue(daysLate, lastSupervisorAlert);
          if (alertSupervisors) await notifySupervisorsOfOverdue(data, doc.id, daysLate);
          await doc.ref.update({
            ...resetIfStale,
            lastOverdueReminderDate: today,
            deadlineRemindersDueDateMs: dueMs,
            ...(alertSupervisors ? { supervisorOverdueAlertDaysLate: daysLate } : {}),
          });
        }
      } else if (stale) {
        // Moved further out than 7 days — nothing to send yet, just clear
        // the old flags so the 7d/1d reminders are armed for the new date.
        await doc.ref.update(resetIfStale);
      }
    } catch (err) {
      console.error(`sendMilestoneDeadlineReminders: failed for milestone ${doc.id}:`, err);
    }
  }
}

// How many days a submission can sit unreviewed before the supervisor gets
// nudged — shorter than the student-facing 7-day deadline warning above,
// since this is "you have a backlog" rather than "a deadline is coming."
const SUPERVISOR_PENDING_REVIEW_THRESHOLD_DAYS = 3;

async function notifySupervisorOfPendingReview(
  supervisorId: string,
  milestone: FirebaseFirestore.DocumentData,
  milestoneId: string,
  daysPending: number,
): Promise<void> {
  try {
    await notifyUser({
      recipientId: supervisorId,
      // Reuses milestone_submitted's existing template/icon/routing (see
      // milestoneController.ts's submitMilestone, which fires the one-time
      // immediate version of this same notification) rather than
      // introducing a new NotificationType for what's really the same
      // underlying fact — a submission is still waiting on this supervisor.
      type: 'milestone_submitted',
      titleHe: '📥 הגשה עדיין ממתינה לבדיקה',
      titleEn: '📥 Submission Still Awaiting Your Review',
      bodyHe: `"${milestone.nameHe ?? milestone.type}" ממתינה לבדיקתך כבר ${daysPending} ${daysPending === 1 ? 'יום' : 'ימים'}.`,
      bodyEn: `"${milestone.nameEn ?? milestone.type}" has been awaiting your review for ${daysPending} day${daysPending === 1 ? '' : 's'}.`,
      relatedProjectId: milestone.projectId ?? null,
      relatedMilestoneId: milestoneId,
      emailData: {
        milestoneTitle: { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' },
      },
      taskKind: 'milestone_action',
      taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
    });
  } catch (err) {
    console.error(`notifySupervisorOfPendingReview: failed for supervisor ${supervisorId} on milestone ${milestoneId}:`, err);
  }
}

/** Run on a schedule (see index.ts). The read-only "monitor the supervisor's
 *  work" view coordinators get (projectRecordsController.ts's
 *  getScopedSupervisors) shows this same backlog passively — this is the
 *  active half, nudging the supervisor directly rather than just surfacing
 *  it to a coordinator who'd have to notice and chase it themselves. */
export async function sendSupervisorPendingReviewReminders(): Promise<void> {
  const snap = await db.collection('milestones').where('status', '==', 'submitted').get();

  for (const doc of snap.docs) {
    const data = doc.data();
    const supervisorId: string | undefined = data.supervisorId;
    const submittedAt: Date | null = data.submittedAt?.toDate?.() ?? null;
    if (!supervisorId || !submittedAt) continue;

    const daysPending = Math.floor((Date.now() - submittedAt.getTime()) / DAY_MS);
    if (daysPending < SUPERVISOR_PENDING_REVIEW_THRESHOLD_DAYS) continue;

    // Same "once per new calendar day" dedup idiom as the overdue branch of
    // sendMilestoneDeadlineReminders above — fires once when it first
    // crosses the threshold, then once per additional day it's still
    // unreviewed, not once per hourly sweep.
    const today = new Date().toISOString().slice(0, 10);
    if (data.lastSupervisorPendingReminderDate === today) continue;

    try {
      await notifySupervisorOfPendingReview(supervisorId, data, doc.id, daysPending);
      await doc.ref.update({ lastSupervisorPendingReminderDate: today });
    } catch (err) {
      console.error(`sendSupervisorPendingReviewReminders: failed for milestone ${doc.id}:`, err);
    }
  }
}

async function escalateOverdueExaminerToCoordinators(
  tokenId: string,
  t: FirebaseFirestore.DocumentData,
): Promise<void> {
  let facultyId: string | null = null;
  if (t.projectId) {
    const projSnap = await db.collection('projects').doc(t.projectId).get();
    facultyId = projSnap.data()?.facultyId ?? null;
  }
  if (!facultyId) return;

  // includeSystemAdmin: false — notification fan-out, not an authorization
  // check; system_admin only wants system-detected errors/bugs or
  // feedback-tab messages. See resolveStaffForScope's doc comment.
  const coordinatorUids = await resolveStaffForScope('coordinator', { facultyId }, [], [], false);

  await Promise.all(coordinatorUids.map((uid) =>
    db.collection('notifications').add({
      recipientId: uid,
      type: 'general',
      titleHe: '⚠️ בוחן חיצוני לא הגיב בזמן',
      titleEn: '⚠️ External examiner overdue',
      bodyHe: `הבוחן ${t.examinerName ?? ''} לא סיים את השיפוט עבור "${t.thesisTitle ?? ''}" בתוך פרק הזמן שנקבע. שקול/י לשלוח תזכורת ידנית או למנות בוחן נוסף.`,
      bodyEn: `Examiner ${t.examinerName ?? ''} has not completed the review for "${t.thesisTitle ?? ''}" within the allotted time. Consider a manual reminder or appointing another examiner.`,
      isRead: false,
      relatedProjectId: t.projectId ?? null,
      relatedMilestoneId: t.milestoneId ?? null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      // resolveStaffForScope('coordinator', ..., includeSystemAdmin: false)
      // only ever returns coordinator/administrative_secretary — both
      // resolve to the same targetScreenFor(role, 'deadline_examiner')
      // destination, so no per-recipient role lookup is needed here.
      targetScreen: 'coordinator_deadlines',
    })
  ));

  console.log(`escalateOverdueExaminerToCoordinators: notified ${coordinatorUids.length} coordinator(s) of faculty ${facultyId} — overdue token ${tokenId}`);
}

/**
 * Run on a schedule (see index.ts). Reminds an external examiner whose
 * review window is closing; once genuinely overdue OR declined, escalates to
 * the faculty's coordinators AND best-effort auto-promotes the next examiner
 * (see services/examinerEscalation.ts, P1 backlog item #6) — an internal
 * examiner in the same faculty takes over automatically when one's
 * available, otherwise the escalation notification says a human needs to
 * pick one (no automatic *external* replacement — that always needs a
 * coordinator's name/email/institution input).
 */
export async function sendExaminerDeadlineReminders(): Promise<void> {
  const now = Date.now();
  const snap = await db.collection('examinerTokens').where('status', 'in', ['pending', 'accepted', 'declined']).get();

  for (const doc of snap.docs) {
    const t = doc.data();

    try {
      if (t.status === 'declined') {
        if (t.declineHandledAt) continue;
        await promoteNextExaminer(doc.id, 'system', 'system');
        await doc.ref.update({ declineHandledAt: admin.firestore.FieldValue.serverTimestamp() });
        continue;
      }

      const expiresAt: Date | null = t.expiresAt ? new Date(t.expiresAt) : null;
      if (!expiresAt) continue;
      const msLeft = expiresAt.getTime() - now;

      if (msLeft <= 7 * DAY_MS && msLeft > 0 && !t.warningReminderSentAt) {
        try {
          const baseUrl = process.env.EXAMINER_ACCESS_BASE_URL || '';
          await sendNotificationEmail({
            toEmail: t.examinerEmail,
            // Reuses the same link email the examiner already trusts — this
            // is a second nudge to it, not a new template.
            type: 'examiner_access_link',
            lang: t.examinerLanguage ?? 'he',
            data: {
              name: t.examinerName ?? '',
              thesisTitle: t.thesisTitle ?? '',
              studentName: t.studentName ?? '',
              link: `${baseUrl}/examiner-access?token=${encodeURIComponent(doc.id)}`,
            },
          });
        } catch (emailErr) {
          console.error(`sendExaminerDeadlineReminders: reminder email failed for token ${doc.id}:`, emailErr);
        }
        await doc.ref.update({ warningReminderSentAt: admin.firestore.FieldValue.serverTimestamp() });
      } else if (msLeft <= 0 && !t.overdueEscalatedAt) {
        await escalateOverdueExaminerToCoordinators(doc.id, t);
        await doc.ref.update({ overdueEscalatedAt: admin.firestore.FieldValue.serverTimestamp() });
        await promoteNextExaminer(doc.id, 'system', 'system').catch((err) =>
          console.error(`sendExaminerDeadlineReminders: auto-promote failed for overdue token ${doc.id}:`, err));
      }
    } catch (err) {
      console.error(`sendExaminerDeadlineReminders: failed for token ${doc.id}:`, err);
    }
  }
}

/**
 * "The app will notify him 1 hour before the meeting" — run on a SHORTER
 * interval than the other sweeps in this file (see index.ts: every 5 min,
 * not hourly), since a threshold measured in minutes needs finer-grained
 * polling than a 7-day/1-day deadline does. Fires once, as soon as a
 * confirmed meeting first comes within 1 hour of now, gated by the
 * meetingReminderSent dedup flag set alongside it — same idempotency
 * pattern as this file's other reminders. Push+in-app only (no email/SMS/
 * WhatsApp) — this is a last-minute nudge, not a new fact to email home
 * about; email/SMS already fired once when the meeting was confirmed (see
 * applicationController.ts's confirmMeetingSlot).
 */
export async function sendMeetingReminders(): Promise<void> {
  const now = Date.now();
  const ONE_HOUR_MS = 60 * 60 * 1000;
  const snap = await db.collection('applications').where('status', '==', 'meeting_confirmed').get();

  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.meetingReminderSent || !data.meetingDate) continue;
    const meetingTime = new Date(data.meetingDate).getTime();
    if (Number.isNaN(meetingTime) || meetingTime <= now || meetingTime - now > ONE_HOUR_MS) continue;

    try {
      const recipients = [data.studentId, data.supervisorId].filter(Boolean) as string[];
      await Promise.all(recipients.map((recipientId) => notifyUser({
        recipientId,
        type: 'meeting_confirmed',
        inAppType: 'meeting_reminder_1h',
        titleHe: '⏰ תזכורת: פגישה בעוד שעה',
        titleEn: '⏰ Reminder: Meeting in 1 Hour',
        bodyHe: `הפגישה בנוגע ל-"${data.projectTitleHe ?? ''}" מתחילה בעוד כשעה.`,
        bodyEn: `Your meeting for "${data.projectTitleEn ?? ''}" starts in about an hour.`,
        relatedProjectId: data.projectId ?? null,
        channels: { email: false, sms: false, whatsapp: false, push: true, inApp: true },
      }).catch((err) => console.error(`sendMeetingReminders: notify failed for ${recipientId} on application ${doc.id}:`, err))));

      await doc.ref.update({ meetingReminderSent: true });
    } catch (err) {
      console.error(`sendMeetingReminders: failed for application ${doc.id}:`, err);
    }
  }
}
