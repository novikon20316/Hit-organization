// services/signupRequests.ts
//
// Signup for students who are NOT on the approved-students list
// (services/studentRoster.ts): their signup is kept as a *request* and no
// account exists until the administrative coordinator of their program
// approves it.
//
// What keeps a waiting student out is that they have no users/{uid} doc:
// verifyToken answers 404 and firestore.rules find no role, so the Firebase
// login they made while signing up (needed to prove their email) opens
// nothing. Approval is what creates the users doc.
//
// signupRequests/{sha256(email)} — server only (no firestore.rules match =
// denied to every client). One doc per mailbox, so one open request each.
//
// For students this is OFF until a system_admin turns it on per faculty
// (system/signupApproval.facultyIds).
//
// Staff use the same requests (kind 'staff', submitStaffSignupRequest). There
// is no staff list to check them against, so every staff signup waits for
// approval, in every faculty. Their request names only a faculty, so any of
// that faculty's administrative coordinators may decide it.

import crypto from 'crypto';
import type { DocumentData, DocumentReference, Transaction } from 'firebase-admin/firestore';
import { db, auth } from '../config/firebase.js';
import type { AuthUser, ResourceScope } from './scopeAuthorization.js';
import { resolveStaffForScope, withinCoordinatorScope } from './scopeAuthorization.js';
import { MAJORS_BY_FACULTY } from '../config/majors.js';
import { PROGRAMS } from '../config/programs.js';
import { getRosterEntry, normalizeStudentId, rosterDocId, type RosterEntry } from './studentRoster.js';
import { nameMatchesRoster } from './studentNameMatch.js';
import { writePrivateContact } from './privateContact.js';
import { finishPlaceholderClaim, mergedClaimDoc } from './placeholderUsers.js';
import { placeImportedStudent } from './importedStudentPlacement.js';
import { logAuditEvent } from './auditLog.js';
import { sendNotificationEmail } from './emailService.js';
import { notifyUser } from './notify.js';
import { WEBSITE_URL } from '../config/links.js';
import { barredFromThesis, STAFF_RANKS, STAFF_TITLES, type StaffRank, type StaffTitle } from '../config/staffRank.js';
import { findUserByAnyEmail } from './userEmails.js';
import { linkPendingSupervisorAssignments } from './pendingSupervisorLink.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_ATTEMPTS = 3;
export const REMIND_AFTER_MS = 3 * DAY_MS;
export const EXPIRE_AFTER_MS = 30 * DAY_MS;
export const DELETE_AFTER_MS = 30 * DAY_MS;
/** Off-list students must prove a HIT mailbox; Gmail proves nothing. */
export const REQUEST_EMAIL_DOMAIN = 'my.hit.ac.il';
/** Staff mailboxes only: @my.hit.ac.il is what students have. */
export const STAFF_EMAIL_DOMAIN = 'hit.ac.il';

export type SignupRequestStatus = 'pending' | 'approved' | 'rejected' | 'expired';

interface RequestBase {
  uid: string;
  email: string;
  status: SignupRequestStatus;
  attempts: number;
  /** Epoch ms. */
  requestedAt: number;
  facultyId: string;
  displayName: string;
  phoneNumber: string | null;
  /** The users doc to create on approval — built by syncData, never client input as-is. */
  profile: DocumentData;
  notifiedAt: number | null;
  remindedAt: number | null;
  decidedAt: number | null;
  decidedBy: string | null;
  decidedByName: string | null;
  rejectionReason: string | null;
}

export interface StudentSignupRequest extends RequestBase {
  /** Missing on requests made before staff could sign up. */
  kind?: 'student';
  studentId: string;
  degreeType: 'bachelors' | 'masters';
  major: string;
}

export interface StaffSignupRequest extends RequestBase {
  kind: 'staff';
  academicTitle: StaffTitle;
  academicRank: StaffRank;
}

export type SignupRequest = StudentSignupRequest | StaffSignupRequest;

/** A refusal with a code the clients translate. */
export class SignupRequestError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

const requests = () => db.collection('signupRequests');

export function signupRequestRef(email: string): DocumentReference {
  return requests().doc(crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex'));
}

export function hasRequestEmailDomain(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${REQUEST_EMAIL_DOMAIN}`);
}

// ── Per-faculty switch ──────────────────────────────────────────────────────

const settingsRef = () => db.collection('system').doc('signupApproval');

export async function getApprovalFaculties(): Promise<string[]> {
  const ids = (await settingsRef().get()).data()?.facultyIds;
  return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && !!MAJORS_BY_FACULTY[id]) : [];
}

export async function setApprovalFaculties(facultyIds: string[], actorUid: string): Promise<string[]> {
  const clean = [...new Set(facultyIds)].filter((id) => !!MAJORS_BY_FACULTY[id]);
  await settingsRef().set({ facultyIds: clean, updatedBy: actorUid, updatedAt: new Date().toISOString() });
  return clean;
}

/** Real program only: the faculty + program + degree decide who reviews it. */
export function isRealProgram(facultyId: unknown, major: unknown, degreeType: unknown): boolean {
  return PROGRAMS.some((p) => p.facultyId === facultyId && p.major === major && p.degreeType === degreeType);
}

// ── Submitting (inside syncData's transaction) ──────────────────────────────

export interface NewSignupRequest {
  uid: string;
  email: string;
  studentId: string;
  phoneNumber: string | null;
  profile: DocumentData;
}

export type SubmitOutcome = 'created' | 'already_pending' | 'too_many_attempts';

/** `existing` must have been read in the same transaction. A request that is
 *  still waiting is never changed (so a student can't switch it to another
 *  coordinator); only its login uid follows the mailbox. */
export function writeSignupRequest(
  tx: Transaction,
  ref: DocumentReference,
  existing: SignupRequest | undefined,
  data: NewSignupRequest,
  now = Date.now(),
): SubmitOutcome {
  if (existing?.status === 'pending') {
    if (existing.uid !== data.uid) tx.update(ref, { uid: data.uid, 'profile.uid': data.uid });
    return 'already_pending';
  }
  const attempts = (existing?.attempts ?? 0) + 1;
  if (attempts > MAX_ATTEMPTS) return 'too_many_attempts';
  const doc: SignupRequest = {
    ...newRequest(data, attempts, now),
    studentId: normalizeStudentId(data.studentId),
    degreeType: data.profile.degreeType,
    major: data.profile.major,
  };
  tx.set(ref, doc);
  return 'created';
}

const newRequest = (data: Omit<NewSignupRequest, 'studentId'>, attempts: number, now: number): RequestBase => ({
  uid: data.uid,
  email: data.email,
  status: 'pending',
  attempts,
  requestedAt: now,
  facultyId: data.profile.facultyId,
  displayName: data.profile.displayName,
  phoneNumber: data.phoneNumber,
  profile: data.profile,
  notifiedAt: null,
  remindedAt: null,
  decidedAt: null,
  decidedBy: null,
  decidedByName: null,
  rejectionReason: null,
});

// ── Submitting: staff ───────────────────────────────────────────────────────

export function hasStaffEmailDomain(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`);
}

export interface StaffSignupInput { displayName: unknown; facultyId: unknown; academicTitle: unknown; academicRank: unknown }

/** `login` is the verified token's own uid and email, never client input. */
export async function submitStaffSignupRequest(
  login: { uid: string; email: string },
  input: StaffSignupInput,
  now = Date.now(),
): Promise<Exclude<SubmitOutcome, 'too_many_attempts'>> {
  const email = login.email.trim().toLowerCase();
  if (!hasStaffEmailDomain(email)) throw new SignupRequestError(403, 'STAFF_NEEDS_HIT_EMAIL');
  const displayName = typeof input.displayName === 'string' ? input.displayName.trim().replace(/\s+/g, ' ') : '';
  const academicTitle = STAFF_TITLES.find((t) => t === input.academicTitle);
  const academicRank = STAFF_RANKS.find((r) => r === input.academicRank);
  const { facultyId } = input;
  if (displayName.split(' ').filter((w) => w.length >= 2).length < 2 || displayName.length > 100
    || typeof facultyId !== 'string' || !Object.keys(MAJORS_BY_FACULTY).includes(facultyId) || !academicTitle || !academicRank) {
    throw new SignupRequestError(400, 'INVALID_DETAILS');
  }
  if (await findUserByAnyEmail(email)) throw new SignupRequestError(409, 'HAS_ACCOUNT');

  const hebrew = /[\u0590-\u05FF]/.test(displayName);
  const profile: DocumentData = {
    uid: login.uid,
    email,
    displayName,
    displayNameHe: hebrew ? displayName : '',
    displayNameEn: hebrew ? '' : displayName,
    role: 'supervisor',
    roles: ['supervisor'],
    facultyId,
    academicTitle,
    academicRank,
    additionalRoles: [],
    degreeType: null,
    yearOfStudy: null,
    major: null,
    studentId: null,
    isActive: true,
    isValidated: true,
    profileComplete: true,
    hasActiveProject: false,
    language: 'he',
    totp_enabled: false,
    totp_last_verified: null,
    hasSeenOnboardingTour: false,
    seenFieldGuides: [],
    isEligibleForProcess: false,
  };
  const ref = signupRequestRef(email);
  const outcome = await db.runTransaction(async (tx): Promise<SubmitOutcome> => {
    const [userSnap, existingSnap] = await Promise.all([tx.get(db.collection('users').doc(login.uid)), tx.get(ref)]);
    if (userSnap.exists) throw new SignupRequestError(409, 'HAS_ACCOUNT');
    const existing = existingSnap.data() as SignupRequest | undefined;
    if (existing?.status === 'pending') {
      if (existing.uid !== login.uid) tx.update(ref, { uid: login.uid, 'profile.uid': login.uid });
      return 'already_pending';
    }
    const attempts = (existing?.attempts ?? 0) + 1;
    if (attempts > MAX_ATTEMPTS) return 'too_many_attempts';
    const doc: StaffSignupRequest = {
      ...newRequest({ uid: login.uid, email, phoneNumber: null, profile }, attempts, now),
      kind: 'staff', academicTitle, academicRank,
    };
    tx.set(ref, doc);
    return 'created';
  });
  if (outcome === 'too_many_attempts') throw new SignupRequestError(403, 'REQUEST_LIMIT');
  if (outcome === 'created') {
    await logAuditEvent({
      userId: login.uid, userRole: 'supervisor', action: 'signup_request_submitted', entityType: 'signupRequest', entityId: ref.id,
      newValue: { kind: 'staff', facultyId, academicTitle, academicRank, displayName },
      explanation: 'Staff signup — waiting for the administrative coordinator.',
    });
  }
  return outcome;
}

// ── Who may see / decide ────────────────────────────────────────────────────

type Scoped = Pick<StudentSignupRequest, 'kind' | 'facultyId' | 'major' | 'degreeType'> | Pick<StaffSignupRequest, 'kind' | 'facultyId'>;

const scopeOf = (r: Scoped): ResourceScope => (r.kind === 'staff'
  ? { facultyId: r.facultyId }
  : { facultyId: r.facultyId, major: r.major, degreeLevel: r.degreeType });

export function canDecide(user: AuthUser | undefined, r: Scoped): boolean {
  if (!user) return false;
  const roles = [user.role, ...user.roles];
  if (roles.includes('system_admin')) return true;
  return roles.includes('administrative_secretary') && withinCoordinatorScope(user, scopeOf(r));
}

// ── Listing, with what the reviewer should notice ───────────────────────────

export interface SignupRequestFlags {
  /** Blocks approval. */
  alreadyRegistered: boolean;
  invalidIdNumber: boolean;
  /** On the list now, everything matching — safe to approve. */
  onListMatching: boolean;
  /** On the list under this faculty + degree, but with another name. */
  listName: string | null;
  /** On the list under this faculty + degree, but for another program. */
  listMajor: string | null;
  /** On the list only under another faculty / degree. */
  onListElsewhere: boolean;
  /** Other waiting requests with the same ID number. */
  otherRequestsSameId: number;
}

/** Israeli ID check digit. */
export function isValidIsraeliId(id: string): boolean {
  if (!/^\d{9}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const p = Number(id[i]) * (i % 2 === 0 ? 1 : 2);
    sum += p > 9 ? p - 9 : p;
  }
  return sum % 10 === 0;
}

const isRealAccount = (u: DocumentData) => u.isPlaceholder !== true;

async function flagsFor(r: StudentSignupRequest): Promise<SignupRequestFlags> {
  const [users, listRows, sameId] = await Promise.all([
    db.collection('users').where('studentId', '==', r.studentId).get(),
    db.collection('approvedStudents').where('studentId', '==', r.studentId).get(),
    requests().where('studentId', '==', r.studentId).get(),
  ]);
  const ownKey = rosterDocId(r.studentId, r.facultyId, r.degreeType);
  const row = listRows.docs.find((d) => d.id === ownKey)?.data();
  const nameOk = !!row?.fullName && nameMatchesRoster(row.fullName, [r.displayName]);
  const majorOk = !row?.major || row.major === r.major;
  return {
    alreadyRegistered: row?.used === true || users.docs.some((d) => d.id !== r.uid && isRealAccount(d.data())),
    invalidIdNumber: !isValidIsraeliId(r.studentId),
    onListMatching: !!row && !row.used && nameOk && majorOk,
    listName: row && !nameOk ? (row.fullName || '—') : null,
    listMajor: row && !majorOk ? row.major : null,
    onListElsewhere: !row && listRows.size > 0,
    otherRequestsSameId: sameId.docs.filter((d) => d.data().status === 'pending' && d.data().uid !== r.uid).length,
  };
}

export interface StaffRequestFlags {
  /** Blocks approval: the email already belongs to an account. */
  alreadyRegistered: boolean;
  /** Other staff accounts with the same name, by email — perhaps this person. */
  sameNameEmails: string[];
  /** This rank may not supervise theses in this faculty. */
  noThesis: boolean;
  /** ...yet the student list names them as a supervisor of this many theses. */
  listedTheses: number;
}

const nameKey = (name: unknown) => String(name ?? '').trim().toLowerCase().split(/\s+/).sort().join(' ');

async function staffFlagsFor(r: StaffSignupRequest): Promise<StaffRequestFlags> {
  const noThesis = barredFromThesis(r, r.facultyId);
  const roster = db.collection('approvedStudents');
  const [owner, staff, primary, secondary] = await Promise.all([
    findUserByAnyEmail(r.email),
    db.collection('users').where('facultyId', 'in', [r.facultyId, 'all']).get(),
    noThesis ? roster.where('inProgress.supervisorEmail', '==', r.email).get() : null,
    noThesis ? roster.where('inProgress.secondarySupervisorEmail', '==', r.email).get() : null,
  ]);
  const key = nameKey(r.displayName);
  return {
    alreadyRegistered: !!owner,
    sameNameEmails: staff.docs.map((d) => d.data())
      .filter((u) => u.role !== 'student' && u.uid !== r.uid && [u.displayName, u.displayNameHe, u.displayNameEn].some((n) => nameKey(n) === key))
      .map((u) => String(u.email ?? '')),
    noThesis,
    listedTheses: [...(primary?.docs ?? []), ...(secondary?.docs ?? [])].filter((d) => d.data().inProgress?.projectType === 'thesis').length,
  };
}

/** `includeStaff`: app versions from before staff signup can't show those. */
export async function listSignupRequests(user: AuthUser, view: 'pending' | 'decided', includeStaff = true) {
  const statuses: SignupRequestStatus[] = view === 'pending' ? ['pending'] : ['approved', 'rejected', 'expired'];
  const snap = await requests().where('status', 'in', statuses).get();
  const mine = snap.docs
    .map((d) => ({ id: d.id, r: d.data() as SignupRequest }))
    .filter(({ r }) => canDecide(user, r) && (includeStaff || r.kind !== 'staff'))
    .sort((a, b) => (view === 'pending' ? a.r.requestedAt - b.r.requestedAt : (b.r.decidedAt ?? 0) - (a.r.decidedAt ?? 0)));
  return Promise.all(mine.map(async ({ id, r }) => {
    const common = {
      id,
      status: r.status,
      attempts: r.attempts,
      requestedAt: r.requestedAt,
      displayName: r.displayName,
      email: r.email,
      phoneNumber: r.phoneNumber,
      facultyId: r.facultyId,
      decidedAt: r.decidedAt,
      decidedByName: r.decidedByName,
      rejectionReason: r.rejectionReason,
    };
    if (r.kind === 'staff') {
      return {
        ...common,
        kind: 'staff' as const,
        academicTitle: r.academicTitle,
        academicRank: r.academicRank,
        flags: view === 'pending' ? await staffFlagsFor(r) : null,
      };
    }
    return {
      ...common,
      kind: 'student' as const,
      studentId: r.studentId,
      degreeType: r.degreeType,
      major: r.major,
      yearOfStudy: r.profile.yearOfStudy ?? null,
      programLabelHe: PROGRAMS.find((p) => p.facultyId === r.facultyId && p.major === r.major && p.degreeType === r.degreeType)?.labelHe ?? r.major,
      flags: view === 'pending' ? await flagsFor(r) : null,
    };
  }));
}

// ── Deciding ────────────────────────────────────────────────────────────────

/** Read + checked inside the deciding transaction, so of two people deciding
 *  at once only the first succeeds. Out of scope reads as "not found". */
async function pendingInScope(tx: Transaction, id: string, actor: AuthUser): Promise<{ ref: DocumentReference; r: SignupRequest }> {
  const ref = requests().doc(id);
  const r = (await tx.get(ref)).data() as SignupRequest | undefined;
  if (!r || !canDecide(actor, r)) throw new SignupRequestError(404, 'NOT_FOUND');
  if (r.status !== 'pending') throw new SignupRequestError(409, 'ALREADY_DECIDED');
  return { ref, r };
}

const decision = (status: SignupRequestStatus, actor: AuthUser) => ({
  status, decidedAt: Date.now(), decidedBy: actor.uid, decidedByName: actor.displayName || null,
});

export async function approveSignupRequest(id: string, actor: AuthUser): Promise<{ emailSent: boolean }> {
  const before = (await requests().doc(id).get()).data() as SignupRequest | undefined;
  if (!before || !canDecide(actor, before)) throw new SignupRequestError(404, 'NOT_FOUND');
  // The login must still be the verified HIT mailbox that made the request.
  const login = await auth.getUser(before.uid).catch(() => null);
  if (!login || login.disabled || !login.emailVerified || login.email?.toLowerCase() !== before.email.toLowerCase()) {
    throw new SignupRequestError(409, 'LOGIN_CHANGED');
  }
  return before.kind === 'staff' ? approveStaff(id, before, actor) : approveStudent(id, before, actor);
}

const describe = (r: SignupRequest) => ({
  facultyId: r.facultyId,
  displayName: r.displayName,
  ...(r.kind === 'staff'
    ? { kind: 'staff', academicTitle: r.academicTitle, academicRank: r.academicRank }
    : { degreeType: r.degreeType, major: r.major }),
});

async function approveStaff(id: string, before: StaffSignupRequest, actor: AuthUser): Promise<{ emailSent: boolean }> {
  // Also covers an address someone added as an extra email meanwhile.
  if (await findUserByAnyEmail(before.email)) throw new SignupRequestError(409, 'EMAIL_HAS_ACCOUNT');
  const r = await db.runTransaction(async (tx) => {
    const { ref, r } = await pendingInScope(tx, id, actor);
    // What the reviewer approved must be exactly what was read above.
    if (r.kind !== 'staff' || r.uid !== before.uid || r.requestedAt !== before.requestedAt) throw new SignupRequestError(409, 'LOGIN_CHANGED');
    const userRef = db.collection('users').doc(r.uid);
    if ((await tx.get(userRef)).exists) throw new SignupRequestError(409, 'EMAIL_HAS_ACCOUNT');
    const now = new Date().toISOString();
    tx.create(userRef, {
      ...r.profile,
      uid: r.uid,
      email: r.email,
      role: 'supervisor',
      roles: ['supervisor'],
      createdAt: now,
      updatedAt: now,
      signupApprovedBy: actor.uid,
      signupApprovedAt: now,
    });
    tx.update(ref, decision('approved', actor));
    return r;
  });
  await logAuditEvent({
    userId: actor.uid, userRole: actor.role, userDisplayName: actor.displayName,
    action: 'signup_request_approved', entityType: 'user', entityId: r.uid,
    newValue: describe(r),
    explanation: 'Staff signup was approved as a supervisor; the reviewer confirmed checking HIT\'s records.',
  });
  // Students whose list entry named this email as their supervisor. Never throws.
  await linkPendingSupervisorAssignments(r.uid);
  return { emailSent: await emailRequester(r, 'signup_request_approved', {}) };
}

async function approveStudent(id: string, before: StudentSignupRequest, actor: AuthUser): Promise<{ emailSent: boolean }> {
  const { r, claiming } = await db.runTransaction(async (tx) => {
    const { ref, r } = await pendingInScope(tx, id, actor);
    if (r.kind === 'staff' || r.uid !== before.uid) throw new SignupRequestError(409, 'LOGIN_CHANGED');
    const rosterRef = db.collection('approvedStudents').doc(rosterDocId(r.studentId, r.facultyId, r.degreeType));
    const userRef = db.collection('users').doc(r.uid);
    const [rosterSnap, userSnap, sameId] = await Promise.all([
      tx.get(rosterRef),
      tx.get(userRef),
      tx.get(db.collection('users').where('studentId', '==', r.studentId)),
    ]);
    const row = rosterSnap.data();
    if (userSnap.exists || row?.used || sameId.docs.some((d) => isRealAccount(d.data()))) {
      throw new SignupRequestError(409, 'ALREADY_REGISTERED');
    }
    // A record already made for them from the list — approval hands it over,
    // exactly as signing up normally would.
    const placeholder = row?.placeholderUid ? await tx.get(db.collection('users').doc(row.placeholderUid)) : null;
    const claiming = placeholder?.data()?.isPlaceholder === true;

    const now = new Date().toISOString();
    const profile = {
      ...r.profile,
      uid: r.uid,
      email: r.email,
      role: 'student',
      createdAt: now,
      updatedAt: now,
      signupApprovedBy: actor.uid,
      signupApprovedAt: now,
    };
    tx.create(userRef, claiming ? {
      ...mergedClaimDoc(placeholder!.data()!, profile, row!.placeholderUid, r.uid),
      signupApprovedBy: actor.uid,
      signupApprovedAt: now,
    } : profile);
    writePrivateContact(r.uid, { phoneNumber: r.phoneNumber, expoPushToken: null }, tx);
    const used = { used: true, usedByUid: r.uid, usedAt: now, approvedBy: actor.uid };
    if (row) tx.update(rosterRef, used);
    else {
      tx.create(rosterRef, {
        studentId: r.studentId, facultyId: r.facultyId, degreeType: r.degreeType, major: r.major,
        fullName: r.displayName, uploadedBy: actor.uid, uploadedAt: now, source: 'signup_request', ...used,
      });
    }
    tx.update(ref, decision('approved', actor));
    return { r, claiming };
  });

  await logAuditEvent({
    userId: actor.uid, userRole: actor.role, userDisplayName: actor.displayName,
    action: 'signup_request_approved', entityType: 'user', entityId: r.uid,
    newValue: describe(r),
    explanation: 'Student not on the approved-students list was approved; the reviewer confirmed checking HIT\'s records.',
  });
  // Same follow-up as a normal signup (userController.ts syncData). The
  // account already exists, so a failure here must not look like a refusal;
  // an unfinished takeover is retried on the student's first sign-in.
  try {
    if (claiming) await finishPlaceholderClaim(r.uid);
    const entry: RosterEntry | null = await getRosterEntry(r.studentId, r.facultyId, r.degreeType);
    if (entry?.inProgress && !entry.placedProjectId) await placeImportedStudent(r.uid, entry);
  } catch (err) {
    console.error(`approveSignupRequest: follow-up for ${r.uid} failed:`, err);
  }
  return { emailSent: await emailRequester(r, 'signup_request_approved', {}) };
}

export async function rejectSignupRequest(id: string, actor: AuthUser, reason: string): Promise<{ emailSent: boolean }> {
  const r = await db.runTransaction(async (tx) => {
    const { ref, r } = await pendingInScope(tx, id, actor);
    tx.update(ref, { ...decision('rejected', actor), rejectionReason: reason });
    return r;
  });
  await logAuditEvent({
    userId: actor.uid, userRole: actor.role, userDisplayName: actor.displayName,
    action: 'signup_request_rejected', entityType: 'signupRequest', entityId: id,
    newValue: describe(r),
    explanation: reason,
  });
  return { emailSent: await emailRequester(r, 'signup_request_rejected', { reason }) };
}

/** Straight to the address: a waiting person has no users doc for notifyUser. */
async function emailRequester(
  r: SignupRequest,
  type: 'signup_request_approved' | 'signup_request_rejected' | 'signup_request_expired',
  data: Record<string, string>,
): Promise<boolean> {
  try {
    await sendNotificationEmail({ toEmail: r.email, type, lang: 'he', data: { name: r.displayName, link: `${WEBSITE_URL}/login`, ...data } });
    return true;
  } catch (err) {
    console.error(`signupRequests: ${type} email failed:`, err);
    return false;
  }
}

// ── Telling the coordinators ────────────────────────────────────────────────

/** The program's (for staff, the faculty's) administrative coordinators;
 *  system admins when there are none. */
export async function reviewersFor(r: Scoped): Promise<string[]> {
  const uids = await resolveStaffForScope('administrative_secretary', scopeOf(r), [], [], false);
  const active = uids.length
    ? (await db.getAll(...uids.map((uid) => db.collection('users').doc(uid)))).filter((s) => s.data()?.isActive !== false).map((s) => s.id)
    : [];
  if (active.length) return active;
  const [byRole, byRoles] = await Promise.all([
    db.collection('users').where('role', '==', 'system_admin').get(),
    db.collection('users').where('roles', 'array-contains', 'system_admin').get(),
  ]);
  return [...new Set([...byRole.docs, ...byRoles.docs].filter((d) => d.data().isActive !== false).map((d) => d.id))];
}

/** One message per reviewer per sweep, however many requests came in — so a
 *  burst of fake requests can't flood anyone's inbox. */
async function notifyReviewers(items: SignupRequest[], reminder: boolean): Promise<void> {
  const perReviewer = new Map<string, number>();
  for (const r of items) for (const uid of await reviewersFor(r)) perReviewer.set(uid, (perReviewer.get(uid) ?? 0) + 1);
  for (const [recipientId, count] of perReviewer) {
    const he = count === 1 ? 'בקשת הרשמה אחת' : `${count} בקשות הרשמה`;
    const en = count === 1 ? '1 signup request' : `${count} signup requests`;
    const bodyHe = reminder
      ? `ממתינות להחלטתך כבר יותר מ-3 ימים: ${he}.`
      : `ממתינות לאישורך: ${he}.`;
    const bodyEn = reminder
      ? `${en} waiting more than 3 days for your decision.`
      : `${en} waiting for your approval.`;
    await notifyUser({
      recipientId,
      type: 'signup_request_waiting',
      titleHe: reminder ? '⏰ בקשות הרשמה עדיין ממתינות' : '🆕 בקשות הרשמה חדשות',
      titleEn: reminder ? '⏰ Signup requests still waiting' : '🆕 New signup requests',
      bodyHe, bodyEn,
      targetScreen: 'signup_requests',
      emailData: { message: { he: bodyHe, en: bodyEn } },
      channels: { sms: false, whatsapp: false },
    }).catch((err) => console.error(`signupRequests: notifying ${recipientId} failed:`, err));
  }
}

/** Stamps a still-pending request; false if another instance got there first. */
async function claim(ref: DocumentReference, field: 'notifiedAt' | 'remindedAt', now: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const r = (await tx.get(ref)).data() as SignupRequest | undefined;
    if (r?.status !== 'pending' || r[field] !== null) return false;
    tx.update(ref, { [field]: now });
    return true;
  });
}

export async function sweepSignupRequests(now = Date.now()): Promise<void> {
  const snap = await requests().get();
  const fresh: SignupRequest[] = [];
  const overdue: SignupRequest[] = [];
  for (const d of snap.docs) {
    const r = d.data() as SignupRequest;
    try {
      if (r.status === 'pending') {
        const age = now - r.requestedAt;
        if (age > EXPIRE_AFTER_MS) await expire(d.ref, now);
        else if (r.notifiedAt === null) { if (await claim(d.ref, 'notifiedAt', now)) fresh.push(r); }
        else if (age > REMIND_AFTER_MS && r.remindedAt === null) { if (await claim(d.ref, 'remindedAt', now)) overdue.push(r); }
      } else if (r.decidedAt !== null && now - r.decidedAt > DELETE_AFTER_MS) {
        await deleteClosedRequest(d);
      }
    } catch (err) {
      console.error(`sweepSignupRequests: ${d.id} failed:`, err);
    }
  }
  if (fresh.length) await notifyReviewers(fresh, false);
  if (overdue.length) await notifyReviewers(overdue, true);
}

async function expire(ref: DocumentReference, now: number): Promise<void> {
  const r = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as SignupRequest | undefined;
    if (cur?.status !== 'pending' || now - cur.requestedAt <= EXPIRE_AFTER_MS) return null;
    tx.update(ref, { status: 'expired', decidedAt: now });
    return cur;
  });
  if (r) await emailRequester(r, 'signup_request_expired', {});
}

/** Personal data of someone never let in, and the login they made, are
 *  removed. An approved student's login and account are left alone. */
async function deleteClosedRequest(d: FirebaseFirestore.QueryDocumentSnapshot): Promise<void> {
  const r = d.data() as SignupRequest;
  // Fails if the student re-submitted since the sweep read it.
  await d.ref.delete({ lastUpdateTime: d.updateTime });
  if (r.status === 'approved') return;
  if ((await db.collection('users').doc(r.uid).get()).exists) return;
  const login = await auth.getUser(r.uid).catch(() => null);
  if (login && login.email?.toLowerCase() === r.email.toLowerCase()) await auth.deleteUser(r.uid);
}

// ── The waiting student's own view ──────────────────────────────────────────

export async function myRequestStatus(email: string): Promise<{ status: SignupRequestStatus | 'none'; reason: string | null; canResubmit: boolean }> {
  const r = (await signupRequestRef(email).get()).data() as SignupRequest | undefined;
  if (!r) return { status: 'none', reason: null, canResubmit: true };
  return {
    status: r.status,
    reason: r.status === 'rejected' ? r.rejectionReason : null,
    canResubmit: r.status !== 'pending' && r.attempts < MAX_ATTEMPTS,
  };
}
