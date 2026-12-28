import { Router } from 'express';
import { verifyToken, verifyTokenOnly } from '../middleware/auth.js';
import {
  approveSignupRequestHandler, getMySignupRequest, getSignupRequests, getSignupRequestSettings,
  putSignupRequestSettings, rejectSignupRequestHandler,
} from '../controllers/signupRequestsController.js';

const router = Router();

// verifyTokenOnly: the caller has a login but no account yet. Returns only
// their own request's status.
router.get('/mine', verifyTokenOnly, getMySignupRequest);
router.get('/settings', verifyToken, getSignupRequestSettings);
router.put('/settings', verifyToken, putSignupRequestSettings);
router.get('/', verifyToken, getSignupRequests);
router.post('/:id/approve', verifyToken, approveSignupRequestHandler);
router.post('/:id/reject', verifyToken, rejectSignupRequestHandler);

export default router;
