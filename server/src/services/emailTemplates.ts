import { WEBSITE_URL } from '../config/links.js';

// MEDIUM FIX: every template below interpolates `data.*` straight into HTML
// with no escaping — several of those fields are other users' free-text
// input reaching a THIRD party's inbox unsanitized: new_message's
// senderName/preview (a chat message's sender name and raw text, read by
// the other participant) and application_received's studentName (an
// applicant's own display name, read by their prospective supervisor) are
// the clearest examples, but any current or future field is equally at
// risk. A user could set their displayName/message text to
// `<a href="...">Urgent: verify your account</a>` and have it render as
// live, clickable markup inside a legitimate system email — a credible
// phishing/tracking vector. Escaped once here (applied to every field
// before it reaches any template) rather than patched per-template, so a
// future template can't reintroduce the same gap by forgetting to escape.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeEmailData(data: Record<string, string>): Record<string, string> {
  const escaped: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    escaped[key] = typeof value === 'string' ? escapeHtml(value) : value;
  }
  return escaped;
}

export type NotificationType =
  | 'project_published'
  | 'application_received'
  // Student-submitted ideas (controllers/ideaController.ts): to the supervisor
  // holding it, and back to the student on each decision.
  | 'idea_received'
  | 'idea_accepted'
  | 'idea_rejected'
  | 'idea_forwarded'
  | 'application_approved'
  | 'application_declined_by_student'
  | 'application_rejected'
  | 'meeting_requested'
  | 'meeting_proposed'
  | 'meeting_confirmed'
  | 'milestone_graded'
  // To the project's supervisor: the coordinator approved one of their
  // student's milestones. Sent with inAppType 'milestone_graded', so the
  // in-app notification is unchanged; only the email wording is theirs.
  | 'milestone_approved_supervisor'
  // A receipt sent to the STUDENT themselves right after their own
  // submission goes through — so they have written confirmation it was
  // actually received (not just a client-side "success" toast that could be
  // wrong if the request silently failed downstream). Distinct from
  // milestone_submitted/_fyi below, which go to staff.
  | 'milestone_submission_confirmed'
  | 'milestone_submitted'
  | 'milestone_deadline_7d'
  | 'milestone_deadline_1d'
  | 'milestone_overdue'
  // To the supervisor(s): a student's milestone is past its due date and
  // still not submitted (notificationScheduler.ts) — first late day, then
  // weekly. 'milestone_overdue' itself is worded to the student.
  | 'supervisor_student_overdue'
  // To the project coordinator + administrative coordinator in scope: the
  // same milestone is more than 7 days late — then weekly.
  | 'coordinator_student_overdue'
  | 'broadcast'
  // A free-text message an administrative coordinator sent to students she
  // picked by hand on the Students Report (see projectCoordinatorController.ts's
  // sendStudentsMessage) — unlike 'broadcast', the subject carries the
  // coordinator's own title, not a generic "system broadcast" line.
  | 'coordinator_message'
  // Stuck-milestone escalation (services/stuckMilestones.ts): the alert to
  // the scoped administrative coordinator / program head / grad school
  // head, and the nudge they can send to whoever it's waiting on.
  | 'milestone_stuck'
  | 'milestone_stuck_reminder'
  // Students not on the approved list (services/signupRequests.ts): to the
  // reviewing coordinator, and back to the student on each outcome.
  | 'signup_request_waiting'
  | 'signup_request_approved'
  | 'signup_request_rejected'
  | 'signup_request_expired'
  | 'new_message'
  | 'account_created'
  | 'examiner_access_link'
  | 'examiner_otp_code'
  | 'defense_dates_requested'
  | 'defense_date_matched'
  | 'defense_dates_requested_supervisor'
  | 'defense_date_coordinator'
  | 'defense_logistics_coordinator'
  | 'defense_day_access_link'
  | 'defense_logistics_updated'
  | 'totp_recovery_code'
  | 'biometric_setup_code'
  // Proves the user owns an extra email they're adding (services/userEmails.ts).
  | 'extra_email_verify_code'
  | 'login_security_alert'
  | 'temp_password_issued'
  | 'suspicious_login_admin_alert'
  | 'system_error_admin_alert'
  | 'ai_credit_empty'
  | 'two_factor_enforcement_notice'
  // The student's view-only final report link, sent once their final grade
  // is approved — see services/finalReport.ts.
  | 'final_report_ready'
  // Seminar milestones (services/seminarScheduling.ts): the date the
  // administrative coordinator booked or changed, the "wasn't performed"
  // notice, and a student's message to her about the date.
  | 'seminar_date_set'
  | 'seminar_not_performed'
  | 'seminar_contact_request'
  // Seminar notices to the calendar staff and supervisors — names the
  // student, supervisor and topic (services/seminarScheduling.ts).
  | 'seminar_staff_notice'
  // One daily email bundling the non-security notifications a user chose
  // to receive as a digest (see services/emailDigest.ts).
  | 'email_digest'
  // A reminder a supervisor scheduled for their own student
  // (services/supervisorReminders.ts).
  | 'supervisor_reminder'
  // CS M.Sc. thesis exam steps (services/thesisExam.ts) — `subject`,
  // `message` and an optional `link` (a button), so one template carries
  // every step's copy.
  | 'thesis_exam_update'
  // A final grade (or a finished evaluation form) waiting on the staff
  // member who gives the final approval — `detail` is the one-line
  // what-happened text, `projectTitle`/`milestoneTitle` say where.
  | 'final_grade_approval_due'
  | 'general';

interface EmailTemplate {
  /** Plain text, or built from the email's data (e.g. a number of days). */
  subjectHe: string | ((data: Record<string, string>) => string);
  subjectEn: string | ((data: Record<string, string>) => string);
  bodyHe:    (data: Record<string, string>) => string;
  bodyEn:    (data: Record<string, string>) => string;
  /** When true, buildEmailHtml sends BOTH language versions in one email
   *  (Hebrew section, then English) instead of picking one via `lang` —
   *  for account-creation mail, the recipient hasn't set a language
   *  preference in the app yet, so there's no reliable single language
   *  to pick. */
  bilingual?: boolean;
}

export const EMAIL_TEMPLATES: Record<NotificationType, EmailTemplate> = {
  project_published: {
    subjectHe: '📢 פרויקט חדש פורסם',
    subjectEn: '📢 New Project Published',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>פרויקט חדש <strong>${d.projectTitle || ''}</strong> פורסם ומחכה לבקשות.</p>
      <p>היכנס למערכת כדי לצפות בפרטים ולהגיש מועמדות.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>A new project <strong>${d.projectTitle || ''}</strong> has been published and is accepting applications.</p>
      <p>Log in to view details and apply.</p>
    `,
  },

  application_received: {
    subjectHe: '📥 התקבלה בקשה חדשה',
    subjectEn: '📥 New Application Received',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הסטודנט/ית <strong>${d.studentName || ''}</strong> הגיש/ה בקשה להצטרף לפרויקט <strong>${d.projectTitle || ''}</strong>.</p>
      <p>היכנס למערכת לצפייה בפרטי הבקשה ולמענה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> has applied to join your project <strong>${d.projectTitle || ''}</strong>.</p>
      <p>Log in to review the application and respond.</p>
    `,
  },

  idea_received: {
    subjectHe: '💡 רעיון חדש מסטודנט/ית',
    subjectEn: '💡 New Student Idea',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הסטודנט/ית <strong>${d.studentName || ''}</strong> מציע/ה רעיון ל${d.ideaType || ''}${d.ideaTitle ? ` <strong>${d.ideaTitle}</strong>` : ''} ומבקש/ת שתנחה/י אותו.</p>
      ${d.forwardedBy ? `<p>הרעיון הועבר אליך על ידי ${d.forwardedBy}.</p>` : ''}
      <p>היכנס/י למערכת כדי לקבל את הרעיון, לדחות אותו או להעביר אותו לאיש/אשת סגל אחר/ת.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> proposes a ${d.ideaType || ''} idea${d.ideaTitle ? ` <strong>${d.ideaTitle}</strong>` : ''} and asks you to supervise it.</p>
      ${d.forwardedBy ? `<p>The idea was forwarded to you by ${d.forwardedBy}.</p>` : ''}
      <p>Log in to accept it, reject it, or send it to another staff member.</p>
    `,
  },

  idea_accepted: {
    subjectHe: '🎉 הרעיון שלך התקבל!',
    subjectEn: '🎉 Your Idea Was Accepted!',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.supervisorName || ''} קיבל/ה את הרעיון שלך ויהיה/תהיה המנחה שלך.</p>
      <p>ה${d.ideaType || ''} <strong>${d.projectTitle || ''}</strong> נפתח/ה והתהליך מתחיל. היכנס/י למערכת כדי לראות את אבני הדרך.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>${d.supervisorName || ''} accepted your idea and will be your supervisor.</p>
      <p>Your ${d.ideaType || ''} <strong>${d.projectTitle || ''}</strong> has been created and the process has started. Log in to see your milestones.</p>
    `,
  },

  idea_rejected: {
    subjectHe: 'הרעיון שלך לא התקבל',
    subjectEn: 'Your Idea Was Not Accepted',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.supervisorName || ''} לא קיבל/ה את הרעיון שהצעת${d.ideaTitle ? ` (<strong>${d.ideaTitle}</strong>)` : ''}.</p>
      ${d.note ? `<p>הערה: ${d.note}</p>` : ''}
      <p>אפשר להמשיך לחפש פרויקט או מנחה במערכת, או להגיש רעיון חדש.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>${d.supervisorName || ''} did not accept your idea${d.ideaTitle ? ` (<strong>${d.ideaTitle}</strong>)` : ''}.</p>
      ${d.note ? `<p>Note: ${d.note}</p>` : ''}
      <p>You can keep browsing projects or supervisors in the system, or submit a new idea.</p>
    `,
  },

  idea_forwarded: {
    subjectHe: '🔁 הרעיון שלך הועבר לבדיקה',
    subjectEn: '🔁 Your Idea Was Passed On for Review',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.fromName || ''} העביר/ה את הרעיון שלך${d.ideaTitle ? ` (<strong>${d.ideaTitle}</strong>)` : ''} אל <strong>${d.toName || ''}</strong> לבדיקה.</p>
      <p>תקבל/י הודעה כשתתקבל החלטה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>${d.fromName || ''} passed your idea${d.ideaTitle ? ` (<strong>${d.ideaTitle}</strong>)` : ''} on to <strong>${d.toName || ''}</strong> for review.</p>
      <p>You'll be notified when a decision is made.</p>
    `,
  },

  application_approved: {
    subjectHe: '✅ בקשתך אושרה!',
    subjectEn: '✅ Your Application Was Approved!',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>בקשתך לפרויקט <strong>${d.projectTitle || ''}</strong> אושרה!</p>
      <p>היכנס/י למערכת ואשר/י שברצונך להתחיל בפרויקט זה — אישור יסגור אוטומטית כל בקשה ממתינה אחרת שהגשת.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your application for project <strong>${d.projectTitle || ''}</strong> has been approved!</p>
      <p>Log in and confirm whether you want to start this project — confirming will automatically close any other pending application you've submitted.</p>
    `,
  },

  application_declined_by_student: {
    subjectHe: '😕 הסטודנט/ית החליט/ה שלא להתחיל בפרויקט',
    subjectEn: '😕 Student Decided Not to Start the Project',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> בחר/ה שלא להתחיל את הפרויקט <strong>${d.projectTitle || ''}</strong> לאחר שהבקשה אושרה.</p>
      <p>הפרויקט עדיין פתוח לבקשות נוספות.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> decided not to start the project <strong>${d.projectTitle || ''}</strong> after their application was approved.</p>
      <p>The project remains open for other applications.</p>
    `,
  },

  application_rejected: {
    subjectHe: '❌ בקשתך נדחתה',
    subjectEn: '❌ Your Application Was Not Approved',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>לצערנו, בקשתך לפרויקט <strong>${d.projectTitle || ''}</strong> לא אושרה הפעם.</p>
      <p>אל תתייאש — ישנם פרויקטים נוספים הפתוחים לבקשות.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Unfortunately, your application for project <strong>${d.projectTitle || ''}</strong> was not approved this time.</p>
      <p>Don't give up — there are other projects open for applications.</p>
    `,
  },

  meeting_requested: {
    subjectHe: '📅 בקשת פגישה',
    subjectEn: '📅 Meeting Requested',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>המנחה שלך מבקש/ת לקיים פגישה לפני קבלת החלטה על בקשתך לפרויקט <strong>${d.projectTitle || ''}</strong>.</p>
      <p>היכנס למערכת לתיאום מועד.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your supervisor would like to meet before deciding on your application for <strong>${d.projectTitle || ''}</strong>.</p>
      <p>Log in to arrange a time.</p>
    `,
  },

  meeting_proposed: {
    subjectHe: '📅 המנחה הציע/ה מועדים לפגישה',
    subjectEn: '📅 Your Supervisor Proposed Meeting Times',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>המנחה שלך הציע/ה מספר מועדים אפשריים לפגישה בנוגע לבקשתך לפרויקט <strong>${d.projectTitle || ''}</strong>:</p>
      <p>${d.slotsList || ''}</p>
      <p>היכנס/י למערכת ובחר/י את המועד המתאים לך.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your supervisor proposed the following meeting times for your application to <strong>${d.projectTitle || ''}</strong>:</p>
      <p>${d.slotsList || ''}</p>
      <p>Log in and pick the time that works for you.</p>
    `,
  },

  meeting_confirmed: {
    subjectHe: '✅ נקבעה פגישה',
    subjectEn: '✅ Meeting Confirmed',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>נקבעה פגישה בנוגע לבקשה לפרויקט <strong>${d.projectTitle || ''}</strong>, בתאריך <strong>${d.meetingTime || ''}</strong>.</p>
      ${d.calendarLink ? `<p><a href="${d.calendarLink}">לצפייה ביומן Google</a></p>` : ''}
      <p>תזכורת תישלח באפליקציה שעה לפני הפגישה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>A meeting has been confirmed for your application to <strong>${d.projectTitle || ''}</strong>, on <strong>${d.meetingTime || ''}</strong>.</p>
      ${d.calendarLink ? `<p><a href="${d.calendarLink}">View on Google Calendar</a></p>` : ''}
      <p>You'll get an in-app reminder 1 hour before the meeting.</p>
    `,
  },

  milestone_graded: {
    subjectHe: '✏️ אבן הדרך שלך קיבלה ציון',
    subjectEn: '✏️ Your Milestone Has Been Graded',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>אבן הדרך <strong>${d.milestoneTitle || ''}</strong> קיבלה ציון: <strong>${d.grade || ''}</strong>.</p>
      <p>היכנס למערכת לצפייה בפרטים המלאים.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your milestone <strong>${d.milestoneTitle || ''}</strong> has been graded: <strong>${d.grade || ''}</strong>.</p>
      <p>Log in to see the full details.</p>
    `,
  },

  milestone_approved_supervisor: {
    subjectHe: '✅ אבן דרך אושרה על ידי הרכז',
    subjectEn: '✅ Milestone Approved by the Coordinator',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הרכז אישר את אבן הדרך <strong>${d.milestoneTitle || ''}</strong>${d.studentName ? ` של ${d.studentName}` : ''}.</p>
      <p>היכנס למערכת לצפייה בפרטים המלאים.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The coordinator approved the milestone <strong>${d.milestoneTitle || ''}</strong>${d.studentName ? ` of ${d.studentName}` : ''}.</p>
      <p>Log in to see the full details.</p>
    `,
  },

  milestone_deadline_7d: {
    subjectHe: '⏰ תזכורת: 7 ימים לסיום אבן הדרך',
    subjectEn: '⏰ Reminder: 7 Days Until Milestone Deadline',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>נותרו <strong>7 ימים</strong> למסור את <strong>${d.milestoneTitle || ''}</strong>.</p>
      <p>הכן את הגשתך בזמן!</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>You have <strong>7 days</strong> left to submit <strong>${d.milestoneTitle || ''}</strong>.</p>
      <p>Make sure your submission is ready on time!</p>
    `,
  },

  milestone_deadline_1d: {
    subjectHe: '🚨 מחר הוא המועד האחרון!',
    subjectEn: '🚨 Tomorrow Is the Deadline!',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p><strong>מחר</strong> הוא המועד האחרון למסור את <strong>${d.milestoneTitle || ''}</strong>.</p>
      <p>אל תשכח להגיש!</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>Tomorrow</strong> is the final deadline for submitting <strong>${d.milestoneTitle || ''}</strong>.</p>
      <p>Don't forget to submit!</p>
    `,
  },

  milestone_overdue: {
    subjectHe: '⏰ אבן הדרך שלך באיחור',
    subjectEn: '⏰ Your Milestone Is Overdue',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>אבן הדרך <strong>${d.milestoneTitle || ''}</strong> באיחור של <strong>${d.daysLate || ''}</strong> ${d.daysLate === '1' ? 'יום' : 'ימים'}.</p>
      <p>אנא הגש/י בהקדם האפשרי כדי למנוע עיכוב נוסף בתהליך.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your milestone <strong>${d.milestoneTitle || ''}</strong> is <strong>${d.daysLate || ''}</strong> day(s) overdue.</p>
      <p>Please submit as soon as possible to avoid further delay.</p>
    `,
  },

  milestone_submission_confirmed: {
    subjectHe: '✅ ההגשה שלך התקבלה',
    subjectEn: '✅ Your Submission Was Received',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>ההגשה שלך עבור <strong>${d.milestoneTitle || ''}</strong>${d.projectTitle ? ` בפרויקט <strong>${d.projectTitle}</strong>` : ''} התקבלה בהצלחה במערכת.</p>
      <p>מייל זה הוא אישור קבלה — אין צורך לפעול בעקבותיו. המנחה/הרכז יקבלו הודעה ויבדקו את ההגשה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your submission for <strong>${d.milestoneTitle || ''}</strong>${d.projectTitle ? ` (project <strong>${d.projectTitle}</strong>)` : ''} was successfully received by the system.</p>
      <p>This email is just a receipt — no action is needed. Your supervisor/coordinator has been notified and will review it.</p>
    `,
  },

  milestone_submitted: {
    subjectHe: '📤 הגשה חדשה ממתינה לבדיקה',
    subjectEn: '📤 New Milestone Submission',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הוגשה אבן דרך חדשה: <strong>${d.milestoneTitle || ''}</strong>${d.projectTitle ? ` בפרויקט <strong>${d.projectTitle}</strong>` : ''}.</p>
      <p>היכנס למערכת לצפייה בהגשה ולמתן ציון.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>A new milestone submission is waiting for review: <strong>${d.milestoneTitle || ''}</strong>${d.projectTitle ? ` (project <strong>${d.projectTitle}</strong>)` : ''}.</p>
      <p>Log in to review the submission and enter a grade.</p>
    `,
  },

  broadcast: {
    subjectHe: '📢 הודעה כללית מהמערכת',
    subjectEn: '📢 System Broadcast',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.message || ''}</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>${d.message || ''}</p>
    `,
  },

  coordinator_message: {
    subjectHe: '📩 הודעה מרכזת הפרויקטים',
    subjectEn: '📩 Message from the Project Coordinator',
    // d.title/d.message are already HTML-escaped by escapeEmailData, so
    // turning their newlines into <br/> here can't inject markup.
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      ${d.title ? `<p><strong>${d.title}</strong></p>` : ''}
      <p>${(d.message || '').replace(/\n/g, '<br/>')}</p>
      ${d.senderName ? `<p style="color:#777">— ${d.senderName}</p>` : ''}
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      ${d.title ? `<p><strong>${d.title}</strong></p>` : ''}
      <p>${(d.message || '').replace(/\n/g, '<br/>')}</p>
      ${d.senderName ? `<p style="color:#777">— ${d.senderName}</p>` : ''}
    `,
  },

  supervisor_student_overdue: {
    subjectHe: '⏰ סטודנט/ית שלך באיחור באבן דרך',
    subjectEn: '⏰ Your student is late on a milestone',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>`,
  },

  coordinator_student_overdue: {
    subjectHe: '⏰ סטודנט/ית באיחור של יותר משבוע',
    subjectEn: '⏰ A student is more than a week late',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>`,
  },

  milestone_stuck: {
    subjectHe: '⏳ אבן דרך תקועה — נדרשת התערבות',
    subjectEn: '⏳ Milestone stuck — action needed',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>`,
  },

  milestone_stuck_reminder: {
    subjectHe: '🔔 תזכורת: אבן דרך ממתינה לטיפולך',
    subjectEn: '🔔 Reminder: a milestone is waiting on you',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>`,
  },

  new_message: {
    subjectHe: '💬 הודעה חדשה מ־',
    subjectEn: '💬 New Message from ',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>קיבלת הודעה חדשה מ<strong>${d.senderName || 'משתמש'}</strong>:</p>
      <blockquote style="border-left:3px solid #2E86FF;padding-left:12px;color:#555">
        ${d.preview || ''}
      </blockquote>
      <p>היכנס למערכת לצפייה ולמענה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>You have a new message from <strong>${d.senderName || 'a user'}</strong>:</p>
      <blockquote style="border-left:3px solid #2E86FF;padding-left:12px;color:#555">
        ${d.preview || ''}
      </blockquote>
      <p>Log in to view and reply.</p>
    `,
  },

  account_created: {
    subjectHe: '🎓 מנהל המערכת של HIT הוסיף אותך למערכת פרויקטי הגמר',
    subjectEn: '🎓 HIT\'s System Administrator Added You to the Projects & Thesis System',
    bilingual: true,
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>מנהל המערכת (system_admin) של HIT הוסיף אותך למערכת ניהול פרויקטי הגמר ועבודות התזה.</p>
      <p>אימייל: <strong>${d.email || ''}</strong><br/>
      סיסמה זמנית: <strong>${d.tempPassword || ''}</strong></p>
      <p>🌐 <a href="${WEBSITE_URL}">כניסה למערכת דרך האתר</a></p>
      ${d.appLinkIos || d.appLinkAndroid ? `
      <p>הורד את האפליקציה:<br/>
      ${d.appLinkIos ? `<a href="${d.appLinkIos}">📱 iPhone (App Store)</a><br/>` : ''}
      ${d.appLinkAndroid ? `<a href="${d.appLinkAndroid}">🤖 Android (Google Play)</a>` : ''}
      </p>` : ''}
      <p><strong>בכניסה הראשונה תתבקש להחליף את הסיסמה הזמנית — זהו שלב חובה.</strong></p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>HIT's system administrator has added you to the Final Projects and Thesis Management System.</p>
      <p>Email: <strong>${d.email || ''}</strong><br/>
      Temporary password: <strong>${d.tempPassword || ''}</strong></p>
      <p>🌐 <a href="${WEBSITE_URL}">Log in via the website</a></p>
      ${d.appLinkIos || d.appLinkAndroid ? `
      <p>Download the app:<br/>
      ${d.appLinkIos ? `<a href="${d.appLinkIos}">📱 iPhone (App Store)</a><br/>` : ''}
      ${d.appLinkAndroid ? `<a href="${d.appLinkAndroid}">🤖 Android (Google Play)</a>` : ''}
      </p>` : ''}
      <p><strong>On your first login you'll be required to change this temporary password — this step is mandatory.</strong></p>
    `,
  },

  examiner_access_link: {
    subjectHe: '🔎 הוזמנת לשמש כבוחן חיצוני',
    subjectEn: '🔎 You Have Been Invited as an External Examiner',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הוזמנת לשמש כבוחן חיצוני עבור העבודה <strong>"${d.thesisTitle || ''}"</strong>${d.studentName ? ` של ${d.studentName}` : ''}.</p>
      <p><a href="${d.link || ''}">לחץ כאן לצפייה בפרטים ולמענה</a></p>
      <p>הקישור אישי וחד-פעמי — אין צורך בהרשמה, סיסמה או חשבון במערכת. לאחר אישור ההשתתפות, תתבקש/י גם לבחור תאריכים אפשריים להגנה — הכל דרך אותו קישור, אין צורך בקישור נוסף.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>You have been invited to serve as an external examiner for <strong>"${d.thesisTitle || ''}"</strong>${d.studentName ? ` by ${d.studentName}` : ''}.</p>
      <p><a href="${d.link || ''}">Tap here to view details and respond</a></p>
      <p>This link is personal and one-time — no signup, password, or account is required. After accepting, you'll also be asked to choose your available dates for the defense — all through this same link, no separate one needed.</p>
    `,
  },

  examiner_otp_code: {
    subjectHe: '🔐 קוד אימות לגישת בוחן',
    subjectEn: '🔐 Examiner Access Verification Code',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>קוד האימות שלך לצפייה בפרטי השיפוט הוא:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>הקוד תקף ל-10 דקות. אם לא ביקשת קוד זה, ניתן להתעלם מהודעה זו.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your verification code to view the review details is:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>This code expires in 10 minutes. If you did not request it, you can safely ignore this email.</p>
    `,
  },

  defense_dates_requested: {
    subjectHe: '📅 נדרשת בחירת תאריכים להגנה',
    subjectEn: '📅 Defense date selection required',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>שובצת כבוחן/ת בהגנה. יש להיכנס לקישור השיפוט שקיבלת ולבחור תאריכים אפשריים להגנה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>You have been assigned as a defense examiner. Please open your review link and submit your available defense dates.</p>
    `,
  },

  // Coordinator-picks defense (defenseScheduling.ts): the supervisor picks
  // dates too, and the administrative coordinator decides.
  defense_dates_requested_supervisor: {
    subjectHe: '📅 נדרשת בחירת 3 מועדים להגנה',
    subjectEn: '📅 Pick 3 dates for the defense',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>שובצו בוחנים להגנת הפרויקט שבהנחייתך. יש להיכנס למערכת ולבחור 3 תאריכים שבהם את/ה פנוי/ה.</p>
      <p>אם כולם יבחרו באותו תאריך הוא ייקבע אוטומטית; אחרת הרכזת האדמיניסטרטיבית תקבע את המועד מתוך הבחירות של הבוחנים ושלך.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Examiners were assigned to your project's defense. Please sign in and pick 3 dates you are available.</p>
      <p>If everyone picks the same date it is set automatically; otherwise the administrative coordinator sets the date from the examiners' picks and yours.</p>
    `,
  },

  defense_date_coordinator: {
    subjectHe: '📅 נדרשת קביעת מועד הגנה',
    subjectEn: '📅 Set the defense date',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      ${d.sharedDates
        ? `<p>הבוחנים והמנחה בחרו כולם בתאריכים <strong>${d.sharedDates}</strong> להגנת ${d.students || 'הסטודנט/ית'}.</p>
      <p>יש להיכנס ללשונית ההגנות, לבחור אחד מהתאריכים האלה ולקבוע שעה ומקום.</p>`
        : `<p>הבוחנים והמנחה בחרו 3 מועדים כל אחד להגנת ${d.students || 'הסטודנט/ית'}, ואין תאריך שכולם בחרו בו.</p>
      <p>יש להיכנס ללשונית ההגנות ולקבוע את התאריך והשעה.</p>`}
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      ${d.sharedDates
        ? `<p>The examiners and the supervisor all picked <strong>${d.sharedDates}</strong> for ${d.students || "the student's"} defense.</p>
      <p>Please open the Defenses tab, choose one of these dates and set the time and place.</p>`
        : `<p>The examiners and the supervisor each picked 3 dates for ${d.students || "the student's"} defense, and no date was picked by all of them.</p>
      <p>Please open the Defenses tab and set the date and time.</p>`}
    `,
  },

  defense_logistics_coordinator: {
    subjectHe: '📅 נקבע מועד הגנה — יש לקבוע שעה ומקום',
    subjectEn: '📅 Defense date set — set the time and place',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הבוחנים והמנחה בחרו כולם בתאריך <strong>${d.date || ''}</strong> להגנת ${d.students || 'הסטודנט/ית'}, והמועד נקבע אוטומטית.</p>
      <p>יש להיכנס ללשונית ההגנות ולקבוע את השעה, המקום ואופן ההגנה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The examiners and the supervisor all picked <strong>${d.date || ''}</strong> for ${d.students || "the student's"} defense, so the date was set automatically.</p>
      <p>Please open the Defenses tab and set the time, place and format.</p>
    `,
  },

  defense_date_matched: {
    subjectHe: '✅ נקבע מועד הגנה',
    subjectEn: '✅ Defense date set',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>נקבע מועד הגנה בתאריך <strong>${d.date || ''}</strong>.</p>
      <p>השעה, החדר והבניין ייקבעו בהמשך על ידי הרכז.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>A defense date has been set: <strong>${d.date || ''}</strong>.</p>
      <p>Time, room, and building will follow from the coordinator.</p>
    `,
  },

  defense_day_access_link: {
    subjectHe: '🔑 קישור גישה ליום ההגנה',
    subjectEn: '🔑 Your defense-day access link',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>קישור זה יעניק לך גישה לאפליקציה ביום ההגנה בלבד — <strong>${d.date || ''}</strong>, עד חצות.</p>
      <p><a href="${d.link || ''}">לחץ כאן לגישה ביום ההגנה</a></p>
      <p>לאחר חצות הקישור לא יהיה תקף. אם לא הספקת להתחבר, פנה לרכז הפקולטה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>This link grants app access only on the day of the defense — <strong>${d.date || ''}</strong>, until midnight.</p>
      <p><a href="${d.link || ''}">Tap here for defense-day access</a></p>
      <p>After midnight this link stops working. If you missed the window, contact the faculty coordinator.</p>
    `,
  },

  // Sent to external examiners (no in-app inbox) whenever staff set or edit
  // a defense's format/time/place — see coordinatorController.ts's assignDefense.
  defense_logistics_updated: {
    subjectHe: '📍 פרטי ההגנה עודכנו',
    subjectEn: '📍 Defense details updated',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>פרטי ההגנה עודכנו: <strong>${d.date || ''}</strong> בשעה <strong>${d.time || ''}</strong>.</p>
      <p>${d.details || ''}</p>
      ${d.link ? `<p><a href="${d.link}">הצטרפות לפגישת Zoom</a></p>` : ''}
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The defense details were updated: <strong>${d.date || ''}</strong> at <strong>${d.time || ''}</strong>.</p>
      <p>${d.details || ''}</p>
      ${d.link ? `<p><a href="${d.link}">Join the Zoom meeting</a></p>` : ''}
    `,
  },

  totp_recovery_code: {
    subjectHe: '🔑 קוד שחזור לאימות דו-שלבי',
    subjectEn: '🔑 Two-Factor Recovery Code',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>קיבלנו בקשה לאיפוס האימות הדו-שלבי בחשבונך. קוד האימות שלך הוא:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>הקוד תקף ל-10 דקות. אם לא ביקשת זאת, התעלם מהודעה זו — האימות הדו-שלבי בחשבונך לא ישתנה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>We received a request to reset two-factor authentication on your account. Your recovery code is:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>This code expires in 10 minutes. If you didn't request this, ignore this email — your 2FA setup will not change.</p>
    `,
  },

  biometric_setup_code: {
    subjectHe: '🔑 קוד אימות להפעלת כניסה ביומטרית',
    subjectEn: '🔑 Biometric login verification code',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>קיבלנו בקשה להפעיל כניסה ביומטרית (זיהוי פנים / טביעת אצבע) במכשיר שלך. קוד האימות שלך הוא:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>הקוד תקף ל-10 דקות. אם לא ביקשת זאת, התעלם מהודעה זו — שום דבר בחשבונך לא ישתנה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>We received a request to enable biometric login (Face ID / fingerprint) on your device. Your verification code is:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>This code expires in 10 minutes. If you didn't request this, ignore this email — nothing on your account will change.</p>
    `,
  },

  extra_email_verify_code: {
    subjectHe: '🔑 קוד אימות להוספת כתובת אימייל',
    subjectEn: '🔑 Verification code for adding an email',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>התבקשה הוספה של כתובת זו כאימייל נוסף לחשבון ${d.loginEmail || ''} במערכת ניהול הפרויקטים והתזות. קוד האימות הוא:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>הקוד תקף ל-10 דקות. אם לא ביקשת זאת, התעלם מהודעה זו — הכתובת לא תתווסף.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Someone asked to add this address as an extra email of the account ${d.loginEmail || ''} in the Projects &amp; Thesis Management System. The verification code is:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0">${d.code || ''}</p>
      <p>This code expires in 10 minutes. If you didn't ask for this, ignore this email — the address won't be added.</p>
    `,
  },

  login_security_alert: {
    subjectHe: '⚠️ ניסיונות התחברות כושלים בחשבונך',
    subjectEn: '⚠️ Repeated failed login attempts on your account',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>זיהינו 3 ניסיונות התחברות כושלים בחשבונך (<strong>${d.email || ''}</strong>):</p>
      <ul>
        <li>מתי: ${d.dateTime || ''}</li>
        <li>כתובת IP: ${d.ip || ''}</li>
        ${d.location ? `<li>מיקום משוער: ${d.location}</li>` : ''}
      </ul>
      <p>מסיבות אבטחה השבתנו זמנית את האפשרות להתחבר לחשבון. אנא ציין האם זה היה אתה:</p>
      <p><a href="${d.link || ''}">לחץ כאן לענות</a></p>
      <p>אם זה היית אתה, נשלח לך סיסמה זמנית להתחברות. אם לא, נתרה במנהל המערכת ונשאיר את החשבון מושבת.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>We detected 3 failed login attempts on your account (<strong>${d.email || ''}</strong>):</p>
      <ul>
        <li>When: ${d.dateTime || ''}</li>
        <li>IP address: ${d.ip || ''}</li>
        ${d.location ? `<li>Approximate location: ${d.location}</li>` : ''}
      </ul>
      <p>For security, we've temporarily disabled sign-in on this account. Please tell us whether this was you:</p>
      <p><a href="${d.link || ''}">Tap here to respond</a></p>
      <p>If it was you, we'll send a temporary password to log in with. If not, we'll alert a system administrator and keep the account disabled.</p>
    `,
  },

  temp_password_issued: {
    subjectHe: '🔑 סיסמה זמנית לחשבונך',
    subjectEn: '🔑 Temporary password for your account',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>כפי שביקשת, הפעלנו מחדש את חשבונך עם סיסמה זמנית:</p>
      <p style="font-size:20px;font-weight:bold;letter-spacing:2px;text-align:center;margin:20px 0">${d.tempPassword || ''}</p>
      <p>התחבר עם הסיסמה הזו — תתבקש מיד לבחור סיסמה חדשה, ולא ניתן יהיה להמשיך להשתמש באפליקציה לפני כן.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>As requested, we've re-enabled your account with a temporary password:</p>
      <p style="font-size:20px;font-weight:bold;letter-spacing:2px;text-align:center;margin:20px 0">${d.tempPassword || ''}</p>
      <p>Log in with this password — you'll be required to choose a new one immediately, and won't be able to use the app until you do.</p>
    `,
  },

  suspicious_login_admin_alert: {
    subjectHe: '🚨 ניסיון התחברות חשוד — נדרשת תשומת לב',
    subjectEn: '🚨 Suspicious login attempt — needs attention',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>בעל חשבון דיווח שניסיון התחברות שזוהה לחשבונו <strong>לא</strong> בוצע על ידו. פרטי הניסיון:</p>
      <ul>
        <li>כתובת אימייל שנוסתה: ${d.attemptedEmail || ''}</li>
        <li>מתי: ${d.dateTime || ''}</li>
        <li>כתובת IP: ${d.ip || ''}</li>
        ${d.location ? `<li>מיקום משוער: ${d.location}</li>` : ''}
      </ul>
      <p>החשבון נותר מושבת עד לבדיקה ידנית. היכנס לפאנל הניהול לפרטים נוספים ולשחזור הגישה במידת הצורך.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>An account owner reported that a detected login attempt was <strong>not</strong> them. Attempt details:</p>
      <ul>
        <li>Email attempted: ${d.attemptedEmail || ''}</li>
        <li>When: ${d.dateTime || ''}</li>
        <li>IP address: ${d.ip || ''}</li>
        ${d.location ? `<li>Approximate location: ${d.location}</li>` : ''}
      </ul>
      <p>The account remains disabled pending manual review. Open the admin panel for further detail and to restore access if needed.</p>
    `,
  },

  ai_credit_empty: {
    subjectHe: '💳 נגמר הקרדיט של ה-AI במערכת',
    subjectEn: '💳 The System\'s AI Credit Has Run Out',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>נגמר הקרדיט בחשבון ה-AI, ולכן המלצות ה-AI למנחים, עוזר ה-AI וניתוח התקלות אינם פועלים כרגע. שאר המערכת פועלת כרגיל.</p>
      <p><a href="${d.creditUrl || ''}">להוספת קרדיט</a></p>
      <p>לאחר ההוספה, לחצו "בדיקה עכשיו" בהודעה שבעמוד הבית של מנהל המערכת.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The AI account has run out of credit, so AI suggestions for supervisors, the AI assistant and error analysis are not working right now. The rest of the system works as usual.</p>
      <p><a href="${d.creditUrl || ''}">Add credit</a></p>
      <p>After adding it, press "Check now" in the notice on the system admin's home page.</p>
    `,
  },

  system_error_admin_alert: {
    subjectHe: '⚠️ תקלת מערכת דורשת תשומת לב',
    subjectEn: '⚠️ A system error needs attention',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>המערכת (${d.platformLabel || ''}) דיווחה על תקלה מסוג <strong>${d.kindLabel || ''}</strong>:</p>
      <ul>
        <li>הודעה: ${d.message || ''}</li>
        ${d.route ? `<li>מסך/עמוד: ${d.route}</li>` : ''}
        <li>מספר הופעות: ${d.count || '1'}</li>
        <li>הופעה אחרונה: ${d.lastSeen || ''}</li>
      </ul>
      <p>היכנס לפאנל הניהול, כרטיסיית "תקינות המערכת", לפרטים נוספים.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The system (${d.platformLabel || ''}) reported a <strong>${d.kindLabel || ''}</strong> error:</p>
      <ul>
        <li>Message: ${d.message || ''}</li>
        ${d.route ? `<li>Screen/page: ${d.route}</li>` : ''}
        <li>Occurrences: ${d.count || '1'}</li>
        <li>Last seen: ${d.lastSeen || ''}</li>
      </ul>
      <p>Open the admin panel's "System Health" card for more detail.</p>
    `,
  },

  two_factor_enforcement_notice: {
    // graceDays / whoHe / whoEn come from twoFactorEnforcementController.ts —
    // the grace period and audience the admin actually chose (this used to
    // say "7 days" and "every user" no matter what was selected).
    subjectHe: (d) => `🔐 אימות דו-שלבי יהפוך לחובה בעוד ${d.graceDays === '1' ? 'יום אחד' : `${d.graceDays || '7'} ימים`}`,
    subjectEn: (d) => `🔐 Two-Factor Authentication Becomes Mandatory in ${d.graceDays === '1' ? '1 Day' : `${d.graceDays || '7'} Days`}`,
    bilingual: true,
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p><strong>החל מתאריך ${d.deadlineDate || ''}, המערכת תחייב אימות דו-שלבי (2FA) ${d.whoHe || 'עבור כל המשתמשים'}.</strong></p>
      <p>מומלץ להגדיר זאת כבר עכשיו, לפני שהדבר יהפוך לחובה, כדי להימנע מהפרעה בגישה לחשבונך.</p>
      <p><strong>איך להפעיל אימות דו-שלבי:</strong></p>
      <ol>
        <li>היכנסו למערכת ופתחו את מסך "אימות דו-שלבי" (<a href="${WEBSITE_URL}/setup-2fa">לחצו כאן</a>).</li>
        <li>סרקו את קוד ה-QR המוצג באמצעות אפליקציית Google Authenticator (או כל אפליקציית אימות תואמת אחרת).</li>
        <li>הזינו את הקוד בן 6 הספרות המופיע באפליקציה כדי לאשר.</li>
      </ol>
      <p>זהו — בכניסות הבאות תתבקשו להזין קוד מהאפליקציה לצד הסיסמה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>Starting ${d.deadlineDate || ''}, the system will require two-factor authentication (2FA) for ${d.whoEn || 'every user'}.</strong></p>
      <p>We recommend setting it up now, before it becomes mandatory, to avoid any interruption accessing your account.</p>
      <p><strong>How to enable two-factor authentication:</strong></p>
      <ol>
        <li>Log in and open the "Two-Factor Authentication" screen (<a href="${WEBSITE_URL}/setup-2fa">click here</a>).</li>
        <li>Scan the QR code shown using the Google Authenticator app (or any compatible authenticator app).</li>
        <li>Enter the 6-digit code shown in the app to confirm.</li>
      </ol>
      <p>That's it — on future logins you'll be asked for a code from the app alongside your password.</p>
    `,
  },

  final_report_ready: {
    subjectHe: '🎓 הדוח המסכם שלך מוכן',
    subjectEn: '🎓 Your Final Report Is Ready',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>הציון הסופי שלך עבור <strong>"${d.projectTitle || ''}"</strong> אושר. הדוח המסכם — פרטיך, אבני הדרך, הציונים והציון הסופי — זמין לצפייה ולהדפסה בקישור הבא:</p>
      <p><a href="${d.link || ''}">לצפייה בדוח המסכם</a></p>
      <p>הקישור מיועד לצפייה בדוח בלבד ואינו מאפשר כניסה למערכת. הקישור אישי — אין להעבירו לאחרים.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>Your final grade for <strong>"${d.projectTitle || ''}"</strong> has been approved. Your final report — your details, milestones, grades and final grade — is available to view and print here:</p>
      <p><a href="${d.link || ''}">View your final report</a></p>
      <p>This link only shows the report — it cannot be used to sign in to the system. It is personal; please don't share it.</p>
    `,
  },

  seminar_date_set: {
    subjectHe: (d) => (d.rescheduled ? '📅 מועד הסמינר שלך עודכן' : '📅 נקבע מועד לסמינר שלך'),
    subjectEn: (d) => (d.rescheduled ? '📅 Your seminar date changed' : '📅 Your seminar date was set'),
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.rescheduled ? 'מועד ' : 'נקבע מועד ל'}<strong>${d.milestoneTitle || 'סמינר'}</strong>${d.rescheduled ? ' עודכן' : ''}:</p>
      <p><strong>${d.date || ''}</strong> בשעה <strong>${d.time || ''}</strong>${d.location ? `, ${d.location}` : ''}.</p>
      ${d.note ? `<p>${d.note}</p>` : ''}
      <p>אם המועד אינו מתאים, ניתן לפנות לרכזת האדמיניסטרטיבית דרך מסך אבני הדרך במערכת.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>The date of <strong>${d.milestoneTitle || 'your seminar'}</strong> ${d.rescheduled ? 'changed' : 'was set'}:</p>
      <p><strong>${d.date || ''}</strong> at <strong>${d.time || ''}</strong>${d.location ? `, ${d.location}` : ''}.</p>
      ${d.note ? `<p>${d.note}</p>` : ''}
      <p>If this date doesn't work for you, you can contact the administrative coordinator from the milestones screen.</p>
    `,
  },

  seminar_staff_notice: {
    subjectHe: (d) => `📅 ${d.subject || 'עדכון סמינר'}`,
    subjectEn: (d) => `📅 ${d.subject || 'Seminar update'}`,
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p>${d.message || ''}</p>
      <table style="border-collapse:collapse;margin:8px 0">
        <tr><td style="padding:2px 12px 2px 0;color:#555">סטודנט/ית:</td><td><strong>${d.studentName || ''}</strong></td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#555">מנחה:</td><td>${d.supervisorName || ''}</td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#555">נושא:</td><td>${d.projectTitle || ''}</td></tr>
        ${d.date ? `<tr><td style="padding:2px 12px 2px 0;color:#555">מועד:</td><td><strong>${d.date}</strong> בשעה <strong>${d.time || ''}</strong>${d.location ? `, ${d.location}` : ''}</td></tr>` : ''}
      </table>
      ${d.note ? `<p>${d.note}</p>` : ''}
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p>${d.message || ''}</p>
      <table style="border-collapse:collapse;margin:8px 0">
        <tr><td style="padding:2px 12px 2px 0;color:#555">Student:</td><td><strong>${d.studentName || ''}</strong></td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#555">Supervisor:</td><td>${d.supervisorName || ''}</td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#555">Topic:</td><td>${d.projectTitle || ''}</td></tr>
        ${d.date ? `<tr><td style="padding:2px 12px 2px 0;color:#555">When:</td><td><strong>${d.date}</strong> at <strong>${d.time || ''}</strong>${d.location ? `, ${d.location}` : ''}</td></tr>` : ''}
      </table>
      ${d.note ? `<p>${d.note}</p>` : ''}
    `,
  },

  seminar_not_performed: {
    subjectHe: '📅 הסמינר לא התקיים — ייקבע מועד חדש',
    subjectEn: '📅 Seminar not performed — a new date will be set',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p><strong>${d.milestoneTitle || 'הסמינר'}</strong> סומן כלא בוצע במועד ${d.date || ''}.</p>
      ${d.note ? `<p>הערת הרכזת: ${d.note}</p>` : ''}
      <p>הרכזת האדמיניסטרטיבית תקבע מועד חדש ותישלח אליך הודעה.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>${d.milestoneTitle || 'Your seminar'}</strong> was marked as not performed on ${d.date || ''}.</p>
      ${d.note ? `<p>Coordinator's note: ${d.note}</p>` : ''}
      <p>The administrative coordinator will set a new date and you'll be notified.</p>
    `,
  },

  seminar_contact_request: {
    subjectHe: '✉️ פנייה מסטודנט/ית בנוגע למועד סמינר',
    subjectEn: '✉️ Student message about a seminar date',
    bodyHe: (d) => `
      <p>שלום ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> פנה/תה בנוגע ל<strong>${d.milestoneTitle || 'סמינר'}</strong>:</p>
      <blockquote>${d.message || ''}</blockquote>
      <p>הפנייה מופיעה במערכת בלשונית הסמינרים, ליד מועד הסמינר.</p>
    `,
    bodyEn: (d) => `
      <p>Hello ${d.name || ''},</p>
      <p><strong>${d.studentName || ''}</strong> wrote about <strong>${d.milestoneTitle || 'a seminar'}</strong>:</p>
      <blockquote>${d.message || ''}</blockquote>
      <p>The message is shown on the Seminars tab, next to the seminar date.</p>
    `,
  },

  // d.items: one update per line, "title — text" (escaped like every other
  // field, so splitting it into list items can't inject markup).
  email_digest: {
    subjectHe: (d) => `📬 סיכום יומי — ${d.count || ''} עדכונים`,
    subjectEn: (d) => `📬 Daily summary — ${d.count || ''} updates`,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>אלה העדכונים שהגיעו אליך מאז הסיכום הקודם:</p><ul>${(d.items || '').split('\n').filter(Boolean).map((line) => `<li style="margin-bottom:8px;">${line}</li>`).join('')}</ul><p style="color:#6B7A99;font-size:12px;">אפשר לשנות את הגדרות ההתראות בעמוד ההתראות באתר או באפליקציה.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>Here are your updates since the last summary:</p><ul>${(d.items || '').split('\n').filter(Boolean).map((line) => `<li style="margin-bottom:8px;">${line}</li>`).join('')}</ul><p style="color:#6B7A99;font-size:12px;">You can change your notification settings on the Notifications page on the website or in the app.</p>`,
  },
  supervisor_reminder: {
    subjectHe: (d) => `⏰ תזכורת מהמנחה: ${d.milestoneTitle || ''}`,
    subjectEn: (d) => `⏰ Reminder from your supervisor: ${d.milestoneTitle || ''}`,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>המנחה שלך מזכיר/ה שמועד ההגשה של <strong>${d.milestoneTitle || ''}</strong> הוא ${d.dueDate || ''}.</p>${d.note ? `<p>הערת המנחה: ${d.note}</p>` : ''}`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>Your supervisor reminds you that <strong>${d.milestoneTitle || ''}</strong> is due on ${d.dueDate || ''}.</p>${d.note ? `<p>Supervisor's note: ${d.note}</p>` : ''}`,
  },
  thesis_exam_update: {
    subjectHe: (d) => d.subject || '🎓 בחינת תזה',
    subjectEn: (d) => d.subject || '🎓 Thesis exam',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>${d.link ? `<p><a href="${d.link}">${d.linkLabel || 'מעבר למערכת'}</a></p>` : ''}`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>${d.link ? `<p><a href="${d.link}">${d.linkLabel || 'Open the system'}</a></p>` : ''}`,
  },
  final_grade_approval_due: {
    subjectHe: (d) => `✅ ציון סופי ממתין לאישורך${d.projectTitle ? ` — ${d.projectTitle}` : ''}`,
    subjectEn: (d) => `✅ Final grade awaiting your approval${d.projectTitle ? ` — ${d.projectTitle}` : ''}`,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.detail || ''}</p>${d.projectTitle ? `<p>פרויקט: <strong>${d.projectTitle}</strong>${d.milestoneTitle ? ` · ${d.milestoneTitle}` : ''}</p>` : ''}<p>הציון ייסגר רק לאחר אישורך. יש להיכנס למערכת, ללשונית אישורי הציונים, כדי לאשר.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.detail || ''}</p>${d.projectTitle ? `<p>Project: <strong>${d.projectTitle}</strong>${d.milestoneTitle ? ` · ${d.milestoneTitle}` : ''}</p>` : ''}<p>The grade is only finalized once you approve it. Log in and open the grade approvals tab to approve.</p>`,
  },
  signup_request_waiting: {
    subjectHe: '🆕 בקשות הרשמה ממתינות לאישורך',
    subjectEn: '🆕 Signup Requests Waiting for You',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p><p>לפני אישור יש לבדוק כל סטודנט/ית ברשומות של HIT.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p><p>Check each student in HIT's records before approving.</p>`,
  },

  signup_request_approved: {
    subjectHe: '✅ ההרשמה שלך אושרה',
    subjectEn: 'Your Signup Was Approved',
    bilingual: true,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>ההרשמה שלך למערכת אושרה. אפשר <a href="${d.link || ''}">להתחבר</a> עם הפרטים שבחרת בהרשמה.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>Your signup was approved. You can now <a href="${d.link || ''}">sign in</a> with the details you chose.</p>`,
  },

  signup_request_rejected: {
    subjectHe: 'בקשת ההרשמה שלך לא אושרה',
    subjectEn: 'Your Signup Request Was Not Approved',
    bilingual: true,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>בקשת ההרשמה שלך לא אושרה.</p><p>הסיבה: ${d.reason || ''}</p><p>אם נפלה טעות בפרטים, אפשר להירשם שוב עם הפרטים הנכונים או לפנות לרכז/ת המנהלי/ת של התוכנית.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>Your signup request was not approved.</p><p>Reason: ${d.reason || ''}</p><p>If some details were wrong, sign up again with the correct ones or contact your program's administrative coordinator.</p>`,
  },

  signup_request_expired: {
    subjectHe: 'תוקף בקשת ההרשמה שלך פג',
    subjectEn: 'Your Signup Request Expired',
    bilingual: true,
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>לא התקבלה החלטה בבקשת ההרשמה שלך במשך 30 יום ותוקפה פג. אפשר להירשם שוב, ומומלץ לפנות גם לרכז/ת המנהלי/ת של התוכנית.</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>Your signup request had no decision for 30 days and expired. You can sign up again; we suggest also contacting your program's administrative coordinator.</p>`,
  },

  general: {
    subjectHe: '🔔 עדכון מהמערכת',
    subjectEn: '🔔 System Update',
    bodyHe: (d) => `<p>שלום ${d.name || ''},</p><p>${d.message || ''}</p>`,
    bodyEn: (d) => `<p>Hello ${d.name || ''},</p><p>${d.message || ''}</p>`,
  },
};

export function buildEmailHtml(
  type: NotificationType,
  lang: 'he' | 'en',
  data: Record<string, string>
): { subject: string; html: string } {
  const template = EMAIL_TEMPLATES[type] ?? EMAIL_TEMPLATES.general;
  const isHe     = lang === 'he';
  const dir      = isHe ? 'rtl' : 'ltr';
  const safeData = escapeEmailData(data);

  // Bilingual templates (currently just account_created) send both
  // languages in one email — the recipient hasn't set an in-app language
  // preference yet at account-creation time, so there's no single language
  // to reliably pick. `lang` still picks header/footer/dir for the overall
  // document and which language section reads first.
  // Subjects are plain text (not HTML), so they get the raw data.
  const subjectHe = typeof template.subjectHe === 'function' ? template.subjectHe(data) : template.subjectHe;
  const subjectEn = typeof template.subjectEn === 'function' ? template.subjectEn(data) : template.subjectEn;
  const subject = template.bilingual
    ? `${subjectHe} / ${subjectEn}`
    : (isHe ? subjectHe : subjectEn);

  const templateBody = template.bilingual
    ? `
      <div dir="rtl" style="text-align:right;">${template.bodyHe(safeData)}</div>
      <hr style="border:none; border-top:1px solid #E3E8F2; margin:24px 0;" />
      <div dir="ltr" style="text-align:left;">${template.bodyEn(safeData)}</div>
    `
    : (isHe ? template.bodyHe(safeData) : template.bodyEn(safeData));

  // A real "go see it" link at the very bottom of the message, for whichever
  // channels notify.ts's resolveNotificationLinks found a destination for
  // (webLink/appLink land in `data` only via notifyUser — a template sent
  // through some other path, e.g. examiner_access_link's own bespoke `d.link`,
  // simply won't have either key set, so no footer is added on top of that
  // template's own action link). Not escaped through escapeEmailData — these
  // are server-generated URLs, never another user's free text.
  const linkFooter = (data.webLink || data.appLink) ? `
    <hr style="border:none; border-top:1px solid #E3E8F2; margin:24px 0;" />
    ${data.webLink ? `<p style="margin:4px 0;">${isHe ? 'לצפייה באתר, ' : 'To view on the website, '}<a href="${data.webLink}">${isHe ? 'לחצו כאן' : 'click here'}</a></p>` : ''}
    ${data.appLink ? `<p style="margin:4px 0;">${isHe ? 'לצפייה באפליקציה, ' : 'To view in the app, '}<a href="${data.appLink}">${isHe ? 'לחצו כאן' : 'click here'}</a></p>` : ''}
  ` : '';
  const body = `${templateBody}${linkFooter}`;

  const html = `
    <!DOCTYPE html>
    <html dir="${dir}" lang="${lang}">
    <head>
      <meta charset="UTF-8"/>
      <style>
        body { font-family: Arial, sans-serif; background:#F0F4FF; margin:0; padding:0; }
        .wrapper { max-width:560px; margin:32px auto; background:#fff;
                   border-radius:16px; overflow:hidden;
                   box-shadow:0 4px 24px rgba(0,0,0,0.07); }
        .header  { background:#2E86FF; padding:24px 32px; text-align:center; }
        .header h1 { color:#fff; margin:0; font-size:20px; }
        .body    { padding:28px 32px; color:#333; line-height:1.7; direction:${dir}; }
        .footer  { background:#F0F4FF; padding:14px 32px;
                   text-align:center; font-size:11px; color:#9BA8C0; }
      </style>
    </head>
    <body>
      <div class="wrapper">
        <div class="header">
          <h1>${template.bilingual ? 'מערכת ניהול פרויקטים / Project Management System' : (isHe ? 'מערכת ניהול פרויקטים' : 'Project Management System')}</h1>
        </div>
        <div class="body">${body}</div>
        <div class="footer">
          ${template.bilingual
            ? 'הודעה זו נשלחה אוטומטית — אין להשיב על מייל זה. / This is an automated message — please do not reply to this email.'
            : (isHe
                ? 'הודעה זו נשלחה אוטומטית — אין להשיב על מייל זה.'
                : 'This is an automated message — please do not reply to this email.')}
        </div>
      </div>
    </body>
    </html>
  `;

  return { subject, html };
}