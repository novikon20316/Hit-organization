import { Router } from 'express';
import {
  getWorkflowTemplates,
  createWorkflowTemplateProposal,
  updateWorkflowTemplateProposalController,
  approveWorkflowTemplateController,
  rejectWorkflowTemplateController,
  deleteWorkflowTemplateController,
  duplicateWorkflowTemplateController,
  getRetroactivePreviewController,
  getWorkflowTemplateReviewController,
} from '../controllers/workflowTemplateController.js';
import { semesterEndOptions } from '../services/semesterCalendar.js';
import { verifyToken } from '../middleware/auth.js';
import { largeJson } from '../middleware/bodyLimits.js';

const router = Router();

// Whole-template saves can exceed the app-wide 100 kB JSON limit — parsed
// per route after auth (middleware/bodyLimits.ts).
const big = largeJson('1mb');

router.get('/', verifyToken, getWorkflowTemplates);
// Mounted ahead of the generic '/:id' shape below — a fixed path, never
// mistaken for a template id.
router.get('/retroactive-preview', verifyToken, getRetroactivePreviewController);
// Real semester end dates for the editors' "end of semester" option — see
// services/semesterCalendar.ts. Public calendar dates, so any signed-in user.
router.get('/semester-ends', verifyToken, (_req, res) => res.status(200).json(semesterEndOptions()));
// Read-only review of one version before approving it — see
// services/workflowTemplateReview.ts.
router.get('/:id/review', verifyToken, getWorkflowTemplateReviewController);
router.post('/', verifyToken, big, createWorkflowTemplateProposal);
router.put('/:id', verifyToken, big, updateWorkflowTemplateProposalController);
router.post('/:id/approve', verifyToken, big, approveWorkflowTemplateController);
router.post('/:id/reject', verifyToken, big, rejectWorkflowTemplateController);
// A fixed path, mounted alongside retroactive-preview above — resolved by
// facultyId+processType+major (findApprovedTemplateId), not a doc id, so it
// must never be shadowed by the generic '/:id/...' shapes below.
router.post('/duplicate', verifyToken, big, duplicateWorkflowTemplateController);
router.delete('/:id', verifyToken, big, deleteWorkflowTemplateController);

export default router;
