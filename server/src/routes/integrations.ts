// src/routes/integrations.ts
//
// PUBLIC router (no verifyToken) - the caller is administrative-coordinator's
// own server, which has no Firebase Auth account in this system. Gated by
// verifyIntegrationKey's shared secret instead. See integrationController.ts.

import { Router } from 'express';
import { verifyIntegrationKey } from '../middleware/integrationAuth.js';
import { integrationLimiter } from '../middleware/rateLimit.js';
import { getStudentProgressByIdNumber } from '../controllers/integrationController.js';

const router = Router();

// Limiter FIRST (L11): with the key check first, wrong-key guesses were
// answered 401 without ever being counted, so the key itself could be
// brute-forced at the blanket apiLimiter's rate. Now every attempt counts.
router.use(integrationLimiter);
router.use(verifyIntegrationKey);

router.get('/student-progress/:idNumber', getStudentProgressByIdNumber);

export default router;
