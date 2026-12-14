// src/controllers/staffMilestoneFilesController.ts
//
// POST /api/milestones/:milestoneId/staff-files   (multipart, field "files")
//
// Lets staff attach files a student already handed in earlier — typically a
// student brought into the system mid-project (roster in-progress import),
// whose earlier work was submitted outside the system — to any milestone of
// any project. The files are stored exactly like the student's own
// submission files (public raw Cloudinary upload, folder 'milestones',
// appended to the milestone's `fileUrls`), so they show up everywhere
// submission files already show: supervisor, coordinator, examiners,
// committees, the student, records. Who uploaded what is kept on
// `staffUploadedFiles` and in the audit log.
//
// The milestone's status is not touched — this only adds files.
//
// Allowed for the project's supervisor / secondary supervisor, and for a
// coordinator / administrative coordinator whose scope covers the project
// (and system_admin) — same set as importedGradeController.ts.

import { Response } from 'express';
import admin from 'firebase-admin';
import { v2 as cloudinary } from 'cloudinary';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { isValidDocId } from '../services/idValidation.js';
import { resolveMilestoneScope, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import { logAuditEvent } from '../services/auditLog.js';
import { storedExtensionFor } from '../services/fileSignature.js';
import { fixMulterFilenameEncoding } from '../utils/fileNameEncoding.js';

const COORDINATOR_ROLES = ['coordinator', 'administrative_secretary', 'system_admin'];
const MAX_FILES_PER_UPLOAD = 10;

export const uploadStaffMilestoneFiles = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'גישה לא מורשית.') });
  const { milestoneId } = req.params;
  if (!isValidDocId(milestoneId)) return res.status(400).json({ message: L(req, 'Invalid milestoneId', 'מזהה אבן הדרך אינו תקין.') });

  const files = ((req as any).files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    return res.status(400).json({ message: L(req, 'Choose at least one file.', 'יש לבחור לפחות קובץ אחד.') });
  }
  if (files.length > MAX_FILES_PER_UPLOAD) {
    return res.status(400).json({ message: L(req, `Up to ${MAX_FILES_PER_UPLOAD} files at a time.`, `עד ${MAX_FILES_PER_UPLOAD} קבצים בכל פעם.`) });
  }

  try {
    const ref = db.collection('milestones').doc(milestoneId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Milestone not found', 'אבן הדרך לא נמצאה.') });
    const m = snap.data()!;

    // Supervisor of the project (read from the project, the source of
    // truth), or a coordinator-level role in scope — checked against
    // roles[] too, not only the primary role.
    const projectSnap = m.projectId ? await db.collection('projects').doc(String(m.projectId)).get() : null;
    const project = projectSnap?.exists ? projectSnap.data()! : null;
    const supervisorId = project?.supervisorId ?? m.supervisorId;
    const secondarySupervisorId = project?.secondarySupervisorId ?? m.secondarySupervisorId;
    const roles = [req.user?.role, ...(req.user?.roles ?? [])].filter(Boolean) as string[];
    let allowed = (!!supervisorId && supervisorId === uid) || (!!secondarySupervisorId && secondarySupervisorId === uid);
    if (!allowed && roles.some((r) => COORDINATOR_ROLES.includes(r))) {
      const scope = await resolveMilestoneScope(milestoneId);
      allowed = !!scope && withinCoordinatorScope(req.user, scope);
    }
    if (!allowed) {
      return res.status(403).json({ message: L(req, 'Not allowed to add files to this milestone.', 'אין הרשאה להוסיף קבצים לאבן דרך זו.') });
    }

    // Same upload as submitMilestone's student files (milestoneController.ts).
    const uploaded: Array<{ url: string; name: string }> = [];
    try {
      for (const file of files) {
        const dataUri = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
        const ext = storedExtensionFor(file);
        const result = await cloudinary.uploader.upload(dataUri, {
          resource_type: 'raw',
          folder: 'milestones',
          ...(ext ? { format: ext } : {}),
        });
        uploaded.push({ url: result.secure_url, name: fixMulterFilenameEncoding(file.originalname).slice(0, 255) });
      }
    } catch (uploadError) {
      console.error('uploadStaffMilestoneFiles upload error:', uploadError);
      return res.status(502).json({ message: L(req, 'File upload failed. Please try again in a few minutes.', 'העלאת הקובץ נכשלה. נא לנסות שוב בעוד מספר דקות.') });
    }

    // Firestore can't put a serverTimestamp inside an array element.
    const now = admin.firestore.Timestamp.now();
    await ref.update({
      fileUrls: admin.firestore.FieldValue.arrayUnion(...uploaded.map((u) => u.url)),
      staffUploadedFiles: admin.firestore.FieldValue.arrayUnion(
        ...uploaded.map((u) => ({
          url: u.url,
          name: u.name,
          uploadedBy: uid,
          uploadedByName: req.user?.displayName ?? null,
          uploadedAt: now,
        })),
      ),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? 'unknown',
      action: 'milestone_staff_files_uploaded',
      entityType: 'milestone',
      entityId: milestoneId,
      newValue: { files: uploaded },
      explanation: 'Staff attached files the student had already submitted earlier.',
    });

    return res.status(200).json({ success: true, fileUrls: uploaded.map((u) => u.url) });
  } catch (error) {
    console.error('uploadStaffMilestoneFiles error:', error);
    return res.status(500).json({ message: L(req, 'Failed to add the files.', 'הוספת הקבצים נכשלה.') });
  }
};
