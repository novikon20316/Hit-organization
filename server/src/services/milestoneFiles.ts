// src/services/milestoneFiles.ts
//
// L8 (2026-12-13 audit): grade files, evaluation records and staff records
// attached to a milestone — supervisorGradeFileUrls,
// supervisorEvaluation.fileUrls, gradeOverride.fileUrls, staffRecord.fileUrls
// and examinerEvaluations.<examiner>.project|defense.fileUrls — are uploaded
// as Cloudinary `type: 'authenticated'` raw files, the same convention as
// application CVs (see protectedFiles.ts). The stored URL is only an
// identifier; a viewer gets a signed link from POST
// /api/milestones/:id/file-url (milestoneFileController.ts) after
// canOpenMilestoneFile below. Files uploaded before this change keep their
// public `…/raw/upload/…` URL and open as before.

import { v2 as cloudinary } from 'cloudinary';
import { db } from '../config/firebase.js';
import { getUserRoles } from '../middleware/auth.js';
import { unsignedStoredUrl } from './protectedFiles.js';
import { storedExtensionFor } from './fileSignature.js';
import { canManageProjectInScope, scopeMatches, type AuthUser, type ResourceScope } from './scopeAuthorization.js';
import { isGradeReleasedToStudent, STAFF_ROLES_WITH_FULL_VISIBILITY } from './milestoneVisibility.js';

/** Uploads one grade/evaluation/staff-record file privately and returns the
 *  unsigned URL to store on the milestone. Same raw upload as before (so the
 *  generated public_id, and with it the URL's file name, is unchanged) —
 *  only the delivery type differs. */
export async function uploadPrivateMilestoneFile(file: Express.Multer.File, folder: string): Promise<string> {
  const dataUri = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
  // The extension comes from the verified content type (never the client's
  // name), so the file opens as a PDF/Word file instead of a nameless
  // octet-stream download.
  const ext = storedExtensionFor(file);
  const result = await cloudinary.uploader.upload(dataUri, { resource_type: 'raw', type: 'authenticated', folder, ...(ext ? { format: ext } : {}) });
  return unsignedStoredUrl(result.secure_url);
}

/** Which kind of protected file `url` is on this milestone. 'grade' files
 *  sit in milestoneVisibility.ts's GRADE_BEARING_FIELDS (hidden from the
 *  student until release); an examiner's evaluation file is examiner-only
 *  (sanitizeMilestoneForViewer); the staff record is shown to the student
 *  as-is today. */
export type MilestoneFileRef =
  | { kind: 'grade' }
  | { kind: 'staffRecord' }
  | { kind: 'examinerEvaluation'; examinerKey: string };

const urlList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string' && u.length > 0) : [];

/** Finds `url` among the milestone's stored protected-file fields, or null —
 *  so the signing endpoint never signs a URL the milestone doesn't hold. */
export function locateMilestoneFile(data: Record<string, any>, url: string): MilestoneFileRef | null {
  const gradeUrls = [
    ...urlList(data.supervisorGradeFileUrls),
    ...urlList(data.supervisorEvaluation?.fileUrls),
    ...urlList(data.gradeOverride?.fileUrls),
  ];
  if (gradeUrls.includes(url)) return { kind: 'grade' };
  if (urlList(data.staffRecord?.fileUrls).includes(url)) return { kind: 'staffRecord' };
  const evals = data.examinerEvaluations;
  if (evals && typeof evals === 'object') {
    for (const [examinerKey, entry] of Object.entries(evals as Record<string, any>)) {
      if ([...urlList(entry?.project?.fileUrls), ...urlList(entry?.defense?.fileUrls)].includes(url)) {
        return { kind: 'examinerEvaluation', examinerKey };
      }
    }
  }
  return null;
}

// firestore.rules' isFacultyManager + grad_school_head branches of the
// milestones read rule — checked here against roles[] too, not just the
// primary role.
const RULE_FACULTY_MANAGER_ROLES = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head'];

/** firestore.rules' sameFaculty(): own facultyId, an 'all' account, or a
 *  coordinatorScopes faculty (coordinatorScopeFacultyIds is the flattened
 *  mirror of these). */
function rulesSameFaculty(user: AuthUser, facultyId: string): boolean {
  const scopeIds = (user.coordinatorScopes ?? []).map((s) => s.facultyId);
  return (!!facultyId && user.facultyId === facultyId) || user.facultyId === 'all'
    || (!!facultyId && scopeIds.includes(facultyId)) || scopeIds.includes('all');
}

/**
 * Can `user` open this protected file on `milestone`? Mirrors who can
 * already read the milestone:
 *  - firestore.rules milestones read: faculty managers of its faculty,
 *    grad_school_head of its faculty, cross-faculty accounts (system_admin;
 *    grad_school_head with facultyId 'all'), committee substitutes;
 *  - the API (getMilestonesByQuery / role dashboards): the project's
 *    students, supervisor and secondary supervisor, the milestone's
 *    examiners, coordinators/heads in scope (canManageProjectInScope),
 *    a school_head whose coordinatorScopes cover the project, and members
 *    of the milestone's current/parallel committee.
 * Then narrowed per file the way milestoneVisibility.ts narrows the doc:
 * an examiner's evaluation file only for that examiner or a full-visibility
 * staff role in scope; a grade file for the student only once released.
 * internal_examiner 'all' accounts (cross-faculty in the rules) are left out
 * — the API scoped them to their own assignments (M4), and that's what
 * they reach here too.
 */
export async function canOpenMilestoneFile(user: AuthUser, milestone: Record<string, any>, ref: MilestoneFileRef): Promise<boolean> {
  const uid = user.uid;
  const roles = getUserRoles(user);
  if (roles.includes('system_admin')) return true;

  const projectSnap = milestone.projectId ? await db.collection('projects').doc(String(milestone.projectId)).get() : null;
  const project = projectSnap?.data();
  const facultyId: string = milestone.facultyId ?? project?.facultyId ?? '';
  const scope: ResourceScope = project
    ? {
        facultyId: project.facultyId ?? facultyId,
        major: project.major || undefined,
        degreeLevel: project.degreeType || undefined,
        processType: project.projectType || undefined,
      }
    : { facultyId };

  const managerInScope =
    canManageProjectInScope(user, scope)
    || (roles.some((r) => RULE_FACULTY_MANAGER_ROLES.includes(r)) && rulesSameFaculty(user, facultyId))
    || (roles.includes('school_head') && (user.coordinatorScopes ?? []).some((s) => scopeMatches(s, scope)));

  const examinerIds: string[] = Array.isArray(milestone.examinerIds) ? milestone.examinerIds : [];

  if (ref.kind === 'examinerEvaluation') {
    if (ref.examinerKey === uid && examinerIds.includes(uid)) return true;
    return managerInScope && roles.some((r) => STAFF_ROLES_WITH_FULL_VISIBILITY.includes(r));
  }

  const supervisorIds = [milestone.supervisorId, milestone.secondarySupervisorId, project?.supervisorId, project?.secondarySupervisorId];
  if (supervisorIds.includes(uid)) return true;
  if (examinerIds.includes(uid)) return true;
  if (managerInScope) return true;
  if (Array.isArray(milestone.committeeSubstituteIds) && milestone.committeeSubstituteIds.includes(uid)) return true;

  const studentIds: string[] = Array.isArray(milestone.studentIds) ? milestone.studentIds : [];
  if (studentIds.includes(uid)) {
    // redactUnreleasedGradeForStudent: grade files stay hidden from the
    // student until the grade is released; the staff record never was.
    if (ref.kind === 'staffRecord' || isGradeReleasedToStudent(milestone.status)) return true;
  }

  const committeeIds = [milestone.currentCommitteeId, milestone.parallelCommitteeId].filter((id): id is string => typeof id === 'string' && !!id);
  for (const committeeId of committeeIds) {
    const c = (await db.collection('committees').doc(committeeId).get()).data();
    if (c && ((Array.isArray(c.memberIds) && c.memberIds.includes(uid)) || c.chairmanId === uid)) return true;
  }
  return false;
}
