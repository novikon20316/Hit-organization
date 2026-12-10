// src/routes/thesisClosingForms.ts — Electrical M.Sc. thesis closing form
// (services/thesisClosingForm.ts). Every access check is in the controller.
import { Router } from 'express';
import { verifyToken } from '../middleware/auth.js';
import { getThesisClosingForm, listThesisClosingForms, submitThesisClosingForm } from '../controllers/thesisClosingFormController.js';

const router = Router();

router.get('/', verifyToken, listThesisClosingForms);
router.get('/:projectId', verifyToken, getThesisClosingForm);
router.post('/:projectId', verifyToken, submitThesisClosingForm);

export default router;
