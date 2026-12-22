// src/services/placeholderUsers.ts
//
// People named on an uploaded roster who never signed up still get a user
// record right away, so their project/thesis exists in full (student
// enrolled, milestones, supervisor) and shows in every list and report —
// not only once each of them happens to register.
//
//   - Student (approved-students roster row, services/studentRoster.ts): a
//     users doc with a generated id and no login. The roster row keeps its
//     id in `placeholderUid`. When the student signs up (userController.ts
//     syncData), their new login takes the record over: the new users doc
//     is built from it, everything that pointed at the placeholder id is
//     re-pointed at the real uid, and the placeholder doc is deleted.
//   - Staff (a SupervisorEmail on the roster with no account): a real
//     Firebase Auth account with that email and no password, plus a users
//     doc. They get in with "forgot password", or when an admin creates /
//     imports them later (activatePlaceholderStaff gives it a temp password).
//
// Every such record carries isPlaceholder: true (no one has used it yet)
// and isValidated: false. On their first sign-in the person is shown the
// details the record was created with and asked to confirm them
// (GET/POST /api/users/me/confirm-details); confirming sets isValidated:
// true. Records of people who registered themselves are isValidated: true
// (or have no flag at all — only an explicit false asks for confirmation).

import { FieldPath, FieldValue, Timestamp, type DocumentData, type DocumentReference } from 'firebase-admin/firestore';
import { db, auth } from '../config/firebase.js';
import { deepReplace, rewriteDoc } from './userMerge.js';
import { logAuditEvent } from './auditLog.js';
import { resolveTrackPolicy } from '../config/studentTrack.js';
import { writePrivateContact } from './privateContact.js';
import { findUserByAnyEmail } from './userEmails.js';
import { resumePausedMilestoneDates } from './relativeDueDates.js';
import { FACULTY_LABEL_HE, PROGRAMS } from '../config/programs.js';
import type { RosterEntry } from './studentRoster.js';

// ── Creating ────────────────────────────────────────────────────────────────

/** The roster row's placeholder student (created now if it has none).
 *  Never for a row a real account already registered with. */
export async function ensurePlaceholderStudent(entry: RosterEntry): Promise<string | null> {
  if (entry.used) return null;
  if (entry.placeholderUid) {
    const snap = await db.collection('users').doc(entry.placeholderUid).get();
    if (snap.exists && snap.data()?.isPlaceholder === true) return entry.placeholderUid;
  }
  const ref = db.collection('users').doc();
  const uid = ref.id;
  const trackPolicy = resolveTrackPolicy(entry.degreeType, entry.major ?? null);
  const name = (entry.fullName || '').trim();
  await ref.set({
    uid,
    email: '',
    displayName: name,
    displayNameHe: name,
    displayNameEn: name,
    role: 'student',
    roles: ['student'],
    facultyId: entry.facultyId,
    additionalRoles: [],
    degreeType: entry.degreeType,
    yearOfStudy: null,
    major: entry.major ?? null,
    specialization: null,
    gender: null,
    studentId: entry.studentId,
    ...(entry.startSemester ? { startSemester: entry.startSemester } : {}),
    programStartDate: Timestamp.now(),
    isActive: true,
    profileComplete: true,
    hasActiveProject: false,
    language: 'he',
    totp_enabled: false,
    totp_last_verified: null,
    hasSeenOnboardingTour: false,
    seenFieldGuides: [],
    isEligibleForProcess: !!entry.inProgress,
    ...(trackPolicy === 'coordinator_gated' ? { trackPolicy, track: null, trackLocked: false, thesisEligibility: null }
      : trackPolicy === 'project_only' ? { trackPolicy, track: 'project', trackLocked: true, trackLockedReason: 'project_only' }
      : trackPolicy === 'signup_choice' ? { trackPolicy, track: null, trackLocked: false }
      : {}),
    isPlaceholder: true,
    isValidated: false,
    createdFromRosterEntryId: entry.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await db.collection('approvedStudents').doc(entry.id).update({ placeholderUid: uid });
  entry.placeholderUid = uid;
  await logAuditEvent({
    userId: uid,
    userRole: 'student',
    action: 'placeholder_student_created',
    entityType: 'user',
    entityId: uid,
    newValue: { rosterEntryId: entry.id, fullName: name, facultyId: entry.facultyId, degreeType: entry.degreeType },
    explanation: 'Student on the uploaded roster has not signed up yet — record created so their project and details exist now.',
  });
  return uid;
}

/** A supervisor named on the roster by an email with no account: an account
 *  with that email (no password) and a staff users doc. Returns the uid, or
 *  null when the email already belongs to someone. */
export async function createPlaceholderStaff(rawEmail: string, facultyId: string): Promise<string | null> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return null;
  if (await findUserByAnyEmail(email)) return null;
  let authUid: string;
  const existingAuth = await auth.getUserByEmail(email).catch(() => null);
  if (existingAuth) {
    // A login with no users doc (half-finished creation): reuse it.
    if ((await db.collection('users').doc(existingAuth.uid).get()).exists) return null;
    authUid = existingAuth.uid;
  } else {
    const local = email.split('@')[0] ?? email;
    authUid = (await auth.createUser({ email, emailVerified: true, displayName: local })).uid;
  }
  const local = email.split('@')[0] ?? email;
  await db.collection('users').doc(authUid).set({
    uid: authUid,
    email,
    // The roster gives only the email: the person fills their real name in
    // on the confirm-details screen (names left empty are fillable there).
    displayName: local,
    displayNameHe: '',
    displayNameEn: '',
    role: 'supervisor',
    roles: ['supervisor', 'internal_examiner'],
    facultyId,
    additionalRoles: [],
    degreeType: null,
    yearOfStudy: null,
    major: null,
    studentId: null,
    isActive: true,
    profileComplete: true,
    hasActiveProject: false,
    language: 'he',
    totp_enabled: false,
    totp_last_verified: null,
    hasSeenOnboardingTour: false,
    seenFieldGuides: [],
    isEligibleForProcess: false,
    isPlaceholder: true,
    isValidated: false,
    createdFromRosterEmail: email,
    createdAt: new Date().toISOString(),
  });
  await writePrivateContact(authUid, { phoneNumber: null, expoPushToken: null });
  await logAuditEvent({
    userId: authUid,
    userRole: 'supervisor',
    action: 'placeholder_staff_created',
    entityType: 'user',
    entityId: authUid,
    newValue: { email, facultyId },
    explanation: 'Supervisor named on the student roster had no account — account created (not yet used, details to be confirmed at first sign-in).',
  });
  return authUid;
}

// ── Handing a placeholder student over to the real account ──────────────────

// Never rewritten: the audit trail records what happened at the time, and
// the rate limiter / health collections hold no user references worth moving.
const SKIPPED_COLLECTIONS = new Set(['auditLog', 'admin_audit', 'rateLimits', 'systemJobRuns', 'serverIncidents', 'errorReports', 'presenceHistory', 'notificationDeliveryStats', 'menuUsageStats', 'milestoneSignals']);
const SCALAR_FIELDS = ['studentId', 'recipientId', 'userId', 'uid', 'usedByUid', 'senderId', 'createdBy', 'requestedBy', 'targetUid', 'studentUid'];
const ARRAY_FIELDS = ['studentIds', 'enrolledStudentIds', 'participants', 'participantIds', 'memberIds', 'recipientUids', 'recipientIds'];

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Re-points every reference to `from` at `to` in the documents a
 *  never-used student record can be referenced by: its projects and
 *  milestones (and every doc / subcollection tied to them by projectId /
 *  milestoneId), plus any doc naming it in a common user-id field. Targeted
 *  queries instead of userMerge.ts's full scan, so it fits in a signup
 *  request. Idempotent. Returns the number of docs changed. */
export async function repointPlaceholderReferences(from: string, to: string): Promise<number> {
  const refs = new Map<string, DocumentReference>();
  const add = (r: DocumentReference) => refs.set(r.path, r);

  const projectIds = new Set<string>();
  for (const q of [
    db.collection('projects').where('enrolledStudentIds', 'array-contains', from),
    db.collection('projects').where('studentIds', 'array-contains', from),
    db.collection('projects').where('studentId', '==', from),
  ]) (await q.get()).docs.forEach((d) => projectIds.add(d.id));
  const milestoneIds = new Set<string>();
  (await db.collection('milestones').where('studentIds', 'array-contains', from).get()).docs.forEach((d) => milestoneIds.add(d.id));
  for (const ids of chunks([...projectIds], 30)) {
    (await db.collection('milestones').where('projectId', 'in', ids).get()).docs.forEach((d) => milestoneIds.add(d.id));
  }
  const parentRefs = [
    ...[...projectIds].map((id) => db.collection('projects').doc(id)),
    ...[...milestoneIds].map((id) => db.collection('milestones').doc(id)),
  ];
  parentRefs.forEach(add);

  const collections = await db.listCollections();
  for (const col of collections) {
    if (SKIPPED_COLLECTIONS.has(col.id)) continue;
    const queries = [
      ...chunks([...projectIds], 30).map((ids) => col.where('projectId', 'in', ids)),
      ...chunks([...milestoneIds], 30).map((ids) => col.where('milestoneId', 'in', ids)),
      ...SCALAR_FIELDS.map((f) => col.where(f, '==', from)),
      ...ARRAY_FIELDS.map((f) => col.where(f, 'array-contains', from)),
    ];
    for (const q of queries) {
      try {
        (await q.get()).docs.forEach((d) => { if (!(col.id === 'users' && (d.id === from || d.id === to))) add(d.ref); });
      } catch (err) {
        console.warn(`repointPlaceholderReferences: query on ${col.id} failed:`, (err as Error).message);
      }
    }
    // A doc keyed by the uid itself (presence/{uid}, ...) moves.
    if (col.id !== 'users') {
      const own = await col.doc(from).get();
      if (own.exists) {
        const target = col.doc(to);
        if (!(await target.get()).exists) await target.set(deepReplace(own.data(), from, to) as DocumentData);
        await own.ref.delete();
      }
    }
  }
  // Subcollections under the student's projects and milestones.
  for (const parent of parentRefs) {
    for (const sub of await parent.listCollections()) {
      (await sub.get()).docs.forEach((d) => add(d.ref));
    }
  }
  try {
    (await db.collectionGroup('messages').where('senderId', '==', from).get()).docs.forEach((d) => add(d.ref));
  } catch { /* no index — chats with a never-used student don't exist in practice */ }

  let changed = 0;
  let batch = db.batch();
  let pending = 0;
  for (const ref of refs.values()) {
    const snap = await ref.get();
    if (!snap.exists) continue;
    const changes = rewriteDoc(snap.data()!, from, to);
    if (!changes) continue;
    // mergeFields so a rewritten map field is replaced, not deep-merged.
    batch.set(ref, changes, { mergeFields: Object.keys(changes).map((k) => new FieldPath(k)) });
    changed++;
    if (++pending >= 400) { await batch.commit(); batch = db.batch(); pending = 0; }
  }
  if (pending) await batch.commit();
  return changed;
}

// Fields the new login's own signup decides; everything else (project,
// track lock, roster facts) comes from the placeholder record.
const SIGNUP_OWNED_FIELDS = ['uid', 'email', 'displayName', 'displayNameHe', 'displayNameEn', 'yearOfStudy', 'gender', 'specialization', 'isEligibleForProcess', 'language', 'major'];
const TRACK_FIELDS = ['trackPolicy', 'track', 'trackLocked', 'trackLockedReason', 'trackLockedAt', 'thesisEligibility'];

/** The users doc a signup creates when it takes over placeholder `from`. */
export function mergedClaimDoc(placeholder: DocumentData, signupDoc: Record<string, unknown>, from: string, to: string): Record<string, unknown> {
  const base = deepReplace(placeholder, from, to) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...base };
  for (const key of SIGNUP_OWNED_FIELDS) if (signupDoc[key] !== undefined) out[key] = signupDoc[key];
  // A track already fixed by placement (imported in-progress student) stays;
  // otherwise the choice made at signup applies.
  if (placeholder.trackLocked !== true) {
    for (const key of TRACK_FIELDS) delete out[key];
    for (const key of TRACK_FIELDS) if (signupDoc[key] !== undefined) out[key] = signupDoc[key];
  }
  if (!out.major) out.major = signupDoc.major ?? null;
  out.isPlaceholder = false;
  out.isValidated = false;
  out.claimedFromPlaceholderUid = from;
  out.claimedAt = new Date().toISOString();
  out.updatedAt = new Date().toISOString();
  delete out.createdFromRosterEntryId;
  out.rosterEntryId = placeholder.createdFromRosterEntryId ?? null;
  return out;
}

/** After syncData created the new users doc from the placeholder: re-point
 *  references, then delete the placeholder. Safe to run again (a retry
 *  after a crash picks up whatever still points at the old id). */
export async function finishPlaceholderClaim(newUid: string): Promise<void> {
  const user = (await db.collection('users').doc(newUid).get()).data();
  const from: string | undefined = user?.claimedFromPlaceholderUid;
  if (!from) return;
  const placeholderRef = db.collection('users').doc(from);
  const placeholderSnap = await placeholderRef.get();
  if (!placeholderSnap.exists && user?.placeholderClaimDone) return;
  const changed = await repointPlaceholderReferences(from, newUid);
  if (placeholderSnap.exists) {
    const priv = await placeholderRef.collection('private').get();
    const cleanup = db.batch();
    priv.docs.forEach((d) => cleanup.delete(d.ref));
    cleanup.delete(placeholderRef);
    await cleanup.commit();
  }
  // Their milestones' time starts now (it didn't run while unclaimed).
  await resumePausedMilestoneDates(newUid);
  await db.collection('users').doc(newUid).update({ placeholderClaimDone: true });
  if (user?.rosterEntryId) {
    await db.collection('approvedStudents').doc(user.rosterEntryId)
      .update({ placeholderUid: FieldValue.delete(), placeholderClaimedFrom: from })
      .catch(() => {});
  }
  await logAuditEvent({
    userId: newUid,
    userRole: 'student',
    action: 'placeholder_student_claimed',
    entityType: 'user',
    entityId: newUid,
    oldValue: { uid: from },
    newValue: { uid: newUid, email: user?.email ?? '' },
    explanation: `Student signed up and took over the record created for them from the roster — ${changed} document(s) re-pointed.`,
  });
}

// ── Confirming the details ──────────────────────────────────────────────────

export interface ConfirmDetails {
  needsConfirmation: boolean;
  language: 'he' | 'en';
  isStaff: boolean;
  displayNameHe: string;
  displayNameEn: string;
  /** Names the person may still fill in (empty on the record). */
  editableNames: boolean;
  email: string;
  studentId: string | null;
  facultyId: string | null;
  facultyLabelHe: string | null;
  degreeType: string | null;
  major: string | null;
  programLabelHe: string | null;
  roles: string[];
  projects: Array<{ id: string; titleHe: string; titleEn: string; projectType: string | null; supervisorName: string | null; role: 'student' | 'supervisor' | 'secondary_supervisor' }>;
}

async function userName(uid: string | null | undefined): Promise<string | null> {
  if (!uid) return null;
  const u = (await db.collection('users').doc(uid).get()).data();
  return u ? (u.displayNameHe || u.displayName || u.displayNameEn || null) : null;
}

export async function getConfirmDetails(uid: string): Promise<ConfirmDetails | null> {
  // A takeover that crashed half-way is finished here.
  await finishPlaceholderClaim(uid).catch((err) => console.error(`finishPlaceholderClaim ${uid} failed:`, err));
  const u = (await db.collection('users').doc(uid).get()).data();
  if (!u) return null;
  const roles: string[] = [...new Set([u.role, ...(Array.isArray(u.roles) ? u.roles : [])].filter(Boolean))];
  const isStaff = !roles.includes('student') || roles.length > 1;
  const projects: ConfirmDetails['projects'] = [];
  if (u.isValidated === false) {
    const seen = new Set<string>();
    const pushProject = async (doc: FirebaseFirestore.QueryDocumentSnapshot, role: ConfirmDetails['projects'][number]['role']) => {
      if (seen.has(doc.id)) return;
      const p = doc.data();
      if (p.isArchived) return;
      seen.add(doc.id);
      projects.push({
        id: doc.id,
        titleHe: p.titleHe ?? '',
        titleEn: p.titleEn ?? '',
        projectType: p.projectType ?? null,
        supervisorName: role === 'student' ? await userName(p.supervisorId) : null,
        role,
      });
    };
    for (const d of (await db.collection('projects').where('enrolledStudentIds', 'array-contains', uid).get()).docs) await pushProject(d, 'student');
    for (const d of (await db.collection('projects').where('supervisorId', '==', uid).limit(50).get()).docs) await pushProject(d, 'supervisor');
    for (const d of (await db.collection('projects').where('secondarySupervisorId', '==', uid).limit(50).get()).docs) await pushProject(d, 'secondary_supervisor');
  }
  const program = PROGRAMS.find((p) => p.facultyId === u.facultyId && p.major === u.major && p.degreeType === u.degreeType);
  return {
    needsConfirmation: u.isValidated === false,
    language: u.language === 'en' ? 'en' : 'he',
    isStaff,
    displayNameHe: u.displayNameHe ?? '',
    displayNameEn: u.displayNameEn ?? '',
    editableNames: !u.displayNameHe || !u.displayNameEn,
    email: u.email ?? '',
    studentId: u.studentId ?? null,
    facultyId: u.facultyId ?? null,
    facultyLabelHe: u.facultyId ? (FACULTY_LABEL_HE[u.facultyId] ?? u.facultyId) : null,
    degreeType: u.degreeType ?? null,
    major: u.major ?? null,
    programLabelHe: program?.labelHe ?? null,
    roles,
    projects,
  };
}

export class ConfirmDetailsError extends Error {}

/** The person confirmed the details are theirs: isValidated → true. Names
 *  the record left empty may be filled in at the same time. */
export async function confirmDetails(uid: string, names: { displayNameHe?: unknown; displayNameEn?: unknown }): Promise<void> {
  const ref = db.collection('users').doc(uid);
  const u = (await ref.get()).data();
  if (!u) throw new ConfirmDetailsError('User not found.');
  if (u.isValidated !== false) return;
  const patch: Record<string, unknown> = {
    isValidated: true,
    isPlaceholder: false,
    validatedAt: new Date().toISOString(),
  };
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
  const he = clean(names.displayNameHe);
  const en = clean(names.displayNameEn);
  if (!u.displayNameHe && he.length >= 2) { patch.displayNameHe = he; patch.displayName = he; }
  if (!u.displayNameEn && en.length >= 2) patch.displayNameEn = en;
  if (!u.displayNameHe && !patch.displayNameHe) {
    throw new ConfirmDetailsError('Please enter your full name in Hebrew.');
  }
  await ref.update(patch);
  await logAuditEvent({
    userId: uid,
    userRole: u.role ?? 'unknown',
    action: 'user_details_confirmed',
    entityType: 'user',
    entityId: uid,
    newValue: { names: patch.displayNameHe || patch.displayNameEn ? { he: patch.displayNameHe ?? null, en: patch.displayNameEn ?? null } : null },
    explanation: 'User confirmed, at first sign-in, the details their record was created with.',
  });
}

/** Account first used: no longer a placeholder (the confirm step still
 *  waits on isValidated). Called from the sign-in log. */
export async function markPlaceholderUsed(uid: string): Promise<void> {
  const ref = db.collection('users').doc(uid);
  const u = (await ref.get()).data();
  if (u?.isPlaceholder === true) await ref.update({ isPlaceholder: false, firstUsedAt: new Date().toISOString() });
}
