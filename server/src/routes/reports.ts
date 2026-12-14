import { Router } from 'express';
import {
  getReport, exportReport, exportReportView, getReportProjects, getReportSetup, updateReportPreferences,
} from '../controllers/reportsController.js';
import { verifyToken } from '../middleware/auth.js';
import { largeJson } from '../middleware/bodyLimits.js';

const router = Router();

// Must come before the '/:reportType' route below — otherwise Express would
// match '/projects' as reportType="projects" instead of these dedicated routes.
router.get('/setup', verifyToken, getReportSetup);
router.put('/preferences', verifyToken, updateReportPreferences);
router.get('/projects', verifyToken, getReportProjects);
router.get('/:reportType', verifyToken, getReport);
router.get('/:reportType/export', verifyToken, exportReport);
// The rows on screen (up to 10,000) — bigger than the app-wide 100 kB JSON
// limit, so parsed here after auth (middleware/bodyLimits.ts).
router.post('/:reportType/export', verifyToken, largeJson('10mb'), exportReportView);

export default router;
