// backend/controllers/infoFilesController.ts
import admin from 'firebase-admin';
import { Response } from 'express';
import { AuthenticatedRequest, hasAnyRole, matchedRole } from '../middleware/auth.js';
import multer from 'multer';
import { RequestHandler } from 'express';
import { v2 as cloudinary } from 'cloudinary';
import { VALID_MAJORS } from '../config/majors.js';
import {
  resolveMilestoneOrder, deriveProcessType, listWorkflowTemplates, DEFAULT_MILESTONES,
  type ProcessType, type WorkflowMilestoneSpec,
} from '../services/workflowTemplates.js';
import { fixMulterFilenameEncoding } from '../utils/fileNameEncoding.js';
import { withFileSignatureCheck } from '../services/fileSignature.js';
import { resolveEffectiveTrack } from '../config/studentTrack.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import { coordinatorOwnsFacultyScope } from '../services/scopeAuthorization.js';

const db = admin.firestore();

// Mounted under /api/admin/info-files — gate to these roles rather than
// trusting verifyToken alone. 'supervisor' can only ever use project-scoped
// mode (see uploadInfoFile) — they have no faculty-wide authority.
const INFO_FILE_ROLES = ['system_admin', 'coordinator', 'supervisor'];

// Mirrors the same-named const duplicated in supervisorController.ts/
// projectCoordinatorController.ts — not exported from either, so redefined
// here rather than importing across an unrelated controller.
const DONE_MILESTONE_STATUSES = new Set(['coordinator_approved', 'completed']);

const VALID_FACULTY_IDS = new Set([
  'sciences', 'electrical', 'industrial', 'learning_tech', 'medical_tech', 'design', 'data_science',
]);
const VALID_DEGREE_TYPES = new Set(['bachelors', 'masters']);
// A student's TRACK (thesis vs. project), not to be confused with
// projectType elsewhere in the codebase — see config/studentTrack.ts's
// resolveEffectiveTrack, the single source of truth this mirrors. A masters
// student whose major has no thesis track at all (project_only policy)
// always resolves to 'project', so a file scoped to trackTypes:['thesis']
// correctly never shows for them regardless of any stale `track` field.
const VALID_TRACK_TYPES = new Set(['project', 'thesis']);

// Empty/omitted array on any of these three fields means "unrestricted" for
// that axis — matches the convention already established for project.major
// in supervisorController.ts/applicationController.ts, so a file uploaded
// before this feature existed (all three fields absent) stays visible to
// everyone, not silently hidden.
function parseScopeArray(raw: unknown, validValues: Set<string>, label: string): string[] {
  if (raw === undefined || raw === null || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error(`${label} must be a JSON array.`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${label} must be an array.`);
  const invalid = parsed.filter((v) => typeof v !== 'string' || !validValues.has(v));
  if (invalid.length > 0) throw new Error(`Invalid ${label}: ${invalid.join(', ')}`);
  return parsed as string[];
}

// Project ids are arbitrary Firestore doc ids, not a fixed valid-set — only
// shape-checked here; ownership is verified separately (verifySupervisorOwnsProjects).
function parseProjectIds(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('projectIds must be a JSON array.');
  }
  if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== 'string' || !v.trim())) {
    throw new Error('projectIds must be an array of non-empty strings.');
  }
  return parsed as string[];
}

// A supervisor may only attach/edit/delete a file scoped to a project they
// actually run (primary or secondary) — coordinator/system_admin stay
// unrestricted, matching this controller's existing (already-unscoped)
// behavior for faculty-wide mode.
async function verifySupervisorOwnsProjects(supervisorId: string, projectIds: string[]): Promise<boolean> {
  if (projectIds.length === 0) return false;
  const snaps = await Promise.all(projectIds.map((id) => db.collection('projects').doc(id).get()));
  return snaps.every((snap) => {
    if (!snap.exists) return false;
    const data = snap.data()!;
    return data.supervisorId === supervisorId || data.secondarySupervisorId === supervisorId;
  });
}

// The role this request acts as. system_admin wins whenever the user holds
// it — matchedRole alone follows the user's own role order, so a
// system_admin whose primary role is coordinator would otherwise be held to
// coordinator scope here.
function infoFileRole(user: AuthenticatedRequest['user']): string | undefined {
  if (hasAnyRole(user, ['system_admin'])) return 'system_admin';
  return matchedRole(user, INFO_FILE_ROLES);
}

// Project-scoped mode, coordinator side: every target project must belong to
// the coordinator's own faculty. `projectFaculty` maps projectId → facultyId
// (undefined = project doesn't exist).
function coordinatorOwnsProjectsIn(ownFacultyId: unknown, projectIds: string[], projectFaculty: Map<string, string | undefined>): boolean {
  return typeof ownFacultyId === 'string' && !!ownFacultyId && ownFacultyId !== 'all'
    && projectIds.length > 0 && projectIds.every((id) => projectFaculty.get(id) === ownFacultyId);
}

async function loadProjectFaculties(projectIds: string[]): Promise<Map<string, string | undefined>> {
  const unique = [...new Set(projectIds)];
  const out = new Map<string, string | undefined>();
  if (unique.length === 0) return out;
  const snaps = await db.getAll(...unique.map((id) => db.collection('projects').doc(id)));
  snaps.forEach((snap) => out.set(snap.id, snap.exists ? (snap.data()?.facultyId as string | undefined) : undefined));
  return out;
}

// May this coordinator replace / hide / delete this existing file? Same rule
// as creating it: own faculty only, whichever scope mode it was uploaded in.
async function coordinatorCanManageFile(ownFacultyId: unknown, data: FirebaseFirestore.DocumentData): Promise<boolean> {
  const projectIds: string[] = data.projectIds ?? [];
  if (projectIds.length > 0) {
    return coordinatorOwnsProjectsIn(ownFacultyId, projectIds, await loadProjectFaculties(projectIds));
  }
  return coordinatorOwnsFacultyScope(ownFacultyId, data.facultyIds ?? []);
}

// ── Multer setup (memory storage — same pattern as milestoneController) ───────
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    cb(null, ALLOWED_MIME_TYPES.has(file.mimetype));
  },
});
// L7: these routes never ran the magic-byte check — bundled in here so
// both admin and coordinator routes get it.
export const uploadInfoFileMiddleware: RequestHandler = withFileSignatureCheck(upload.single('file') as unknown as RequestHandler) as RequestHandler;

// ─── POST /api/admin/info-files ───────────────────────────────────────────────
// Admin/coordinator uploads a file + title; stored on Cloudinary, metadata in Firestore.
export const uploadInfoFile = async (req: AuthenticatedRequest, res: Response) => {
  const uploaderId = req.user?.uid;
  if (!uploaderId || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = infoFileRole(req.user);
  if (!role) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  try {
    const file = (req as any).file as Express.Multer.File | undefined;
    const { titleHe, titleEn } = req.body ?? {};

    if (!file) return res.status(400).json({ message: L(req, 'No file provided.', 'לא צורף קובץ.') });
    if (!titleHe?.trim() && !titleEn?.trim()) {
      return res.status(400).json({ message: L(req, 'A title (Hebrew or English) is required.', 'יש להזין כותרת (בעברית או באנגלית).') });
    }

    let projectIds: string[];
    try {
      projectIds = parseProjectIds(req.body?.projectIds);
    } catch (e: any) {
      return res.status(400).json({ message: clientMessage(e, L(req, 'The request could not be completed.', 'לא ניתן היה להשלים את הבקשה.')) });
    }
    // A milestone type key — in project mode, one of the target project(s)'
    // own milestone docs; in faculty-wide mode, one from the targeted
    // faculties' templates (see getInfoFileMilestoneTypes). Not validated
    // against a fixed set here since custom template milestone types are
    // arbitrary strings (see workflowTemplates.ts). Omitted/empty means
    // "visible as soon as the student is enrolled" (project mode) or "visible
    // to every matching student" (faculty-wide mode).
    const milestoneType: string | null =
      typeof req.body?.milestoneType === 'string' && req.body.milestoneType.trim() ? req.body.milestoneType.trim() : null;
    // Display-only label for the staff list — template milestone keys can be
    // opaque (custom_xxxx). Stored as sent, capped; never used for gating.
    const nameField = (v: unknown) => (milestoneType && typeof v === 'string' ? v.trim().slice(0, 200) : '');
    const milestoneNameHe = nameField(req.body?.milestoneNameHe);
    const milestoneNameEn = nameField(req.body?.milestoneNameEn);
    // multipart fields always arrive as strings — 'false' must not become
    // truthy. Omitted defaults to visible.
    const isVisible = req.body?.isVisible === undefined ? true : req.body.isVisible === 'true' || req.body.isVisible === true;

    // Each empty/omitted = unrestricted for that axis; a student must match
    // ALL four (facultyIds, majors, degreeTypes, trackTypes) that are
    // non-empty to see this file — enforced in getInfoFiles below.
    let facultyIds: string[], majors: string[], degreeTypes: string[], trackTypes: string[];
    try {
      facultyIds  = parseScopeArray(req.body?.facultyIds, VALID_FACULTY_IDS, 'facultyIds');
      majors      = parseScopeArray(req.body?.majors, VALID_MAJORS, 'majors');
      degreeTypes = parseScopeArray(req.body?.degreeTypes, VALID_DEGREE_TYPES, 'degreeTypes');
      trackTypes  = parseScopeArray(req.body?.trackTypes, VALID_TRACK_TYPES, 'trackTypes');
    } catch (e: any) {
      return res.status(400).json({ message: clientMessage(e, L(req, 'The request could not be completed.', 'לא ניתן היה להשלים את הבקשה.')) });
    }

    if (projectIds.length > 0) {
      // Project-scoped mode is mutually exclusive with faculty-wide scoping —
      // force the other axes empty regardless of what the client sent.
      facultyIds = [];
      majors = [];
      degreeTypes = [];
      trackTypes = [];
      if (role === 'supervisor' && !(await verifySupervisorOwnsProjects(uploaderId, projectIds))) {
        return res.status(403).json({ message: L(req, 'You may only attach files to your own projects.', 'ניתן לצרף קבצים רק לפרויקטים שלך.') });
      }
      // Same own-faculty confinement as the faculty-wide branch below — a
      // coordinator used to be able to attach a file to any faculty's project.
      if (role === 'coordinator' && !coordinatorOwnsProjectsIn(req.user.facultyId, projectIds, await loadProjectFaculties(projectIds))) {
        return res.status(403).json({ message: L(req, 'A coordinator may only attach files to projects in their own faculty.', 'רכז יכול לצרף קבצים רק לפרויקטים בפקולטה שלו.') });
      }
    } else if (role === 'supervisor') {
      // Supervisors have no faculty-wide authority — they must always target
      // specific project(s).
      return res.status(400).json({ message: L(req, 'Select at least one of your projects to attach this file to.', 'יש לבחור לפחות אחד מהפרויקטים שלך לצירוף קובץ זה.') });
    } else if (role === 'coordinator') {
      // SECURITY FIX: a single-faculty coordinator had no scope check at all
      // here — she could set facultyIds to another faculty entirely, or
      // leave it empty (which getInfoFiles below treats as "unrestricted,"
      // i.e. visible institution-wide), despite every other coordinator-
      // facing endpoint in this codebase confining her to her own faculty.
      if (!coordinatorOwnsFacultyScope(req.user.facultyId, facultyIds)) {
        return res.status(403).json({ message: L(req, 'A coordinator may only scope a file to their own faculty.', 'רכז יכול להגביל קובץ רק לפקולטה שלו.') });
      }
    }

    const base64  = file.buffer.toString('base64');
    const dataUri = `data:${file.mimetype};base64,${base64}`;

    const result = await cloudinary.uploader.upload(dataUri, {
      resource_type: 'raw',
      folder: 'info-files',
    });

    const docRef = db.collection('infoFiles').doc();
    await docRef.set({
      titleHe:     titleHe ?? '',
      titleEn:     titleEn ?? '',
      fileUrl:     result.secure_url,
      fileName:    fixMulterFilenameEncoding(file.originalname),
      mimeType:    file.mimetype,
      uploadedBy:  uploaderId,
      facultyIds,
      majors,
      degreeTypes,
      trackTypes,
      projectIds,
      milestoneType,
      ...(milestoneNameHe ? { milestoneNameHe } : {}),
      ...(milestoneNameEn ? { milestoneNameEn } : {}),
      isVisible,
      createdAt:   admin.firestore.FieldValue.serverTimestamp(),
    });

    return res.status(201).json({ success: true, id: docRef.id, fileUrl: result.secure_url });
  } catch (error: any) {
    console.error('uploadInfoFile error:', error);
    return res.status(500).json({ message: L(req, 'Failed to upload file.', 'העלאת הקובץ נכשלה.') });
  }
};

// ─── PATCH /api/admin/info-files/:id ───────────────────────────────────────────
// Edits an EXISTING file in place — a replacement upload (the file went
// stale/wrong) and/or a visibility toggle (hide without deleting). Title and
// scope aren't editable here; retargeting means delete + re-upload.
export const updateInfoFile = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = infoFileRole(req.user);
  if (!role) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }
  const { id } = req.params;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Invalid file id.', 'מזהה קובץ לא תקין.') });

  try {
    const ref = db.collection('infoFiles').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'File not found.', 'הקובץ לא נמצא.') });
    const data = snap.data()!;

    if (role === 'supervisor' && !(await verifySupervisorOwnsProjects(uid, data.projectIds ?? []))) {
      return res.status(403).json({ message: L(req, 'You may only edit files attached to your own projects.', 'ניתן לערוך קבצים המצורפים רק לפרויקטים שלך.') });
    }
    if (role === 'coordinator' && !(await coordinatorCanManageFile(req.user.facultyId, data))) {
      return res.status(403).json({ message: L(req, "You may only edit your own faculty's files.", 'ניתן לערוך רק קבצים של הפקולטה שלך.') });
    }

    const update: Record<string, unknown> = {};

    const file = (req as any).file as Express.Multer.File | undefined;
    if (file) {
      const base64  = file.buffer.toString('base64');
      const dataUri = `data:${file.mimetype};base64,${base64}`;
      const result = await cloudinary.uploader.upload(dataUri, { resource_type: 'raw', folder: 'info-files' });
      update.fileUrl  = result.secure_url;
      update.fileName = fixMulterFilenameEncoding(file.originalname);
      update.mimeType = file.mimetype;
    }

    if (req.body?.isVisible !== undefined) {
      update.isVisible = req.body.isVisible === 'true' || req.body.isVisible === true;
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ message: L(req, 'Nothing to update — provide a replacement file and/or isVisible.', 'אין מה לעדכן — יש לצרף קובץ חלופי ו/או את isVisible.') });
    }

    await ref.update(update);
    return res.status(200).json({ success: true, message: 'File updated.' });
  } catch (error: any) {
    console.error('updateInfoFile error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update file.', 'עדכון הקובץ נכשל.') });
  }
};

// ─── GET /api/info-files ───────────────────────────────────────────────────────
// Any authenticated user can list info files. system_admin/coordinator (who
// can attach a file to ANY project unrestricted — see uploadInfoFile) see
// every file unfiltered. Everyone else is scoped: students only see
// faculty-wide files matching their own facultyId/major/degreeType plus
// project-scoped files for their own active project(s); other staff
// (supervisor, examiner, program_head, ...) see faculty-wide files plus
// project-scoped files ONLY for projects they actually supervise — mirrors
// the write-side verifySupervisorOwnsProjects restriction, so a supervisor
// (or any other non-admin-tier role) can no longer read a file scoped to a
// project they have no relation to.
export const getInfoFiles = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const snap = await db.collection('infoFiles').orderBy('createdAt', 'desc').get();
    let files = snap.docs.map((d) => {
      const data = d.data();
      return {
        id:            d.id,
        titleHe:       data.titleHe       ?? '',
        titleEn:       data.titleEn       ?? '',
        fileUrl:       data.fileUrl       ?? '',
        fileName:      data.fileName      ?? '',
        mimeType:      data.mimeType      ?? '',
        facultyIds:    data.facultyIds    ?? [],
        majors:        data.majors        ?? [],
        degreeTypes:   data.degreeTypes   ?? [],
        trackTypes:    data.trackTypes    ?? [],
        projectIds:    data.projectIds    ?? [],
        milestoneType: data.milestoneType ?? null,
        milestoneNameHe: data.milestoneNameHe ?? null,
        milestoneNameEn: data.milestoneNameEn ?? null,
        isVisible:     data.isVisible     ?? true,
        createdAt:     data.createdAt?.toDate?.()?.toISOString() ?? null,
      };
    });

    if (req.user && hasAnyRole(req.user, ['student'])) {
      const studentSnap = await db.collection('users').doc(req.user.uid).get();
      const student = studentSnap.data() ?? {};
      // Legacy single-project field kept as a fallback for any student doc
      // that predates the activeProjectIds array field.
      const activeProjectIds: string[] = student.activeProjectIds ?? (student.activeProjectId ? [student.activeProjectId] : []);

      // Computed once per request, not per file — resolveEffectiveTrack only
      // needs the student's own degreeType/major/track, all already loaded.
      const effectiveTrack = resolveEffectiveTrack(student);

      // isVisible applies to faculty-wide files too — the staff page offers
      // the hide toggle on every file, but this filter used to check it only
      // for project-scoped ones, so a hidden faculty-wide file stayed
      // visible (and downloadable) to students.
      // Memoized per project — several files can be tagged to the same
      // project, and each check needs that project's full milestone list to
      // compare orders against (see reachedMilestone below).
      const milestonesByProject: Record<string, FirebaseFirestore.DocumentData[]> = {};
      const getProjectMilestones = async (projectId: string) => {
        if (!(projectId in milestonesByProject)) {
          const msSnap = await db.collection('milestones').where('projectId', '==', projectId).get();
          milestonesByProject[projectId] = msSnap.docs.map((doc) => doc.data());
        }
        return milestonesByProject[projectId]!;
      };

      // Has this project reached (or passed) a milestone of `type`? False if
      // the project has no milestone of that type at all.
      const reachedMilestone = async (projectId: string, type: string): Promise<boolean> => {
        const ms = await getProjectMilestones(projectId);
        const tagged = ms.find((m) => m.type === type);
        if (!tagged) return false;
        const current = ms
          .filter((m) => !DONE_MILESTONE_STATUSES.has(m.status))
          .sort((a, b) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b))[0];
        // No not-done milestone left means everything is done — "reached
        // everything," not "reached nothing."
        const currentOrder = current ? resolveMilestoneOrder(current) : Number.MAX_SAFE_INTEGER;
        return resolveMilestoneOrder(tagged) <= currentOrder;
      };

      const facultyMajorCandidates = files.filter((f) =>
        f.projectIds.length === 0 &&
        f.isVisible !== false &&
        (f.facultyIds.length === 0  || f.facultyIds.includes(req.user!.facultyId)) &&
        (f.majors.length === 0      || f.majors.includes(student.major)) &&
        (f.degreeTypes.length === 0 || f.degreeTypes.includes(student.degreeType)) &&
        (f.trackTypes.length === 0  || f.trackTypes.includes(effectiveTrack))
      );

      // A faculty-wide file can also be tagged to a milestone type — then it
      // shows only once one of the student's active projects has reached that
      // milestone (a student with no active project hasn't reached any).
      const facultyMajorMatched: typeof files = [];
      for (const f of facultyMajorCandidates) {
        if (!f.milestoneType) {
          facultyMajorMatched.push(f);
          continue;
        }
        for (const pid of activeProjectIds) {
          if (await reachedMilestone(pid, f.milestoneType)) {
            facultyMajorMatched.push(f);
            break;
          }
        }
      }

      const projectScopedCandidates = files.filter((f) =>
        f.projectIds.length > 0 &&
        f.isVisible !== false &&
        f.projectIds.some((pid: string) => activeProjectIds.includes(pid))
      );

      const projectScopedMatched: typeof files = [];
      for (const f of projectScopedCandidates) {
        if (!f.milestoneType) {
          projectScopedMatched.push(f);
          continue;
        }
        const matchingProjectId = f.projectIds.find((pid: string) => activeProjectIds.includes(pid))!;
        if (await reachedMilestone(matchingProjectId, f.milestoneType)) projectScopedMatched.push(f);
      }

      files = [...facultyMajorMatched, ...projectScopedMatched];
    } else if (req.user && !matchedRole(req.user, ['system_admin', 'coordinator'])) {
      // Non-admin-tier staff (supervisor, examiner, program_head, ...) — keep
      // faculty-wide files visible to everyone, but a project-scoped file is
      // only visible to a supervisor who actually owns that project (primary
      // or secondary). Roles with no ownership channel into project-scoped
      // files (examiner, program_head, ...) see none of them.
      let ownedProjectIds = new Set<string>();
      if (hasAnyRole(req.user, ['supervisor'])) {
        const [asPrimarySnap, asSecondarySnap] = await Promise.all([
          db.collection('projects').where('supervisorId', '==', req.user.uid).get(),
          db.collection('projects').where('secondarySupervisorId', '==', req.user.uid).get(),
        ]);
        ownedProjectIds = new Set([...asPrimarySnap.docs, ...asSecondarySnap.docs].map((d) => d.id));
      }
      files = files.filter((f) =>
        f.projectIds.length === 0 || f.projectIds.some((pid: string) => ownedProjectIds.has(pid))
      );
    }

    // Staff only: whether THIS viewer may replace / hide / delete each file,
    // computed with the same rules updateInfoFile/deleteInfoFile enforce, so
    // the staff page shows those buttons only where they'd actually work.
    if (req.user && !hasAnyRole(req.user, ['student'])) {
      const role = infoFileRole(req.user);
      let canManage: (f: (typeof files)[number]) => boolean = () => false;
      if (role === 'system_admin') {
        canManage = () => true;
      } else if (role === 'coordinator') {
        const own = req.user.facultyId;
        const projectFaculty = await loadProjectFaculties(files.flatMap((f) => f.projectIds));
        canManage = (f) => f.projectIds.length > 0
          ? coordinatorOwnsProjectsIn(own, f.projectIds, projectFaculty)
          : coordinatorOwnsFacultyScope(own, f.facultyIds);
      } else if (role === 'supervisor') {
        const [asPrimarySnap, asSecondarySnap] = await Promise.all([
          db.collection('projects').where('supervisorId', '==', req.user.uid).get(),
          db.collection('projects').where('secondarySupervisorId', '==', req.user.uid).get(),
        ]);
        const owned = new Set([...asPrimarySnap.docs, ...asSecondarySnap.docs].map((d) => d.id));
        // verifySupervisorOwnsProjects requires EVERY tagged project to be theirs.
        canManage = (f) => f.projectIds.length > 0 && f.projectIds.every((pid: string) => owned.has(pid));
      }
      return res.status(200).json({ files: files.map((f) => ({ ...f, canManage: canManage(f) })) });
    }

    return res.status(200).json({ files });
  } catch (error: any) {
    console.error('getInfoFiles error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load info files.', 'טעינת קבצי המידע נכשלה.') });
  }
};

// ─── GET /api/admin/info-files/milestone-types ────────────────────────────────
// The milestone options for a FACULTY-WIDE file's "available from milestone"
// picker: every milestone type in the approved workflow templates matching
// the chosen audience (facultyIds/majors/degreeTypes/trackTypes as JSON
// arrays, each empty = unrestricted — same convention as uploadInfoFile).
// A faculty + process type with no approved template contributes
// DEFAULT_MILESTONES, the same fallback enrollment uses. A coordinator is
// limited to their own faculty; a supervisor has no faculty-wide mode (their
// project-mode picker reads the chosen projects' own milestones instead).
export const getInfoFileMilestoneTypes = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = infoFileRole(req.user);
  if (role !== 'system_admin' && role !== 'coordinator') {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }

  let facultyIds: string[], majors: string[], degreeTypes: string[], trackTypes: string[];
  try {
    facultyIds  = parseScopeArray(req.query.facultyIds, VALID_FACULTY_IDS, 'facultyIds');
    majors      = parseScopeArray(req.query.majors, VALID_MAJORS, 'majors');
    degreeTypes = parseScopeArray(req.query.degreeTypes, VALID_DEGREE_TYPES, 'degreeTypes');
    trackTypes  = parseScopeArray(req.query.trackTypes, VALID_TRACK_TYPES, 'trackTypes');
  } catch (e: any) {
    return res.status(400).json({ message: clientMessage(e, L(req, 'The request could not be completed.', 'לא ניתן היה להשלים את הבקשה.')) });
  }

  if (role === 'coordinator') {
    const own = req.user.facultyId;
    if (!own || own === 'all') return res.status(200).json({ milestoneTypes: [] });
    facultyIds = [own];
  } else if (facultyIds.length === 0) {
    facultyIds = [...VALID_FACULTY_IDS];
  }

  const degrees = degreeTypes.length > 0 ? degreeTypes : ['bachelors', 'masters'];
  const tracks = trackTypes.length > 0 ? trackTypes : ['project', 'thesis'];
  const processTypes = new Set<ProcessType>();
  for (const d of degrees) for (const t of tracks) processTypes.add(deriveProcessType(d, t));

  try {
    const byType = new Map<string, { type: string; nameHe: string; nameEn: string; order: number }>();
    const add = (m: WorkflowMilestoneSpec) => {
      if (!byType.has(m.type)) byType.set(m.type, { type: m.type, nameHe: m.nameHe, nameEn: m.nameEn, order: m.order });
    };
    const templatesByFaculty = await Promise.all(facultyIds.map((f) => listWorkflowTemplates(f)));
    templatesByFaculty.forEach((templates) => {
      for (const pt of processTypes) {
        const matching = templates.filter((t) =>
          t.status === 'approved' && t.processType === pt &&
          (majors.length === 0 || t.major === null || majors.includes(t.major))
        );
        if (matching.length === 0) DEFAULT_MILESTONES.forEach(add);
        else matching.forEach((t) => (t.milestones ?? []).forEach(add));
      }
    });
    const milestoneTypes = [...byType.values()].sort((a, b) => a.order - b.order);
    return res.status(200).json({ milestoneTypes });
  } catch (error: any) {
    console.error('getInfoFileMilestoneTypes error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load milestones.', 'טעינת אבני הדרך נכשלה.') });
  }
};

// ─── DELETE /api/admin/info-files/:id ─────────────────────────────────────────
export const deleteInfoFile = async (req: AuthenticatedRequest, res: Response) => {
  const uploaderId = req.user?.uid;
  const { id } = req.params;
  if (!uploaderId || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = infoFileRole(req.user);
  if (!role) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Invalid file id.', 'מזהה קובץ לא תקין.') });
  try {
    const ref = db.collection('infoFiles').doc(id);
    if (role === 'supervisor' || role === 'coordinator') {
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ message: L(req, 'File not found.', 'הקובץ לא נמצא.') });
      if (role === 'supervisor' && !(await verifySupervisorOwnsProjects(uploaderId, snap.data()!.projectIds ?? []))) {
        return res.status(403).json({ message: L(req, 'You may only delete files attached to your own projects.', 'ניתן למחוק קבצים המצורפים רק לפרויקטים שלך.') });
      }
      if (role === 'coordinator' && !(await coordinatorCanManageFile(req.user.facultyId, snap.data()!))) {
        return res.status(403).json({ message: L(req, "You may only delete your own faculty's files.", 'ניתן למחוק רק קבצים של הפקולטה שלך.') });
      }
    }
    await ref.delete();
    return res.status(200).json({ success: true, message: 'File deleted.' });
  } catch (error: any) {
    console.error('deleteInfoFile error:', error);
    return res.status(500).json({ message: L(req, 'Failed to delete file.', 'מחיקת הקובץ נכשלה.') });
  }
};