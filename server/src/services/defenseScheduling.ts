// src/services/defenseScheduling.ts
//
// Defense date matching: each examiner on a project's defense panel (any
// size — the panel size is configured per faculty/degree via workflow
// templates, see workflowTemplates.ts's examinerCount) submits a list of
// candidate dates (within a window anchored to when the panel was assigned);
// once every panel member has submitted, a date common to ALL of them is
// locked in automatically — if none exists the coordinator resolves the
// conflict (see resolveKeepExaminers / resolveReplaceExaminer, which replaces
// exactly one member while keeping everyone else's already-submitted dates).
// All cross-examiner state lives on the project's `type: 'defense'` milestone
// doc under `dateMatching` — see the plan doc for the full shape.

import admin from 'firebase-admin';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { db } from '../config/firebase.js';
import { sendNotificationEmail } from './emailService.js';
import { resolveStaffForScope } from './scopeAuthorization.js';
import { routingHasExaminerStage } from './milestoneRouting.js';
import { notifyUser } from './notify.js';
import {
  assignExaminersAndNotify,
  createDefenseAccessGrant,
  type ExaminerAssignmentInput,
} from './examinerAccess.js';

dayjs.extend(utc);
dayjs.extend(timezone);

// Institution is in Israel — all window/expiry boundaries are computed in
// this fixed zone rather than server-local time, which may not be Israel.
const TZ = 'Asia/Jerusalem';

export type ExaminerKey = string; // `${'internal'|'external'}:${ref}`

export interface DefensePanelMember {
  type: 'internal' | 'external';
  ref: string; // uid for internal, examinerTokens doc id for external
  displayName: string;
  email?: string; // required for external
}

export function examinerKeyOf(member: Pick<DefensePanelMember, 'type' | 'ref'>): ExaminerKey {
  return `${member.type}:${member.ref}`;
}

// ── Coordinator-picks mode ───────────────────────────────────────────────────
// Electrical M.Sc. project (template flag coordinatorPicksDefenseDate): the
// examiners AND the project's supervisor each pick exactly
// COORDINATOR_PICK_COUNT dates; once all have, the milestone waits at
// DEFENSE_DATE_COORDINATOR for the administrative coordinator, who decides
// the date (reserveDefenseDate) and then the time/place (assignDefense).
// Nothing is matched automatically, so there is never a date_conflict.
export const COORDINATOR_PICK_COUNT = 3;
export const DEFENSE_DATE_COORDINATOR = 'defense_date_coordinator';
export const COORDINATOR_PICK_ROLES = ['administrative_secretary', 'system_admin'];

export function supervisorPickKey(uid: string): ExaminerKey {
  return `supervisor:${uid}`;
}

export function isCoordinatorPickMode(milestone: FirebaseFirestore.DocumentData | undefined | null): boolean {
  return milestone?.coordinatorPicksDefenseDate === true || milestone?.dateMatching?.mode === 'coordinator_picks';
}

// ── Israeli work-week (Sun–Thu) ──────────────────────────────────────────────
function isSunThu(d: dayjs.Dayjs): boolean {
  const dow = d.day(); // 0=Sun .. 6=Sat
  return dow >= 0 && dow <= 4;
}

// ── Date window: this month + the following month, anchored once ──────────
export function computeDefenseWindow(anchor: Date): { windowStart: Date; windowEnd: Date } {
  const a = dayjs.tz(anchor, TZ);
  return {
    windowStart: a.startOf('month').toDate(),
    windowEnd: a.add(1, 'month').endOf('month').toDate(),
  };
}

// ── Common-date matching: earliest date shared by EVERY list wins ──────────
export function computeCommonDateAcross(dateLists: string[][]): string | null {
  if (dateLists.length === 0) return null;
  let common = new Set(dateLists[0]);
  for (const dates of dateLists.slice(1)) {
    if (common.size === 0) break;
    const next = new Set(dates);
    common = new Set([...common].filter((d) => next.has(d)));
  }
  return [...common].sort()[0] ?? null;
}

/** Every date shared by EVERY list, ascending. */
export function computeCommonDatesAcross(dateLists: string[][]): string[] {
  if (dateLists.length === 0) return [];
  let common = new Set(dateLists[0]);
  for (const dates of dateLists.slice(1)) {
    const next = new Set(dates);
    common = new Set([...common].filter((d) => next.has(d)));
  }
  return [...common].sort();
}

/** Coordinator-picks defense: the dates every participant of the current
 *  round picked. Two or more → the administrative coordinator must choose
 *  among them (one is set automatically; none → any date). */
export function sharedPickDates(milestone: FirebaseFirestore.DocumentData): string[] {
  const dm = milestone.dateMatching;
  const round = dm?.rounds?.[dm?.currentRound ?? -1];
  if (!round?.panel?.length) return [];
  const lists = round.panel.map((k: string) => {
    const sub = dm.submissions?.[k];
    return sub && sub.roundIndex === dm.currentRound ? (sub.candidateDates ?? []) : null;
  });
  if (lists.some((l: string[] | null) => l === null)) return [];
  return computeCommonDatesAcross(lists as string[][]);
}

// ── Auto-pick fallback: nearest Sun-Thu to day 32, clamped to [+25,+40] ─────
export function autoPickDate(decisionDate: Date): string {
  const lower = dayjs.tz(decisionDate, TZ).add(25, 'day').startOf('day');
  const upper = dayjs.tz(decisionDate, TZ).add(40, 'day').startOf('day');
  const target = dayjs.tz(decisionDate, TZ).add(32, 'day').startOf('day');

  const offsets: number[] = [0];
  for (let i = 1; i <= 8; i++) offsets.push(i, -i);

  for (const offset of offsets) {
    const candidate = target.add(offset, 'day');
    if (candidate.isBefore(lower) || candidate.isAfter(upper)) continue;
    if (isSunThu(candidate)) return candidate.format('YYYY-MM-DD');
  }
  // [25,40] always spans more than 2 full weeks, so a Sun-Thu day always
  // exists in range — this is a defensive fallback only.
  return lower.format('YYYY-MM-DD');
}

export function validateCandidateDates(dates: string[], windowStart: Date, windowEnd: Date): string | null {
  if (!Array.isArray(dates) || dates.length === 0) return 'At least one candidate date is required.';
  const start = dayjs.tz(windowStart, TZ).startOf('day');
  const end = dayjs.tz(windowEnd, TZ).endOf('day');
  // The window's lower bound is "1st of the assignment month," but the panel
  // can be assigned any day within that month — days before today are inside
  // the nominal window yet already unusable for scheduling a future defense.
  const today = dayjs().tz(TZ).startOf('day');
  const lowerBound = start.isAfter(today) ? start : today;
  for (const raw of dates) {
    const parsed = dayjs.tz(raw, TZ);
    if (!parsed.isValid() || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `Invalid date: ${raw}`;
    if (parsed.isBefore(lowerBound) || parsed.isAfter(end)) return `Date ${raw} is outside the allowed window.`;
    if (!isSunThu(parsed)) return `Date ${raw} falls on a weekend (Fri/Sat) — defenses run Sun-Thu only.`;
  }
  return null;
}

export async function findDefenseMilestoneRef(projectId: string) {
  const snap = await db.collection('milestones')
    .where('projectId', '==', projectId)
    .where('type', '==', 'defense')
    .limit(1)
    .get();
  if (snap.empty) throw new Error('No defense milestone found for this project.');
  return snap.docs[0]!.ref;
}

/**
 * Builds the defense panel from an assignExaminersAndNotify() result and
 * opens the defense date-matching window for it. Only fires once at least 1
 * examiner was assigned — a re-assignment that ends up with 0 (shouldn't
 * normally happen) doesn't start scheduling since there's no one to gather
 * dates from.
 *
 * Shared between coordinatorController.ts's single-tier approval path and
 * gradSchoolHeadController.ts's msc_thesis second-tier approval (P1 #5) —
 * moved here from coordinatorController.ts so both can call it without a
 * cross-controller import.
 */
export async function openDefenseSchedulingIfPanelReady(
  projectId: string,
  result: { internalUids: string[]; externalNotified: Array<{ name: string; email: string; token: string }> },
): Promise<void> {
  const internalMembers: DefensePanelMember[] = await Promise.all(
    result.internalUids.map(async (uid) => {
      const userSnap = await db.collection('users').doc(uid).get();
      return { type: 'internal' as const, ref: uid, displayName: userSnap.data()?.displayName ?? 'Unknown' };
    }),
  );
  const externalMembers: DefensePanelMember[] = result.externalNotified.map((e) => ({
    type: 'external' as const, ref: e.token, displayName: e.name, email: e.email,
  }));
  const panel = [...internalMembers, ...externalMembers];

  if (panel.length === 0) return;

  try {
    await initDefenseScheduling(projectId, panel);
  } catch (error) {
    // Most commonly: no 'defense' milestone exists yet for this project.
    // Don't fail the examiner-assignment request over it — log for follow-up.
    console.error(`Failed to open defense scheduling for project ${projectId}:`, error);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Opening the window — called once a defense panel of any size is confirmed.
// ─────────────────────────────────────────────────────────────────────────────

export async function initDefenseScheduling(projectId: string, panel: DefensePanelMember[]): Promise<void> {
  if (panel.length === 0) throw new Error('A defense panel must have at least 1 examiner.');

  const milestoneRef = await findDefenseMilestoneRef(projectId);
  // If this defense milestone carries a pre-check-only chain (see
  // ChainStage.onlyIfRequiresExaminers / milestoneRouting.ts's
  // isChainDriven), scheduling may only open once that chain has actually
  // finished — the "checked according to the chain, then examined" order.
  // A defense milestone with no routing at all (every pre-existing one, or
  // any template that never configures a chain for it) is unaffected —
  // scheduling opens immediately, exactly as before this gate existed.
  const milestoneData = (await milestoneRef.get()).data() ?? {};
  const routing = milestoneData.routing ?? [];
  if (routing.length > 0 && !routingHasExaminerStage(routing) && !milestoneData.chainPrecheckComplete) {
    throw new Error('This defense milestone still has unfinished pre-checks in its approval chain.');
  }
  // A coordinator already reserved the date directly (reserveDefenseDate
  // below) — the panel joins that date instead of reopening date matching,
  // which would overwrite it and send the examiners off to pick dates.
  if (milestoneData.dateReservedBy && (milestoneData.status === 'defense_date_set' || milestoneData.status === 'scheduled')) {
    await attachPanelToReservedDate(projectId, milestoneRef, milestoneData, panel);
    return;
  }
  const { windowStart, windowEnd } = computeDefenseWindow(new Date());
  const panelKeys = panel.map(examinerKeyOf);
  // Internal examiners' dashboards are found via an `examinerIds
  // array-contains uid` query — set it now (not only once assignDefense
  // runs at the very end) so they see this milestone from round 0 onward.
  const internalIds = panel.filter((m) => m.type === 'internal').map((m) => m.ref);

  // Coordinator-picks mode: the supervisor picks dates too. They join the
  // round's panel (who must submit) but not defensePanel (who examines).
  const pickMode = isCoordinatorPickMode(milestoneData);
  const supervisorId: string | null = pickMode ? (milestoneData.supervisorId ?? null) : null;
  const participantNames: Record<string, string> = Object.fromEntries(panel.map((m) => [examinerKeyOf(m), m.displayName]));
  if (supervisorId) {
    const supSnap = await db.collection('users').doc(supervisorId).get();
    participantNames[supervisorPickKey(supervisorId)] = supSnap.data()?.displayName ?? '';
  }
  const roundPanel = supervisorId ? [...panelKeys, supervisorPickKey(supervisorId)] : panelKeys;

  await milestoneRef.update({
    defensePanel: panel,
    examinerIds: internalIds,
    // Every screen that displays "who's examining" (student dashboard,
    // coordinator dashboard, Students Report drill-down) reads this flat
    // field — examinerIds alone only carries internal uids, so an
    // external-only or mixed panel used to leave every one of those screens
    // showing no names at all despite defensePanel already having them.
    examinerNames: panel.map((m) => m.displayName),
    dateMatching: {
      windowStart: admin.firestore.Timestamp.fromDate(windowStart),
      windowEnd: admin.firestore.Timestamp.fromDate(windowEnd),
      windowAnchoredAt: admin.firestore.FieldValue.serverTimestamp(),
      currentRound: 0,
      finalDate: null,
      submissions: {},
      ...(pickMode ? { mode: 'coordinator_picks', requiredDates: COORDINATOR_PICK_COUNT, participantNames } : {}),
      rounds: [{
        roundIndex: 0,
        panel: roundPanel,
        startedAt: admin.firestore.Timestamp.now(),
        outcome: 'pending',
        matchedDate: null,
        resolvedBy: null,
      }],
    },
    status: 'awaiting_defense_date',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await db.collection('projects').doc(projectId).update({
    defensePanel: panel,
    defenseSchedulingState: 'awaiting_defense_date',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await notifyPanelToSubmitDates(panel, projectId, pickMode);
  if (supervisorId) await notifySupervisorToPickDates(supervisorId, projectId, milestoneRef.id);
}

async function notifySupervisorToPickDates(supervisorId: string, projectId: string, milestoneId: string): Promise<void> {
  await notifyUser({
    recipientId: supervisorId,
    type: 'defense_dates_requested_supervisor',
    titleHe: 'נדרשת בחירת 3 מועדים להגנה',
    titleEn: 'Pick 3 dates for the defense',
    bodyHe: `שובצו בוחנים להגנת הפרויקט שבהנחייתך. יש לבחור ${COORDINATOR_PICK_COUNT} תאריכים שבהם את/ה פנוי/ה — אם כולם יבחרו באותו תאריך הוא ייקבע אוטומטית, אחרת הרכזת האדמיניסטרטיבית תקבע את המועד.`,
    bodyEn: `Examiners were assigned to your project's defense. Please pick ${COORDINATOR_PICK_COUNT} dates you are available — if everyone picks the same date it is set automatically, otherwise the administrative coordinator sets the date.`,
    relatedProjectId: projectId,
    relatedMilestoneId: milestoneId,
    taskKind: 'defense',
    taskRoleCandidates: ['supervisor'],
  }).catch((err) => console.error(`Failed to notify supervisor ${supervisorId} to pick defense dates:`, err));
}

/** Coordinator-picks defense whose date was set automatically (everyone
 *  picked it): the administrative coordinator sets the time, place and format. */
async function notifyCoordinatorToSetLogistics(milestoneId: string, projectId: string, studentNames: string, dateISO: string): Promise<void> {
  const project = (await db.collection('projects').doc(projectId).get()).data() ?? {};
  const scope = {
    facultyId: project.facultyId ?? '',
    major: project.major || undefined,
    degreeLevel: project.degreeType || undefined,
    processType: project.projectType || undefined,
  };
  const date = dayjs.tz(dateISO, TZ).format('DD/MM/YYYY');
  const recipients = await resolveStaffForScope('administrative_secretary', scope, [], [], false);
  for (const uid of recipients) {
    await notifyUser({
      recipientId: uid,
      type: 'defense_logistics_coordinator',
      titleHe: 'נקבע מועד הגנה — יש לקבוע שעה ומקום',
      titleEn: 'Defense date set — set the time and place',
      bodyHe: `הבוחנים והמנחה בחרו כולם בתאריך ${date} להגנת ${studentNames || 'הסטודנט/ית'}, והמועד נקבע אוטומטית. יש לקבוע את השעה, המקום ואופן ההגנה.`,
      bodyEn: `The examiners and the supervisor all picked ${date} for ${studentNames || "the student's"} defense, so the date was set automatically. Please set the time, place and format.`,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      taskKind: 'defense',
      taskRoleCandidates: ['administrative_secretary'],
      emailData: { students: studentNames, date },
    }).catch((err) => console.error(`Failed to notify admin coordinator ${uid} to set defense logistics:`, err));
  }
}

async function notifyCoordinatorToSetDate(milestoneId: string, projectId: string, studentNames: string, sharedDates: string[] = []): Promise<void> {
  const project = (await db.collection('projects').doc(projectId).get()).data() ?? {};
  const scope = {
    facultyId: project.facultyId ?? '',
    major: project.major || undefined,
    degreeLevel: project.degreeType || undefined,
    processType: project.projectType || undefined,
  };
  const recipients = await resolveStaffForScope('administrative_secretary', scope, [], [], false);
  const sharedLabel = sharedDates.map((d) => dayjs.tz(d, TZ).format('DD/MM/YYYY')).join(', ');
  for (const uid of recipients) {
    await notifyUser({
      recipientId: uid,
      type: 'defense_date_coordinator',
      titleHe: 'נדרשת קביעת מועד הגנה',
      titleEn: 'Set the defense date',
      bodyHe: sharedDates.length > 1
        ? `הבוחנים והמנחה בחרו כולם בתאריכים ${sharedLabel} להגנת ${studentNames || 'הסטודנט/ית'}. יש לבחור אחד מהם ולקבוע שעה ומקום.`
        : `הבוחנים והמנחה בחרו ${COORDINATOR_PICK_COUNT} מועדים כל אחד להגנת ${studentNames || 'הסטודנט/ית'}. יש לקבוע את התאריך והשעה.`,
      bodyEn: sharedDates.length > 1
        ? `The examiners and the supervisor all picked ${sharedLabel} for ${studentNames || "the student's"} defense. Please choose one of them and set the time and place.`
        : `The examiners and the supervisor each picked ${COORDINATOR_PICK_COUNT} dates for ${studentNames || "the student's"} defense. Please set the date and time.`,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      taskKind: 'defense',
      taskRoleCandidates: ['administrative_secretary'],
      emailData: { students: studentNames, sharedDates: sharedLabel },
    }).catch((err) => console.error(`Failed to notify admin coordinator ${uid} to set a defense date:`, err));
  }
}

async function attachPanelToReservedDate(
  projectId: string,
  milestoneRef: FirebaseFirestore.DocumentReference,
  milestone: FirebaseFirestore.DocumentData,
  panel: DefensePanelMember[],
): Promise<void> {
  const internalIds = panel.filter((m) => m.type === 'internal').map((m) => m.ref);
  const dateISO = dayjs(milestone.dueDate.toDate()).tz(TZ).format('YYYY-MM-DD');
  await milestoneRef.update({
    defensePanel: panel,
    examinerIds: internalIds,
    examinerNames: panel.map((m) => m.displayName),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await db.collection('projects').doc(projectId).update({
    defensePanel: panel,
    // Logistics were already set — the project doc mirrors the panel's internal members.
    ...(milestone.status === 'scheduled' ? { defenseExaminerIds: internalIds } : {}),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const dateLabel = dayjs.tz(dateISO, TZ).format('DD/MM/YYYY');
  for (const member of panel.filter((m) => m.type === 'internal')) {
    await db.collection('notifications').add({
      recipientId: member.ref,
      type: 'defense_date_matched',
      priority: 'normal',
      titleHe: 'נקבע מועד הגנה',
      titleEn: 'Defense date set',
      bodyHe: `ההגנה נקבעה לתאריך ${dateLabel}.`,
      bodyEn: `The defense is set for ${dateLabel}.`,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneRef.id,
      chatId: null,
      targetScreen: 'examiner_schedule',
    });
  }
  await afterDateFinalized(milestoneRef.id, dateISO);
}

// ─────────────────────────────────────────────────────────────────────────────
// Reserving the date directly — the coordinator picks it, no examiner matching.
// ─────────────────────────────────────────────────────────────────────────────

/** A refusal with the message to show the caller (and the HTTP status to use). */
export class DefenseDateError extends Error {
  constructor(public readonly en: string, public readonly he: string, public readonly status = 409) {
    super(en);
  }
}

/** Format, not in the past, Sunday-Thursday (the same rule as examiners' candidate dates). */
export function validateReservedDate(dateISO: unknown): { en: string; he: string } | null {
  // The round trip rejects dates dayjs would silently roll over (2026-13-45, 2026-02-30).
  if (typeof dateISO !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateISO) || dayjs.tz(dateISO, TZ).format('YYYY-MM-DD') !== dateISO) {
    return { en: 'Date must be in YYYY-MM-DD format.', he: 'התאריך חייב להיות בפורמט YYYY-MM-DD.' };
  }
  const parsed = dayjs.tz(dateISO, TZ);
  if (parsed.isBefore(dayjs().tz(TZ).startOf('day'))) {
    const shown = parsed.format('DD/MM/YYYY');
    return { en: `The defense date ${shown} (day/month/year) has already passed — check the day/month order.`, he: `תאריך ההגנה ${shown} (יום/חודש/שנה) כבר עבר — שימו לב לסדר היום והחודש.` };
  }
  if (!isSunThu(parsed)) {
    return { en: 'Defenses run Sunday to Thursday — please pick another day.', he: 'הגנות מתקיימות בימים א׳–ה׳ בלבד — יש לבחור יום אחר.' };
  }
  return null;
}

const FINISHED_MILESTONE_STATUSES = new Set(['coordinator_approved', 'completed']);

/**
 * The coordinator fixes the defense date herself. Allowed while the defense is
 * 'pending' (the student reached it and nothing was set up yet — every earlier
 * milestone must be finished), or still waiting on the examiners' dates
 * ('awaiting_defense_date' / 'date_conflict' — this overrides the matching).
 * Moves it to 'defense_date_set', the same state date matching ends in, so
 * the logistics step (time, place, format) and everything after it is
 * unchanged. Examiners can be assigned before or after: see
 * attachPanelToReservedDate.
 */
export async function reserveDefenseDate(
  milestoneId: string,
  coordinatorId: string,
  dateISO: string,
  opts: { mayDecidePicks?: boolean } = {},
): Promise<void> {
  const milestoneRef = db.collection('milestones').doc(milestoneId);

  await db.runTransaction(async (transaction) => {
    const milestoneSnap = await transaction.get(milestoneRef);
    if (!milestoneSnap.exists) throw new DefenseDateError('Milestone not found.', 'אבן הדרך לא נמצאה.', 404);
    const milestone = milestoneSnap.data()!;
    if (milestone.type !== 'defense') throw new DefenseDateError('This is not a defense milestone.', 'זו אינה אבן דרך של הגנה.', 400);
    // Coordinator-picks mode: only the administrative coordinator decides
    // (the faculty coordinator's Defenses tab shows the same card).
    if (isCoordinatorPickMode(milestone) && !opts.mayDecidePicks) {
      throw new DefenseDateError(
        'Only the administrative coordinator sets this defense date.',
        'את מועד ההגנה הזה קובעת הרכזת האדמיניסטרטיבית בלבד.',
        403,
      );
    }
    // Everyone picked the same two or more dates — she chooses among those only.
    if (isCoordinatorPickMode(milestone) && milestone.status === DEFENSE_DATE_COORDINATOR) {
      // Past shared dates drop out; with two or more shared originally, any
      // that remain bind her (one shared date is set automatically, never here).
      const today = dayjs().tz(TZ).format('YYYY-MM-DD');
      const shared = sharedPickDates(milestone).filter((d) => d >= today);
      if (shared.length > 0 && !shared.includes(dateISO)) {
        const label = shared.map((d) => dayjs.tz(d, TZ).format('DD/MM/YYYY')).join(', ');
        throw new DefenseDateError(
          `Everyone picked ${label} — choose one of these dates.`,
          `כל המשתתפים בחרו בתאריכים ${label} — יש לבחור אחד מהם.`,
        );
      }
    }
    if (!['pending', 'awaiting_defense_date', 'date_conflict', DEFENSE_DATE_COORDINATOR].includes(milestone.status)) {
      throw new DefenseDateError(
        'A date was already set for this defense — change it from its details.',
        'כבר נקבע מועד להגנה זו — ניתן לשנות אותו דרך פרטי ההגנה.',
      );
    }

    const projectRef = db.collection('projects').doc(milestone.projectId);
    const [projectSnap, siblingsSnap] = await Promise.all([
      transaction.get(projectRef),
      transaction.get(db.collection('milestones').where('projectId', '==', milestone.projectId)),
    ]);
    if (!projectSnap.exists) throw new DefenseDateError('Project not found.', 'הפרויקט לא נמצא.', 404);
    const project = projectSnap.data()!;

    if (milestone.status === 'pending') {
      const routing = milestone.routing ?? [];
      if (routing.length > 0 && !routingHasExaminerStage(routing) && !milestone.chainPrecheckComplete) {
        throw new DefenseDateError('This defense still has unfinished pre-checks.', 'להגנה זו עדיין יש בדיקות מקדימות שלא הסתיימו.');
      }
      const myOrder: number = typeof milestone.order === 'number' ? milestone.order : Number.MAX_SAFE_INTEGER;
      const unfinished = siblingsSnap.docs.some((d) => {
        const other = d.data();
        return d.id !== milestoneId && typeof other.order === 'number' && other.order < myOrder && !FINISHED_MILESTONE_STATUSES.has(other.status);
      });
      if (unfinished) {
        throw new DefenseDateError(
          'The student has not finished the earlier milestones yet.',
          'הסטודנט/ית עדיין לא סיים/ה את אבני הדרך הקודמות.',
        );
      }
    }

    const dateMatching = milestone.dateMatching;
    const rounds: any[] = Array.isArray(dateMatching?.rounds) ? [...dateMatching.rounds] : [];
    const currentRound: number | undefined = dateMatching?.currentRound;
    if (currentRound !== undefined && rounds[currentRound]) {
      rounds[currentRound] = {
        ...rounds[currentRound],
        outcome: 'resolved',
        matchedDate: dateISO,
        resolvedBy: { coordinatorId, decidedAt: admin.firestore.Timestamp.now(), action: isCoordinatorPickMode(milestone) ? 'coordinator_picked' : 'reserved_directly' },
      };
    }

    finalizeMatchedDate(transaction, {
      milestoneRef, projectRef, milestone,
      submissions: dateMatching?.submissions ?? {}, rounds,
      matchedDate: dateISO,
      studentIds: project.enrolledStudentIds ?? [], studentNames: '',
      supervisorId: project.supervisorId ?? null, facultyId: project.facultyId,
      panel: milestone.defensePanel ?? [],
      resolutionNote: isCoordinatorPickMode(milestone)
        ? 'המועד נקבע על ידי הרכזת האדמיניסטרטיבית מתוך המועדים שנבחרו.'
        : 'המועד נקבע על ידי הרכז/ת.',
    });
    transaction.update(milestoneRef, {
      dateReservedBy: coordinatorId,
      dateReservedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  // Examiners already on the panel (the override cases) get the usual
  // follow-up: external examiners are emailed and get their defense-day code.
  await afterDateFinalized(milestoneId, dateISO);
}

async function notifyPanelToSubmitDates(panel: DefensePanelMember[], projectId: string, pickMode = false): Promise<void> {
  for (const member of panel) {
    // External members are deliberately skipped here — they have no in-app
    // notification bell to reach, and the only other channel (email) was
    // firing a SEPARATE "submit your dates" email immediately at assignment
    // time, before the examiner had even opened their invitation or
    // accepted (DefenseDateSection only renders post-acceptance — see
    // app/examiner-access/page.tsx). That email also never actually
    // included the access link itself, so a recipient without their
    // original invitation email handy had no way to act on it at all. The
    // examiner_access_link template (createExternalExaminerAccess) now
    // mentions defense-date submission as part of accepting, so external
    // members need no separate notification here — internal examiners
    // still get their own in-app one below, since they have no equivalent
    // invitation email to fold this into.
    if (member.type !== 'internal') continue;
    await db.collection('notifications').add({
      recipientId: member.ref,
      type: 'defense_dates_requested',
      priority: 'normal',
      titleHe: 'נדרשת בחירת תאריכים להגנה',
      titleEn: 'Defense date selection required',
      bodyHe: pickMode
        ? `שובצת כבוחן/ת בהגנה. יש לבחור ${COORDINATOR_PICK_COUNT} תאריכים שבהם את/ה פנוי/ה — אם כולם יבחרו באותו תאריך הוא ייקבע אוטומטית, אחרת הרכזת האדמיניסטרטיבית תקבע את המועד.`
        : 'שובצת כבוחן/ת בהגנה. יש לבחור תאריכים אפשריים באפליקציה.',
      bodyEn: pickMode
        ? `You have been assigned as a defense examiner. Please pick ${COORDINATOR_PICK_COUNT} dates you are available — if everyone picks the same date it is set automatically, otherwise the administrative coordinator sets the date.`
        : 'You have been assigned as a defense examiner. Please submit your available dates in the app.',
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectId,
      relatedMilestoneId: null,
      chatId: null,
      // Every recipient here is an internal panel member (see the type
      // !== 'internal' skip above) — same destination as the "date now set"
      // reminder below, so a multi-role user switched away from
      // internal_examiner doesn't see this in their notification list (see
      // notificationScreens.ts's screensForRole).
      targetScreen: 'examiner_schedule',
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Candidate date submission — shared by both the internal (verifyToken) and
// external (token-authenticated) endpoints, so the two-writer race is only
// ever resolved in one place.
// ─────────────────────────────────────────────────────────────────────────────

export interface SubmitDatesResult {
  matched: boolean;
  matchedDate?: string;
  conflict?: boolean;
  /** Examiner keys in the current round who haven't submitted their
   *  candidate dates yet — empty/absent once everyone has (that's exactly
   *  when matched/conflict gets decided). Replaces the old singular
   *  waitingOnOtherExaminer, which assumed exactly one other panelist. */
  waitingOn?: ExaminerKey[];
  /** Coordinator-picks mode: everyone picked; the administrative
   *  coordinator now sets the date. */
  toCoordinator?: boolean;
}

export async function submitCandidateDatesAndResolve(
  milestoneId: string,
  examinerKey: ExaminerKey,
  candidateDates: string[],
): Promise<SubmitDatesResult> {
  const milestoneRef = db.collection('milestones').doc(milestoneId);

  const txResult = await db.runTransaction(async (transaction) => {
    // ── reads ──
    const milestoneSnap = await transaction.get(milestoneRef);
    if (!milestoneSnap.exists) throw new Error('Milestone not found.');
    const milestone = milestoneSnap.data()!;
    if (milestone.type !== 'defense') throw new Error('Milestone is not a defense milestone.');

    const dateMatching = milestone.dateMatching;
    if (!dateMatching) throw new Error('Defense date matching has not been opened for this milestone yet.');

    const currentRound: number = dateMatching.currentRound;
    const rounds: any[] = [...dateMatching.rounds];
    const round = rounds[currentRound];
    if (!round || !round.panel.includes(examinerKey)) {
      throw new Error('You are not an active examiner for the current scheduling round.');
    }
    if (round.outcome !== 'pending') {
      throw new Error('This scheduling round has already been resolved.');
    }

    const validationError = validateCandidateDates(
      candidateDates,
      dateMatching.windowStart.toDate(),
      dateMatching.windowEnd.toDate(),
    );
    if (validationError) throw new Error(validationError);
    const pickMode = isCoordinatorPickMode(milestone);
    if (pickMode && (candidateDates.length !== COORDINATOR_PICK_COUNT || new Set(candidateDates).size !== COORDINATOR_PICK_COUNT)) {
      throw new Error(`Pick exactly ${COORDINATOR_PICK_COUNT} different dates.`);
    }

    const projectRef = db.collection('projects').doc(milestone.projectId);
    const projectSnap = await transaction.get(projectRef);
    if (!projectSnap.exists) throw new Error('Project not found.');
    const project = projectSnap.data()!;

    const studentIds: string[] = project.enrolledStudentIds ?? [];
    const studentSnaps = await Promise.all(
      studentIds.map((sid) => transaction.get(db.collection('users').doc(sid))),
    );
    const studentNames = studentSnaps.map((s) => s.data()?.displayName).filter(Boolean).join(', ');

    // ── compute ──
    const submissions = { ...(dateMatching.submissions ?? {}) };
    submissions[examinerKey] = {
      examinerKey,
      type: examinerKey.split(':')[0],
      ref: examinerKey.slice(examinerKey.indexOf(':') + 1),
      roundIndex: currentRound,
      candidateDates,
      submittedAt: admin.firestore.Timestamp.now(),
    };

    const waitingOn: ExaminerKey[] = round.panel.filter((k: string) => {
      const s = submissions[k];
      return !(s && s.roundIndex === currentRound);
    });

    // ── writes ──
    if (waitingOn.length > 0) {
      transaction.update(milestoneRef, { 'dateMatching.submissions': submissions });
      return { matched: false, waitingOn } as SubmitDatesResult;
    }

    // Everyone picked. Exactly one date all of them picked is set
    // automatically and the administrative coordinator only sets the time,
    // place and format. Two or more shared dates → she chooses among those
    // only (reserveDefenseDate enforces it); none → she decides the date.
    const pickShared = pickMode
      ? computeCommonDatesAcross(round.panel.map((k: string) => submissions[k].candidateDates))
      : [];
    const pickCommonDate = pickShared.length === 1 ? pickShared[0]! : null;
    if (pickMode && pickCommonDate) {
      rounds[currentRound] = { ...round, outcome: 'matched', matchedDate: pickCommonDate };
      finalizeMatchedDate(transaction, {
        milestoneRef, projectRef, milestone, submissions, rounds,
        matchedDate: pickCommonDate, studentIds, studentNames, supervisorId: project.supervisorId ?? null,
        facultyId: project.facultyId, panel: milestone.defensePanel ?? [],
        resolutionNote: 'המועד נקבע אוטומטית — כל הבוחנים והמנחה בחרו בו.',
      });
      return { matched: true, matchedDate: pickCommonDate, autoSetForCoordinator: true, studentNames } as SubmitDatesResult & { studentNames: string; autoSetForCoordinator: boolean };
    }
    if (pickMode) {
      rounds[currentRound] = { ...round, outcome: 'to_coordinator' };
      transaction.update(milestoneRef, {
        'dateMatching.submissions': submissions,
        'dateMatching.rounds': rounds,
        status: DEFENSE_DATE_COORDINATOR,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      transaction.update(projectRef, {
        defenseSchedulingState: DEFENSE_DATE_COORDINATOR,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return { matched: false, toCoordinator: true, studentNames, sharedDates: pickShared } as SubmitDatesResult & { studentNames: string; sharedDates: string[] };
    }

    const matchedDate = computeCommonDateAcross(round.panel.map((k: string) => submissions[k].candidateDates));
    const panel: DefensePanelMember[] = milestone.defensePanel ?? [];

    if (matchedDate) {
      rounds[currentRound] = { ...round, outcome: 'matched', matchedDate };
      finalizeMatchedDate(transaction, {
        milestoneRef, projectRef, milestone, submissions, rounds,
        matchedDate, studentIds, studentNames, supervisorId: project.supervisorId ?? null,
        facultyId: project.facultyId, panel, resolutionNote: null,
      });
    } else {
      rounds[currentRound] = { ...round, outcome: 'no_common_date' };
      await flagConflict(transaction, {
        milestoneRef, projectRef, submissions, rounds,
        projectId: milestone.projectId, studentNames, facultyId: project.facultyId,
      });
    }

    return {
      matched: !!matchedDate,
      matchedDate: matchedDate ?? undefined,
      conflict: !matchedDate,
    } as SubmitDatesResult;
  });

  // Post-commit side effects that can't run inside a Firestore transaction
  // (sending email, creating a second doc keyed off the first's result).
  if (txResult.matched && txResult.matchedDate) {
    await afterDateFinalized(milestoneId, txResult.matchedDate);
  }
  if ((txResult as { autoSetForCoordinator?: boolean }).autoSetForCoordinator && txResult.matchedDate) {
    const { studentNames, autoSetForCoordinator: _auto, ...rest } = txResult as SubmitDatesResult & { studentNames?: string; autoSetForCoordinator?: boolean };
    const projectId = (await milestoneRef.get()).data()?.projectId;
    if (projectId) await notifyCoordinatorToSetLogistics(milestoneId, projectId, studentNames ?? '', txResult.matchedDate);
    return rest;
  }
  if (txResult.toCoordinator) {
    const { studentNames, sharedDates, ...rest } = txResult as SubmitDatesResult & { studentNames?: string; sharedDates?: string[] };
    const projectId = (await milestoneRef.get()).data()?.projectId;
    if (projectId) await notifyCoordinatorToSetDate(milestoneId, projectId, studentNames ?? '', sharedDates ?? []);
    return rest;
  }

  return txResult;
}

// ── Shared finalize/conflict helpers (used by submit + coordinator resolution) ──

function finalizeMatchedDate(
  transaction: FirebaseFirestore.Transaction,
  params: {
    milestoneRef: FirebaseFirestore.DocumentReference;
    projectRef: FirebaseFirestore.DocumentReference;
    milestone: FirebaseFirestore.DocumentData;
    submissions: Record<string, any>;
    rounds: any[];
    matchedDate: string;
    studentIds: string[];
    studentNames: string;
    supervisorId: string | null;
    facultyId: string;
    panel: DefensePanelMember[];
    resolutionNote: string | null;
  },
): void {
  const { milestoneRef, projectRef, submissions, rounds, matchedDate, studentIds, supervisorId, panel, resolutionNote } = params;
  const matchedTimestamp = admin.firestore.Timestamp.fromDate(dayjs.tz(matchedDate, TZ).startOf('day').toDate());

  transaction.update(milestoneRef, {
    'dateMatching.submissions': submissions,
    'dateMatching.rounds': rounds,
    'dateMatching.finalDate': matchedTimestamp,
    dueDate: matchedTimestamp,
    status: 'defense_date_set',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  transaction.update(projectRef, {
    defenseDate: matchedTimestamp,
    defenseSchedulingState: 'defense_date_set',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const dateLabel = dayjs.tz(matchedDate, TZ).format('DD/MM/YYYY');
  const noteHe = resolutionNote ? ` ${resolutionNote}` : '';

  studentIds.forEach((studentId) => {
    transaction.set(db.collection('notifications').doc(), {
      recipientId: studentId,
      type: 'defense_date_matched',
      priority: 'normal',
      titleHe: 'נקבע מועד הגנה',
      titleEn: 'Defense date set',
      bodyHe: `ההגנה שלך נקבעה לתאריך ${dateLabel}.${noteHe} השעה, החדר והבניין ייקבעו בהמשך על ידי הרכז.`,
      bodyEn: `Your defense is set for ${dateLabel}.${resolutionNote ? ' ' + resolutionNote : ''} Time, room, and building will follow from the coordinator.`,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectRef.id,
      relatedMilestoneId: milestoneRef.id,
      chatId: null,
    });
  });

  if (supervisorId) {
    transaction.set(db.collection('notifications').doc(), {
      recipientId: supervisorId,
      type: 'defense_date_matched',
      priority: 'normal',
      titleHe: 'נקבע מועד הגנה לפרויקט',
      titleEn: 'Defense date set for project',
      bodyHe: `נקבע מועד הגנה בתאריך ${dateLabel}.`,
      bodyEn: `A defense date has been set for ${dateLabel}.`,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectRef.id,
      relatedMilestoneId: milestoneRef.id,
      chatId: null,
    });
  }

  panel.filter((m) => m.type === 'internal').forEach((member) => {
    transaction.set(db.collection('notifications').doc(), {
      recipientId: member.ref,
      type: 'defense_date_matched',
      priority: 'normal',
      titleHe: 'נקבע מועד הגנה',
      titleEn: 'Defense date set',
      bodyHe: `ההגנה נקבעה לתאריך ${dateLabel}.`,
      bodyEn: `The defense is set for ${dateLabel}.`,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectRef.id,
      relatedMilestoneId: milestoneRef.id,
      chatId: null,
      // Internal panel members only — sends them straight to their Schedule
      // tab, where the newly-set date now shows.
      targetScreen: 'examiner_schedule',
    });
  });
}

async function flagConflict(
  transaction: FirebaseFirestore.Transaction,
  params: {
    milestoneRef: FirebaseFirestore.DocumentReference;
    projectRef: FirebaseFirestore.DocumentReference;
    submissions: Record<string, any>;
    rounds: any[];
    projectId: string;
    studentNames: string;
    facultyId: string;
  },
): Promise<void> {
  const { milestoneRef, projectRef, submissions, rounds, projectId, studentNames, facultyId } = params;

  transaction.update(milestoneRef, {
    'dateMatching.submissions': submissions,
    'dateMatching.rounds': rounds,
    status: 'date_conflict',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  transaction.update(projectRef, {
    defenseSchedulingState: 'date_conflict',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Resolving "the coordinator(s) of this faculty" is a plain read, done
  // ahead of the write below — coordinator rosters don't change fast enough
  // for this to need transactional consistency.
  // includeSystemAdmin: false — notification fan-out, not an authorization
  // check; system_admin only wants system-detected errors/bugs or
  // feedback-tab messages. See resolveStaffForScope's doc comment.
  const coordinatorUids = await resolveStaffForScope('coordinator', { facultyId }, [], [], false);

  coordinatorUids.forEach((uid) => {
    transaction.set(db.collection('notifications').doc(), {
      recipientId: uid,
      type: 'defense_date_conflict_urgent',
      priority: 'urgent',
      titleHe: '⚠️ דחוף: לא נמצא מועד הגנה משותף',
      titleEn: '⚠️ Urgent: No common defense date found',
      bodyHe: `הבוחנים לא מצאו תאריך משותף עבור הגנת ${studentNames || 'הסטודנט/ים'}. נדרשת החלטתך.`,
      bodyEn: `Examiners could not find a common defense date for ${studentNames || "the student's"} defense. Your decision is required.`,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneRef.id,
      chatId: null,
      // resolveStaffForScope('coordinator', ..., includeSystemAdmin: false)
      // only ever returns coordinator/administrative_secretary — both
      // resolve to the same targetScreenFor(role, 'defense') destination
      // (the Defense tab), so no per-recipient role lookup is needed here.
      targetScreen: 'coordinator_defense',
    });
  });
}

async function afterDateFinalized(milestoneId: string, matchedDate: string): Promise<void> {
  const milestoneSnap = await db.collection('milestones').doc(milestoneId).get();
  const milestone = milestoneSnap.data();
  if (!milestone) return;
  const panel: DefensePanelMember[] = milestone.defensePanel ?? [];
  const externalMembers = panel.filter((m) => m.type === 'external' && m.email);

  for (const member of externalMembers) {
    await sendNotificationEmail({
      toEmail: member.email!,
      type: 'defense_date_matched',
      lang: 'he',
      data: { name: member.displayName, date: dayjs.tz(matchedDate, TZ).format('DD/MM/YYYY') },
    }).catch((err) => console.error(`Failed to email defense date to ${member.email}:`, err));

    await createDefenseAccessGrant({
      originExaminerTokenCode: member.ref,
      projectId: milestone.projectId,
      milestoneId,
      examinerName: member.displayName,
      examinerEmail: member.email!,
      examinerLanguage: 'he',
      defenseDateISO: matchedDate,
    }).catch((err) => console.error(`Failed to create defense-day access grant for ${member.email}:`, err));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Coordinator conflict resolution.
// ─────────────────────────────────────────────────────────────────────────────

export async function resolveKeepExaminers(milestoneId: string, coordinatorId: string): Promise<{ date: string }> {
  const milestoneRef = db.collection('milestones').doc(milestoneId);
  const decisionDate = new Date();
  const pickedDate = autoPickDate(decisionDate);

  await db.runTransaction(async (transaction) => {
    const milestoneSnap = await transaction.get(milestoneRef);
    if (!milestoneSnap.exists) throw new Error('Milestone not found.');
    const milestone = milestoneSnap.data()!;
    if (milestone.status !== 'date_conflict') throw new Error('Milestone is not in a date-conflict state.');

    const projectRef = db.collection('projects').doc(milestone.projectId);
    const projectSnap = await transaction.get(projectRef);
    if (!projectSnap.exists) throw new Error('Project not found.');
    const project = projectSnap.data()!;

    const studentIds: string[] = project.enrolledStudentIds ?? [];
    const studentSnaps = await Promise.all(
      studentIds.map((sid) => transaction.get(db.collection('users').doc(sid))),
    );
    const studentNames = studentSnaps.map((s) => s.data()?.displayName).filter(Boolean).join(', ');

    const dateMatching = milestone.dateMatching;
    const currentRound: number = dateMatching.currentRound;
    const rounds: any[] = [...dateMatching.rounds];
    rounds[currentRound] = {
      ...rounds[currentRound],
      resolvedBy: { coordinatorId, decidedAt: admin.firestore.Timestamp.now(), action: 'keep_examiners', autoPickedDate: pickedDate },
    };

    finalizeMatchedDate(transaction, {
      milestoneRef, projectRef, milestone,
      submissions: dateMatching.submissions ?? {}, rounds,
      matchedDate: pickedDate, studentIds, studentNames,
      supervisorId: project.supervisorId ?? null, facultyId: project.facultyId,
      panel: milestone.defensePanel ?? [],
      resolutionNote: 'לא נמצא תאריך משותף, לכן הרכז/ת קבע/ה מועד זה.',
    });
  });

  await afterDateFinalized(milestoneId, pickedDate);
  return { date: pickedDate };
}

// CRITICAL FIX: this used to do a single plain read, compute the new
// panel/rounds from that possibly-stale snapshot, then two plain
// `.update()` calls with no re-check — unlike resolveKeepExaminers above,
// which wraps its equivalent read-check-write in db.runTransaction. A slow
// double-submit, or a second coordinator resolving the same conflict a
// different way (resolveKeepExaminers) in between, could commit after a
// resolution had already finalized the milestone, silently reverting
// `status` back to 'awaiting_defense_date' and starting a stray new round —
// undoing an already-notified defense date with no error to anyone.
//
// The fix can't simply be "wrap the whole function in a transaction" —
// assignExaminersAndNotify sends a real onboarding email (internal
// notification / external invite), and Firestore transactions can retry
// automatically on contention, which would risk sending that more than
// once. So the side-effecting call stays outside any transaction, and only
// the actual state check + write is transactional: it re-reads the
// milestone fresh and re-validates status AND that dateMatching.currentRound
// hasn't moved on since the initial read, aborting if either changed. In
// the rare case that abort fires, the new examiner may have already been
// onboarded for nothing — an acceptable trade-off next to the alternative
// of silently corrupting an already-finalized, already-notified date.
export async function resolveReplaceExaminer(
  milestoneId: string,
  coordinatorId: string,
  replacedExaminerKey: ExaminerKey,
  newExaminer: ExaminerAssignmentInput,
): Promise<void> {
  const milestoneRef = db.collection('milestones').doc(milestoneId);
  const milestoneSnap = await milestoneRef.get();
  if (!milestoneSnap.exists) throw new Error('Milestone not found.');
  const milestone = milestoneSnap.data()!;
  if (milestone.status !== 'date_conflict') throw new Error('Milestone is not in a date-conflict state.');

  const dateMatching = milestone.dateMatching;
  const currentRound: number = dateMatching.currentRound;
  const rounds: any[] = [...dateMatching.rounds];
  const round = rounds[currentRound];
  if (!round.panel.includes(replacedExaminerKey)) {
    throw new Error('The examiner to replace is not part of the current round.');
  }
  // Every OTHER panel member — not just a single one — carries their
  // already-submitted dates forward into the new round unchanged; only the
  // replaced slot needs fresh submission.
  const retainedKeys: string[] = round.panel.filter((k: string) => k !== replacedExaminerKey);

  const projectSnap = await db.collection('projects').doc(milestone.projectId).get();
  const project = projectSnap.data()!;
  const studentSnaps = await Promise.all(
    (project.enrolledStudentIds ?? []).map((sid: string) => db.collection('users').doc(sid).get()),
  );
  const studentName = studentSnaps.map((s) => s.data()?.displayName).filter(Boolean).join(', ');

  // Reuse the existing onboarding logic — unchanged for internal vs. external.
  // Deliberately outside the transaction below — see this function's own
  // header comment for why.
  const onboardResult = await assignExaminersAndNotify([newExaminer], {
    projectId: milestone.projectId,
    milestoneId,
    thesisTitle: project.titleHe || project.titleEn || '',
    studentName,
    lang: 'he',
  });
  const newMember: DefensePanelMember = newExaminer.type === 'internal'
    ? { type: 'internal', ref: onboardResult.internalUids[0]!, displayName: '' /* filled below */ }
    : { type: 'external', ref: onboardResult.externalNotified[0]!.token, displayName: onboardResult.externalNotified[0]!.name, email: onboardResult.externalNotified[0]!.email };

  if (newMember.type === 'internal') {
    const userSnap = await db.collection('users').doc(newMember.ref).get();
    newMember.displayName = userSnap.data()?.displayName ?? 'Unknown';
  }

  const newRoundIndex = currentRound + 1;
  const newKey = examinerKeyOf(newMember);

  await db.runTransaction(async (transaction) => {
    const freshMilestoneSnap = await transaction.get(milestoneRef);
    if (!freshMilestoneSnap.exists) throw new Error('Milestone not found.');
    const freshMilestone = freshMilestoneSnap.data()!;

    // Re-validate against the fresh read, not the initial snapshot above —
    // this is exactly what catches a concurrent resolution that landed
    // between the initial read and now.
    if (freshMilestone.status !== 'date_conflict') {
      throw new Error('This defense-date conflict was already resolved by someone else.');
    }
    if (freshMilestone.dateMatching?.currentRound !== currentRound) {
      throw new Error('This round was already superseded by another resolution.');
    }

    const freshRounds: any[] = [...freshMilestone.dateMatching.rounds];
    const freshRound = freshRounds[currentRound];
    const retainedMembers = (freshMilestone.defensePanel as DefensePanelMember[]).filter(
      (m) => retainedKeys.includes(examinerKeyOf(m)),
    );
    const newPanel = [...retainedMembers, newMember];

    freshRounds[currentRound] = {
      ...freshRound,
      resolvedBy: {
        coordinatorId, decidedAt: admin.firestore.Timestamp.now(), action: 'replace_examiner',
        replacedExaminerKey, newExaminerKey: newKey,
      },
    };
    // Same window carried forward on purpose — see plan: recomputing it would
    // make the retained examiners' already-submitted dates incomparable.
    freshRounds.push({
      roundIndex: newRoundIndex,
      panel: [...retainedKeys, newKey],
      startedAt: admin.firestore.Timestamp.now(),
      outcome: 'pending',
      matchedDate: null,
      resolvedBy: null,
    });

    const freshSubmissions = { ...(freshMilestone.dateMatching.submissions ?? {}) };
    for (const retainedKey of retainedKeys) {
      const retainedSubmission = (freshMilestone.dateMatching.submissions ?? {})[retainedKey];
      if (retainedSubmission) {
        freshSubmissions[retainedKey] = { ...retainedSubmission, roundIndex: newRoundIndex };
      }
    }

    transaction.update(milestoneRef, {
      defensePanel: newPanel,
      examinerIds: newPanel.filter((m) => m.type === 'internal').map((m) => m.ref),
      examinerNames: newPanel.map((m) => m.displayName),
      'dateMatching.currentRound': newRoundIndex,
      'dateMatching.rounds': freshRounds,
      'dateMatching.submissions': freshSubmissions,
      status: 'awaiting_defense_date',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    transaction.update(db.collection('projects').doc(milestone.projectId), {
      defensePanel: newPanel,
      defenseSchedulingState: 'awaiting_defense_date',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  await notifyPanelToSubmitDates([newMember], milestone.projectId, isCoordinatorPickMode(milestone));
}
