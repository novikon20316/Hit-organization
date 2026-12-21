// src/services/seminarScheduling.ts
//
// A "seminar" milestone (WorkflowMilestoneSpec.seminarScheduling — first on
// Computer Science's "הרצאת סמינר") has no committee: once the supervisor's
// chain finishes, the milestone isn't done — the student still has to give
// the talk. It goes to the administrative coordinator instead:
//
// Decided 2026-12-14: the seminar has NO student submission and NO
// supervisor approval. The moment it becomes the student's current milestone
// (every earlier one done) it opens straight in seminar_awaiting_date —
// openSeminarIfCurrent, driven by the milestone watcher. The yes/no on the
// talk can be recorded by her or by the student's supervisor. (The chain
// path below is kept for any milestone already mid-chain.)
//
//   chain done → seminar_awaiting_date → (she books a date) → seminar_scheduled
//     → performed:     coordinator_approved, the next milestone opens
//     → not performed: seminar_awaiting_date again, she must book a new date
//
// Same dual-model as a defense's status + logistics, but the date lives in
// its own `seminarSchedule` field rather than being mirrored into `dueDate`
// (see isDefenseDateConfirmed for what mirroring it cost the defense flow).
// Every attempt that reached a yes/no answer is kept on `seminarAttempts`.
//
// HTTP layer: controllers/seminarController.ts.

import admin from 'firebase-admin';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import type { DocumentData } from 'firebase-admin/firestore';
import { db } from '../config/firebase.js';
import { notifyUser, type NotifyParams } from './notify.js';
import { resolveMilestoneScope, resolveStaffForScope, type ResourceScope } from './scopeAuthorization.js';
import type { ChainStage } from './workflowTemplates.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const TZ = 'Asia/Jerusalem';

export const SEMINAR_AWAITING_DATE = 'seminar_awaiting_date';
export const SEMINAR_SCHEDULED = 'seminar_scheduled';

export function isSeminarInProgress(status: string | null | undefined): boolean {
  return status === SEMINAR_AWAITING_DATE || status === SEMINAR_SCHEDULED;
}

/** The currently-booked slot. `date` is a plain Israel-calendar day
 *  (YYYY-MM-DD), like a defense's candidate dates — never a Timestamp, so it
 *  can't drift across midnight between the server and a client's timezone. */
export interface SeminarSlot {
  date: string;
  time: string;
  location: string;
  note: string;
  setById: string;
  setByName: string;
  setAt: FirebaseFirestore.Timestamp;
}

export interface SeminarAttempt {
  date: string;
  time: string;
  location: string;
  outcome: 'performed' | 'not_performed';
  note: string;
  decidedById: string;
  decidedByName: string;
  decidedAt: FirebaseFirestore.Timestamp;
}

export interface SeminarContactRequest {
  id: string;
  studentId: string;
  studentName: string;
  message: string;
  createdAt: FirebaseFirestore.Timestamp;
  /** Set once she books/changes the date or records an outcome. */
  resolvedAt: FirebaseFirestore.Timestamp | null;
}

export function todayInIsrael(): string {
  return dayjs().tz(TZ).format('YYYY-MM-DD');
}

/** When the booked talk starts, Israel time. The yes/no on whether it took
 *  place opens from this moment, not from midnight of that day. */
export function seminarStartsAt(slot: { date: string; time: string }): dayjs.Dayjs {
  return dayjs.tz(`${slot.date}T${slot.time}`, TZ);
}

export function seminarHasStarted(slot: { date: string; time: string }): boolean {
  return !seminarStartsAt(slot).isAfter(dayjs());
}

export function isValidIsoDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).format('YYYY-MM-DD') === value;
}

export function isValidClockTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function formatSeminarDay(date: string): string {
  return dayjs(date).format('DD/MM/YYYY');
}

/** Everything a transaction writes when the supervisor's chain finishes on a
 *  seminar milestone. currentStageIndex moves past the last stage so the
 *  chain's own approve/reject/grade endpoints all answer "not awaiting
 *  that" — a repeat click can't re-enter the chain and wipe a booked date. */
export function seminarHandoffFields(routing: ChainStage[]): Record<string, unknown> {
  return {
    status: SEMINAR_AWAITING_DATE,
    currentStageIndex: routing.length,
    seminarAwaitingDateSince: admin.firestore.FieldValue.serverTimestamp(),
  };
}

/** Who runs the seminar calendar for this milestone — the administrative
 *  coordinator, with the plain coordinator as a fallback so a major with
 *  nobody in that role doesn't strand the student silently. */
async function seminarStaffIds(resource: ResourceScope): Promise<string[]> {
  const secretaries = await resolveStaffForScope('administrative_secretary', resource, [], [], false);
  return secretaries.length > 0 ? secretaries : resolveStaffForScope('coordinator', resource, [], [], false);
}

function milestoneTitle(m: FirebaseFirestore.DocumentData) {
  return { he: m.nameHe ?? m.type ?? '', en: m.nameEn ?? m.type ?? '' };
}

type StaffCopy = { titleHe: string; titleEn: string; bodyHe: string; bodyEn: string };

/** Whose seminar this is — every staff notice names the student, their
 *  supervisor(s) and the thesis topic (a bare "seminar date changed" email
 *  left the reader guessing). */
interface SeminarWho {
  student: { he: string; en: string };
  supervisor: { he: string; en: string };
  project: { he: string; en: string };
}

async function seminarWho(m: FirebaseFirestore.DocumentData): Promise<SeminarWho> {
  const studentIds = ((m.studentIds ?? []) as string[]).filter(Boolean);
  const supervisorIds = [m.supervisorId, m.secondarySupervisorId].filter(Boolean) as string[];
  const refs = [...studentIds, ...supervisorIds].map((id) => db.collection('users').doc(id));
  const [users, projectSnap] = await Promise.all([
    refs.length ? db.getAll(...refs) : Promise.resolve([] as FirebaseFirestore.DocumentSnapshot[]),
    m.projectId ? db.collection('projects').doc(m.projectId).get() : Promise.resolve(null),
  ]);
  const byId = new Map(users.map((u) => [u.id, u.data() ?? {}]));
  const names = (ids: string[], lang: 'he' | 'en') => ids
    .map((id) => { const u = byId.get(id) ?? {}; return (lang === 'he' ? u.displayNameHe : u.displayNameEn) || u.displayName || ''; })
    .filter(Boolean).join(', ');
  const project = projectSnap?.data() ?? {};
  return {
    student: { he: names(studentIds, 'he') || 'לא ידוע', en: names(studentIds, 'en') || 'unknown' },
    supervisor: { he: names(supervisorIds, 'he') || '—', en: names(supervisorIds, 'en') || '—' },
    project: { he: project.titleHe || project.titleEn || '—', en: project.titleEn || project.titleHe || '—' },
  };
}

/** One line for the in-app notice: student · supervisor · topic. */
function whoLine(w: SeminarWho): { he: string; en: string } {
  return {
    he: `סטודנט/ית: ${w.student.he} · מנחה: ${w.supervisor.he} · נושא: "${w.project.he}"`,
    en: `Student: ${w.student.en} · Supervisor: ${w.supervisor.en} · Topic: "${w.project.en}"`,
  };
}

/** A staff/supervisor seminar notice: the in-app body carries the who-line,
 *  the email (template seminar_staff_notice) names the student in the subject
 *  and lists student, supervisor, topic and — when booked — the date. */
function seminarNoticeContent(copy: StaffCopy, w: SeminarWho, slot?: { day: string; time: string; location?: string | null; note?: string | null }) {
  const who = whoLine(w);
  return {
    titleHe: `${copy.titleHe} — ${w.student.he}`,
    titleEn: `${copy.titleEn} — ${w.student.en}`,
    bodyHe: `${copy.bodyHe} — ${who.he}`,
    bodyEn: `${copy.bodyEn} — ${who.en}`,
    emailData: {
      subject: { he: `${copy.titleHe} — ${w.student.he}`, en: `${copy.titleEn} — ${w.student.en}` },
      message: { he: copy.bodyHe, en: copy.bodyEn },
      studentName: w.student,
      supervisorName: w.supervisor,
      projectTitle: w.project,
      ...(slot ? { date: slot.day, time: slot.time, location: slot.location ?? '', note: slot.note ?? '' } : {}),
    },
  };
}

function seminarStaffNotice(uid: string, milestoneId: string, m: FirebaseFirestore.DocumentData, copy: StaffCopy, w: SeminarWho): NotifyParams {
  return {
    recipientId: uid,
    type: 'seminar_staff_notice',
    inAppType: 'seminar_action_needed',
    ...seminarNoticeContent(copy, w),
    relatedProjectId: m.projectId ?? null,
    relatedMilestoneId: milestoneId,
    taskKind: 'seminar',
    taskRoleCandidates: ['administrative_secretary', 'coordinator'],
    channels: { sms: false, whatsapp: false },
  };
}

async function notifySeminarStaff(milestoneId: string, m: FirebaseFirestore.DocumentData, copy: StaffCopy): Promise<void> {
  const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: m.facultyId ?? '' };
  const [staffIds, w] = await Promise.all([seminarStaffIds(resource), seminarWho(m)]);
  await Promise.all(staffIds.map((uid) =>
    notifyUser(seminarStaffNotice(uid, milestoneId, m, copy, w))
      .catch((err) => console.error(`notifySeminarStaff: failed for ${uid} on milestone ${milestoneId}:`, err))
  ));
}

function dateNeededCopy(m: FirebaseFirestore.DocumentData): StaffCopy {
  const title = milestoneTitle(m);
  return {
    titleHe: 'יש לקבוע מועד סמינר',
    titleEn: 'Seminar date needed',
    bodyHe: `המנחה אישר/ה את "${title.he}" — יש לקבוע לסטודנט/ית מועד להרצאת הסמינר.`,
    bodyEn: `The supervisor approved "${title.en}" — please set the student's seminar date.`,
  };
}

function outcomeNeededCopy(m: FirebaseFirestore.DocumentData, date: string): StaffCopy {
  const title = milestoneTitle(m);
  const day = formatSeminarDay(date);
  return {
    titleHe: 'האם הסמינר התקיים?',
    titleEn: 'Did the seminar take place?',
    bodyHe: `מועד "${title.he}" (${day}) עבר — יש לסמן אם הסטודנט/ית ביצע/ה את הסמינר.`,
    bodyEn: `The date of "${title.en}" (${day}) has passed — please record whether the student performed it.`,
  };
}

async function notifySeminarStudents(
  m: FirebaseFirestore.DocumentData,
  milestoneId: string,
  content: Omit<NotifyParams, 'recipientId' | 'relatedProjectId' | 'relatedMilestoneId'>,
): Promise<void> {
  await Promise.all(((m.studentIds ?? []) as string[]).map((studentId) =>
    notifyUser({
      recipientId: studentId,
      relatedProjectId: m.projectId ?? null,
      relatedMilestoneId: milestoneId,
      ...content,
    }).catch((err) => console.error(`notifySeminarStudents: failed for ${studentId} on milestone ${milestoneId}:`, err))
  ));
}

/** The supervisor just approved — tell her to book a date, and tell the
 *  student the milestone isn't stuck, it's waiting on that date. */
export async function onSeminarChainComplete(milestoneId: string, m: FirebaseFirestore.DocumentData): Promise<void> {
  const title = milestoneTitle(m);
  await notifySeminarStaff(milestoneId, m, dateNeededCopy(m));
  const bodyHe = `"${title.he}" אושר/ה על ידי המנחה. הרכזת האדמיניסטרטיבית תקבע מועד להרצאה ותישלח אליך הודעה.`;
  const bodyEn = `"${title.en}" was approved by your supervisor. The administrative coordinator will set the date and you'll be notified.`;
  await notifySeminarStudents(m, milestoneId, {
    type: 'general',
    inAppType: 'seminar_supervisor_approved',
    titleHe: 'המנחה אישר/ה את הסמינר',
    titleEn: 'Your supervisor approved the seminar',
    bodyHe,
    bodyEn,
    emailData: { message: { he: bodyHe, en: bodyEn } },
  });
}

/** A student imported mid-thesis (roster file) whose current milestone is the
 *  seminar: they're already past the supervisor's part, so the milestone is
 *  created straight in seminar_awaiting_date — tell the calendar staff. The
 *  student isn't told (they may not have signed up; the roadmap shows it). */
export async function onImportedSeminarWaiting(milestoneId: string, m: FirebaseFirestore.DocumentData): Promise<void> {
  const title = milestoneTitle(m);
  await notifySeminarStaff(milestoneId, m, {
    titleHe: 'יש לקבוע מועד סמינר',
    titleEn: 'Seminar date needed',
    bodyHe: `סטודנט/ית שהועלה/תה מקובץ ממתין/ה ל"${title.he}" — יש לקבוע מועד להרצאת הסמינר.`,
    bodyEn: `A student imported from the roster file is waiting for "${title.en}" — please set the seminar date.`,
  });
}

export async function notifySeminarDateSet(
  milestoneId: string,
  m: FirebaseFirestore.DocumentData,
  slot: Pick<SeminarSlot, 'date' | 'time' | 'location' | 'note'>,
  rescheduled: boolean,
): Promise<void> {
  const title = milestoneTitle(m);
  const day = formatSeminarDay(slot.date);
  const place = slot.location ? ` · ${slot.location}` : '';
  const copy = {
    titleHe: rescheduled ? 'מועד הסמינר עודכן' : 'נקבע מועד לסמינר',
    titleEn: rescheduled ? 'Seminar date changed' : 'Seminar date set',
    bodyHe: `מועד "${title.he}": ${day} בשעה ${slot.time}${place}.`,
    bodyEn: `"${title.en}" is on ${day} at ${slot.time}${place}.`,
  };
  await notifySeminarStudents(m, milestoneId, {
    type: 'seminar_date_set',
    ...copy,
    emailData: {
      milestoneTitle: title,
      date: day,
      time: slot.time,
      location: slot.location,
      note: slot.note,
      rescheduled: rescheduled ? '1' : '',
    },
  });
  const supervisorIds = [m.supervisorId, m.secondarySupervisorId].filter(Boolean) as string[];
  const w = supervisorIds.length ? await seminarWho(m) : null;
  await Promise.all(supervisorIds.map((uid) =>
    notifyUser({
      recipientId: uid,
      type: 'seminar_staff_notice',
      inAppType: 'seminar_date_set',
      ...seminarNoticeContent(copy, w!, { day, time: slot.time, location: slot.location, note: slot.note }),
      relatedProjectId: m.projectId ?? null,
      relatedMilestoneId: milestoneId,
      channels: { sms: false, whatsapp: false },
    }).catch((err) => console.error(`notifySeminarDateSet: supervisor notify failed for ${uid}:`, err))
  ));
}

/** The student didn't give the talk — they're told, and she gets the same
 *  "book a date" task she got the first time (the milestone can't move
 *  without it). */
export async function notifySeminarNotPerformed(
  milestoneId: string,
  m: FirebaseFirestore.DocumentData,
  date: string,
  note: string,
): Promise<void> {
  const title = milestoneTitle(m);
  const day = formatSeminarDay(date);
  await notifySeminarStudents(m, milestoneId, {
    type: 'seminar_not_performed',
    titleHe: 'הסמינר לא התקיים',
    titleEn: 'Seminar not performed',
    bodyHe: `"${title.he}" לא בוצע במועד ${day}. הרכזת האדמיניסטרטיבית תקבע מועד חדש.${note ? ` הערה: ${note}` : ''}`,
    bodyEn: `"${title.en}" wasn't performed on ${day}. The administrative coordinator will set a new date.${note ? ` Note: ${note}` : ''}`,
    emailData: { milestoneTitle: title, date: day, note },
  });
  await notifySeminarStaff(milestoneId, m, {
    titleHe: 'יש לקבוע מועד סמינר חדש',
    titleEn: 'New seminar date needed',
    bodyHe: `"${title.he}" לא בוצע במועד ${day} — יש לקבוע מועד חדש.`,
    bodyEn: `"${title.en}" wasn't performed on ${day} — please set a new date.`,
  });
}

export async function notifySeminarContactRequest(
  milestoneId: string,
  m: FirebaseFirestore.DocumentData,
  studentName: string,
  message: string,
): Promise<void> {
  const title = milestoneTitle(m);
  const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: m.facultyId ?? '' };
  const staffIds = await seminarStaffIds(resource);
  await Promise.all(staffIds.map((uid) =>
    notifyUser({
      recipientId: uid,
      type: 'seminar_contact_request',
      inAppType: 'seminar_contact_request',
      titleHe: 'פנייה מסטודנט/ית בנוגע לסמינר',
      titleEn: 'Student message about a seminar',
      bodyHe: `${studentName} בנוגע ל"${title.he}": ${message}`,
      bodyEn: `${studentName} about "${title.en}": ${message}`,
      // The student's own words stay off the lock screen.
      pushBodyHe: `${studentName} פנה/תה בנוגע ל"${title.he}".`,
      pushBodyEn: `${studentName} sent a message about "${title.en}".`,
      relatedProjectId: m.projectId ?? null,
      relatedMilestoneId: milestoneId,
      taskKind: 'seminar',
      taskRoleCandidates: ['administrative_secretary', 'coordinator'],
      emailData: { studentName, milestoneTitle: title, message },
      channels: { sms: false, whatsapp: false },
    }).catch((err) => console.error(`notifySeminarContactRequest: failed for ${uid}:`, err))
  ));
}

/** Hourly sweep: a booked talk's start time has passed with no yes/no
 *  recorded — asks her for the answer once per date (the milestone blocks the
 *  student until someone records it, and nothing else would raise it). */
export async function sendSeminarOutcomeReminders(): Promise<void> {
  const snap = await db.collection('milestones')
    .where('seminarScheduling', '==', true)
    .where('status', '==', SEMINAR_SCHEDULED)
    .get();
  for (const doc of snap.docs) {
    const m = doc.data();
    const date: string | undefined = m.seminarSchedule?.date;
    if (!date || !m.seminarSchedule?.time || !seminarHasStarted(m.seminarSchedule) || m.seminarOutcomeReminderFor === date) continue;
    await notifySeminarStaff(doc.id, m, outcomeNeededCopy(m, date));
    await doc.ref.update({ seminarOutcomeReminderFor: date });
  }
}

/** On app start (POST /api/notifications/reconcile-tasks): every seminar
 *  waiting on the calendar staff — no date yet, or its time passed with no
 *  yes/no — whose task never reached this user (they got the role or scope
 *  after the one-time alert went out) gets one now, in-app only. That task is
 *  what lights the Seminars tab badge until the work is done. */
export async function catchUpSeminarTasks(uid: string): Promise<number> {
  const snap = await db.collection('milestones').where('seminarScheduling', '==', true).get();
  const needing = snap.docs.filter((d) => {
    const m = d.data();
    if (m.status === SEMINAR_AWAITING_DATE) return true;
    return m.status === SEMINAR_SCHEDULED && !!m.seminarSchedule?.date && !!m.seminarSchedule?.time && seminarHasStarted(m.seminarSchedule);
  });
  if (!needing.length) return 0;

  const open = await db.collection('notifications')
    .where('recipientId', '==', uid)
    .where('pendingTask', '==', true)
    .get();
  const covered = new Set(open.docs
    .filter((d) => d.data().type === 'seminar_action_needed')
    .map((d) => d.data().relatedMilestoneId));

  let created = 0;
  for (const doc of needing) {
    if (covered.has(doc.id)) continue;
    const m = doc.data();
    const resource = (await resolveMilestoneScope(doc.id)) ?? { facultyId: m.facultyId ?? '' };
    if (!(await seminarStaffIds(resource)).includes(uid)) continue;
    const copy = m.status === SEMINAR_AWAITING_DATE ? dateNeededCopy(m) : outcomeNeededCopy(m, m.seminarSchedule.date);
    const notice = seminarStaffNotice(uid, doc.id, m, copy, await seminarWho(m));
    await notifyUser({ ...notice, channels: { email: false, push: false, sms: false, whatsapp: false } });
    created++;
  }
  return created;
}

// ── Opening a seminar when it becomes current ───────────────────────────────
// Fed every milestone snapshot change by milestoneChangeSignal.ts (like
// relativeDueDates.ts): a project that still has a 'pending' seminar
// milestone is re-checked after any change to one of its milestones (and on
// startup), so the seminar opens whichever path finished the one before it.

const OPEN_DONE = new Set(['coordinator_approved', 'completed']);

/** Opens the project's seminar for date-setting if it is now the current
 *  milestone. Transactional and idempotent (only a 'pending' one moves). */
export async function openSeminarIfCurrent(projectId: string): Promise<boolean> {
  const snap = await db.collection('milestones').where('projectId', '==', projectId).get();
  const docs = snap.docs.slice().sort((a, b) => (Number(a.data().order) || 0) - (Number(b.data().order) || 0));
  const current = docs.find((d) => !OPEN_DONE.has(d.data().status));
  if (!current || !current.data().seminarScheduling || current.data().status !== 'pending') return false;
  const project = (await db.collection('projects').doc(projectId).get()).data();
  if (!project || project.isArchived) return false;

  const opened = await db.runTransaction(async (tx) => {
    const fresh = (await tx.get(current.ref)).data();
    if (!fresh?.seminarScheduling || fresh.status !== 'pending') return null;
    tx.update(current.ref, { ...seminarHandoffFields((fresh.routing ?? []) as ChainStage[]), seminarOpenedDirectly: true });
    return fresh;
  });
  if (!opened) return false;

  const title = milestoneTitle(opened);
  await notifySeminarStaff(current.id, opened, {
    titleHe: 'יש לקבוע מועד סמינר',
    titleEn: 'Seminar date needed',
    bodyHe: `סטודנט/ית הגיע/ה לשלב "${title.he}" — יש לקבוע מועד להרצאת הסמינר.`,
    bodyEn: `A student reached "${title.en}" — please set the seminar date.`,
  });
  if (!opened.importedSeminarHandoff) {
    const bodyHe = `הגעת לשלב "${title.he}". אין צורך בהגשה — הרכזת האדמיניסטרטיבית תקבע מועד להרצאה ותישלח אליך הודעה.`;
    const bodyEn = `You've reached "${title.en}". No submission is needed — the administrative coordinator will set the date and you'll be notified.`;
    await notifySeminarStudents(opened, current.id, {
      type: 'general',
      inAppType: 'seminar_supervisor_approved',
      titleHe: 'שלב הסמינר נפתח',
      titleEn: 'Seminar stage opened',
      bodyHe,
      bodyEn,
      emailData: { message: { he: bodyHe, en: bodyEn } },
    });
  }
  return true;
}

const pendingSeminarsByProject = new Map<string, Set<string>>();
const projectsToCheck = new Set<string>();
let openTimer: NodeJS.Timeout | null = null;

export function noteMilestoneForSeminarOpening(docId: string, data: DocumentData | null): void {
  let projectId: string | null = typeof data?.projectId === 'string' ? data.projectId : null;
  if (!projectId) {
    for (const [pid, set] of pendingSeminarsByProject) if (set.has(docId)) { projectId = pid; break; }
  }
  if (!projectId) return;
  const set = pendingSeminarsByProject.get(projectId) ?? new Set<string>();
  if (data?.seminarScheduling === true && data.status === 'pending') set.add(docId); else set.delete(docId);
  if (set.size) pendingSeminarsByProject.set(projectId, set); else pendingSeminarsByProject.delete(projectId);
  if (!set.size) return;
  projectsToCheck.add(projectId);
  if (openTimer) return;
  openTimer = setTimeout(async () => {
    openTimer = null;
    const ids = [...projectsToCheck];
    projectsToCheck.clear();
    for (const id of ids) {
      await openSeminarIfCurrent(id).catch((err) => console.error(`openSeminarIfCurrent(${id}) failed:`, err));
    }
  }, 2000);
}
