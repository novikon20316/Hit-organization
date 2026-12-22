import { Router } from 'express';
import {
  getProjectCoordinatorDashboard, getStudentsReport, sendStudentsMessage, getStudentDetail, getPendingGradeOverrides,
  getCoordinatorStatistics, exportCoordinatorStatistics, updateSupervisorPaymentRates,
} from '../controllers/projectCoordinatorController.js';
import { setStudentThesisEligibility, setStudentThesisAverage, setStudentSpecialization, setStudentCompletedCourses, setStudentGender } from '../controllers/studentTrackController.js';
import { updateStudentDetailsByStaff } from '../controllers/profileFieldsController.js';
import { getStudentTimeline } from '../controllers/studentTimelineController.js';
import { setStudentWithdrawal, clearStudentWithdrawal } from '../controllers/studentWithdrawalController.js';
import { getSupervisorsOverview } from '../controllers/supervisorsOverviewController.js';
import { getStudentTable } from '../controllers/studentTableController.js';
import { assignDefense, getDefenseZoomStartUrl, getDefenseConfig } from '../controllers/coordinatorController.js';
import { studentsMessageLimiter } from '../middleware/rateLimit.js';
import { revokeStudentFinalReportLinks } from '../controllers/finalReportController.js';
import { verifyToken } from '../middleware/auth.js';
import { getThesisOpinionQueue } from '../controllers/examinerOpinionController.js';

const router = Router();

router.get('/:uid/dashboard', verifyToken, getProjectCoordinatorDashboard);
router.get('/students-report', verifyToken, getStudentsReport);
// POST /api/project-coordinator/students/message   { studentIds, title, message }
router.post('/students/message', verifyToken, studentsMessageLimiter, sendStudentsMessage);
router.get('/students/:studentId/detail', verifyToken, getStudentDetail);
// GET /api/project-coordinator/students/:studentId/timeline — the student's event log
router.get('/students/:studentId/timeline', verifyToken, getStudentTimeline);
// POST/DELETE /api/project-coordinator/students/:studentId/withdrawal — withdrew / stopped studies (and undo)
router.post('/students/:studentId/withdrawal', verifyToken, setStudentWithdrawal);
router.delete('/students/:studentId/withdrawal', verifyToken, clearStudentWithdrawal);
// PUT /api/project-coordinator/students/:studentId/personal-details   { only the changed fields }
router.put('/students/:studentId/personal-details', verifyToken, updateStudentDetailsByStaff);
// POST /api/project-coordinator/students/:studentId/final-report/revoke
router.post('/students/:studentId/final-report/revoke', verifyToken, revokeStudentFinalReportLinks);
// POST /api/project-coordinator/students/:studentId/thesis-eligibility   { eligible, reason? }
router.post('/students/:studentId/thesis-eligibility', verifyToken, setStudentThesisEligibility);
// POST /api/project-coordinator/students/:studentId/thesis-average   { average }
router.post('/students/:studentId/thesis-average', verifyToken, setStudentThesisAverage);
// POST /api/project-coordinator/students/:studentId/specialization   { specialization: string | null }
router.post('/students/:studentId/specialization', verifyToken, setStudentSpecialization);
// PUT /api/project-coordinator/students/:studentId/completed-courses   { completedCourses: { subject, grade }[] }
router.put('/students/:studentId/completed-courses', verifyToken, setStudentCompletedCourses);
router.get('/grade-overrides', verifyToken, getPendingGradeOverrides);
// GET /api/project-coordinator/supervisors-overview — supervisors with their current/past students
router.get('/supervisors-overview', verifyToken, getSupervisorsOverview);
// GET /api/project-coordinator/student-table?role= — the landing-page student table (grad school head + administrative coordinator)
router.get('/student-table', verifyToken, getStudentTable);
router.get('/thesis-opinions', verifyToken, getThesisOpinionQueue);
// POST /api/project-coordinator/students/:studentId/gender   { gender: 'male' | 'female' | null }
router.post('/students/:studentId/gender', verifyToken, setStudentGender);
router.get('/statistics', verifyToken, getCoordinatorStatistics);
router.get('/statistics/export', verifyToken, exportCoordinatorStatistics);
router.put('/supervisor-payment-rates', verifyToken, updateSupervisorPaymentRates);
router.post('/projects/:projectId/assign-defense', verifyToken, assignDefense);
router.get('/milestones/:milestoneId/zoom-start-url', verifyToken, getDefenseZoomStartUrl);
router.get('/defense-config', verifyToken, getDefenseConfig);

export default router;
