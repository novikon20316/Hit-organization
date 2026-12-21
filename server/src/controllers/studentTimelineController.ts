// src/controllers/studentTimelineController.ts
//
// GET /api/project-coordinator/students/:studentId/timeline
//
// The "log" of a student's file on the student page: everything that happened
// with the student and their project(s), newest first — submissions,
// approvals, rejections (with the reason), grades, deadline extensions,
// clock pauses, track and personal-detail changes, and so on.
//
// Two sources, merged:
//   - projectRecordEntries (services/projectRecords.ts) — the permanent
//     per-project record: submissions, approvals, rejections, grades,
//     examiners, defense dates, status changes.
//   - auditLog (services/auditLog.ts) — only the actions the project record
//     does not hold (deadline extensions, clock pauses, track/personal-detail
//     changes, grade overrides, exceptional requests...). The audit log is
//     pruned to the newest 10,000 entries, so very old entries of that kind
//     may be missing; the project record is never pruned.
//
// Same audience and scope as the student page itself (getStudentDetail).

import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { canAccessStudentRecord } from '../services/scopeAuthorization.js';
import { isValidDocId } from '../services/idValidation.js';
import { L } from '../utils/localize.js';

const STUDENT_DETAIL_ROLES = ['administrative_secretary', 'coordinator', 'program_head', 'grad_school_head', 'faculty_admin', 'system_admin'];

type Label = { he: string; en: string };

/** projectRecordEntries types, as shown in the log. */
const RECORD_LABELS: Record<string, Label> = {
  student_joined_project: { he: 'הצטרפות לפרויקט/תזה', en: 'Joined the project/thesis' },
  milestone_submitted: { he: 'הגשה', en: 'Submitted' },
  milestone_resubmitted: { he: 'הגשה חוזרת', en: 'Resubmitted' },
  milestone_approved: { he: 'אישור', en: 'Approved' },
  milestone_rejected: { he: 'דחייה', en: 'Rejected' },
  grade_submitted: { he: 'ציון הוזן', en: 'Grade entered' },
  grade_changed: { he: 'ציון שונה', en: 'Grade changed' },
  final_grade_approved: { he: 'ציון סופי אושר', en: 'Final grade approved' },
  form_signed: { he: 'טופס נחתם', en: 'Form signed' },
  project_completed: { he: 'הפרויקט/התזה הושלמו', en: 'Project/thesis completed' },
  examiner_assigned: { he: 'בוחן שובץ', en: 'Examiner assigned' },
  examiner_removed: { he: 'בוחן הוסר', en: 'Examiner removed' },
  message_sent: { he: 'הודעה נשלחה', en: 'Message sent' },
  defense_date_resolved: { he: 'מועד הגנה נקבע', en: 'Defense date set' },
  project_status_changed: { he: 'סטטוס הפרויקט שונה', en: 'Project status changed' },
  supervisor_reassigned: { he: 'החלפת מנחה', en: 'Supervisor changed' },
  seminar_date_set: { he: 'מועד סמינר נקבע', en: 'Seminar date set' },
  seminar_performed: { he: 'הסמינר התקיים', en: 'Seminar held' },
  seminar_not_performed: { he: 'הסמינר לא התקיים', en: 'Seminar not held' },
  thesis_exam_step: { he: 'שלב בבחינת התזה', en: 'Thesis exam step' },
  milestone_status_overridden: { he: 'סטטוס אבן דרך שונה ע״י מנהל מערכת', en: 'Milestone status changed by system admin' },
};

/** auditLog actions the project record does not already hold. */
const AUDIT_LABELS: Record<string, Label> = {
  deadline_overridden: { he: 'הארכה / שינוי תאריך יעד', en: 'Extension / due date changed' },
  clock_paused: { he: 'השעון הוקפא', en: 'Clock paused' },
  clock_resumed: { he: 'השעון חודש', en: 'Clock resumed' },
  track_changed: { he: 'שינוי מסלול', en: 'Track changed' },
  student_track_chosen: { he: 'בחירת מסלול', en: 'Track chosen' },
  student_track_overridden_by_admin: { he: 'מסלול שונה ע״י מנהל', en: 'Track changed by admin' },
  student_specialization_set: { he: 'שינוי מגמה', en: 'Specialization changed' },
  student_gender_set: { he: 'עדכון מגדר', en: 'Gender updated' },
  student_thesis_eligibility_set: { he: 'זכאות לתזה עודכנה', en: 'Thesis eligibility updated' },
  completed_courses_updated_by_staff: { he: 'קורסים שהושלמו עודכנו', en: 'Completed courses updated' },
  completed_courses_updated_by_admin: { he: 'קורסים שהושלמו עודכנו', en: 'Completed courses updated' },
  profile_details_updated: { he: 'פרטים אישיים עודכנו', en: 'Personal details updated' },
  final_grade_rejected: { he: 'ציון סופי נדחה', en: 'Final grade rejected' },
  grade_approval_reverted: { he: 'אישור ציון בוטל', en: 'Grade approval reverted' },
  final_grade_override_proposed: { he: 'הוצע שינוי ציון', en: 'Grade change proposed' },
  grade_override_approved: { he: 'שינוי ציון אושר', en: 'Grade change approved' },
  grade_override_rejected: { he: 'שינוי ציון נדחה', en: 'Grade change rejected' },
  exceptional_action_requested: { he: 'בקשה חריגה הוגשה', en: 'Exceptional request made' },
  exceptional_action_approved: { he: 'בקשה חריגה אושרה', en: 'Exceptional request approved' },
  exceptional_action_rejected: { he: 'בקשה חריגה נדחתה', en: 'Exceptional request rejected' },
  final_report_link_revoked: { he: 'קישור לדוח המסכם בוטל', en: 'Final report link revoked' },
  project_restored: { he: 'הפרויקט שוחזר', en: 'Project restored' },
  project_erasure_requested: { he: 'התבקשה העברה לארכיון', en: 'Archiving requested' },
  project_erasure_approved: { he: 'הועבר לארכיון', en: 'Archived' },
  project_erasure_rejected: { he: 'בקשת ארכיון נדחתה', en: 'Archiving rejected' },
  project_erased_directly: { he: 'הועבר לארכיון', en: 'Archived' },
  imported_student_placed: { he: 'שובץ מקובץ הסטודנטים', en: 'Placed from the roster file' },
  imported_milestone_grade_set: { he: 'ציון מיובא הוזן', en: 'Imported grade entered' },
  placeholder_student_claimed: { he: 'הסטודנט/ית נרשם/ה למערכת', en: 'Student signed up' },
  academic_year_updated: { he: 'שנה אקדמית עודכנה', en: 'Academic year updated' },
  stuck_milestone_reminder_sent: { he: 'נשלחה תזכורת על עיכוב', en: 'Delay reminder sent' },
  user_email_added: { he: 'נוסף אימייל', en: 'Email added' },
  user_email_removed: { he: 'הוסר אימייל', en: 'Email removed' },
  notification_email_changed: { he: 'אימייל להתראות שונה', en: 'Notification email changed' },
  student_withdrawal_set: { he: 'סומן/ה כפרש/ה או כהפסיק/ה לימודים', en: 'Marked as withdrew / stopped studies' },
  student_withdrawal_cleared: { he: 'בוטל סימון הפרישה — חזר/ה ללימודים', en: 'Withdrawal undone — back to studies' },
  user_active_toggled: { he: 'החשבון הופעל/הושבת', en: 'Account switched on/off' },
  role_changed: { he: 'שינוי תפקיד', en: 'Role changed' },
  student_status_changed: { he: 'שינוי סטטוס סטודנט', en: 'Student status changed' },
};

export interface TimelineEvent {
  id: string;
  source: 'record' | 'audit';
  type: string;
  labelHe: string;
  labelEn: string;
  at: string | null;
  actorName: string | null;
  actorRole: string | null;
  projectId: string | null;
  milestoneNameHe: string | null;
  milestoneNameEn: string | null;
  /** Free text the person entered (rejection reason, extension reason...). */
  reason: string | null;
  /** A short "what changed", when there is one (new due date, grade). */
  change: string | null;
}

const iso = (v: any): string | null => v?.toDate?.()?.toISOString?.() ?? (typeof v === 'string' ? v : null);

function shortText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > 400 ? `${t.slice(0, 400)}…` : t;
}

function dateOnly(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** "old → new" for the few changes worth showing in a line. */
function describeChange(oldValue: any, newValue: any): string | null {
  const oldDue = dateOnly(oldValue?.dueDate);
  const newDue = dateOnly(newValue?.dueDate);
  if (newDue) return oldDue ? `${oldDue} → ${newDue}` : newDue;
  for (const key of ['grade', 'score', 'finalGrade', 'track', 'specialization']) {
    const o = oldValue?.[key];
    const n = newValue?.[key];
    if ((typeof n === 'number' || typeof n === 'string') && n !== '') {
      return (typeof o === 'number' || typeof o === 'string') && o !== '' ? `${o} → ${n}` : String(n);
    }
  }
  return null;
}

async function inChunks<T>(ids: string[], size: number, run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await run(ids.slice(i, i + size))));
  return out;
}

export const getStudentTimeline = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?.uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!hasAnyRole(req.user, STUDENT_DETAIL_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to view this student.', 'אין לך הרשאה לצפות בסטודנט הזה.') });
  }
  const { studentId } = req.params;
  if (!isValidDocId(studentId)) return res.status(400).json({ message: L(req, 'Invalid studentId.', 'מזהה סטודנט לא תקין.') });

  try {
    const studentSnap = await db.collection('users').doc(studentId).get();
    if (!studentSnap.exists || studentSnap.data()?.role !== 'student') {
      return res.status(404).json({ message: L(req, 'Student not found.', 'הסטודנט לא נמצא.') });
    }
    const student = studentSnap.data()!;
    if (!(await canAccessStudentRecord(req.user, student))) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });
    }

    // Every project the student is (or was) enrolled in.
    const projectsSnap = await db.collection('projects').where('enrolledStudentIds', 'array-contains', studentId).get();
    const projectIds = new Set(projectsSnap.docs.map((d) => d.id));
    if (typeof student.activeProjectId === 'string' && isValidDocId(student.activeProjectId)) projectIds.add(student.activeProjectId);
    const projectIdList = [...projectIds];

    // The student's milestones — for names, and as audit-log entity ids.
    const milestonesSnap = await db.collection('milestones').where('studentIds', 'array-contains', studentId).get();
    const milestoneNames = new Map<string, { he: string | null; en: string | null }>();
    for (const m of milestonesSnap.docs) {
      const d = m.data();
      milestoneNames.set(m.id, { he: d.nameHe ?? d.type ?? null, en: d.nameEn ?? d.type ?? null });
    }

    const events: TimelineEvent[] = [];

    // 1. The project record.
    const recordDocs = await inChunks(projectIdList, 30, async (chunk) =>
      (await db.collection('projectRecordEntries').where('projectId', 'in', chunk).get()).docs);
    for (const doc of recordDocs) {
      const e = doc.data();
      if (e.deleted === true) continue;
      const label = RECORD_LABELS[e.type];
      if (!label) continue;
      const data = (e.data ?? {}) as Record<string, any>;
      // In a group project, skip what was about another member only.
      if (typeof data.studentId === 'string' && data.studentId !== studentId) continue;
      const milestoneId = typeof data.milestoneId === 'string' ? data.milestoneId : null;
      // A milestone of another group member (each member has their own).
      if (milestoneId && milestonesSnap.size > 0 && !milestoneNames.has(milestoneId) && data.milestoneNameHe == null && data.nameHe == null) continue;
      const names = milestoneId ? milestoneNames.get(milestoneId) : undefined;
      const score = typeof data.score === 'number' ? data.score : typeof data.grade === 'number' ? data.grade : null;
      events.push({
        id: `r_${doc.id}`,
        source: 'record',
        type: e.type,
        labelHe: label.he,
        labelEn: label.en,
        at: iso(e.timestamp),
        actorName: e.actorDisplayName ?? null,
        actorRole: e.actorRole ?? null,
        projectId: e.projectId ?? null,
        milestoneNameHe: names?.he ?? data.milestoneNameHe ?? data.nameHe ?? null,
        milestoneNameEn: names?.en ?? data.milestoneNameEn ?? data.nameEn ?? null,
        // A message's text is not shown here — only that one was sent.
        reason: e.type === 'message_sent' ? null : shortText(data.reason) ?? shortText(data.comment) ?? shortText(data.note),
        change: score != null ? String(score)
          : e.type === 'project_status_changed' && typeof data.to === 'string' ? `${data.from ?? ''} → ${data.to}`
          : e.type === 'defense_date_resolved' ? dateOnly(data.date ?? data.resolvedDate) : null,
      });
    }

    // 2. The audit log — only what the project record does not hold.
    const entityIds = [studentId, ...projectIdList, ...milestoneNames.keys()];
    const auditDocs = await inChunks(entityIds, 30, async (chunk) =>
      (await db.collection('auditLog').where('entityId', 'in', chunk).get()).docs);
    for (const doc of auditDocs) {
      const a = doc.data();
      const label = AUDIT_LABELS[a.action];
      if (!label) continue;
      const milestoneId = a.entityType === 'milestone' ? a.entityId : null;
      const names = milestoneId ? milestoneNames.get(milestoneId) : undefined;
      events.push({
        id: `a_${doc.id}`,
        source: 'audit',
        type: a.action,
        labelHe: label.he,
        labelEn: label.en,
        at: iso(a.timestamp),
        actorName: a.userDisplayName ?? null,
        actorRole: a.userRole ?? null,
        projectId: a.entityType === 'project' ? a.entityId : null,
        milestoneNameHe: names?.he ?? null,
        milestoneNameEn: names?.en ?? null,
        reason: shortText(a.explanation),
        // Personal details: only that they changed, not the values.
        change: a.action === 'student_withdrawal_set'
          ? (a.newValue?.kind === 'withdrew' ? 'פרש/ה' : 'הפסיק/ה לימודים') + (a.newValue?.projectFrozen ? ' · הפרויקט הוקפא' : '')
          : a.action === 'student_withdrawal_cleared'
          ? (typeof a.newValue?.frozenDays === 'number' && a.newValue.frozenDays > 0 ? `+${a.newValue.frozenDays} ימים לתאריכי היעד` : null)
          : a.action === 'profile_details_updated' || a.action.startsWith('user_email') || a.action === 'notification_email_changed'
          ? null : describeChange(a.oldValue, a.newValue),
      });
    }

    events.sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
    return res.status(200).json({ events });
  } catch (error: any) {
    console.error('getStudentTimeline error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the student log.', 'טעינת יומן הסטודנט נכשלה.') });
  }
};
