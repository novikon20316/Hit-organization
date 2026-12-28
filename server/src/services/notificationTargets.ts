// src/services/notificationTargets.ts
//
// Maps a (recipient role, task kind) pair to a semantic "targetScreen" key,
// stored on the notification doc at creation time (see notify.ts's
// notifyUser and the various raw db.collection('notifications').add calls
// across the codebase). Each client (web/app/notifications/types.ts,
// mobile/app/(tabs)/notifications.tsx) resolves that key into its own
// actual dashboard URL — web and mobile don't always spell the same tab
// the same way (e.g. the internal examiner's "defenses" tab is called
// 'defenses' on web but 'projects' on mobile), so the semantic key stays
// platform-agnostic and each client owns its own lookup table.
//
// Call sites declare WHAT KIND of task this is and WHO it's for; this file
// is the only place that knows which literal screen that combination maps
// to, so it's the only place that needs updating if a dashboard's tab
// layout changes.

export type NotificationTaskKind =
  // A milestone needs this role's review/grading/approval right now.
  | 'milestone_action'
  // A second-tier sign-off is pending (examiner list or final grade).
  | 'signoff'
  // Deadline override / examiner escalation / exceptional-action queue.
  | 'deadline_examiner'
  // Defense scheduling — date submission needed, or a date conflict to resolve.
  | 'defense'
  // Project erasure request queue (coordinator-only workflow).
  | 'archived_erasure'
  // Supervisor's incoming project applications.
  | 'applications'
  // A grade was just published/approved for this student.
  | 'grade_published'
  // A client crash / API timeout / network failure was reported by some
  // user's session — system_admin-only, see services/errorReports.ts.
  | 'system_error'
  // A project's supervisor is also on the committee reviewing it —
  // administrative_secretary-only, see services/committeeConflicts.ts.
  | 'committee_conflict'
  // A seminar milestone needs a date, an outcome, or has a student's message
  // — see services/seminarScheduling.ts.
  | 'seminar';

/**
 * Resolves (role, kind) to a semantic screen key, or null if this role has
 * no defined destination for that kind (the caller should then leave
 * targetScreen unset — the client falls back to that role's plain
 * dashboard home).
 */
export function targetScreenFor(role: string | undefined | null, kind: NotificationTaskKind): string | null {
  switch (kind) {
    case 'milestone_action':
      switch (role) {
        case 'coordinator':
        case 'administrative_secretary': return 'coordinator_pending';
        case 'supervisor':
        case 'secondary_supervisor':     return 'supervisor_projects';
        case 'faculty_admin':            return 'faculty_admin_projects';
        case 'program_head':             return 'program_head_approvals';
        case 'division_head':            return 'division_head_pending';
        case 'dean':                     return 'dean_pending';
        case 'grad_school_head':         return 'grad_school_head_approvals';
        case 'school_head':              return 'school_head_approvals';
        case 'internal_examiner':        return 'examiner_defenses';
        case 'system_admin':             return 'admin_panel_milestones';
        default: return null;
      }
    case 'signoff':
      switch (role) {
        case 'coordinator':              return 'coordinator_signoffs';
        case 'administrative_secretary': return 'admin_coordinator_overrides';
        case 'supervisor':
        case 'secondary_supervisor':     return 'supervisor_signoffs';
        case 'faculty_admin':            return 'faculty_admin_signoffs';
        case 'program_head':             return 'program_head_approvals';
        case 'grad_school_head':         return 'grad_school_head_approvals';
        case 'school_head':              return 'school_head_approvals';
        case 'system_admin':             return 'admin_panel_signoffs';
        default: return null;
      }
    case 'deadline_examiner':
      switch (role) {
        case 'coordinator':
        case 'administrative_secretary': return 'coordinator_deadlines';
        case 'faculty_admin':            return 'faculty_admin_deadlines';
        case 'grad_school_head':         return 'grad_school_head_examiners';
        case 'school_head':              return 'school_head_approvals';
        case 'program_head':             return 'program_head_approvals';
        case 'internal_examiner':        return 'examiner_defenses';
        // A supervisor's own deadline-override request has no dedicated
        // queue screen of its own — land them back on their projects tab
        // (same destination 'defense'/'milestone_action' already use for
        // this role) rather than a generic admin fallback.
        case 'supervisor':
        case 'secondary_supervisor':     return 'supervisor_projects';
        // No dedicated system_admin screen for this narrower workflow —
        // they're already permitted onto /coordinator/home (see its own
        // COORDINATOR_ROLES guard), so land them on the same place the
        // primary recipient uses instead of a generic admin fallback.
        case 'system_admin':             return 'coordinator_deadlines';
        default: return null;
      }
    case 'defense':
      switch (role) {
        case 'coordinator':
        case 'administrative_secretary':
        case 'system_admin':             return 'coordinator_defense';
        case 'school_head':              return 'school_head_approvals';
        case 'internal_examiner':        return 'examiner_schedule';
        case 'supervisor':
        case 'secondary_supervisor':     return 'supervisor_projects';
        default: return null;
      }
    case 'archived_erasure':
      return role === 'coordinator' ? 'coordinator_archived' : null;
    case 'applications':
      return role === 'supervisor' || role === 'secondary_supervisor' ? 'supervisor_applications' : null;
    case 'grade_published':
      switch (role) {
        case 'student':                  return 'student_grades';
        // The supervisor also gets a 'milestone_graded' notification when a
        // coordinator approves their student's grade (informational, not
        // actionable) — lands them back on the project they're supervising
        // rather than the client's student-only fallback route.
        case 'supervisor':
        case 'secondary_supervisor':     return 'supervisor_projects';
        default: return null;
      }
    // system_admin-only — every other role has no such screen.
    case 'system_error':
      return role === 'system_admin' ? 'admin_system_health' : null;
    // administrative_secretary-only — every other role has no such screen.
    case 'committee_conflict':
      return role === 'administrative_secretary' ? 'admin_coordinator_committee_conflicts' : null;
    case 'seminar':
      switch (role) {
        case 'administrative_secretary': return 'admin_coordinator_seminars';
        case 'coordinator':              return 'coordinator_defense';
        default: return null;
      }
    default:
      return null;
  }
}

/** Dedicated pages reachable the same way from every role (notify.ts's
 *  explicit `targetScreen` override) — e.g. /committees, whose members can
 *  hold any staff role. Never role-specific, so they always pass a role
 *  filter; without this a committee member's review request was dropped
 *  from their bell, feed and sidebar badge under whatever role was active. */
export const ROLE_AGNOSTIC_SCREENS = ['committees', 'relay_tasks', 'login_security', 'stuck_milestones', 'thesis_exam', 'thesis_closing_form', 'signup_requests'];

const ALL_TASK_KINDS: NotificationTaskKind[] = [
  'milestone_action', 'signoff', 'deadline_examiner', 'defense',
  'archived_erasure', 'applications', 'grade_published', 'system_error', 'committee_conflict', 'seminar',
];

/**
 * Every targetScreen key `role` can ever be notified into — the reverse of
 * targetScreenFor, used to filter a multi-role user's notification feed down
 * to whichever role they're currently viewing the app as (see
 * contexts/AuthContext.tsx's / ActiveRoleContext's setActiveRole). A
 * notification with no targetScreen at all (a generic/account-level one —
 * broadcast, 2FA, new_message) is never covered by this and should always
 * pass a role filter regardless, since it isn't role-specific at all.
 */
export function screensForRole(role: string | undefined | null): string[] {
  const screens = new Set<string>();
  for (const kind of ALL_TASK_KINDS) {
    const screen = targetScreenFor(role, kind);
    if (screen) screens.add(screen);
  }
  return [...screens];
}
