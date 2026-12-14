import { Router, Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, verifyToken } from '../middleware/auth.js';
import {
  getMilestonesByQuery,
  submitMilestone,
  uploadMiddleware,
  handleUploadError,
  updateMilestoneByCoordinator,
  bulkUpdateMilestoneDueDates,
} from '../controllers/milestoneController.js'
import { submitRevisionDecision, getExaminerOpinions } from '../controllers/revisionDecisionController.js';
import { getCommitteeReview, submitCommitteeVote, submitCommitteeDecision, getCommitteeDecisionRecipients } from '../controllers/committeeReviewController.js';
import { submitCommitteeChairDecision, submitExaminerOneSignoff, getParallelSignoffStatus } from '../controllers/parallelSignoffController.js';
import { verifyFileSignatures } from '../services/fileSignature.js';
import { resolveMilestoneScope } from '../services/scopeAuthorization.js';
import { isCsPilotMajor } from '../config/csPilot.js';
import { getMilestoneStudentContacts } from '../controllers/studentContactsController.js';
import { contactSeminarCoordinator, recordSeminarOutcome } from '../controllers/seminarController.js';
import { setImportedMilestoneGrade } from '../controllers/importedGradeController.js';
import { getMilestoneFileUrl } from '../controllers/milestoneFileController.js';
import { uploadStaffMilestoneFiles } from '../controllers/staffMilestoneFilesController.js';
const router = Router();

// GET /api/milestones  — fetch milestones by query params
router.get('/', verifyToken, getMilestonesByQuery);
// GET /api/milestones/:projectId/milestones — fetch milestones for a project (admin view)
router.get('/:projectId/milestones', verifyToken, getMilestonesByQuery);
// POST /api/milestones/:milestoneId/submit — student submits a milestone
router.post('/:milestoneId/submit', verifyToken, uploadMiddleware, handleUploadError, verifyFileSignatures, submitMilestone)
// PUT /api/milestones/bulk-due-date — coordinator/faculty_admin/administrative coordinator/system_admin
// shifts a due date across every milestone matching a set of projects (+ optional type)
router.put('/bulk-due-date', verifyToken, bulkUpdateMilestoneDueDates)
// PUT /api/milestones/:id — coordinator/faculty_admin/administrative coordinator/system_admin adjusts a milestone's due date
router.put('/:id', verifyToken, updateMilestoneByCoordinator)
// GET /api/milestones/:milestoneId/examiner-opinions — read-only, feeds the decision UI
router.get('/:milestoneId/examiner-opinions', verifyToken, getExaminerOpinions)
// POST /api/milestones/:milestoneId/revision-decision — advisor/coordinator decides
// proceed_to_defense/require_corrections/re_judge/add_examiner after examiner opinions are in
router.post('/:milestoneId/revision-decision', verifyToken, submitRevisionDecision)
// A student's message to the administrative coordinator about their seminar date.
router.post('/:milestoneId/seminar-contact', verifyToken, contactSeminarCoordinator)
// The supervisor (or secondary) records whether the booked seminar took place.
router.post('/:milestoneId/seminar-outcome', verifyToken, recordSeminarOutcome)
// Grade for a milestone finished before the student was imported (importedAsDone).
router.post('/:milestoneId/imported-grade', verifyToken, setImportedMilestoneGrade)
// Files the student already handed in earlier (e.g. before a roster import),
// attached by the project's supervisor or a coordinator in scope — stored
// like the student's own submission files (staffMilestoneFilesController.ts).
router.post('/:milestoneId/staff-files', verifyToken, uploadMiddleware, handleUploadError, verifyFileSignatures, uploadStaffMilestoneFiles)
// GET /api/milestones/:id/committee-review — submission + votes so far, for a committee member/chairman
// GET /api/milestones/:id/student-contacts — teammates' details for the
// student forms (phones are server-only, see services/privateContact.ts).
router.get('/:id/student-contacts', verifyToken, getMilestoneStudentContacts)
router.get('/:id/committee-review', verifyToken, getCommitteeReview)
// POST /api/milestones/:id/committee-vote — a committee member's own independent opinion
router.post('/:id/committee-vote', verifyToken, submitCommitteeVote)
// POST /api/milestones/:id/committee-decision — the chairman's one final, binding decision
router.post('/:id/committee-decision', verifyToken, submitCommitteeDecision)
// GET /api/milestones/:id/committee-decision-recipients — chairman-only, powers the "send the decision back to" picker
router.get('/:id/committee-decision-recipients', verifyToken, getCommitteeDecisionRecipients)
// POST /api/milestones/:id/file-url { url } — L8: signed link to a private
// grade file / evaluation record / staff record, after an access check.
router.post('/:id/file-url', verifyToken, getMilestoneFileUrl)

// See workflowTemplates.ts's preGradeSignoffs — independent, parallel
// signoffs unlocked at student-submission time, decoupled from the routing
// chain above (see services/parallelSignoffs.ts and parallelSignoffController.ts).
// GET /api/milestones/:id/parallel-signoffs — read-only status
router.get('/:id/parallel-signoffs', verifyToken, getParallelSignoffStatus)
// POST /api/milestones/:id/committee-chair-decision — committee chairman only
router.post('/:id/committee-chair-decision', verifyToken, submitCommitteeChairDecision)
// POST /api/milestones/:id/examiner-one-signoff — this milestone's examinerIds[0] only
router.post('/:id/examiner-one-signoff', verifyToken, submitExaminerOneSignoff)

// GET /api/milestones/:id/pilot-features — which CS-pilot behaviors (see
// config/csPilot.ts) apply to this milestone, so a client never keeps its
// own copy of the pilot major list. A milestone doc carries no major of its
// own — resolved through its project, same as every scope check.
router.get('/:id/pilot-features', verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveMilestoneScope(String(req.params.id ?? ''));
  if (!scope) return res.status(404).json({ message: 'Milestone not found.' });
  return res.status(200).json({ csPilot: isCsPilotMajor(scope.major) });
})


export default router;