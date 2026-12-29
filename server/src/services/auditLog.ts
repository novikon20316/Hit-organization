// src/services/auditLog.ts
//
// Cross-cutting audit trail for privilege- and process-sensitive actions:
// role changes, grade entry/changes, milestone approve/reject, deadline
// overrides, and template proposal approve/reject. Writes to the `auditLog`
// Firestore collection (rules already restrict reads to coordinator/
// faculty_admin/program_head/grad_school_head/system_admin — see
// mobile/firestore.rules — this is the first real writer of that collection).
//
// Logging must never block or fail the action it's recording — call this
// AFTER the primary write has committed, and never let a logging failure
// propagate to the caller.

import { db } from '../config/firebase.js';
import admin from 'firebase-admin';

export type AuditAction =
  | 'login'
  | 'student_idea_accepted'
  | 'logout'
  | 'role_changed'
  | 'grade_entered'
  | 'grade_changed'
  | 'milestone_approved'
  | 'milestone_rejected'
  | 'deadline_overridden'
  | 'milestone_status_overridden'
  | 'template_proposal_approved'
  | 'template_proposal_rejected'
  | 'final_grade_approved'
  | 'final_grade_rejected'
  | 'grade_approval_reverted'
  | 'workflow_template_approved'
  | 'workflow_template_rejected'
  | 'workflow_template_deleted'
  | 'workflow_template_duplicated'
  | 'workflow_template_proposal_updated'
  | 'workflow_template_retroactively_applied'
  | 'examiner_assigned'
  | 'examiner_removed'
  | 'examiner_access_granted'
  | 'examiner_document_viewed'
  | 'examiner_dates_submitted'
  // External examiner accepted/declined via the server endpoints that
  // replaced the client Firestore writes (L13).
  | 'examiner_token_accepted'
  | 'examiner_token_declined'
  | 'clock_paused'
  | 'clock_resumed'
  | 'track_changed'
  | 'exceptional_action_requested'
  | 'exceptional_action_approved'
  | 'exceptional_action_rejected'
  | 'examiner_approval_requested'
  | 'examiner_approval_decided'
  | 'revision_decision_recorded'
  | 'next_examiner_promoted'
  | 'examiner_reminder_sent'
  | 'bulk_permissions_granted'
  | 'academic_year_updated'
  | 'completed_courses_updated_by_admin'
  | 'completed_courses_updated_by_staff'
  | 'audit_log_entries_deleted'
  | 'audit_log_purged'
  | 'login_failed'
  | 'permission_denied'
  | 'password_reset_by_admin'
  | 'two_factor_reset'
  | 'login_lockout_lifted_by_admin'
  | 'project_erasure_requested'
  | 'project_erasure_approved'
  | 'project_erasure_rejected'
  | 'project_erased_directly'
  | 'project_restored'
  | 'project_supervisor_reassigned'
  // system_admin combining two accounts of the same person into one — see
  // services/userMerge.ts.
  | 'users_merged'
  // Three-rubric final-grade workflow (data_science, or any faculty whose
  // template configures finalGradeComponents) — see supervisorController.ts's
  // decideFinalGrade, gradSchoolHeadController.ts's decideGradeOverride, and
  // projectController.ts's submitSupervisorEvaluation/submitExaminerEvaluation.
  | 'supervisor_evaluation_submitted'
  | 'examiner_evaluation_submitted'
  | 'final_grade_approved_by_supervisor'
  | 'final_grade_override_proposed'
  | 'grade_override_approved'
  | 'grade_override_rejected'
  // Staff signature on a finished evaluation form — see formSignoffs.ts.
  | 'form_signature_added'
  // Student thesis/project track assignment (see services/studentTrack.ts) —
  // distinct from 'track_changed' above, which is trackChange.ts's
  // already-enrolled-project switch.
  | 'student_track_chosen'
  | 'student_specialization_set'
  | 'student_gender_set'
  // Signup refused: ID on the roster, but the typed name didn't match it
  // (services/studentNameMatch.ts) — a possible attempt to register as
  // someone else.
  | 'signup_name_mismatch'
  // A student imported part-way through their project was placed into it at
  // first signup (services/importedStudentPlacement.ts), or placement failed.
  | 'imported_student_placed'
  | 'placeholder_student_created'
  | 'placeholder_staff_created'
  | 'placeholder_student_claimed'
  | 'user_details_confirmed'
  | 'imported_project_created'
  | 'imported_student_placement_failed'
  | 'imported_student_waiting_for_supervisor'
  | 'imported_student_placement_skipped'
  | 'pending_supervisor_linked'
  // Staff entered/changed the grade of a milestone the student had finished
  // before being brought into the system (importedAsDone).
  | 'imported_milestone_grade_set'
  | 'milestone_staff_files_uploaded'
  // Staff revoked a student's final report link(s) and sent a fresh one
  // (services/finalReport.ts's revokeAndReissueFinalReportLinks).
  | 'final_report_link_revoked'
  | 'thesis_closing_form_submitted'
  // Students not on the approved list (services/signupRequests.ts).
  | 'signup_request_submitted'
  | 'signup_request_approved'
  | 'signup_request_rejected'
  | 'signup_approval_settings_changed'
  // A supervisor's academic title / rank edited (services/staffRankEdit.ts).
  | 'staff_rank_changed'
  // Project records downloaded as Excel (projectRecordsController.ts).
  | 'project_records_exported'
  | 'student_thesis_eligibility_set'
  | 'student_track_overridden_by_admin'
  // Kept only so past entries stay typed: "sign in as another user" was
  // removed for good on 2026-10-29 and nothing writes this any more.
  | 'impersonation_started'
  // WorkflowMilestoneSpec.preGradeSignoffs — independent, parallel signoffs
  // unlocked at student-submission time (see services/parallelSignoffs.ts
  // and parallelSignoffController.ts), distinct from the sequential
  // committee chain's 'milestone_approved'/'milestone_rejected'.
  | 'committee_chair_decision_recorded'
  // Seminar milestones — see services/seminarScheduling.ts.
  | 'seminar_date_set'
  | 'seminar_performed'
  | 'seminar_not_performed'
  // CS thesis exam steps — see services/thesisExam.ts.
  | 'thesis_exam_step'
  | 'examiner_one_signoff_recorded'
  // "Standard supervisor" eligibility per degree category (see
  // adminController.ts's setStandardSupervisorFlag).
  | 'standard_supervisor_flag_set'
  // system_admin-only break-glass corrections to the otherwise-immutable
  // permanent project record (see services/projectRecords.ts/
  // projectRecordsController.ts) — every one of these is the exception to
  // that collection's own "nobody can ever edit this" design, so each is
  // logged here with the full before/after, on top of the edit's own
  // in-place trail (editHistory/deletedAt) on the record entry itself.
  | 'project_record_entry_edited'
  | 'project_record_entry_deleted'
  | 'project_record_entry_restored'
  | 'project_record_number_changed'
  // An administrative coordinator sent a relayed committee decision back to
  // the committee or the supervisor instead of passing it on to the student
  // (see relayTaskController.ts's resolveRelayTask).
  | 'relay_decision_returned'
  // Stuck-milestone escalation (see services/stuckMilestones.ts) — a
  // system_admin changed the per-milestone day limits, or a scoped staff
  // member nudged whoever a stuck milestone is waiting on.
  | 'stuck_limits_updated'
  | 'stuck_milestone_reminder_sent'
  // Disaster recovery (services/recovery/*) — encrypted recovery files,
  // key checks and restores. A restore is the most destructive action in
  // the system, so every step is logged with its counts.
  | 'recovery_backup_created'
  | 'recovery_backup_failed'
  | 'recovery_backup_requested'
  | 'recovery_key_tested'
  | 'recovery_restore_dry_run'
  | 'recovery_restore_started'
  | 'recovery_restore_finished'
  | 'recovery_outage_grace_applied'
  // Missing-details fill-in (controllers/profileFieldsController.ts) — by
  // the user themself or by system_admin. Phone values are masked.
  | 'profile_details_updated'
  // Extra emails on an account (services/userEmails.ts).
  | 'user_email_added'
  | 'user_email_removed'
  | 'notification_email_changed'
  // Student marked as withdrew / stopped studies, and the undo
  // (controllers/studentWithdrawalController.ts).
  | 'student_withdrawal_set'
  | 'student_withdrawal_cleared'
  // A staff delegate switched an account on/off.
  | 'user_active_toggled'
  // Student primaryStatus/secondaryStatus set (studentStatusController.ts).
  | 'student_status_changed';

export interface AuditLogEntry {
  userId: string;
  userRole: string;
  action: AuditAction;
  entityType: string;
  entityId: string;
  oldValue?: unknown | undefined;
  newValue?: unknown | undefined;
  explanation?: string | undefined;
  // Denormalized at write time purely so the "Live Transportation" admin
  // table (server/src/controllers/presenceController.ts's sibling feature)
  // can render a name without an extra per-row user lookup on every poll.
  // Optional — older entries and the ~26 pre-existing call sites that don't
  // pass it just fall back to showing userId in that table.
  userDisplayName?: string | undefined;
}

export async function logAuditEvent(entry: AuditLogEntry): Promise<void> {
  try {
    await db.collection('auditLog').add({
      userId: entry.userId,
      userRole: entry.userRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      oldValue: entry.oldValue ?? null,
      newValue: entry.newValue ?? null,
      explanation: entry.explanation ?? null,
      userDisplayName: entry.userDisplayName ?? null,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) {
    console.error(`logAuditEvent failed (action=${entry.action}, entityId=${entry.entityId}):`, err);
  }
}

// The "Live Transportation" admin table (web/app/admin/live-transportation/
// page.tsx) does its own separate limit(100) query for display purposes —
// that's just how many rows it shows at once, unrelated to how many this
// collection actually retains. This cap only exists so the collection
// doesn't grow completely unbounded forever: new events always write
// immediately (logAuditEvent above never checks the count, so nothing ever
// blocks), and the oldest entries beyond this cap get swept out on the next
// prune run. Kept generous (not the old 100) because this collection is the
// system's only audit trail for privilege-sensitive actions — role changes,
// grade changes, lockout lifts, password resets — and a record disappearing
// within hours of an active day defeats the point of having a trail at all.
export const AUDIT_LOG_MAX_ENTRIES = 10000;

/** Run hourly (see index.ts) — same in-process sweep pattern as
 *  presenceHistory.ts's prunePresenceHistory. Deletes everything past the
 *  most recent AUDIT_LOG_MAX_ENTRIES, oldest first. */
export async function pruneAuditLog(): Promise<void> {
  try {
    const snap = await db.collection('auditLog')
      .orderBy('timestamp', 'desc')
      .offset(AUDIT_LOG_MAX_ENTRIES)
      .limit(500)
      .get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (err) {
    console.error('pruneAuditLog failed:', err);
  }
}
