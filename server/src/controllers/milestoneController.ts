// backend/controllers/milestoneController.js
import admin from 'firebase-admin';
import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import multer from 'multer';
import { RequestHandler } from 'express';
import { v2 as cloudinary } from 'cloudinary';
import { logAuditEvent } from '../services/auditLog.js';
import { hasActionGrant, withinCoordinatorScope, resolveMilestoneScope, resolveProjectScope, resolveStaffForScope, effectiveFacultyIds } from '../services/scopeAuthorization.js';
import { isChainDriven } from '../services/milestoneRouting.js';
import { sanitizeMilestoneForViewer, redactUnreleasedGradeForStudent } from '../services/milestoneVisibility.js';
import { waitingRoleOf, waitingSince } from '../services/stuckMilestones.js';
import { notifyExaminersOfResubmission } from '../services/examinerOpinion.js';
import { buildRevisionArchiveUpdate, isOpenForStudentSubmission, SUBMISSION_LOCKED_MESSAGE, thesisExamSubmitBlock } from '../services/milestoneRevisions.js';
import { applySingleDueDateOverride, applyBulkDueDateOverride } from '../services/deadlineOverride.js';
import { requestExceptionalAction } from '../services/exceptionalActions.js';
import { isSeminarInProgress } from '../services/seminarScheduling.js';
import { submissionRequirementMet, resolveMilestoneOrder, fileMatchesAllowedTypes, MILESTONE_FILE_TYPES, isDefenseDateConfirmed, type FormFieldSpec, type MilestoneFileType } from '../services/workflowTemplates.js';
import { onEnterCommitteeStage } from './committeeReviewController.js';
import { onMilestoneNeedsParallelSignoffs } from '../services/parallelSignoffs.js';
import { notifyUser } from '../services/notify.js';
import { fixMulterFilenameEncoding } from '../utils/fileNameEncoding.js';
import { checkStudentFormSubmission } from '../services/studentFormCheck.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import { getUserRoles, matchedRole } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import { storedExtensionFor } from '../services/fileSignature.js';

const db = admin.firestore();

// ── Multer setup (memory storage — files available as buffers) ────────────────
// The union of every MilestoneFileType's mime types — this is only the FIRST,
// coarse pass (multer's own fileFilter can't cheaply look up which specific
// milestone a file is being submitted to). The real per-milestone restriction
// (a milestone that only allows Word, say, rejecting a PDF) is enforced below
// in submitMilestone, against that milestone's own recorded allowedFileTypes.
const ALLOWED_MILESTONE_MIME_TYPES = new Set(MILESTONE_FILE_TYPES.flatMap((t) => t.mimeTypes));

// Thrown from fileFilter below for an unsupported type — caught by
// handleUploadError, not left to multer's default "silently drop the file"
// behavior (cb(null, false)), which used to let a submission with a rejected
// file go through as if it had no file at all: no error shown to the
// student, and the supervisor never sees anything was ever attached.
class UnsupportedFileTypeError extends Error {
  code = 'UNSUPPORTED_FILE_TYPE';
  constructor(public fileName: string) {
    super(`Unsupported file type: ${fileName}`);
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MILESTONE_MIME_TYPES.has(file.mimetype)) {
      cb(new UnsupportedFileTypeError(fixMulterFilenameEncoding(file.originalname)));
      return;
    }
    cb(null, true);
  },
});
export const uploadMiddleware: RequestHandler = upload.array('files') as unknown as RequestHandler;

// Express error-handling middleware (4 args — the arity is how Express tells
// it apart from a regular middleware) mounted right after uploadMiddleware in
// routes/milestones.ts — catches both the fileFilter rejection above and
// multer's own errors (e.g. LIMIT_FILE_SIZE for the 20MB cap), and returns
// the same bilingual { message, messageHe, messageEn } shape every other
// submitMilestone validation error already uses, instead of falling through
// to index.ts's generic, English-only, unlocalized 500 handler.
export const handleUploadError: import('express').ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof UnsupportedFileTypeError) {
    const messageHe = `סוג קובץ לא נתמך: ${err.fileName}. סוגים מותרים: PDF, Word, PowerPoint, ZIP, PNG, JPEG.`;
    const messageEn = `Unsupported file type: ${err.fileName}. Allowed: PDF, Word, PowerPoint, ZIP, PNG, JPEG.`;
    return res.status(400).json({
      message: L(_req, messageEn, messageHe),
      messageHe,
      messageEn,
    });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    const messageHe = 'הקובץ גדול מדי — המגבלה היא 20MB.';
    const messageEn = 'File too large — the limit is 20MB.';
    return res.status(400).json({
      message: L(_req, messageEn, messageHe),
      messageHe,
      messageEn,
    });
  }
  return next(err);
};


// POST /api/milestones/:milestoneId/submit
export const submitMilestone = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const studentId = req.user?.uid;

  if (!milestoneId || typeof milestoneId !== 'string')
    return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן הדרך אינו תקין.') });
  if (!studentId)
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  try {
    // ✅ Fields come from req.body (multer parses form fields)
    const note = req.body?.note ?? '';
    const files = (req as any).files as Express.Multer.File[] ?? [];

    console.log('📥 Submit milestone:', { milestoneId, note, filesCount: files.length });

    // ── Update milestone in Firestore ───────────────────────────────────────
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();

    if (!milestoneSnap.exists)
      return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });

    const milestoneData = milestoneSnap.data()!;

    // Make sure the student owns this milestone
    const studentIds: string[] = milestoneData.studentIds ?? [];
    if (!studentIds.includes(studentId))
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });

    // A seminar has no submission — the administrative coordinator sets the
    // date (services/seminarScheduling.ts).
    if (milestoneData.seminarScheduling || isSeminarInProgress(milestoneData.status)) {
      return res.status(409).json({ message: L(req, 'The seminar has no submission — the administrative coordinator sets its date.', 'לסמינר אין הגשה — הרכזת האדמיניסטרטיבית קובעת את מועדו.') });
    }
    // The thesis exam has no student submission — see services/thesisExam.ts.
    const examBlock = thesisExamSubmitBlock(milestoneData);
    if (examBlock) {
      return res.status(409).json({ message: L(req, examBlock.en, examBlock.he), messageHe: examBlock.he, messageEn: examBlock.en });
    }

    // Once submitted, a milestone is locked until it's returned to the
    // student ('rejected') — see isOpenForStudentSubmission. A team milestone
    // (more than one owner — see projectEnrollment.ts) gets the
    // teammate-specific wording. Solo milestones used to skip this check, so
    // a direct API call could resubmit one under review or even approved,
    // resetting it to 'submitted' and archiving the approval.
    if (!isOpenForStudentSubmission(milestoneData.status)) {
      const messageHe = studentIds.length > 1 ? 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.' : SUBMISSION_LOCKED_MESSAGE.he;
      const messageEn = studentIds.length > 1 ? 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.' : SUBMISSION_LOCKED_MESSAGE.en;
      return res.status(409).json({
        message: L(req, messageEn, messageHe),
        messageHe,
        messageEn,
      });
    }

    // A milestone with studentFormFields configured (currently only
    // data_science's research_proposal — see addResearchProposalStudentForm.ts)
    // is submitted as a structured form instead of the generic file+note —
    // the form itself has its own required-field validation below, so the
    // note/file submissionRequirement check (which doesn't apply here) is
    // skipped entirely for it.
    const studentFormFields: FormFieldSpec[] = milestoneData.studentFormFields ?? [];
    const isStructuredFormMilestone = studentFormFields.length > 0;
    let studentFormData: Record<string, unknown> | undefined;

    if (isStructuredFormMilestone) {
      try {
        studentFormData = typeof req.body?.formData === 'string' ? JSON.parse(req.body.formData) : req.body?.formData;
      } catch {
        return res.status(400).json({ message: L(req, 'Invalid formData.', 'formData אינו תקין.') });
      }
      if (!studentFormData || typeof studentFormData !== 'object') {
        return res.status(400).json({ message: L(req, 'formData is required for this milestone.', 'יש למלא formData עבור אבן דרך זו.') });
      }
      // Locked fields (autoFill) are never typed by the student — only the
      // freely-editable fields are checked for "required and present".
      const missing = studentFormFields.filter(
        (f) => f.required && !f.locked && (studentFormData![f.key] === undefined || studentFormData![f.key] === null || studentFormData![f.key] === '')
      );
      if (missing.length > 0) {
        return res.status(400).json({ message: L(req, `Missing required field(s): ${missing.map((f) => f.labelEn).join(', ')}`, `שדות חובה חסרים: ${missing.map((f) => f.labelHe).join(', ')}`) });
      }
    }

    // Checked before touching Cloudinary at all — no point uploading a file
    // for a submission that's about to be rejected anyway (or, worse,
    // silently accepting a comment-only submission on a milestone that
    // actually required a file). Doesn't apply to a structured-form
    // milestone, whose own field validation just ran above.
    if (!isStructuredFormMilestone && !submissionRequirementMet(milestoneData.submissionRequirement, files.length > 0, note.trim().length > 0)) {
      const requirement = milestoneData.submissionRequirement;
      const messageEn = 'This milestone requires ' + (requirement === 'both' ? 'a file and a comment.' : `a ${requirement}.`);
      const messageHe = 'אבן דרך זו דורשת ' + (requirement === 'both' ? 'קובץ והערה.' : requirement === 'file' ? 'קובץ.' : 'הערה.');
      // messageHe/messageEn let the client (which knows the student's own
      // language preference — the server has no per-user language field to
      // read, see contexts/LanguageContext.tsx) show this in the right
      // language; `message` is now resolved via req.lang too (see L()).
      return res.status(400).json({ message: L(req, messageEn, messageHe), messageHe, messageEn });
    }

    // A milestone with allowedFileTypes recorded (see workflowTemplateController.ts's
    // validateAllowedFileTypes / projectEnrollment.ts) restricts a student's
    // upload to specific categories (e.g. Word only, no PDF) — checked
    // before touching Cloudinary, same reasoning as the requirement check
    // above. A milestone with no allowedFileTypes recorded (created before
    // this feature existed, or one whose submissionRequirement never called
    // for a file) is unrestricted — see fileMatchesAllowedTypes.
    const allowedFileTypes: MilestoneFileType[] | undefined = milestoneData.allowedFileTypes;
    const rejectedFile = files.find((f) => !fileMatchesAllowedTypes(allowedFileTypes, f.mimetype, f.originalname));
    if (rejectedFile) {
      const allowedLabelsEn = (allowedFileTypes ?? []).map((k) => MILESTONE_FILE_TYPES.find((t) => t.key === k)?.labelEn).filter(Boolean).join(', ');
      const allowedLabelsHe = (allowedFileTypes ?? []).map((k) => MILESTONE_FILE_TYPES.find((t) => t.key === k)?.labelHe).filter(Boolean).join(', ');
      const rejectedName = fixMulterFilenameEncoding(rejectedFile.originalname);
      const messageHe = `אבן דרך זו מקבלת רק: ${allowedLabelsHe}. "${rejectedName}" אינו אחד מהם.`;
      const messageEn = `This milestone only accepts: ${allowedLabelsEn}. "${rejectedName}" is not one of them.`;
      return res.status(400).json({
        message: L(req, messageEn, messageHe),
        messageHe,
        messageEn,
      });
    }

    // A milestone with a blank form to fill (see studentFormCheck.ts) only
    // accepts that form, filled in — checked before touching Cloudinary,
    // same reasoning as the file-type check above.
    if (!isStructuredFormMilestone && milestoneData.studentFormTemplate && milestoneData.studentFormTemplate.mode !== 'example') {
      const refusal = await checkStudentFormSubmission(
        milestoneData.studentFormTemplate,
        files.map((f) => ({ buffer: f.buffer, mimetype: f.mimetype, originalname: fixMulterFilenameEncoding(f.originalname) })),
      );
      if (refusal) {
        return res.status(400).json({ message: L(req, refusal.messageEn, refusal.messageHe), ...refusal });
      }
    }

    // Sorted by the milestone's OWN order (from the template it was created
    // under — see workflowTemplates.ts's resolveMilestoneOrder), not a
    // hardcoded type list — a faculty's template can reorder milestones or
    // define custom ones the old hardcoded list never knew about. Checked
    // before touching Cloudinary, same reasoning as the requirement check
    // above.
    const thisOrder = resolveMilestoneOrder(milestoneData);
    const previousSnap = await db.collection('milestones')
      .where('projectId', '==', milestoneData.projectId)
      .where('studentIds',  'array-contains', studentId)
      .get();

    // Matches the client's own definition of "done" (see ActiveDashboard.tsx/
    // Activedashboard.tsx's isUnlocked) — 'coordinator_approved' is the real
    // terminal status every milestone actually reaches; 'completed' is never
    // written anywhere, only checked defensively. Checking 'completed' alone
    // left the client's Submit button enabled (it considered the previous
    // milestone done) while this endpoint unconditionally rejected the
    // submission — the exact "previous milestones must be completed" error
    // students hit even after their prior milestone was genuinely approved.
    const allPrevCompleted = previousSnap.docs
      .filter(d => resolveMilestoneOrder(d.data()) < thisOrder)
      .every(d => d.data().status === 'coordinator_approved' || d.data().status === 'completed');

    if (!allPrevCompleted) {
      const messageHe = 'יש להשלים את אבני הדרך הקודמות לפני הגשת אבן דרך זו.';
      const messageEn = 'Previous milestones must be completed before submitting this one.';
      return res.status(400).json({
        message: L(req, messageEn, messageHe),
        messageHe,
        messageEn,
      });
    }

    // ── Upload files to Cloudinary ──────────────────────────────────────────
    const fileUrls: string[] = [];

    try {
      for (const file of files) {
        const base64 = file.buffer.toString('base64');
        const dataUri = `data:${file.mimetype};base64,${base64}`;

        // resource_type: 'raw' leaves the delivery URL without a file
        // extension unless told otherwise (Cloudinary generates a bare
        // hash public_id) — with no extension, the browser has no way to
        // know it's a PDF/etc. and Cloudinary can't return a useful
        // Content-Type, so any attempt to preview the file (e.g. the
        // milestone file panel's iframe) gets treated as an opaque
        // download instead of rendering inline. Passing the original
        // extension as `format` makes Cloudinary append it to the URL.
        // L7: the extension comes from the server-checked type, never the
        // client's file name — `thesis.html` with PDF bytes is stored as .pdf.
        const ext = storedExtensionFor(file);

        const result = await cloudinary.uploader.upload(dataUri, {
          resource_type: 'raw',
          folder: 'milestones',
          ...(ext ? { format: ext } : {}),
        });

        fileUrls.push(result.secure_url);
      }
    } catch (uploadError: any) {
      // A misconfigured/rotated Cloudinary credential (see the startup
      // warning in index.ts) surfaces here as a raw SDK error — e.g. "Must
      // supply api_key" — which used to reach the student verbatim, in
      // English only, with no indication it was a server-side problem and
      // not something wrong with their submission. Logged in full for
      // debugging; the student gets a clean, bilingual, actionable message.
      console.error('submitMilestone file upload error:', uploadError);
      const messageHe = 'העלאת הקובץ נכשלה. נא לנסות שוב בעוד מספר דקות.';
      const messageEn = 'File upload failed. Please try again in a few minutes.';
      return res.status(502).json({
        message: L(req, messageEn, messageHe),
        messageHe,
        messageEn,
      });
    }

    // Re-checked atomically against a fresh read, right before the write
    // that actually locks this milestone to 'submitted': the teammate-lock
    // guard above was read long before any Cloudinary upload even started,
    // so two teammates submitting within milliseconds of each other could
    // both pass it and both reach here — the second commit would silently
    // overwrite the first's just-submitted note/files/form data (and
    // archive the WRONG outgoing round). A wasted upload for the loser is
    // harmless (just an orphaned Cloudinary file); only this Firestore
    // write needs to be atomic.
    let archiveUpdate: Record<string, any> | null | undefined;
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        const freshData: any = freshSnap.data() ?? {};
        if (!isOpenForStudentSubmission(freshData.status)) {
          throw new Error(studentIds.length > 1 ? 'TEAMMATE_ALREADY_SUBMITTED' : 'SUBMISSION_LOCKED');
        }

        // Preserve the outgoing round (its file(s), note, and whatever
        // decision was made on it) before it gets overwritten below — see
        // services/milestoneRevisions.ts.
        archiveUpdate = buildRevisionArchiveUpdate(freshData);

        transaction.update(milestoneRef, {
          // A thesis the coordinator sent back after the examiners' opinions
          // (examinerOpinionController.ts's sendThesisBackForCorrections)
          // returns to where it was in the defense flow, not to 'submitted'.
          status:         freshData.statusBeforeSendBack ?? 'submitted',
          ...(freshData.statusBeforeSendBack !== undefined ? { statusBeforeSendBack: admin.firestore.FieldValue.delete() } : {}),
          submittedAt:    admin.firestore.FieldValue.serverTimestamp(),
          fileUrls,
          submissionNote: note,
          ...(studentFormData ? { studentFormData } : {}),
          ...(archiveUpdate ?? {}),
          // Chain-driven milestones restart the chain on every fresh submission
          // — see the identical addition in projectController.ts's
          // submitStudentMilestone (this is the second, mobile-facing route that
          // does the exact same submit/resubmit write). supervisorApprovals is
          // reset alongside stageScores for the same reason — a stale partial
          // dual-signature from a rejected round must not count toward this
          // fresh round's own requireAllAssignedSupervisors check (see
          // coordinatorController.ts's approveChainMilestone).
          ...(isChainDriven(freshData)
            ? { currentStageIndex: 0, stageScores: {}, supervisorApprovals: {}, stageEnteredAt: admin.firestore.FieldValue.serverTimestamp() }
            : {}),
          // A stale committee/examiner-#1 signoff from a rejected round must not
          // count toward this fresh round's own preGradeSignoffs gate — same
          // reasoning as the stageScores reset above.
          ...(freshData.preGradeSignoffs
            ? { committeeChairDecision: null, examinerOneSignoff: null, parallelCommitteeId: null }
            : {}),
        });
      });
    } catch (err: any) {
      if (err?.message === 'TEAMMATE_ALREADY_SUBMITTED') {
        const messageHe = 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.';
        const messageEn = 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.';
        return res.status(409).json({
          message: L(req, messageEn, messageHe),
          messageHe,
          messageEn,
        });
      }
      if (err?.message === 'SUBMISSION_LOCKED') {
        return res.status(409).json({
          message: L(req, SUBMISSION_LOCKED_MESSAGE.en, SUBMISSION_LOCKED_MESSAGE.he),
          messageHe: SUBMISSION_LOCKED_MESSAGE.he,
          messageEn: SUBMISSION_LOCKED_MESSAGE.en,
        });
      }
      throw err;
    }

    // A corrected thesis after the coordinator sent it back — tell the
    // examiners who now owe a new opinion (see services/examinerOpinion.ts).
    if (milestoneData.examinerOpinionForm && milestoneData.statusBeforeSendBack !== undefined) {
      await notifyExaminersOfResubmission(milestoneId);
    }

    // The research-proposal form is where a project's real title first
    // becomes known when the student (not the supervisor) is the one filling
    // it in — mirrors submitStaffRecord's identical propagation
    // (supervisorController.ts) so anything reading project.titleHe/titleEn
    // doesn't need to reach into this milestone's studentFormData separately.
    if (milestoneData.type === 'research_proposal' && milestoneData.projectId
      && typeof studentFormData?.projectNameHe === 'string' && typeof studentFormData?.projectNameEn === 'string') {
      await db.collection('projects').doc(milestoneData.projectId).update({
        titleHe: studentFormData.projectNameHe,
        titleEn: studentFormData.projectNameEn,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    await logProjectRecordEntry({
      projectId: milestoneData.projectId,
      type: archiveUpdate ? 'milestone_resubmitted' : 'milestone_submitted',
      actorId: studentId,
      actorRole: 'student',
      data: {
        milestoneId,
        milestoneType: milestoneData.type,
        milestoneName: { he: milestoneData.nameHe ?? milestoneData.type, en: milestoneData.nameEn ?? milestoneData.type },
        note,
        fileCount: fileUrls.length,
        // The actual submitted file(s), not just a count — the permanent
        // record is meant to include what was submitted, not merely that
        // something was.
        fileUrls,
      },
    });

    // A fresh (or resubmitted) chain-driven milestone always restarts at
    // stage 0 above — if that stage routes to a committee, every member
    // needs notifying with the just-uploaded files/note, same as the
    // supervisor notification below but fanned out to the whole panel.
    if (isChainDriven(milestoneData) && milestoneData.routing[0]?.role === 'committee') {
      const freshMilestone = (await milestoneRef.get()).data()!;
      await onEnterCommitteeStage(milestoneId, freshMilestone);
    }

    // Independent of the chain above — see workflowTemplates.ts's
    // preGradeSignoffs doc comment. Fires regardless of what routing[0].role
    // is (typically 'supervisor' here), since this is a parallel side-channel,
    // not a chain stage.
    if (milestoneData.preGradeSignoffs) {
      const freshMilestone = (await milestoneRef.get()).data()!;
      await onMilestoneNeedsParallelSignoffs(milestoneId, freshMilestone);
    }

    // ── Notify supervisor + coordinator/administrative-coordinator staff ───
    const supervisorId  = milestoneData.supervisorId ?? null;
    const projectId     = milestoneData.projectId    ?? null;
    const milestoneTitle = { he: milestoneData.nameHe ?? milestoneData.type, en: milestoneData.nameEn ?? milestoneData.type };
    const projectTitle   = { he: milestoneData.projectTitleHe ?? '', en: milestoneData.projectTitleEn ?? '' };

    // Coordinators/administrative-coordinators oversee many students at once,
    // so their notification (unlike the supervisor's, who already knows who
    // their own student is) needs to be self-contained: who submitted, which
    // project/supervisor it's under, how the timing compares to the due
    // date, and what was actually attached — so staff can triage without
    // opening the project first.
    const [studentSnapForNotify, supervisorSnapForNotify] = await Promise.all([
      db.collection('users').doc(studentId).get(),
      supervisorId ? db.collection('users').doc(supervisorId).get() : Promise.resolve(null),
    ]);
    const studentName    = studentSnapForNotify.data()?.displayName || 'Unknown student';
    const supervisorName = supervisorSnapForNotify?.data()?.displayName || null;
    const submittedFileNames = files.map((f) => fixMulterFilenameEncoding(f.originalname));

    const dueDateForNotify: Date | null = milestoneData.dueDate?.toDate?.() ?? null;
    const timingText = { he: '', en: '' };
    if (dueDateForNotify) {
      const diffDays = Math.round((dueDateForNotify.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
      if (diffDays > 0) {
        timingText.he = `הוגש ${diffDays} ${diffDays === 1 ? 'יום' : 'ימים'} לפני המועד האחרון.`;
        timingText.en = `Submitted ${diffDays} day${diffDays === 1 ? '' : 's'} before the due date.`;
      } else if (diffDays < 0) {
        const lateDays = Math.abs(diffDays);
        timingText.he = `הוגש באיחור של ${lateDays} ${lateDays === 1 ? 'יום' : 'ימים'}.`;
        timingText.en = `Submitted ${lateDays} day${lateDays === 1 ? '' : 's'} late.`;
      } else {
        timingText.he = 'הוגש ביום המועד האחרון.';
        timingText.en = 'Submitted on the due date.';
      }
    }

    const staffBody = {
      he: [
        `${studentName} הגיש/ה את "${milestoneTitle.he}".`,
        projectTitle.he ? `פרויקט: ${projectTitle.he}` : null,
        supervisorName ? `מנחה: ${supervisorName}` : null,
        timingText.he || null,
        `קבצים: ${submittedFileNames.length ? submittedFileNames.join(', ') : 'לא צורפו קבצים'}`,
      ].filter(Boolean).join('\n'),
      en: [
        `${studentName} submitted "${milestoneTitle.en}".`,
        projectTitle.en ? `Project: ${projectTitle.en}` : null,
        supervisorName ? `Supervisor: ${supervisorName}` : null,
        timingText.en || null,
        `Files: ${submittedFileNames.length ? submittedFileNames.join(', ') : 'No files attached'}`,
      ].filter(Boolean).join('\n'),
    };

    // The student who just submitted gets their own receipt — written
    // confirmation the submission actually reached the server, not just a
    // client-side "success" toast that could be wrong if something failed
    // downstream. Deliberately a separate, lighter-weight notification (own
    // type, no taskKind) from the staff ones below — this recipient has
    // nothing to act on, just something to keep.
    await notifyUser({
      recipientId: studentId,
      type: 'milestone_submission_confirmed',
      titleHe: 'ההגשה שלך התקבלה ✅',
      titleEn: 'Your Submission Was Received ✅',
      bodyHe:  `ההגשה שלך עבור "${milestoneTitle.he}" התקבלה בהצלחה.`,
      bodyEn:  `Your submission for "${milestoneTitle.en}" was successfully received.`,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      emailData: { milestoneTitle, projectTitle },
      channels: { sms: false },
    });

    // The supervisor is the one actually blocked on this (they must grade it
    // before the student can move on) — full multi-channel dispatch
    // (in-app + email + push + SMS, via notify.ts) rather than just an
    // in-app doc + push, so they see it even if they're not in the app.
    if (supervisorId) {
      await notifyUser({
        recipientId: supervisorId,
        type: 'milestone_submitted',
        titleHe: 'הגשה חדשה ממתינה לבדיקה 📤',
        titleEn: 'New Milestone Submission 📤',
        bodyHe:  `סטודנט הגיש את "${milestoneTitle.he}".`,
        bodyEn:  `A student submitted "${milestoneTitle.en}".`,
        relatedProjectId: projectId,
        relatedMilestoneId: milestoneId,
        emailData: { milestoneTitle, projectTitle },
        taskKind: 'milestone_action',
        // recipientId is the project's supervisor specifically — a multi-
        // role recipient (e.g. also coordinator) must not have this resolved
        // against their primary `role` field instead (see notify.ts's
        // NotifyParams doc comment, and the identical fix already applied to
        // notifyStaffMilestoneSubmitted just below).
        taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
      });
    }

    // Only the ONE coordinator-tier recipient(s) genuinely up next get
    // notified here — not every coordinator/administrative-coordinator
    // merely covering this project's faculty/major. Product decision: these
    // emails are for supervisor + the actual approver + the submitting
    // student's own receipt above, nobody else — no more "FYI, a project you
    // track had a submission" broadcast to staff with nothing to act on.
    const notifyStaffMilestoneSubmitted = (recipientId: string) => notifyUser({
      recipientId,
      type: 'milestone_submitted',
      inAppType: 'milestone_submitted',
      titleHe: 'הגשה חדשה ממתינה לבדיקה 📤',
      titleEn: 'New Milestone Submission 📤',
      bodyHe:  staffBody.he,
      bodyEn:  staffBody.en,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      emailData: { milestoneTitle, projectTitle },
      taskKind: 'milestone_action',
      // Recipients here are matched via resolveStaffForScope('coordinator'/
      // 'administrative_secretary', ...) below — a multi-role staff member
      // can be matched that way while their primary `role` field says
      // something else entirely, so the destination has to be resolved
      // against the role they were actually matched under (see notify.ts's
      // NotifyParams doc comment), not just their primary role.
      taskRoleCandidates: ['coordinator', 'administrative_secretary'],
      channels: { sms: false },
    });

    const projectScope = await resolveProjectScope(projectId);
    if (projectScope) {
      // includeSystemAdmin: false — this list is used to send notifications,
      // and system_admin only wants system-detected errors/bugs or feedback-
      // tab messages, not routine "a milestone was submitted" traffic. See
      // resolveStaffForScope's doc comment.
      const [coordinatorIds, adminCoordinatorIds] = await Promise.all([
        resolveStaffForScope('coordinator', projectScope, supervisorId ? [supervisorId] : [], [], false),
        resolveStaffForScope('administrative_secretary', projectScope, supervisorId ? [supervisorId] : [], [], false),
      ]);
      // A fresh submission always restarts a chain-driven milestone at stage
      // 0 (see the currentStageIndex reset above) — that stage's role is the
      // only one this specific submission is actually "awaiting review" by.
      // Only recipients matched under THAT role are notified — the other
      // pool (coordinator when administrative_secretary is up, or vice
      // versa) is dropped entirely rather than sent an FYI.
      const firstStageRole = isChainDriven(milestoneData) ? milestoneData.routing[0]?.role : 'coordinator';
      // Any other first stage (supervisor, examiner, ...) isn't coordinator-
      // tier work yet — that role is notified on its own, and the coordinator
      // tier hears about it once the chain actually reaches them.
      const actionablePool = firstStageRole === 'administrative_secretary' ? adminCoordinatorIds
        : firstStageRole === 'coordinator' ? coordinatorIds
        : [];
      const staffRecipientIds = [...new Set(actionablePool)].filter((id) => id !== supervisorId);
      await Promise.all(staffRecipientIds.map((id) => notifyStaffMilestoneSubmitted(id)));
    }

    return res.status(200).json({ success: true, message: 'Milestone submitted successfully.' });
  } catch (error: any) {
    console.error('submitMilestone error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit milestone.', 'הגשת אבן הדרך נכשלה.') });
  }
};

// PUT /api/milestones/:id
// Lets a coordinator/faculty_admin/administrative coordinator/system_admin adjust
// a milestone's due date — mirrors Milestonetimeline.tsx's own
// canCoordinatorAdjust gate. Modeled on defenseScheduling.ts's
// finalizeMatchedDate: validate role, write the update, notify the enrolled
// student(s). Overriding is allowed regardless of the milestone's current
// status — an emergency delay (illness, war, etc.) may need to push back a
// deadline even for a milestone already submitted or approved.
//
// A milestone's own supervisor (the advisor, not just anyone in the
// coordinator-tier roles below) may also adjust it — but only THEIR OWN
// advisee's milestone, checked by ownership (milestone.supervisorId ===
// uid), never by the coordinator-tier's facultyId/coordinatorScopes check,
// which would otherwise let any supervisor reach any other supervisor's
// student in the same faculty. See isOwnAdvisee below and the identical
// precedent in revisionDecisionController.ts.
const UPDATE_MILESTONE_ROLES = ['coordinator', 'faculty_admin', 'administrative_secretary', 'system_admin'];
// P1 backlog item #12 — these roles previously acted unilaterally
// (deadline_overridden was only ever audit-logged AFTER the write went
// through). They now need documented program_head/faculty_admin/system_admin
// sign-off first — see services/exceptionalActions.ts. faculty_admin/
// system_admin keep acting immediately: gating a senior role's own action
// behind its own approval would be circular. supervisor is included here
// too — even over their own advisee, a deadline push still needs sign-off.
const EXCEPTIONAL_ACTION_GATED_ROLES = ['coordinator', 'administrative_secretary', 'supervisor'];
/** Head roles that may move one milestone's due date in their faculties. */
const HEAD_DUE_DATE_FIELDS: Record<string, 'gradSchoolHeadFacultyIds' | 'programHeadFacultyIds'> = {
  grad_school_head: 'gradSchoolHeadFacultyIds',
  program_head: 'programHeadFacultyIds',
};

export const updateMilestoneByCoordinator = async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];

  if (!id || typeof id !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן הדרך אינו תקין.') });
  }

  const isCoordinatorTier = !!role && (UPDATE_MILESTONE_ROLES.includes(role) || roles.some((r) => UPDATE_MILESTONE_ROLES.includes(r)));
  const isSupervisor = role === 'supervisor' || roles.includes('supervisor');
  // Grad school head / program head (from the student page): within their
  // own faculties, applied directly — they are the ones who approve such
  // changes anyway.
  const headRoles = getUserRoles(req.user).filter((r) => r in HEAD_DUE_DATE_FIELDS);
  if (!isCoordinatorTier && !isSupervisor && headRoles.length === 0) {
    return res.status(403).json({ message: L(req, 'You do not have permission to update this milestone.', 'אין לך הרשאה לעדכן אבן דרך זו.') });
  }

  const updateScope = await resolveMilestoneScope(id);
  if (!updateScope) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  const headRole = headRoles.find((r) => {
    const fac = effectiveFacultyIds(req.user as unknown as Record<string, unknown>, HEAD_DUE_DATE_FIELDS[r]!);
    return fac === 'all' || fac.includes(updateScope.facultyId);
  });

  // A supervisor may only ever touch their OWN advisee's milestone — this is
  // an ownership check, not a scope check, so it's resolved independently of
  // (and checked before falling back to) the coordinator-tier scope check
  // below. See isOwnAdvisee precedent in revisionDecisionController.ts.
  let isOwnAdvisee = false;
  if (isSupervisor) {
    const milestoneSnap = await db.collection('milestones').doc(id).get();
    const milestoneData = milestoneSnap.data();
    isOwnAdvisee = milestoneSnap.exists && (milestoneData?.supervisorId === req.user!.uid || milestoneData?.secondarySupervisorId === req.user!.uid);
  }

  // Who may apply directly (no approval request): system admin / faculty
  // admin in scope, or a grad school / program head of this faculty.
  const directRole = headRole
    ?? (isCoordinatorTier && withinCoordinatorScope(req.user, updateScope)
      ? matchedRole(req.user, ['system_admin', 'faculty_admin'])
      : undefined);

  if (!isOwnAdvisee && !headRole) {
    if (!isCoordinatorTier) {
      return res.status(403).json({ message: L(req, 'Only this milestone\'s own supervisor, or a coordinator-tier role within scope, may update it.', 'רק המנחה של אבן דרך זו, או בעל תפקיד בדרגת רכז בתחום הסמכות, יכול לעדכן אותה.') });
    }
    if (!withinCoordinatorScope(req.user, updateScope) && !hasActionGrant(req.user, 'approve_milestones', updateScope)) {
      return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
    }
  }

  // Which role is actually exercising this action — the supervisor's own
  // advisee-ownership path takes precedence over an incidental coordinator-
  // tier role the same account might also hold, since the grant that got
  // them past the check above was advisee ownership, not scope. Otherwise,
  // resolve via matchedRole rather than the singular `role` field — a
  // multi-role account can be isCoordinatorTier purely through `roles[]`
  // while its own singular `role` is something outside
  // EXCEPTIONAL_ACTION_GATED_ROLES, which would wrongly skip the mandatory
  // sign-off below (see auth.ts's matchedRole doc comment).
  const actingRole = directRole
    ?? (isOwnAdvisee && !isCoordinatorTier ? 'supervisor' : (matchedRole(req.user, UPDATE_MILESTONE_ROLES) ?? role!));

  const { dueDate, reason } = req.body;
  if (!dueDate) {
    return res.status(400).json({ message: L(req, 'Missing dueDate.', 'חסר תאריך יעד.') });
  }

  const parsedDate = new Date(dueDate);
  if (isNaN(parsedDate.getTime())) {
    return res.status(400).json({ message: L(req, 'Invalid dueDate.', 'תאריך היעד אינו תקין.') });
  }

  // The due date is only movable while the milestone still waits on the
  // student. Once submitted (or a staff-run flow such as the thesis exam has
  // taken over) it has no effect, so refuse rather than silently re-arm
  // reminders for a submission that already happened.
  const currentStatus = (await db.collection('milestones').doc(id).get()).data()?.status;
  if (currentStatus !== 'pending' && currentStatus !== 'rejected') {
    return res.status(409).json({ message: L(req, 'The student already submitted this milestone — its due date can no longer be changed.', 'הסטודנט/ית כבר הגיש/ה את אבן הדרך — לא ניתן עוד לשנות את תאריך ההגשה.') });
  }

  try {
    if (EXCEPTIONAL_ACTION_GATED_ROLES.includes(actingRole)) {
      if (typeof reason !== 'string' || !reason.trim()) {
        return res.status(400).json({ message: L(req, 'A documented reason is required to request this exceptional action.', 'יש לתעד נימוק לפעולה חריגה זו.') });
      }
      const request = await requestExceptionalAction({
        type: 'deadline_override',
        payload: { milestoneId: id, dueDate: parsedDate.toISOString() },
        reason,
        facultyId: updateScope.facultyId,
        requestedBy: req.user!.uid,
        requestedByRole: actingRole,
      });
      return res.status(202).json({
        success: true,
        pendingApproval: true,
        message: 'This deadline override requires program-head/faculty-admin approval before it takes effect.',
        request,
      });
    }

    const result = await applySingleDueDateOverride(id, parsedDate, typeof reason === 'string' ? reason : undefined, req.user!.uid, actingRole);
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('updateMilestoneByCoordinator error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update milestone.', 'עדכון אבן הדרך נכשל.') });
  }
};

// PUT /api/milestones/bulk-due-date
// Same permission/override rules as updateMilestoneByCoordinator above, but
// shifts one due date across every matching milestone at once — for
// faculty-wide delays (holidays, illness, war, etc.) instead of one project
// at a time. Body: { projectIds: string[], milestoneType?: string, dueDate: string, reason: string }.
// milestoneType narrows to one milestone type (e.g. "final_report"); omitted,
// every milestone across the given projects is shifted.
export const bulkUpdateMilestoneDueDates = async (req: AuthenticatedRequest, res: Response) => {
  const role = req.user?.role;
  const roles = req.user?.roles ?? [];

  if (!role || !(UPDATE_MILESTONE_ROLES.includes(role) || roles.some((r) => UPDATE_MILESTONE_ROLES.includes(r)))) {
    return res.status(403).json({ message: L(req, 'You do not have permission to bulk-update milestones.', 'אין לך הרשאה לעדכן אבני דרך בצובר.') });
  }

  const { projectIds, milestoneType, dueDate, reason } = req.body;
  if (!Array.isArray(projectIds) || projectIds.length === 0) {
    return res.status(400).json({ message: L(req, 'projectIds must be a non-empty array.', 'projectIds חייב להיות מערך לא ריק.') });
  }
  if (!dueDate) {
    return res.status(400).json({ message: L(req, 'Missing dueDate.', 'חסר תאריך יעד.') });
  }
  const parsedDate = new Date(dueDate);
  if (isNaN(parsedDate.getTime())) {
    return res.status(400).json({ message: L(req, 'Invalid dueDate.', 'תאריך היעד אינו תקין.') });
  }

  // CRITICAL FIX: this endpoint used to check only the caller's ROLE, never
  // that the supplied projectIds actually belong to their own scope — unlike
  // its single-item sibling above (updateMilestoneByCoordinator), which
  // correctly calls resolveMilestoneScope + withinCoordinatorScope/
  // hasActionGrant. For coordinator/administrative coordinator this at least
  // routed through an exceptional-action approval that ALSO never
  // re-validated scope (see exceptionalActions.ts's decideExceptionalAction,
  // which executes the stored payload's projectIds as-is) — but faculty_admin
  // and system_admin bypass that approval gate entirely (see below), so for
  // them this previously executed immediately with zero scope check on the
  // project list at all. Every projectId is now resolved and checked before
  // ANY write happens — the whole batch is rejected (not silently trimmed)
  // if even one project is outside the caller's scope, so a caller always
  // knows to fix their input rather than getting a partial, unannounced result.
  const scopes = await Promise.all(projectIds.map((id) => resolveProjectScope(typeof id === 'string' ? id : null)));
  for (let i = 0; i < scopes.length; i++) {
    const scope = scopes[i];
    if (!scope) return res.status(404).json({ message: L(req, `Project not found: ${projectIds[i]}`, `הפרויקט לא נמצא: ${projectIds[i]}`) });
    if (!withinCoordinatorScope(req.user, scope) && !hasActionGrant(req.user, 'approve_milestones', scope)) {
      return res.status(403).json({ message: L(req, `Project outside your assigned scope: ${projectIds[i]}`, `הפרויקט מחוץ לתחום האחריות שהוקצה לך: ${projectIds[i]}`) });
    }
  }

  try {
    if (EXCEPTIONAL_ACTION_GATED_ROLES.includes(role)) {
      if (typeof reason !== 'string' || !reason.trim()) {
        return res.status(400).json({ message: L(req, 'A documented reason is required to request this exceptional action.', 'יש לתעד נימוק לפעולה חריגה זו.') });
      }
      // Faculty is resolved per-project at approval time by the underlying
      // apply function; the request itself is scoped by the requester's own
      // facultyId so it lands in the right approver's queue.
      const request = await requestExceptionalAction({
        type: 'bulk_deadline_override',
        payload: {
          projectIds,
          dueDate: parsedDate.toISOString(),
          ...(typeof milestoneType === 'string' && milestoneType ? { milestoneType } : {}),
        },
        reason,
        facultyId: req.user!.facultyId,
        requestedBy: req.user!.uid,
        requestedByRole: role,
      });
      return res.status(202).json({
        success: true,
        pendingApproval: true,
        message: 'This bulk deadline override requires program-head/faculty-admin approval before it takes effect.',
        request,
      });
    }

    const result = await applyBulkDueDateOverride(
      projectIds,
      typeof milestoneType === 'string' ? milestoneType : undefined,
      parsedDate,
      typeof reason === 'string' ? reason : undefined,
      req.user!.uid,
      role,
    );
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('bulkUpdateMilestoneDueDates error:', error);
    if (error.message === 'No matching milestones found.') {
      return res.status(404).json({ message: clientMessage(error, L(req, 'The request could not be completed.', 'לא ניתן היה להשלים את הבקשה.')) });
    }
    return res.status(500).json({ message: L(req, 'Failed to bulk-update milestones.', 'עדכון אבני הדרך בצובר נכשל.') });
  }
};

// GET /api/milestones  — fetch milestones by query params
export const getMilestonesByQuery = async (req: AuthenticatedRequest, res: Response) => {
  const requester = req.user;
  if (!requester) return res.status(401).json({ error: L(req, 'Unauthorized.', 'אין הרשאה.') });

  // 🔑 FIX: Look for projectId in EITHER the query string OR the URL path params!
  const projectId = req.query.projectId || req.params.projectId;
  let { supervisorId, studentId, facultyId } = req.query as {
    supervisorId?: string; studentId?: string; facultyId?: string;
  };
  const statusFilterRaw = req.query.statusFilter || req.query['statusFilter[]'];
  // Set only for administrative coordinator below — Firestore 'in' query
  // instead of the single '==' facultyId the other faculty-manager roles use.
  let facultyIdIn: string[] | undefined;
  // Set only for internal_examiner below — she should only ever see
  // milestones she's actually assigned to examine, not every milestone in
  // her faculty (see M4 in AUDIT_WEB_SERVER_SECURITY_BUGS_2026_10_07.md).
  // getExaminerDashboard already scopes this way for her real dashboard;
  // this endpoint had never been given the same treatment.
  let examinerUid: string | undefined;
  // Set only for grad_school_head below — her role covers masters only.
  // Milestones carry no degree field, so this is applied after the query
  // via each milestone's project.
  let mastersOnly = false;
  // Set for coordinator-tier callers — the facultyId query can't express a
  // coordinatorScope's major/degree, so results are post-filtered with
  // withinCoordinatorScope against each milestone's project.
  let coordinatorScoped = false;

  // This endpoint previously trusted these filters completely, so any
  // authenticated user (e.g. a student) could call it with no params at all
  // and get every milestone — and every grade — in the system. Every role
  // below is forced onto its own scope; client-supplied values for that
  // role's own filter are ignored rather than trusted.
  // Scope by the requester's full role set (roles[] plus primary role), not
  // just the primary role — a multi-role user (e.g. a coordinator who also
  // holds 'supervisor' as a secondary role) otherwise falls into the wrong
  // branch below, or none at all, and never sees milestones scoped to a role
  // they legitimately hold. Same pattern as auth.ts's getUserRoles/matchedRole
  // doc comment and the fix already applied in supervisorController.ts's
  // createSupervisorProject.
  const requesterRoles = getUserRoles(requester);
  if (requesterRoles.includes('student')) {
    studentId = requester.uid;
  } else if (requesterRoles.includes('supervisor') || requesterRoles.includes('secondary_supervisor')) {
    supervisorId = requester.uid;
  } else if (requesterRoles.includes('administrative_secretary')) {
    // Her facultyId field is always the literal string 'all' (see
    // CROSS_FACULTY_ROLES in userController.ts) — filtering on it directly,
    // like the other faculty-manager roles below, would silently match
    // zero real milestones, always (same root cause already fixed in
    // getProjectCoordinatorDashboard). Her real scope lives in
    // coordinatorScopes (per-degree, assigned via CoordinatorScopesModal).
    // Milestones don't carry a `major` field of their own, so the query
    // narrows to her faculties and coordinatorScoped below narrows to the
    // exact major/degree via each milestone's project.
    const scopeFacultyIds = [...new Set((requester.coordinatorScopes ?? []).map((s) => s.facultyId))];
    if (scopeFacultyIds.length === 0) {
      // No scope assigned yet — nothing to show (not "everything").
      return res.status(200).json({ milestones: [] });
    }
    // A cross-faculty 'all' scope can't be a query value — leave the query
    // unscoped and let the post-filter decide.
    if (!scopeFacultyIds.includes('all')) facultyIdIn = scopeFacultyIds;
    coordinatorScoped = true;
  } else if (requesterRoles.includes('coordinator')) {
    // No independent *FacultyIds extras field of its own (see
    // facultyAdminController.ts's DELEGATE_ADMIN_ROLES, which doesn't include
    // coordinator). Explicit coordinatorScopes replace facultyId, same as
    // withinCoordinatorScope.
    const scopeFacultyIds = [...new Set((requester.coordinatorScopes ?? []).map((s) => s.facultyId))];
    if (scopeFacultyIds.length > 0) { if (!scopeFacultyIds.includes('all')) facultyIdIn = scopeFacultyIds; }
    else facultyId = requester.facultyId;
    coordinatorScoped = true;
  } else if (requesterRoles.includes('faculty_admin') || requesterRoles.includes('program_head')) {
    // Own faculty plus any extras granted for that specific role (see
    // effectiveFacultyIds) — 'all' would only happen if a system_admin
    // explicitly set one of these roles' facultyId to 'all'.
    const role = matchedRole(requester, ['faculty_admin', 'program_head'])!;
    const field = role === 'faculty_admin' ? 'facultyAdminFacultyIds' : 'programHeadFacultyIds';
    const eff = effectiveFacultyIds(requester, field);
    if (eff === 'all') { /* unscoped, same as a cross-faculty role below */ }
    else facultyIdIn = eff;
  } else if (requesterRoles.includes('grad_school_head')) {
    // Used to be unconditionally cross-faculty by role alone; now scoped by
    // its own effective faculty set, same as faculty_admin/program_head —
    // 'all' (explicit, or a grandfathered legacy account) stays unscoped,
    // matching this role's original firestore.rules-aligned access level.
    // grad_school_head keeps faculty-wide visibility (her role's reason to
    // exist — oversight of every masters thesis in her faculty), unlike
    // internal_examiner below.
    const eff = effectiveFacultyIds(requester, 'gradSchoolHeadFacultyIds');
    if (eff !== 'all') facultyIdIn = eff;
    mastersOnly = true;
  } else if (requesterRoles.includes('internal_examiner')) {
    // Scoped to her own assignments, not her whole faculty — see
    // examinerUid's declaration above. Previously used the same
    // faculty-wide branch as grad_school_head, matching getMilestonesByQuery's
    // own now-stale comment ("this role's original firestore.rules-aligned
    // access level" — that access level is exactly what M4 found and fixed).
    examinerUid = requester.uid;
  } else if (!requesterRoles.includes('system_admin')) {
    return res.status(403).json({ error: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }
  // system_admin may query broadly/unscoped by design.

  try {
    let q: any = db.collection('milestones');

    if (projectId) {
      q = q.where('projectId', '==', projectId);
    }
    if (supervisorId) {
      q = q.where('supervisorId', '==', supervisorId);
    }
    if (studentId) {
      q = q.where('studentIds', 'array-contains', studentId);
    }
    if (facultyIdIn) {
      q = q.where('facultyId', 'in', facultyIdIn);
    } else if (facultyId) {
      q = q.where('facultyId', '==', facultyId);
    }
    if (examinerUid) {
      q = q.where('examinerIds', 'array-contains', examinerUid);
    }
    
    if (statusFilterRaw) {
      const statuses = Array.isArray(statusFilterRaw) ? statusFilterRaw : [statusFilterRaw];
      q = q.where('status', 'in', statuses);
    }
    console.log('🎯 Milestone query params:', { projectId, studentId, supervisorId, facultyId });
    const snap = await q.get();
    console.log('🎯 Milestones found:', snap.docs.length);
    let docs = snap.docs;
    if (mastersOnly) {
      const projectIds = [...new Set<string>(docs.map((d: any) => d.data().projectId).filter(Boolean))];
      const projectSnaps = await Promise.all(projectIds.map((id) => db.collection('projects').doc(id).get()));
      const mastersIds = new Set(projectSnaps.filter((p) => {
        const data = p.data();
        return data && (data.degreeTypes ?? (data.degreeType ? [data.degreeType] : [])).includes('masters');
      }).map((p) => p.id));
      docs = docs.filter((d: any) => mastersIds.has(d.data().projectId));
    }
    if (coordinatorScoped) {
      const projectIds = [...new Set<string>(docs.map((d: any) => d.data().projectId).filter(Boolean))];
      const projectSnaps = await Promise.all(projectIds.map((id) => db.collection('projects').doc(id).get()));
      const inScope = new Set(projectSnaps.filter((p) => {
        const data = p.data();
        return !!data && withinCoordinatorScope(requester, {
          facultyId: data.facultyId ?? '',
          major: data.major || undefined,
          degreeLevel: data.degreeType || undefined,
          processType: data.projectType || undefined,
        });
      }).map((p) => p.id));
      // A milestone with no project falls back to its own facultyId.
      docs = docs.filter((d: any) => {
        const m = d.data();
        return m.projectId ? inScope.has(m.projectId) : withinCoordinatorScope(requester, { facultyId: m.facultyId ?? '' });
      });
    }
    const viewerRoles = requester.roles?.length ? requester.roles : [requester.role];
    const milestones = docs.map((d: any) => {
      const data = d.data();
      console.log('  📌 Milestone:', d.id, {
        studentIds: data.studentIds,
        projectId: data.projectId,
        status: data.status,
        type: data.type,
      });
      const sanitized = sanitizeMilestoneForViewer({
        id: d.id,
        ...data,
        // ✅ Convert ALL Timestamps to ISO strings so React Native can use them
        dueDate:      data.dueDate?.toDate?.()?.toISOString() ?? null,
        submittedAt:  data.submittedAt?.toDate?.()?.toISOString() ?? null,
        createdAt:    data.createdAt?.toDate?.()?.toISOString() ?? null,
        // The real confirmed defense date lives in `dueDate`
        // (defenseScheduling.ts's finalizeMatchedDate writes it there) —
        // only expose it once the status confirms that actually happened
        // (see isDefenseDateConfirmed), otherwise dueDate is still just the
        // original target/deadline set at enrollment.
        defenseDate:  isDefenseDateConfirmed(data.status) ? data.dueDate?.toDate?.()?.toISOString() ?? null : null,
        coordinatorApprovedAt: data.coordinatorApprovedAt?.toDate?.()?.toISOString() ?? null,
      }, requester.uid, viewerRoles);
      const redacted = redactUnreleasedGradeForStudent(sanitized, requester.uid, viewerRoles);
      if (!viewerRoles.includes('student')) return redacted;
      // S5 — a student sees which role their milestone waits on and since
      // when (decided 2026-11-08: role + days), never the sweep's record of
      // exactly which staff members it is waiting on.
      // rejectionCount is staff-only (Students Report, project record).
      const { stuckWatch: _stuckWatch, rejectionCount: _rejectionCount, ...forStudent } = redacted as typeof redacted & { rejectionCount?: unknown };
      const done = data.status === 'coordinator_approved' || data.status === 'completed';
      const { role } = waitingRoleOf(data);
      return {
        ...forStudent,
        waiting: done ? null : {
          role,
          since: role === 'student' ? null : waitingSince(data)?.toDate?.()?.toISOString() ?? null,
        },
      };
    });

    return res.status(200).json({ milestones });
  } catch (e: any) {
    console.error("Milestone Controller Query Error: ", e);
    return res.status(500).json({ error: L(req, 'Failed to load milestones.', 'טעינת אבני הדרך נכשלה.') });
  }
};


