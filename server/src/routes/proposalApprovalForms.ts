// src/routes/proposalApprovalForms.ts — research proposal approval form
// (services/proposalApprovalForm.ts). Every access check is in the controller.
import { Router } from 'express';
import { verifyToken } from '../middleware/auth.js';
import { getProposalApprovalForm } from '../controllers/proposalApprovalFormController.js';

const router = Router();

router.get('/:milestoneId', verifyToken, getProposalApprovalForm);

export default router;
