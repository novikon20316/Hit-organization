import { Router } from 'express';
import {
  applyApplication,
  withdrawApplication,
  pendingApplication,
  getLastUploadedFiles,
  confirmApplicationStart,
  confirmMeetingSlot,
  uploadApplicationDocument,
  uploadDocumentMiddleware,
  handleUploadDocumentError,
  getApplicationDocumentUrl,
  refreshApplicationSuggestion
} from '../controllers/applicationController.js';
import {verifyToken } from '../middleware/auth.js';
import { applicationUploadLimiter, applicationSuggestionLimiter } from '../middleware/rateLimit.js';
import { verifyFileSignatures } from '../services/fileSignature.js';

const router = Router();

router.post('/apply', verifyToken, applyApplication)
router.post('/upload-document', verifyToken, applicationUploadLimiter, uploadDocumentMiddleware, handleUploadDocumentError, verifyFileSignatures, uploadApplicationDocument)
router.get('/pending', verifyToken, pendingApplication)
router.get('/last-uploaded-files', verifyToken, getLastUploadedFiles)
// L8: signed link to a protected CV/transcript, after an access check.
router.get('/:id/document-url', verifyToken, getApplicationDocumentUrl)
// The supervisor's "check again" on the AI suggestion.
router.post('/:id/ai-suggestion', verifyToken, applicationSuggestionLimiter, refreshApplicationSuggestion)
router.post('/:id/withdraw', verifyToken, withdrawApplication)
router.post('/:id/confirm-start', verifyToken, confirmApplicationStart)
router.post('/:id/confirm-meeting', verifyToken, confirmMeetingSlot)

export default router;