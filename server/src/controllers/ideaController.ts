// src/controllers/ideaController.ts
//
// "Submit new idea": a student with no project yet proposes their own
// project/thesis topic to one supervisor of their own faculty + major. The
// supervisor currently holding it can accept it (a project is created in the
// student's name and the student is enrolled at once, the accepting
// supervisor becoming their supervisor), reject it (the student goes on
// browsing), or forward it to another supervisor of the same faculty + major,
// who gets the same three choices. Only the supervisor currently holding the
// idea sees it as actionable; everyone it passed through keeps read access.
//
// Collection `ideas`, server-only (no client rules — every read goes through
// these endpoints).

import { assertMaySuperviseThesis, ThesisSupervisorError } from '../services/thesisSupervision.js';
import { barredFromThesis } from '../config/staffRank.js';
import admin from 'firebase-admin';
import { Response, RequestHandler } from 'express';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { db } from '../config/firebase.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import { fixMulterFilenameEncoding } from '../utils/fileNameEncoding.js';
import { notifyUser } from '../services/notify.js';
import { enrollStudentInProject } from '../services/projectEnrollment.js';
import { resolveWorkflowTemplateRefs } from '../services/workflowTemplates.js';
import { assignProjectRecordNumber } from '../services/projectRecordNumber.js';
import { resolveTrackPolicy, type StudentTrack } from '../config/studentTrack.js';
import { chooseStudentTrack, StudentTrackError } from '../services/studentTrack.js';
import { getEffectiveRoles } from '../services/accountDeletion.js';
import { isAuthenticatedCloudinaryUrl, authenticatedPathOf, signedUrlForStoredFile, unsignedStoredUrl } from '../services/protectedFiles.js';
import { logAuditEvent } from '../services/auditLog.js';

const IDEAS = 'ideas';
const TITLE_MAX = 200;
const EXPLANATION_MAX = 5000;
const NOTE_MAX = 2000;

type IdeaStatus = 'pending' | 'processing' | 'accepted' | 'rejected' | 'withdrawn' | 'closed';

interface IdeaHistoryEntry {
  action: 'submitted' | 'forwarded' | 'accepted' | 'rejected' | 'withdrawn' | 'closed';
  byId: string;
  byName: string;
  toId?: string;
  toName?: string;
  note?: string;
  at: string;
}

const nameOf = (u: FirebaseFirestore.DocumentData | undefined): string =>
  (u?.displayName ?? u?.displayNameHe ?? u?.displayNameEn ?? '').toString();
const nameHeOf = (u: FirebaseFirestore.DocumentData | undefined): string =>
  (u?.displayNameHe ?? u?.displayName ?? '').toString();
const nameEnOf = (u: FirebaseFirestore.DocumentData | undefined): string =>
  (u?.displayNameEn ?? u?.displayName ?? u?.displayNameHe ?? '').toString();

// ─── Which types the student may propose (respects config/studentTrack.ts) ───
// - project_only → project.
// - coordinator_gated (CS M.Sc.): once the coordinator approved them for
//   thesis, either type — even if they already picked thesis on the track
//   screen, a thesis-eligible CS student may still go for a final project.
//   Not approved → project only.
// - signup_choice (e.g. EE): the track picked at signup is final → that one,
//   unless it somehow was never locked.
export function allowedIdeaTypes(student: FirebaseFirestore.DocumentData): StudentTrack[] {
  const policy = resolveTrackPolicy(student.degreeType, student.major);
  if (policy === 'project_only') return ['project'];
  if (policy === 'coordinator_gated') {
    return student.thesisEligibility?.eligible === true ? ['project', 'thesis'] : ['project'];
  }
  if (student.trackLocked) return [student.track === 'thesis' ? 'thesis' : 'project'];
  return ['project', 'thesis'];
}

// ─── Supervisors of a faculty + major ─────────────────────────────────────────
// Holds the supervisor role, belongs to the faculty (own facultyId, or an
// extra supervisorFacultyIds grant), and is either unrestricted by major or
// assigned the student's major. Cross-faculty accounts with no explicit
// supervisor grant (system_admin & co.) are not offered.
// `thesis` = may supervise one (config/staffRank.ts).
async function supervisorsFor(facultyId: string, major: string | null): Promise<Array<{ id: string; name: string; nameHe: string; nameEn: string; thesis: boolean }>> {
  const [own, granted] = await Promise.all([
    db.collection('users').where('facultyId', '==', facultyId).get(),
    db.collection('users').where('supervisorFacultyIds', 'array-contains', facultyId).get(),
  ]);
  const byId = new Map<string, FirebaseFirestore.DocumentData>();
  [...own.docs, ...granted.docs].forEach((d) => byId.set(d.id, d.data()));
  const result: Array<{ id: string; name: string; nameHe: string; nameEn: string; thesis: boolean }> = [];
  byId.forEach((u, id) => {
    if (!getEffectiveRoles(u).includes('supervisor')) return;
    if (u.isActive === false || u.isPlaceholder === true || u.isDeleted === true) return;
    const majors: string[] = Array.isArray(u.assignedMajors) ? u.assignedMajors : [];
    if (major && majors.length > 0 && !majors.includes(major)) return;
    result.push({ id, name: nameOf(u), nameHe: nameHeOf(u), nameEn: nameEnOf(u), thesis: !barredFromThesis(u, facultyId) });
  });
  return result.sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

function ideaForClient(id: string, d: FirebaseFirestore.DocumentData) {
  return {
    id,
    studentId: d.studentId,
    studentName: d.studentName ?? '',
    studentEmail: d.studentEmail ?? '',
    facultyId: d.facultyId,
    major: d.major ?? null,
    degreeType: d.degreeType,
    title: d.title ?? '',
    projectType: d.projectType,
    hasFile: !!d.fileUrl,
    fileName: d.fileName ?? null,
    explanation: d.explanation ?? '',
    status: d.status as IdeaStatus,
    requestedSupervisorId: d.requestedSupervisorId,
    requestedSupervisorName: d.requestedSupervisorName ?? '',
    currentReviewerId: d.currentReviewerId ?? null,
    currentReviewerName: d.currentReviewerName ?? '',
    history: (d.history ?? []) as IdeaHistoryEntry[],
    projectId: d.projectId ?? null,
    createdAt: d.createdAt ?? null,
    updatedAt: d.updatedAt ?? null,
  };
}

// ─── Upload (PDF / Word, optional) ────────────────────────────────────────────
const IDEA_FILE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
class UnsupportedIdeaFileError extends Error { code = 'UNSUPPORTED_FILE_TYPE'; }
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!IDEA_FILE_TYPES[file.mimetype]) {
      cb(new UnsupportedIdeaFileError('Only PDF or Word files are accepted.'));
      return;
    }
    cb(null, true);
  },
});
export const ideaUploadMiddleware: RequestHandler = upload.single('file') as unknown as RequestHandler;
export const handleIdeaUploadError: import('express').ErrorRequestHandler = (err, req, res, next) => {
  if (err instanceof UnsupportedIdeaFileError) {
    return res.status(400).json({ message: L(req, 'Only PDF or Word files are accepted.', 'ניתן להעלות קובצי PDF או Word בלבד.') });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ message: L(req, 'File too large — the limit is 10MB.', 'הקובץ גדול מהמותר — הגבלת הגודל היא 10MB.') });
  }
  return next(err);
};

// POST /api/ideas/upload-file
export const uploadIdeaFile = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['student'])) {
    return res.status(403).json({ message: L(req, 'Only students can upload idea files.', 'רק סטודנטים יכולים להעלות קובץ רעיון.') });
  }
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });
  try {
    const dataUri = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    const result = await cloudinary.uploader.upload(dataUri, {
      resource_type: 'raw',
      type: 'authenticated',
      folder: `ideas/${req.user!.uid}`,
      format: IDEA_FILE_TYPES[file.mimetype]!,
    });
    return res.status(200).json({ url: unsignedStoredUrl(result.secure_url), fileName: fixMulterFilenameEncoding(file.originalname) });
  } catch (uploadError) {
    console.error('uploadIdeaFile error:', uploadError);
    return res.status(502).json({ message: L(req, 'File upload failed. Please try again in a few minutes.', 'העלאת הקובץ נכשלה. נסה/י שוב בעוד מספר דקות.') });
  }
};

// GET /api/ideas/options — what the student's submit wizard needs.
export const getIdeaOptions = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !hasAnyRole(req.user, ['student'])) return res.status(403).json({ message: L(req, 'Students only.', 'לסטודנטים בלבד.') });
  try {
    const student = (await db.collection('users').doc(uid).get()).data() ?? {};
    if (!student.facultyId) {
      return res.status(400).json({ message: L(req, 'Your profile is missing a faculty.', 'בפרופיל שלך חסרה פקולטה.') });
    }
    const supervisors = await supervisorsFor(student.facultyId, student.major ?? null);
    return res.status(200).json({ supervisors, allowedTypes: allowedIdeaTypes(student) });
  } catch (error) {
    console.error('getIdeaOptions error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load supervisors.', 'טעינת רשימת המנחים נכשלה.') });
  }
};

// POST /api/ideas  { supervisorId, title?, projectType, fileUrl?, fileName?, explanation? }
export const submitIdea = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !hasAnyRole(req.user, ['student'])) return res.status(403).json({ message: L(req, 'Students only.', 'לסטודנטים בלבד.') });

  const { supervisorId, projectType, fileUrl, fileName } = req.body ?? {};
  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, TITLE_MAX) : '';
  const explanation = typeof req.body?.explanation === 'string' ? req.body.explanation.trim().slice(0, EXPLANATION_MAX) : '';

  if (typeof supervisorId !== 'string' || !supervisorId) {
    return res.status(400).json({ message: L(req, 'Please choose a supervisor.', 'יש לבחור מנחה.') });
  }
  if (projectType !== 'project' && projectType !== 'thesis') {
    return res.status(400).json({ message: L(req, 'Please choose Final Project or Thesis.', 'יש לבחור פרויקט גמר או תזה.') });
  }
  if (fileUrl != null && fileUrl !== '') {
    // Must be the caller's own authenticated upload from /upload-file.
    if (!isAuthenticatedCloudinaryUrl(fileUrl) || !(authenticatedPathOf(fileUrl) ?? '').startsWith(`ideas/${uid}/`)) {
      return res.status(400).json({ message: L(req, 'Invalid file.', 'קובץ לא תקין.') });
    }
  }
  const hasFile = typeof fileUrl === 'string' && fileUrl !== '';
  if (!hasFile && !explanation) {
    return res.status(400).json({ message: L(req, 'Upload a file or write an explanation of your idea.', 'יש להעלות קובץ או לכתוב הסבר על הרעיון.') });
  }

  try {
    const studentSnap = await db.collection('users').doc(uid).get();
    const student = studentSnap.data() ?? {};
    if (student.hasActiveProject || (Array.isArray(student.activeProjectIds) && student.activeProjectIds.length > 0)) {
      return res.status(400).json({ message: L(req, 'You already have an active project.', 'יש לך כבר פרויקט פעיל.') });
    }
    if (student.isEligibleForProcess === false) {
      return res.status(403).json({ message: L(req, 'You are not yet eligible to start a project.', 'עדיין אינך זכאי/ת להתחיל פרויקט.') });
    }
    if (!student.facultyId || (student.degreeType !== 'bachelors' && student.degreeType !== 'masters')) {
      return res.status(400).json({ message: L(req, 'Your profile is missing a faculty or degree type.', 'בפרופיל שלך חסרה פקולטה או סוג תואר.') });
    }
    if (!allowedIdeaTypes(student).includes(projectType)) {
      return res.status(400).json({ message: L(req, 'That type is not available on your track.', 'סוג זה אינו זמין במסלול שלך.') });
    }
    const supervisors = await supervisorsFor(student.facultyId, student.major ?? null);
    const supervisor = supervisors.find((s) => s.id === supervisorId);
    if (!supervisor) {
      return res.status(400).json({ message: L(req, 'That supervisor is not available for your faculty and major.', 'המנחה שנבחר/ה אינו/ה זמין/ה לפקולטה ולמגמה שלך.') });
    }
    if (projectType === 'thesis' && !supervisor.thesis) {
      return res.status(400).json({ message: L(req, 'That supervisor does not supervise theses. Please choose another one.', 'המנחה שנבחר/ה אינו/ה מנחה תזות. יש לבחור מנחה אחר/ת.') });
    }

    // One open idea at a time — it is with one supervisor at any moment.
    // Filtered in memory — a student has only a handful of ideas, and this
    // avoids needing a composite index.
    const mineSnap = await db.collection(IDEAS).where('studentId', '==', uid).get();
    if (mineSnap.docs.some((d) => d.data().status === 'pending' || d.data().status === 'processing')) {
      return res.status(409).json({ message: L(req, 'You already have an idea waiting for a decision. Withdraw it first to submit a new one.', 'יש לך כבר רעיון שממתין להחלטה. יש לבטל אותו לפני הגשת רעיון חדש.') });
    }

    const studentName = nameOf(student);
    const now = new Date().toISOString();
    const ref = db.collection(IDEAS).doc();
    await ref.set({
      studentId: uid,
      studentName,
      studentNameHe: nameHeOf(student),
      studentNameEn: nameEnOf(student),
      studentEmail: student.email ?? '',
      facultyId: student.facultyId,
      major: student.major ?? null,
      degreeType: student.degreeType,
      title,
      projectType,
      fileUrl: hasFile ? fileUrl : null,
      fileName: hasFile && typeof fileName === 'string' ? fileName.slice(0, 200) : null,
      explanation,
      status: 'pending',
      requestedSupervisorId: supervisor.id,
      requestedSupervisorName: supervisor.name,
      currentReviewerId: supervisor.id,
      currentReviewerName: supervisor.name,
      reviewerIds: [supervisor.id],
      history: [{ action: 'submitted', byId: uid, byName: studentName, toId: supervisor.id, toName: supervisor.name, at: now }],
      projectId: null,
      createdAt: now,
      updatedAt: now,
    });

    await notifyReviewer(ref.id, supervisor.id, studentName, title, projectType, null);
    return res.status(201).json({ id: ref.id });
  } catch (error) {
    console.error('submitIdea error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit your idea.', 'הגשת הרעיון נכשלה.') });
  }
};

async function notifyReviewer(ideaId: string, reviewerId: string, studentName: string, title: string, projectType: string, forwardedByName: string | null) {
  const typeHe = projectType === 'thesis' ? 'תזה' : 'פרויקט גמר';
  const typeEn = projectType === 'thesis' ? 'Thesis' : 'Final Project';
  const titlePartHe = title ? ` "${title}"` : '';
  const titlePartEn = title ? ` "${title}"` : '';
  const viaHe = forwardedByName ? ` (הועבר אליך על ידי ${forwardedByName})` : '';
  const viaEn = forwardedByName ? ` (forwarded to you by ${forwardedByName})` : '';
  try {
    await notifyUser({
      recipientId: reviewerId,
      type: 'idea_received',
      titleHe: '💡 רעיון חדש מסטודנט/ית',
      titleEn: '💡 New student idea',
      bodyHe: `${studentName} מציע/ה רעיון ל${typeHe}${titlePartHe} ומבקש/ת שתנחה/י אותו${viaHe}.`,
      bodyEn: `${studentName} proposes a ${typeEn} idea${titlePartEn} and asks you to supervise it${viaEn}.`,
      emailData: {
        studentName,
        ideaTitle: title,
        ideaType: { he: typeHe, en: typeEn },
        forwardedBy: forwardedByName ?? '',
      },
      taskKind: 'applications',
      taskRoleCandidates: ['supervisor'],
    });
  } catch (e) {
    console.error(`idea_received notify failed (${ideaId} → ${reviewerId}):`, e);
  }
}

// GET /api/ideas/mine
export const getMyIdeas = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  try {
    const snap = await db.collection(IDEAS).where('studentId', '==', uid).get();
    const ideas = snap.docs.map((d) => ideaForClient(d.id, d.data()))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return res.status(200).json({ ideas });
  } catch (error) {
    console.error('getMyIdeas error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load your ideas.', 'טעינת הרעיונות נכשלה.') });
  }
};

// POST /api/ideas/:id/withdraw
export const withdrawIdea = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const id = req.params.id;
  if (!uid || typeof id !== 'string') return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  try {
    const ref = db.collection(IDEAS).doc(id);
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.data();
      if (!d || d.studentId !== uid) return 'not_found' as const;
      if (d.status !== 'pending') return 'not_pending' as const;
      const now = new Date().toISOString();
      tx.update(ref, {
        status: 'withdrawn',
        updatedAt: now,
        history: admin.firestore.FieldValue.arrayUnion({ action: 'withdrawn', byId: uid, byName: d.studentName ?? '', at: now }),
      });
      return d.currentReviewerId as string;
    });
    if (result === 'not_found') return res.status(404).json({ message: L(req, 'Idea not found.', 'הרעיון לא נמצא.') });
    if (result === 'not_pending') return res.status(409).json({ message: L(req, 'This idea was already decided.', 'כבר התקבלה החלטה על רעיון זה.') });
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('withdrawIdea error:', error);
    return res.status(500).json({ message: L(req, 'Failed to withdraw the idea.', 'ביטול הרעיון נכשל.') });
  }
};

// GET /api/ideas/inbox — every idea that passed through this supervisor.
export const getIdeaInbox = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  try {
    const snap = await db.collection(IDEAS).where('reviewerIds', 'array-contains', uid).get();
    const ideas = snap.docs.map((d) => ({ ...ideaForClient(d.id, d.data()), canDecide: d.data().status === 'pending' && d.data().currentReviewerId === uid }))
      .sort((a, b) => Number(b.canDecide) - Number(a.canDecide) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return res.status(200).json({ ideas });
  } catch (error) {
    console.error('getIdeaInbox error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load ideas.', 'טעינת הרעיונות נכשלה.') });
  }
};

// GET /api/ideas/:id/file-url
export const getIdeaFileUrl = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const id = req.params.id;
  if (!uid || typeof id !== 'string') return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  try {
    const d = (await db.collection(IDEAS).doc(id).get()).data();
    if (!d || !d.fileUrl) return res.status(404).json({ message: L(req, 'File not found.', 'הקובץ לא נמצא.') });
    const allowed = d.studentId === uid || (d.reviewerIds ?? []).includes(uid) || hasAnyRole(req.user, ['system_admin']);
    if (!allowed) return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
    return res.status(200).json({ url: signedUrlForStoredFile(d.fileUrl) });
  } catch (error) {
    console.error('getIdeaFileUrl error:', error);
    return res.status(500).json({ message: L(req, 'Failed to open the file.', 'פתיחת הקובץ נכשלה.') });
  }
};

// GET /api/ideas/:id/forward-candidates
export const getForwardCandidates = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const id = req.params.id;
  if (!uid || typeof id !== 'string') return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  try {
    const d = (await db.collection(IDEAS).doc(id).get()).data();
    if (!d || d.currentReviewerId !== uid) return res.status(404).json({ message: L(req, 'Idea not found.', 'הרעיון לא נמצא.') });
    const supervisors = (await supervisorsFor(d.facultyId, d.major ?? null)).filter((s) => s.id !== uid && (d.projectType !== 'thesis' || s.thesis));
    return res.status(200).json({ supervisors });
  } catch (error) {
    console.error('getForwardCandidates error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load supervisors.', 'טעינת רשימת המנחים נכשלה.') });
  }
};

class DecisionError extends Error {
  constructor(public status: number, public en: string, public he: string) { super(en); }
}

// POST /api/ideas/:id/decision  { decision: 'accept'|'reject'|'forward', note?, forwardToId? }
export const decideIdea = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const id = req.params.id;
  if (!uid || typeof id !== 'string') return res.status(401).json({ message: L(req, 'Unauthorized.', 'לא מורשה.') });
  const { decision, forwardToId } = req.body ?? {};
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, NOTE_MAX) : '';
  if (decision !== 'accept' && decision !== 'reject' && decision !== 'forward') {
    return res.status(400).json({ message: L(req, 'Invalid decision.', 'החלטה לא תקינה.') });
  }

  const ref = db.collection(IDEAS).doc(id);
  let claimed = false;
  try {
    const me = (await db.collection('users').doc(uid).get()).data() ?? {};
    if (!getEffectiveRoles(me).includes('supervisor')) {
      throw new DecisionError(403, 'Supervisors only.', 'למנחים בלבד.');
    }
    const myName = nameOf(me);

    // Claim: flip pending → processing so a double click / second tab can't
    // run the same decision twice.
    const idea = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.data();
      if (!d || !(d.reviewerIds ?? []).includes(uid)) throw new DecisionError(404, 'Idea not found.', 'הרעיון לא נמצא.');
      if (d.status !== 'pending' || d.currentReviewerId !== uid) {
        throw new DecisionError(409, 'This idea is no longer waiting for your decision.', 'רעיון זה כבר אינו ממתין להחלטתך.');
      }
      tx.update(ref, { status: 'processing', updatedAt: new Date().toISOString() });
      return d;
    });
    claimed = true;

    const now = new Date().toISOString();
    const studentName: string = idea.studentName ?? '';
    const typeHe = idea.projectType === 'thesis' ? 'תזה' : 'פרויקט גמר';
    const typeEn = idea.projectType === 'thesis' ? 'Thesis' : 'Final Project';

    if (decision === 'reject') {
      await ref.update({
        status: 'rejected',
        currentReviewerId: null,
        updatedAt: now,
        history: admin.firestore.FieldValue.arrayUnion({ action: 'rejected', byId: uid, byName: myName, ...(note ? { note } : {}), at: now }),
      });
      claimed = false;
      await notifyUser({
        recipientId: idea.studentId,
        type: 'idea_rejected',
        titleHe: '❌ הרעיון שלך לא התקבל',
        titleEn: '❌ Your idea was not accepted',
        bodyHe: `${myName} לא קיבל/ה את הרעיון שהצעת${idea.title ? ` ("${idea.title}")` : ''}.${note ? ` הערה: ${note}` : ''} אפשר להמשיך לחפש פרויקט או מנחה, או להגיש רעיון חדש.`,
        bodyEn: `${myName} did not accept your idea${idea.title ? ` ("${idea.title}")` : ''}.${note ? ` Note: ${note}` : ''} You can keep browsing projects or supervisors, or submit a new idea.`,
        pushBodyHe: `${myName} לא קיבל/ה את הרעיון שהצעת.`,
        pushBodyEn: `${myName} did not accept your idea.`,
        emailData: { supervisorName: myName, ideaTitle: idea.title ?? '', note },
      }).catch((e) => console.error('idea_rejected notify failed:', e));
      return res.status(200).json({ status: 'rejected' });
    }

    if (decision === 'forward') {
      if (typeof forwardToId !== 'string' || !forwardToId || forwardToId === uid) {
        throw new DecisionError(400, 'Choose who to send the idea to.', 'יש לבחור למי להעביר את הרעיון.');
      }
      const target = (await supervisorsFor(idea.facultyId, idea.major ?? null)).find((s) => s.id === forwardToId);
      if (!target) throw new DecisionError(400, 'That supervisor is not in the student\'s faculty and major.', 'המנחה שנבחר/ה אינו/ה בפקולטה ובמגמה של הסטודנט/ית.');
      if (idea.projectType === 'thesis' && !target.thesis) throw new DecisionError(400, 'That supervisor does not supervise theses.', 'המנחה שנבחר/ה אינו/ה מנחה תזות.');
      await ref.update({
        status: 'pending',
        currentReviewerId: target.id,
        currentReviewerName: target.name,
        reviewerIds: admin.firestore.FieldValue.arrayUnion(target.id),
        updatedAt: now,
        history: admin.firestore.FieldValue.arrayUnion({ action: 'forwarded', byId: uid, byName: myName, toId: target.id, toName: target.name, ...(note ? { note } : {}), at: now }),
      });
      claimed = false;
      await Promise.all([
        notifyReviewer(id, target.id, studentName, idea.title ?? '', idea.projectType, myName),
        notifyUser({
          recipientId: idea.studentId,
          type: 'idea_forwarded',
          titleHe: '🔁 הרעיון שלך הועבר לבדיקה',
          titleEn: '🔁 Your idea was passed on for review',
          bodyHe: `${myName} העביר/ה את הרעיון שלך אל ${target.nameHe || target.name} לבדיקה.`,
          bodyEn: `${myName} passed your idea on to ${target.nameEn || target.name} for review.`,
          emailData: { fromName: myName, toName: { he: target.nameHe || target.name, en: target.nameEn || target.name }, ideaTitle: idea.title ?? '' },
        }).catch((e) => console.error('idea_forwarded notify failed:', e)),
      ]);
      return res.status(200).json({ status: 'pending', currentReviewerId: target.id });
    }

    // ── accept ──
    const studentRef = db.collection('users').doc(idea.studentId);
    const student = (await studentRef.get()).data() ?? {};
    if (student.hasActiveProject) {
      throw new DecisionError(409, 'This student already started another project.', 'הסטודנט/ית כבר התחיל/ה פרויקט אחר.');
    }
    const projectType: StudentTrack = idea.projectType === 'thesis' ? 'thesis' : 'project';
    if (!allowedIdeaTypes(student).includes(projectType)) {
      throw new DecisionError(409, `The student's track no longer allows a ${typeEn}.`, `המסלול של הסטודנט/ית כבר אינו מאפשר ${typeHe}.`);
    }
    const degreeType = student.degreeType === 'masters' ? 'masters' : 'bachelors';
    const facultyId: string = student.facultyId ?? idea.facultyId;
    const major: string | null = student.major ?? idea.major ?? null;
    if (projectType === 'thesis') {
      await assertMaySuperviseThesis([uid], [facultyId]).catch((e) => {
        throw e instanceof ThesisSupervisorError ? new DecisionError(e.status, e.en, e.he) : e;
      });
    }

    const { refs: workflowTemplateRefs, missing } = await resolveWorkflowTemplateRefs(facultyId, [degreeType], [projectType], major);
    if (missing.length > 0) {
      throw new DecisionError(400,
        `No approved workflow template for ${degreeType}/${projectType} in this faculty — ask the coordinator to approve one first.`,
        `לא קיימת תבנית תהליך עבודה מאושרת עבור ${degreeType}/${projectType} בפקולטה — יש לבקש מהרכז/ת לאשר תבנית.`);
    }

    // Fix the student's track to the accepted type when they still had the
    // choice (it would be locked at enrolment anyway).
    const policy = resolveTrackPolicy(student.degreeType, student.major);
    if (policy === 'coordinator_gated' && (student.track !== projectType || !student.trackLocked)) {
      // A thesis-eligible CS student may take either type (see
      // allowedIdeaTypes), even over an earlier locked pick — the accepted
      // idea decides the track.
      await studentRef.update({
        track: projectType,
        trackLocked: true,
        trackLockedReason: 'idea_accepted',
        trackLockedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      await logAuditEvent({
        userId: uid,
        userRole: 'supervisor',
        action: 'student_track_chosen',
        entityType: 'user',
        entityId: idea.studentId,
        oldValue: { track: student.track ?? null },
        newValue: { track: projectType, via: 'idea_accepted', ideaId: id },
      }).catch(() => undefined);
    } else if (policy === 'signup_choice' && !student.trackLocked) {
      try {
        await chooseStudentTrack(idea.studentId, projectType, uid, 'supervisor');
      } catch (e) {
        if (e instanceof StudentTrackError) throw new DecisionError(409, e.messageEn, e.messageHe);
        throw e;
      }
    }

    const studentHe = (idea.studentNameHe || studentName) as string;
    const studentEn = (idea.studentNameEn || studentName) as string;
    const titleHe = idea.title || (projectType === 'thesis' ? `תזה של ${studentHe}` : `פרויקט גמר של ${studentHe}`);
    const titleEn = idea.title || (projectType === 'thesis' ? `Thesis of ${studentEn}` : `Final Project of ${studentEn}`);

    const projectRef = db.collection('projects').doc();
    const recordNumber = await assignProjectRecordNumber(facultyId);
    await projectRef.set({
      titleHe,
      titleEn,
      descriptionHe: idea.explanation ?? '',
      descriptionEn: idea.explanation ?? '',
      degreeType,
      degreeTypes: [degreeType],
      projectType,
      projectTypes: [projectType],
      workflowTemplateRefs,
      projectFileUrl: null,
      // The student's own idea document — protected; opened through
      // GET /api/ideas/:id/file-url.
      ideaFileUrl: idea.fileUrl ?? null,
      sourceIdeaId: id,
      NumberOfStudents: 1,
      requiredSkills: [],
      prerequisites: [],
      recordNumber,
      minAverageGrade: null,
      minCreditPoints: null,
      facultyId,
      ...(major ? { major } : {}),
      supervisorId: uid,
      projectId: projectRef.id,
      enrolledStudentIds: [],
      status: 'active',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    try {
      await enrollStudentInProject(projectRef.id, idea.studentId, uid, facultyId, { degreeType, projectType });
    } catch (enrolError: any) {
      // Roll the half-made project back so it never shows up as an open topic.
      await projectRef.delete().catch((e) => console.error('decideIdea: rollback of project failed:', e));
      console.error('decideIdea: enrolment failed:', enrolError);
      throw new DecisionError(409, enrolError?.message ?? 'Enrolment failed.', 'רישום הסטודנט/ית לפרויקט נכשל.');
    }

    await ref.update({
      status: 'accepted',
      currentReviewerId: null,
      projectId: projectRef.id,
      acceptedBy: uid,
      updatedAt: now,
      history: admin.firestore.FieldValue.arrayUnion({ action: 'accepted', byId: uid, byName: myName, ...(note ? { note } : {}), at: now }),
    });
    claimed = false;

    await logAuditEvent({
      userId: uid,
      userRole: 'supervisor',
      action: 'student_idea_accepted',
      entityType: 'project',
      entityId: projectRef.id,
      newValue: { ideaId: id, studentId: idea.studentId, projectType },
    }).catch(() => undefined);

    await notifyUser({
      recipientId: idea.studentId,
      type: 'idea_accepted',
      titleHe: '🎉 הרעיון שלך התקבל!',
      titleEn: '🎉 Your idea was accepted!',
      bodyHe: `${myName} קיבל/ה את הרעיון שלך ויהיה/תהיה המנחה שלך. ה${typeHe} "${titleHe}" נפתח/ה והתהליך מתחיל.`,
      bodyEn: `${myName} accepted your idea and will be your supervisor. Your ${typeEn} "${titleEn}" has been created and the process has started.`,
      relatedProjectId: projectRef.id,
      emailData: { supervisorName: myName, projectTitle: { he: titleHe, en: titleEn }, ideaType: { he: typeHe, en: typeEn } },
    }).catch((e) => console.error('idea_accepted notify failed:', e));

    return res.status(200).json({ status: 'accepted', projectId: projectRef.id });
  } catch (error: any) {
    if (claimed) {
      await ref.update({ status: 'pending' }).catch((e) => console.error('decideIdea: release failed:', e));
    }
    if (error instanceof DecisionError) {
      return res.status(error.status).json({ message: L(req, error.en, error.he) });
    }
    console.error('decideIdea error:', error);
    return res.status(500).json({ message: clientMessage(error, L(req, 'The decision could not be saved.', 'שמירת ההחלטה נכשלה.')) });
  }
};
