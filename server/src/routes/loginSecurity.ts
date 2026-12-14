// src/routes/loginSecurity.ts
//
// PUBLIC router — deliberately NOT gated by verifyToken. A failed login has
// no token to attach; identity/authorization comes from independently
// re-verifying the password (report) or from the one-time incident code
// itself (get/confirm) — see loginSecurityController.ts.
import { Router } from 'express';
import {
  reportFailedLoginAttempt,
  getLoginSecurityIncident,
  confirmLoginSecurityIncident,
} from '../controllers/loginSecurityController.js';
import { failedLoginReportLimiter, loginIncidentLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Separate counters per route (middleware/rateLimit.ts, L3). Per-route, not
// router.use(): this router is mounted at /api/auth, so a router-level
// limiter would also count every other /api/auth request passing through.
router.post('/report-failed-login', failedLoginReportLimiter, reportFailedLoginAttempt);
router.get('/login-security/:code', loginIncidentLimiter, getLoginSecurityIncident);
router.post('/login-security/:code/confirm', loginIncidentLimiter, confirmLoginSecurityIncident);

export default router;
