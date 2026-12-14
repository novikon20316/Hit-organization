// Student-submitted project/thesis ideas — see controllers/ideaController.ts.
import { Router } from 'express';
import { verifyToken } from '../middleware/auth.js';
import { ideaUploadLimiter } from '../middleware/rateLimit.js';
import { verifyFileSignatures } from '../services/fileSignature.js';
import {
  getIdeaOptions, submitIdea, getMyIdeas, withdrawIdea, getIdeaInbox, getIdeaFileUrl,
  getForwardCandidates, decideIdea, uploadIdeaFile, ideaUploadMiddleware, handleIdeaUploadError,
} from '../controllers/ideaController.js';

const router = Router();

// Student
router.get('/options', verifyToken, getIdeaOptions);
router.post('/upload-file', verifyToken, ideaUploadLimiter, ideaUploadMiddleware, handleIdeaUploadError, verifyFileSignatures, uploadIdeaFile);
router.post('/', verifyToken, submitIdea);
router.get('/mine', verifyToken, getMyIdeas);
router.post('/:id/withdraw', verifyToken, withdrawIdea);
// Supervisor
router.get('/inbox', verifyToken, getIdeaInbox);
router.get('/:id/forward-candidates', verifyToken, getForwardCandidates);
router.post('/:id/decision', verifyToken, decideIdea);
// Both
router.get('/:id/file-url', verifyToken, getIdeaFileUrl);

export default router;
