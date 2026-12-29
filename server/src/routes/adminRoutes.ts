import { Router } from 'express';
import {
  getAdminDashboardData,
  updateUserPermissions,
  enrollStudentToProject,
  toggleUserActive,
  listManagedStaff,
} from '../controllers/facultyAdminController.js';
import { getMenuUsageAdmin } from '../controllers/menuUsageController.js';
import { overrideMilestoneByAdmin } from '../controllers/adminMilestoneOverrideController.js';
import { getStaffRanks, putStaffRank } from '../controllers/staffRanksController.js';
import { getExternalExaminers } from '../controllers/externalExaminersController.js';
import {
  getAdminDashboardSummary,
  getAdminProjectMilestones,
  getSupervisorsList,
  getStandardSupervisors,
  previewStandardSupervisorImport,
  setStandardSupervisorFlag,
  createAdminProject,
  createAdminUser,
  enrollStudentAdmin,
  updateUserRoleAdmin,
  toggleUserStatusAdmin,
  deleteAdminProject,
  disableUser2FA,
  listDefenseAccessGrants,
  extendDefenseAccessGrant,
  eraseUserBySystemAdmin,
  mergeUsersAdmin,
  resetUserPasswordAdmin,
  resetUserOnboardingAdmin,
  updateStudentAcademicYear,
  updateStudentCompletedCoursesAsAdmin,
  searchStudents,
  deleteAuditLogEntries,
  getLockedUsers,
  liftLoginLockout,
  getSystemHealthAdmin,
  getAiCreditAdmin,
  getDeliveryLogAdmin,
} from '../controllers/adminController.js'
import { getAllMissingProfileFieldsAdmin, getUserProfileFieldsAdmin, updateUserProfileFieldsAdmin } from '../controllers/profileFieldsController.js';
import { getUserEmailsAdmin, addUserEmailAdmin, removeUserEmailAdmin, setUserNotificationEmailAdmin } from '../controllers/userEmailsController.js';
import { authenticateUser } from '../middleware/auth.js';
import {verifyToken } from '../middleware/auth.js';
import { assignDefense, getDefenseZoomStartUrl, getDefenseConfig } from '../controllers/coordinatorController.js';
import { uploadInfoFile, uploadInfoFileMiddleware, updateInfoFile, deleteInfoFile, getInfoFileMilestoneTypes } from '../controllers/infoFilesController.js';
import { createFacultyContent, deleteFacultyContent } from '../controllers/facultyContentController.js';
import {
  exportUsersAdmin,
  importStaffAdmin,
  uploadExcelFileMiddleware,
} from '../controllers/userImportExportController.js';
import {
  importStudentRosterAdmin,
  downloadRosterTemplateAdmin,
  getStudentRosterStatsAdmin,
  listStudentRosterAdmin,
  createStudentRosterAdmin,
  updateStudentRosterAdmin,
  deleteStudentRosterAdmin,
} from '../controllers/studentRosterController.js';
import {
  getAcademicCalendarConfig,
  updateAcademicCalendarConfig,
} from '../controllers/academicCalendarController.js';
import {
  updateStudentStatusOptions,
  setStudentStatus,
} from '../controllers/studentStatusController.js';
import { overrideStudentTrack } from '../controllers/studentTrackController.js';
import { listStudentsForScope } from '../controllers/studentsListController.js';
import {
  getTwoFactorEnforcementStatusAdmin,
  activateTwoFactorEnforcementHandler,
  deactivateTwoFactorEnforcementHandler,
  setTwoFactorExemptHandler,
} from '../controllers/twoFactorEnforcementController.js';

const router = Router();

// PATCH routes
router.patch('/users/:userId', authenticateUser, updateUserPermissions);

// GET routes
router.get('/dashboard', authenticateUser, getAdminDashboardData);
router.get('/supervisors', verifyToken, getSupervisorsList);
// system_admin (any supervisor) or administrative coordinator (supervisors
// within her own faculty/major scope only) — gated inside the controller.
router.get('/standard-supervisors', verifyToken, getStandardSupervisors);
// Supervisors' title and rank — administrative coordinator and above.
router.get('/staff-ranks', verifyToken, getStaffRanks);
router.put('/staff-ranks/:id', verifyToken, putStaffRank);
// system_admin (bank details omitted) or administrative coordinator (full
// data, scoped to her own faculty/major) — gated inside the controller.
router.get('/external-examiners', verifyToken, getExternalExaminers);
// Filtered by ?projectId= and system_admin-gated — matches what the client
// (admin/panel.tsx) actually sends. A second, unfiltered registration used to
// shadow this one; it silently ignored the projectId filter for every caller.
router.get('/milestones', verifyToken, getAdminProjectMilestones)
// System admin only: move any milestone's date / mark it accomplished or not.
router.post('/milestones/:milestoneId/override', verifyToken, overrideMilestoneByAdmin);
router.get('/dashboard-summary', verifyToken, getAdminDashboardSummary);
router.get('/users/export', verifyToken, exportUsersAdmin);
// system_admin only — missing profile details (controllers/profileFieldsController.ts).
router.get('/users/missing-fields', verifyToken, getAllMissingProfileFieldsAdmin);
router.get('/users/:id/profile-fields', verifyToken, getUserProfileFieldsAdmin);
router.put('/users/:id/profile-fields', verifyToken, updateUserProfileFieldsAdmin);
// A user's extra emails + notification email (system_admin; services/userEmails.ts).
router.get('/users/:id/emails', verifyToken, getUserEmailsAdmin);
router.post('/users/:id/emails', verifyToken, addUserEmailAdmin);
router.post('/users/:id/emails/remove', verifyToken, removeUserEmailAdmin);
router.put('/users/:id/notification-email', verifyToken, setUserNotificationEmailAdmin);
router.get('/defense-access-grants', verifyToken, listDefenseAccessGrants);
router.get('/academic-calendar', verifyToken, getAcademicCalendarConfig);
// system_admin or administrative coordinator — gated inside the controller.
router.get('/students/search', verifyToken, searchStudents);
router.get('/student-roster', verifyToken, listStudentRosterAdmin);
// Overview card: uploaded roster size vs. how many signed up.
router.get('/student-roster/stats', verifyToken, getStudentRosterStatsAdmin);
// faculty_admin/program_head (own faculty) or grad_school_head
// (cross-faculty) — gated inside the controller, same pattern as the rest
// of this file.
router.get('/staff', verifyToken, listManagedStaff);
router.get('/students-list', verifyToken, listStudentsForScope);
router.get('/login-security/locked', verifyToken, getLockedUsers);
// system_admin only — background-job runs + notification delivery counts
router.get('/system-health', verifyToken, getSystemHealthAdmin);
router.get('/ai-credit', verifyToken, getAiCreditAdmin);
router.post('/ai-credit/check', verifyToken, getAiCreditAdmin);
router.get('/system-health/delivery-log', verifyToken, getDeliveryLogAdmin);
router.get('/menu-usage', verifyToken, getMenuUsageAdmin);
router.get('/system/2fa-enforcement-status', verifyToken, getTwoFactorEnforcementStatusAdmin);

// POST routes
router.post('/projects', verifyToken, createAdminProject);
router.post('/users/create', verifyToken, createAdminUser);
router.post('/projects/:id/enroll-student', verifyToken, enrollStudentAdmin);
router.post('/users/:id/role-update', verifyToken, updateUserRoleAdmin);
router.post('/users/:id/toggle-status', verifyToken, toggleUserStatusAdmin);
router.post('/users/:userId/toggle-active', verifyToken, toggleUserActive);
router.post('/projects/:projectId/enroll', authenticateUser, enrollStudentToProject);
router.post('/users/:id/disable-2fa', verifyToken, disableUser2FA);
router.post('/defense-access-grants/:grantCode/extend', verifyToken, extendDefenseAccessGrant);
router.post('/projects/:projectId/assign-defense', verifyToken, assignDefense);
router.get('/milestones/:milestoneId/zoom-start-url', verifyToken, getDefenseZoomStartUrl);
router.get('/defense-config', verifyToken, getDefenseConfig);
// system_admin or coordinator (own faculty) — gated inside the controller.
router.get('/info-files/milestone-types', verifyToken, getInfoFileMilestoneTypes);
router.post('/info-files', verifyToken, uploadInfoFileMiddleware, uploadInfoFile);
router.post('/faculty-content', verifyToken, createFacultyContent);
router.post('/staff/import', verifyToken, uploadExcelFileMiddleware, importStaffAdmin);
router.post('/student-roster/import', verifyToken, uploadExcelFileMiddleware, importStudentRosterAdmin);
router.get('/student-roster/template', verifyToken, downloadRosterTemplateAdmin);
router.post('/student-roster', verifyToken, createStudentRosterAdmin);
router.post('/users/:id/erase', verifyToken, eraseUserBySystemAdmin);
router.post('/users/merge', verifyToken, mergeUsersAdmin);
router.post('/login-security/:code/lift', verifyToken, liftLoginLockout);
// system_admin (any user) or administrative coordinator (students in their
// own faculty/major scope only) — gated inside the controller.
router.post('/users/:id/reset-password', verifyToken, resetUserPasswordAdmin);
// system_admin only — gated inside the controller.
router.post('/users/:id/reset-onboarding', verifyToken, resetUserOnboardingAdmin);
// Same caller gate as reset-password above — system_admin (any supervisor)
// or administrative coordinator (supervisors in her own faculty/major scope
// only) — gated inside the controller.
router.post('/users/:id/standard-supervisor', verifyToken, setStandardSupervisorFlag);
// Excel template → matched rows for the Standard Supervisor screen to fill in.
// Read-only preview; saving goes through the per-flag route above.
router.post('/standard-supervisors/import-preview', verifyToken, uploadExcelFileMiddleware, previewStandardSupervisorImport);
router.post('/audit-log/delete', verifyToken, deleteAuditLogEntries);
// system_admin (any student) or faculty_admin (own faculty only) — gated
// inside the controller, not here, matching createAdminProject's pattern.
router.post('/users/:id/status', verifyToken, setStudentStatus);
router.post('/system/enforce-2fa', verifyToken, activateTwoFactorEnforcementHandler);
router.post('/users/:id/2fa-exempt', verifyToken, setTwoFactorExemptHandler);

// PUT routes
router.put('/academic-calendar', verifyToken, updateAcademicCalendarConfig);
router.put('/student-statuses', verifyToken, updateStudentStatusOptions);
// system_admin or administrative coordinator — gated inside the controller.
router.put('/users/:id/academic-year', verifyToken, updateStudentAcademicYear);
// system_admin only — gated inside the controller.
router.put('/users/:id/completed-courses', verifyToken, updateStudentCompletedCoursesAsAdmin);
// system_admin only — rare escape hatch, gated inside the controller.
router.put('/users/:id/track-override', verifyToken, overrideStudentTrack);

// PATCH routes
router.patch('/student-roster/:docId', verifyToken, updateStudentRosterAdmin);
router.patch('/info-files/:id', verifyToken, uploadInfoFileMiddleware, updateInfoFile);

// DELETE routes
router.delete('/info-files/:id', verifyToken, deleteInfoFile);
router.delete('/faculty-content/:id', verifyToken, deleteFacultyContent);
router.delete('/projects/:id', verifyToken, deleteAdminProject);
router.delete('/student-roster/:docId', verifyToken, deleteStudentRosterAdmin);
router.delete('/system/enforce-2fa', verifyToken, deactivateTwoFactorEnforcementHandler);
export default router;