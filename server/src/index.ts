// src/index.ts

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv'
import userRoutes         from './routes/users.js';
import applicationRoutes  from './routes/applications.js';
import ideaRoutes from './routes/ideas.js';
import milestoneRoutes    from './routes/milestones.js';
import relayTaskRoutes    from './routes/relayTasks.js';
import thesisExamRoutes   from './routes/thesisExam.js';
import thesisClosingFormRoutes from './routes/thesisClosingForms.js';
import proposalApprovalFormRoutes from './routes/proposalApprovalForms.js';
import stuckMilestoneRoutes from './routes/stuckMilestones.js';
import decisionRelayConfigRoutes from './routes/decisionRelayConfig.js';
import notificationRoutes from './routes/notifications.js';
import projectRoutes      from './routes/projectRoutes.js';
import chatRoutes         from './routes/chatRoute.js';
import adminRoutes        from './routes/adminRoutes.js';
import coordinatorRoutes  from './routes/coordinator.js';
import projectCoordinatorRoutes from './routes/projectCoordinator.js';
import supervisorRoute    from './routes/supervisor.js';
import studentRoutes      from './routes/student.js';
import staffRoutes        from './routes/staff.js';
import authRoutes         from './routes/authRoutes.js';
import examinerRoutes     from './routes/examiner.js';
import maintenanceRoutes  from './routes/maintenanceRoutes.js';
import facultyTemplateRoutes from './routes/facultyTemplates.js';
import workflowTemplateRoutes from './routes/workflowTemplates.js';
import reportsRoutes from './routes/reports.js';
import examinerAccessRoutes from './routes/examinerAccess.js';
import finalReportRoutes from './routes/finalReport.js';
import gradSchoolHeadRoutes from './routes/gradSchoolHead.js';
import schoolHeadRoutes from './routes/schoolHead.js';
import programHeadRoutes from './routes/programHead.js';
import loginSecurityRoutes from './routes/loginSecurity.js';
import legalRoutes from './routes/legal.js';
import feedbackRoutes from './routes/feedback.js';
import gradeHistoryRoutes from './routes/gradeHistory.js';
import projectRecordsRoutes from './routes/projectRecords.js';
import clockPauseRoutes from './routes/clockPause.js';
import exceptionalActionRoutes from './routes/exceptionalActions.js';
import examinerEscalationRoutes from './routes/examinerEscalation.js';
import trackChangeRoutes from './routes/trackChange.js';
import projectErasureRoutes from './routes/projectErasure.js';
import bulkPermissionsRoutes from './routes/bulkPermissions.js';
import presenceRoutes from './routes/presence.js';
import permissionsRoutes from './routes/permissions.js';
import committeesRoutes from './routes/committees.js';
import integrationsRoutes from './routes/integrations.js';
import systemErrorRoutes from './routes/systemErrorRoutes.js';
import assistantRoutes from './routes/assistant.js';
import searchRoutes from './routes/search.js';
import { verifyToken, type AuthenticatedRequest } from './middleware/auth.js';
import { resolveTasksAfterMutation } from './services/pendingTasks.js';
import { verifyAppCheck } from './middleware/appCheck.js';
import { getInfoFiles } from './controllers/infoFilesController.js';
import { getFacultyContent, dismissFacultyContent } from './controllers/facultyContentController.js';
import { recordMenuUsage } from './controllers/menuUsageController.js';
import { getStudentStatusOptions } from './controllers/studentStatusController.js';
import { v2 as cloudinary } from 'cloudinary';
import { purgeDueAccounts, flagGraduatedStudents } from './services/accountDeletion.js';
import { sendMilestoneDeadlineReminders, sendExaminerDeadlineReminders, sendMeetingReminders, sendSupervisorPendingReviewReminders } from './services/notificationScheduler.js';
import { sendSeminarOutcomeReminders } from './services/seminarScheduling.js';
import { sweepThesisExams } from './services/thesisExam.js';
import { sweepStuckMilestones } from './services/stuckMilestones.js';
import { advancePastFixedMilestoneDates } from './services/fixedDateRollover.js';
import { samplePresenceHistory, prunePresenceHistory } from './services/presenceHistory.js';
import { pruneAuditLog } from './services/auditLog.js';
import { pruneFormDrafts } from './services/formDrafts.js';
import { runTrackedJob, runTrackedJobIfDue } from './services/systemHealth.js';
import { refreshSemesterCalendar, startSemesterCalendarWatcher } from './services/semesterCalendar.js';
import { sweepPausedMilestoneDates } from './services/relativeDueDates.js';
import { sendEmailDigests } from './services/emailDigest.js';
import signupRequestRoutes from './routes/signupRequests.js';
import { sweepSignupRequests } from './services/signupRequests.js';
import { sendScheduledReminders } from './services/supervisorReminders.js';
import { startUsersChangeWatcher } from './services/usersChangeSignal.js';
import { startMilestoneChangeWatcher } from './services/milestoneChangeSignal.js';
import { startDefenseScheduleChangeWatcher, getDefenseScheduleSignal } from './services/defenseScheduleChangeSignal.js';
import { apiLimiter, menuUsageLimiter } from './middleware/rateLimit.js';
import recoveryRoutes from './routes/recoveryRoutes.js';
import { defaultJsonParser } from './middleware/bodyLimits.js';
import { checkRecoveryBackupFreshness } from './services/recovery/status.js';
import { retryRecoveryJournal } from './services/recovery/journal.js';
import { serverIncidentMiddleware, captureRequestError, maskUrlForLog } from './services/serverIncidents.js';
import { registerAppForCodeLocator } from './services/codeLocator.js';
import { WEBSITE_URL } from './config/links.js';
import { resolveLanguage } from './middleware/language.js';


dotenv.config()
const app  = express();
const PORT = Number(process.env.PORT) || 5000; // ← cast to number fixes ts(2769)

// Cloud Run's own front-end proxy sits directly in front of this container
// and sets X-Forwarded-For — without this, express-rate-limit can't safely
// resolve the real client IP (it refuses to trust the header by default,
// which is what backs totpLimiter/examinerAccessLimiter/the login-security limiters'
// req.ip-based keying). Render never needed this since it terminates TLS
// itself without adding a hop the app has to account for.
app.set('trust proxy', 1);

// MEDIUM FIX: Express 5 auto-forwards rejections from async route handlers
// to the error middleware below, and every scheduled sweep in this file
// already self-catches — but neither covers a stray fire-and-forget async
// call outside the request lifecycle (nothing today, but nothing prevents
// one being added later). Without this, that would be a true unhandled
// rejection, which under Node's default terminates the ENTIRE process —
// taking down every in-flight request for every user, not just the one
// that triggered it. unhandledRejection is logged and the process keeps
// running (the promise itself already failed; nothing else is corrupted).
// uncaughtException logs and exits — Node's own guidance is that a process
// is in an undefined state after one, so continuing risks running
// corrupted; Render restarts the process automatically on exit.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception — exiting:', err);
  process.exit(1);
});

// LOW FIX: baseline security response headers (X-Content-Type-Options,
// X-Frame-Options, Strict-Transport-Security, etc). Defaults only — this is
// a JSON API with no HTML views, so helmet's default CSP has nothing to
// restrict here.
app.use(helmet());

// LOW FIX: cors() with no options reflects and allows every origin. Only
// browsers enforce CORS at all, so the only real consumer of this allowlist
// is the web frontend; React Native's fetch sends no Origin header and is
// unaffected either way. `!origin` also covers curl/Postman/server-to-server
// calls, which were never subject to CORS in the first place.
const ALLOWED_ORIGINS = new Set([
  WEBSITE_URL,
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  // `next dev` falls back to the next free port (3099 observed locally) once
  // 3000 is already taken by another dev instance — without this, every
  // request from that fallback port fails CORS with an opaque 500.
  'http://localhost:3099',
  'http://127.0.0.1:3099',
]);
app.use(cors({
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGINS.has(origin)) return callback(null, true);
    callback(new Error(`CORS: origin ${origin} not allowed`));
  },
}));
// A rejected origin above calls back with a plain Error, which with no
// handler here falls through to Express's default error handler as an
// opaque 500 — indistinguishable from a real server fault to the client's
// apiClient, which reports any 5xx as a 'network_failure' (see
// services/errorReports.ts) and alerts every system_admin by email. Caught
// a session parked on a non-allowlisted origin (e.g. the raw Cloud Run
// service URL instead of WEBSITE_URL) re-tripping that alert every ~25s via
// the presence heartbeat for as long as the tab stayed open. This is the
// 403 it actually is.
app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err.message.startsWith('CORS:')) {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  next(err);
});
// 100 kB by default (L12) — see middleware/bodyLimits.ts for the few routes
// that parse bigger JSON themselves, after auth.
app.use(defaultJsonParser);
// Before auth and rate limiting so even a pre-auth error response (401,
// 429, App Check rejection) can be localized, not just authenticated routes.
app.use(resolveLanguage);
app.use('/api', apiLimiter);
app.use('/api', verifyAppCheck);
// Any authenticated user (students included) can list info files —
// not scoped under /api/admin or /api/coordinator, which only handle
// uploading/deleting them.
app.get('/api/info-files', verifyToken, getInfoFiles);
// Same reasoning — free-text faculty procedures/announcements (requirements
// doc section 15), companion to info-files' file attachments.
app.get('/api/faculty-content', verifyToken, getFacultyContent);
// Any authenticated user can dismiss a piece of faculty content from their
// own dashboard banner — ownership is enforced inside the handler (it only
// ever adds the caller's own uid), not by role.
app.post('/api/faculty-content/:id/dismiss', verifyToken, dismissFacultyContent);
// Same reasoning as info-files above — any authenticated user needs to be
// able to resolve a status key to a label wherever it's displayed, not just
// whoever can edit the option lists (that's /api/admin/student-statuses).
app.get('/api/student-statuses', verifyToken, getStudentStatusOptions);
// Public, data-free live-refresh marker for the external examiner pages — see
// services/defenseScheduleChangeSignal.ts.
app.get('/api/change-signals/defense-schedule', getDefenseScheduleSignal);

const cloudName = process.env.CLOUDINARY_CLOUD_NAME!;
const apiKey = process.env.CLOUDINARY_API_KEY!;
const apiSecret = process.env.CLOUDINARY_API_SECRET!;

// Missing any of these doesn't crash the server (most routes don't touch
// Cloudinary) — it silently produces a working-looking cloudinary.config()
// that fails cryptically ("Must supply api_key") the moment a student
// actually uploads a milestone file. Loud at startup instead, so a rotated/
// missing credential on the deployment (Render env vars, not this repo's
// local .env) shows up in the boot log immediately rather than being
// diagnosed one confused bug report at a time.
if (!cloudName || !apiKey || !apiSecret) {
  console.error('⚠️  Cloudinary is misconfigured — missing CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET. File uploads (milestone submissions, etc.) will fail until these are set in the environment.');
}

cloudinary.config({
  cloud_name: cloudName,
  api_key: apiKey,
  api_secret: apiSecret,
});

app.use((req, res, next) => {
  // Access codes in the URL (examiner links, ?code=) are written as *****.
  console.log(`📥 Incoming: ${req.method} ${maskUrlForLog(req.originalUrl)}`);
  next();
});

// Records the server-side cause (exception + source line, or real duration)
// of failed/slow requests for the System Health detail window — see
// services/serverIncidents.ts. Successful requests are not stored.
app.use('/api', serverIncidentMiddleware);

// After every successful write, close out whichever task notifications it
// finished (services/pendingTasks.ts) — req.user is set later by the
// route's own verifyToken, but is there by the time the response finishes.
app.use((req, res, next) => {
  // /api/assistant only reads (it answers a help question) — skipping it
  // also keeps the user's question text out of this scan.
  if (req.method === 'GET' || req.method === 'OPTIONS' || req.method === 'HEAD' || req.originalUrl.startsWith('/api/notifications') || req.originalUrl.startsWith('/api/assistant')
    // A counter bump — finishes no task.
    || req.originalUrl.startsWith('/api/menu-usage')) return next();
  // Draft saves and upload previews mention the milestone id without
  // finishing anything — they must not close the task.
  if (/\/drafts\/|\/parse(\?|$)/.test(req.originalUrl)) return next();
  const startedAt = Date.now();
  res.on('finish', () => {
    const uid = (req as AuthenticatedRequest).user?.uid;
    if (!uid || res.statusCode >= 400) return;
    let body = '';
    try { body = JSON.stringify(req.body ?? {}).slice(0, 20_000); } catch { /* unserializable body — URL alone */ }
    resolveTasksAfterMutation(uid, `${req.originalUrl} ${body}`, startedAt).catch((err) => console.error('resolveTasksAfterMutation failed:', err));
  });
  next();
});

// ─── Routes ───────────────────────────────────────────────────────────────────
// PUBLIC, unauthenticated — required by Google Play's Data Safety / store
// listing review, which needs a reachable privacy policy URL.
app.use(legalRoutes);
app.use('/api/users',         userRoutes);
app.use('/api/milestones',    milestoneRoutes);
app.use('/api/relay-tasks',   relayTaskRoutes);
app.use('/api/thesis-exam',   thesisExamRoutes);
app.use('/api/thesis-closing-forms', thesisClosingFormRoutes);
app.use('/api/proposal-approval-forms', proposalApprovalFormRoutes);
app.use('/api/stuck-milestones', stuckMilestoneRoutes);
app.use('/api/signup-requests', signupRequestRoutes);
app.use('/api/admin/decision-relay-config', decisionRelayConfigRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/feedback',      feedbackRoutes);
app.use('/api/assistant',     assistantRoutes);
app.use('/api/search',        searchRoutes);
app.use('/api/projects',      projectRoutes);
app.use('/api/chats',         chatRoutes);
// Before /api/admin so its own body parser (raw file uploads) applies.
app.use('/api/admin/recovery', recoveryRoutes);
app.use('/api/admin',         adminRoutes);
app.use('/api/coordinator',   coordinatorRoutes);
app.use('/api/project-coordinator', projectCoordinatorRoutes);
app.use('/api/supervisor',    supervisorRoute);
app.use('/api/student',       studentRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/ideas',        ideaRoutes);
app.use('/api/staff',         staffRoutes);
app.use('/api/auth',          authRoutes);
// PUBLIC — no verifyToken. A failed login has no token to attach; identity
// comes from independently re-verifying the password, or from the one-time
// incident code itself. See routes/loginSecurity.ts.
app.use('/api/auth',          loginSecurityRoutes);
app.use('/api/examiner',      examinerRoutes);
// Mounted at /api root — its own route paths already include the full
// segments (/system/maintenance-status, /admin/system/maintenance).
app.use('/api',               maintenanceRoutes);
app.use('/api/faculty-templates', facultyTemplateRoutes);
app.use('/api/workflow-templates', workflowTemplateRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/grad-school-head', gradSchoolHeadRoutes);
app.use('/api/school-head', schoolHeadRoutes);
app.use('/api/program-head', programHeadRoutes);
// PUBLIC — no verifyToken. External examiners have no Firebase Auth account;
// identity comes from the token/grant code itself. See routes/examinerAccess.ts.
app.use('/api/examiner-access', examinerAccessRoutes);
// PUBLIC — no verifyToken. View-only final report link; the token grants
// read access to one student's report only. See routes/finalReport.ts.
app.use('/api/final-report', finalReportRoutes);
app.use('/api/grades',        gradeHistoryRoutes);
app.use('/api/project-records', projectRecordsRoutes);
app.use('/api/projects',      clockPauseRoutes);
app.use('/api/projects',      trackChangeRoutes);
app.use('/api/projects',      projectErasureRoutes);
app.use('/api/exceptional-actions', exceptionalActionRoutes);
app.use('/api/coordinator/examiner-escalations', examinerEscalationRoutes);
app.use('/api/admin/permissions', bulkPermissionsRoutes);
app.use('/api/presence', presenceRoutes);
// Anonymous menu-click counter (services/menuUsage.ts) — any signed-in user.
app.post('/api/menu-usage', verifyToken, menuUsageLimiter, recordMenuUsage);
app.use('/api/permissions', permissionsRoutes);
// Mounted at /api root — its own route paths already include the full
// segments (/system/report-error, /admin/system/error-reports/:id/resolve).
// /system/report-error is PUBLIC — see systemErrorRoutes.ts.
app.use('/api', systemErrorRoutes);
app.use('/api/committees', committeesRoutes);
// Server-to-server only (administrative-coordinator, a sibling HIT system) -
// gated by its own shared-secret middleware, not verifyToken. See
// middleware/integrationAuth.ts / controllers/integrationController.ts.
app.use('/api/integrations', integrationsRoutes);
// ─── Global error handler ─────────────────────────────────────────────────────
app.use((err: any, _req: any, res: any, _next: any) => {
  // Logged as err.stack (a string), which the console hook in
  // services/serverIncidents.ts can't recognize as an Error — hand it over
  // explicitly so System Health can show the failing line.
  captureRequestError(err);
  console.error('Unhandled error:', err.stack);
  res.status(500).json({ message: 'Internal Server Error' });
});
// After every route is mounted — lets System Health resolve a client-reported
// /api path to the controller function (and source line) that serves it.
registerAppForCodeLocator(app);

app.use((req, res) => {
  console.log(`🕵️‍♂️ 404 TRAP CAUGHT A REQUEST: ${req.method} ${maskUrlForLog(req.originalUrl)}`);
  res.status(404).json({ message: "Route not found" });
});

app.use((req, res, next) => {
  console.log(`[${req.method}] ${maskUrlForLog(req.path)}`);
  next();
});

// ─── Account-deletion scheduled sweeps ─────────────────────────────────────────
// In-process interval, not a Cloud Function — this server is already a
// persistent long-running process and no functions/ directory or deployed
// scheduled function exists in this repo today. If this ever moves to
// serverless/multi-instance, these should become real Cloud Scheduler jobs.
const ONE_HOUR_MS = 60 * 60 * 1000;
setInterval(() => {
  void runTrackedJob('purgeDueAccounts', purgeDueAccounts);
}, ONE_HOUR_MS);
// Daily jobs. Not setInterval(…, ONE_DAY_MS): that timer restarts on every
// deploy / instance restart and so almost never fired. Instead check hourly
// (and shortly after boot) and run each one once 24h have passed since its
// last recorded start — services/systemHealth.ts's runTrackedJobIfDue.
//  - flagGraduatedStudents: services/accountDeletion.ts
//  - advancePastFixedMilestoneDates: rolls a template's fixed-calendar-date
//    milestones forward a year once the date's passed and this cycle saw a
//    submission (services/fixedDateRollover.ts)
//  - refreshSemesterCalendar: reads the semester dates from HIT's calendar
//    page and moves "end of semester" milestones with them
//    (services/semesterCalendar.ts)
//  - prunePresenceHistory: services/presenceHistory.ts
//  - pruneFormDrafts: examiner form drafts expire after 60 days
//    (services/formDrafts.ts)
const runDueDailyJobs = () => {
  void runTrackedJobIfDue('flagGraduatedStudents', flagGraduatedStudents);
  void runTrackedJobIfDue('advancePastFixedMilestoneDates', advancePastFixedMilestoneDates);
  void runTrackedJobIfDue('refreshSemesterCalendar', refreshSemesterCalendar);
  void runTrackedJobIfDue('prunePresenceHistory', prunePresenceHistory);
  void runTrackedJobIfDue('pruneFormDrafts', pruneFormDrafts);
};
setTimeout(runDueDailyJobs, 2 * 60 * 1000);
setInterval(runDueDailyJobs, ONE_HOUR_MS);
// Deadline/escalation notifications — see services/notificationScheduler.ts.
// Hourly (not daily) so a reminder fires promptly once its threshold is
// crossed; per-doc dedup flags keep repeated runs from resending it.
setInterval(() => {
  void runTrackedJob('sendMilestoneDeadlineReminders', sendMilestoneDeadlineReminders);
}, ONE_HOUR_MS);
setInterval(() => {
  void runTrackedJob('sendExaminerDeadlineReminders', sendExaminerDeadlineReminders);
}, ONE_HOUR_MS);
setInterval(() => {
  void runTrackedJob('sendSeminarOutcomeReminders', sendSeminarOutcomeReminders);
}, ONE_HOUR_MS);
// CS thesis exam timers — see services/thesisExam.ts's sweepThesisExams.
setInterval(() => {
  void runTrackedJob('sweepThesisExams', sweepThesisExams);
}, ONE_HOUR_MS);
// Roster students not signed up yet: their milestone dates stay at
// now + duration — see services/relativeDueDates.ts's sweepPausedMilestoneDates.
setInterval(() => {
  void runTrackedJob('sweepPausedMilestoneDates', sweepPausedMilestoneDates);
}, ONE_HOUR_MS);
// Signup requests from students not on the approved list: tells the
// coordinators, reminds, expires, deletes — see services/signupRequests.ts.
setInterval(() => {
  void runTrackedJob('sweepSignupRequests', () => sweepSignupRequests());
}, 10 * 60 * 1000);
// Stuck-milestone escalation — see services/stuckMilestones.ts. Hourly so a
// link change is picked up (and the clock restarted) within the hour.
setInterval(() => {
  void runTrackedJob('sweepStuckMilestones', sweepStuckMilestones);
}, ONE_HOUR_MS);
setInterval(() => {
  void runTrackedJob('sendSupervisorPendingReviewReminders', sendSupervisorPendingReviewReminders);
}, ONE_HOUR_MS);
// Meeting reminders fire 1 hour before a confirmed supervisor↔student
// meeting — a much narrower window than the deadline reminders above, so
// this sweep runs every 5 minutes instead of hourly (see
// notificationScheduler.ts's sendMeetingReminders for why).
const FIVE_MIN_MS = 5 * 60 * 1000;
setInterval(() => {
  void runTrackedJob('sendMeetingReminders', sendMeetingReminders);
}, FIVE_MIN_MS);
// Presence-count trend samples for the "Live Transportation" chart — see
// services/presenceHistory.ts. Sampled every minute regardless of whether an
// admin has the page open, and run once immediately so the chart isn't empty
// for the first minute after a fresh deploy.
const PRESENCE_SAMPLE_MS = 60 * 1000;
void runTrackedJob('samplePresenceHistory', samplePresenceHistory);
setInterval(() => {
  void runTrackedJob('samplePresenceHistory', samplePresenceHistory);
}, PRESENCE_SAMPLE_MS);
// Keeps the "Live Transportation" audit log capped at its own display limit
// (100 rows) — see services/auditLog.ts's pruneAuditLog for why hourly is
// fine even though writes happen continuously: new entries are never
// blocked, only the oldest excess gets swept out periodically.
setInterval(() => {
  void runTrackedJob('pruneAuditLog', pruneAuditLog);
}, ONE_HOUR_MS);
// Reminders supervisors scheduled for their own students — see
// services/supervisorReminders.ts. Hourly; each goes out at 09:00 on its day.
setInterval(() => {
  void runTrackedJob('sendScheduledReminders', sendScheduledReminders);
}, ONE_HOUR_MS);
// Daily email digest for users who chose it — see services/emailDigest.ts.
// Hourly check; sends once a day from 08:00 Israel time.
setInterval(() => {
  void runTrackedJob('sendEmailDigests', sendEmailDigests);
}, ONE_HOUR_MS);
// Alerts system admins when the nightly encrypted recovery file stops
// arriving (the backup itself runs in the recovery-backup Cloud Run Job).
setInterval(() => {
  void runTrackedJob('checkRecoveryBackupFreshness', checkRecoveryBackupFreshness);
}, ONE_HOUR_MS);
// Re-sends real-time journal events that couldn't reach the vault in time.
setInterval(() => {
  void runTrackedJob('retryRecoveryJournal', retryRecoveryJournal);
}, 5 * 60 * 1000);
// Live refresh for staff user lists — see services/usersChangeSignal.ts.
startUsersChangeWatcher();
// Live refresh for defense scheduling screens — see services/defenseScheduleChangeSignal.ts.
startDefenseScheduleChangeWatcher();
// Students' and supervisors' milestone live refresh — see services/milestoneChangeSignal.ts.
startMilestoneChangeWatcher();
// Semester end dates, kept in memory — see services/semesterCalendar.ts.
startSemesterCalendarWatcher();

// ─── 0.0.0.0 lets physical devices reach the server on local network ──────────
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Server listening on port ${PORT}`);
});