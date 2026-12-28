// app/notifications/types.ts

import { getHomeRoute, type AppRole } from '@/lib/roles';

export interface Notif {
  id: string;
  type: string;
  titleHe: string;
  titleEn: string;
  bodyHe: string;
  bodyEn: string;
  isRead: boolean;
  createdAt: string;
  relatedProjectId: string | null;
  relatedMilestoneId: string | null;
  chatId?: string | null;
  senderName?: string | null;
  /** Semantic screen key set server-side at creation time (see
   *  server/src/services/notificationTargets.ts) — resolved to an actual
   *  URL via TARGET_SCREEN_ROUTE below. Older notifications written before
   *  this existed won't have it; computeNotifTargetRoute falls back to its
   *  by-type switch for those. */
  targetScreen?: string | null;
  /** The role this notification's targetScreen was actually resolved for
   *  (see server/src/services/notify.ts) — used to switch a multi-role
   *  viewer's activeRole (same as the sidebar's "Switch Role" section, see
   *  lib/roleChrome.ts) before navigating to targetScreen's route, so the
   *  destination dashboard's chrome/tab-filters match the role the item
   *  actually belongs to. Absent on notifications with no targetScreen at
   *  all, and on the small number of notification types still written
   *  directly to Firestore without going through notify.ts. */
  targetRole?: string | null;
}

export interface ChatRow {
  chatId: string;
  otherUid: string;
  otherName: string;
  otherRole: string;
  lastMessage: string;
  updatedAt: string | null;
  unreadCount: number;
  /** Last message was sent by me — only then are read-receipt ticks shown. */
  lastMessageMine?: boolean;
  lastMessageSeen?: boolean;
}

export const TYPE_STYLE: Record<string, { icon: string; color: string; bg: string }> = {
  project_published: { icon: '📢', color: '#3E6C8C', bg: '#E9F0F5' },
  application_received: { icon: '📥', color: '#3E6C8C', bg: '#E9F0F5' },
  application_approved: { icon: '✅', color: 'var(--success)', bg: 'var(--success-bg)' },
  application_rejected: { icon: '❌', color: 'var(--danger)', bg: 'var(--danger-bg)' },
  idea_received: { icon: '💡', color: '#3E6C8C', bg: '#E9F0F5' },
  idea_accepted: { icon: '🎉', color: 'var(--success)', bg: 'var(--success-bg)' },
  idea_rejected: { icon: '❌', color: 'var(--danger)', bg: 'var(--danger-bg)' },
  idea_forwarded: { icon: '🔁', color: 'var(--accent)', bg: '#FBF3E3' },
  meeting_requested: { icon: '📅', color: 'var(--accent)', bg: '#FBF3E3' },
  milestone_graded: { icon: '✏️', color: '#6E5A99', bg: '#EFEBF6' },
  milestone_deadline_7d: { icon: '⏰', color: 'var(--accent)', bg: '#FBF3E3' },
  milestone_deadline_1d: { icon: '🚨', color: 'var(--danger)', bg: 'var(--danger-bg)' },
  milestone_overdue: { icon: '⏰', color: 'var(--danger)', bg: 'var(--danger-bg)' },
  milestone_submitted: { icon: '📤', color: '#3E6C8C', bg: '#E9F0F5' },
  milestone_submission_confirmed: { icon: '✅', color: 'var(--success)', bg: 'var(--success-bg)' },
  account_created: { icon: '🎓', color: '#3E6C8C', bg: '#E9F0F5' },
  broadcast: { icon: '📢', color: 'var(--danger)', bg: 'var(--danger-bg)' },
  coordinator_message: { icon: '📩', color: '#3E6C8C', bg: '#E9F0F5' },
  new_message: { icon: '💬', color: '#3E6C8C', bg: '#E9F0F5' },
};

// Shows a bare time (e.g. "14:30") for notifications from today, since the
// date is already redundant with that day's own date-group header — and a
// full date (e.g. "3 Aug") for anything older. Same fix as mobile's
// rowTimestamp (mobile/app/(tabs)/notifications.tsx).
export function rowTimestamp(ts: string, lang: 'he' | 'en'): string {
  const date = new Date(ts);
  if (isNaN(date.getTime())) return '';
  const isToday = date.toDateString() === new Date().toDateString();
  if (isToday) {
    return date.toLocaleTimeString(lang === 'he' ? 'he-IL' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short' });
}

export function relativeTime(ts: string | null | undefined, lang: 'he' | 'en'): string {
  if (!ts) return '';
  const ms = new Date(ts).getTime();
  if (isNaN(ms)) return '';
  const diff = Date.now() - ms;
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (lang === 'he') {
    if (mins < 1) return 'עכשיו';
    if (mins < 60) return `${mins}ד'`;
    if (hrs < 24) return `${hrs}ש'`;
    if (days < 7) return `${days}י'`;
    return new Date(ts).toLocaleDateString('he-IL', { day: 'numeric', month: 'short' });
  }
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  if (hrs < 24) return `${hrs}h`;
  if (days < 7) return `${days}d`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// Resolves a semantic targetScreen key (see server/src/services/
// notificationTargets.ts) to an actual web route. Web's own tab-key
// spelling for each dashboard — kept here rather than shared with mobile's
// equivalent table since the two don't always agree (e.g. the internal
// examiner's default tab is 'defenses' on web but 'projects' on mobile).
const TARGET_SCREEN_ROUTE: Record<string, string> = {
  coordinator_pending: '/coordinator/home?tab=pending',
  coordinator_signoffs: '/coordinator/home?tab=signoffs',
  coordinator_deadlines: '/coordinator/home?tab=deadlines',
  coordinator_defense: '/coordinator/home?tab=defense',
  coordinator_archived: '/coordinator/home?tab=archived',
  admin_coordinator_overrides: '/administrative_coordinator/dashboard?tab=overrides',
  admin_coordinator_committee_conflicts: '/administrative_coordinator/dashboard?tab=committeeConflicts',
  admin_coordinator_seminars: '/administrative_coordinator/dashboard?tab=seminars',
  supervisor_applications: '/supervisor/dashboard?tab=applications',
  supervisor_signoffs: '/supervisor/dashboard?tab=signoffs',
  supervisor_projects: '/supervisor/dashboard?tab=projects',
  faculty_admin_projects: '/faculty_admin/dashboard?tab=projects',
  faculty_admin_signoffs: '/faculty_admin/dashboard?tab=signoffs',
  faculty_admin_deadlines: '/faculty_admin/dashboard?tab=deadlines',
  program_head_approvals: '/program_head/dashboard?tab=approvals',
  division_head_pending: '/division_head/dashboard',
  dean_pending: '/dean/dashboard',
  grad_school_head_approvals: '/grad_school_head/dashboard?tab=approvals',
  grad_school_head_examiners: '/grad_school_head/dashboard?tab=examiners',
  examiner_defenses: '/examinor/home?tab=defenses',
  examiner_schedule: '/examinor/home?tab=schedule',
  admin_panel_milestones: '/admin/panel?tab=milestones',
  admin_panel_signoffs: '/admin/panel?tab=signoffs',
  admin_panel_feedback: '/admin/panel?tab=feedback',
  committees: '/committees',
  stuck_milestones: '/stuck-milestones',
  relay_tasks: '/relay-tasks',
  thesis_exam: '/thesis-exam',
  thesis_closing_form: '/thesis-closing-form',
  signup_requests: '/administrative_coordinator/signup-requests',
  login_security: '/login-security',
  student_grades: '/student/home?tab=grades',
  admin_system_health: '/admin/panel?tab=overview',
  school_head_approvals: '/school_head/dashboard',
};

// Shared by app/notifications/page.tsx's tap handler and the [id] detail
// page's own next/previous navigation, so a sibling notification opened via
// those buttons gets the exact same "Go to dashboard" target as one opened
// fresh from this list.
export function computeNotifTargetRoute(type: string, role: AppRole | undefined, targetScreen?: string | null): string {
  if (targetScreen && TARGET_SCREEN_ROUTE[targetScreen]) return TARGET_SCREEN_ROUTE[targetScreen];
  switch (type) {
    case 'project_published':
    case 'application_approved':
    case 'application_rejected':
    case 'meeting_requested':
    case 'idea_accepted':
    case 'idea_rejected':
    case 'idea_forwarded':
      // Always student-directed types.
      return '/student/home';
    // Student-directed milestone types land on the tab that actually shows
    // the milestone — plain /student/home is the overview, usually the page
    // the student is already on, so "View" there looked like it did nothing.
    case 'milestone_graded':
      return '/student/home?tab=grades';
    case 'milestone_deadline_7d':
    case 'milestone_deadline_1d':
    case 'milestone_overdue':
    case 'milestone_submission_confirmed':
      return '/student/home?tab=milestones';
    case 'application_received':
    case 'idea_received':
    case 'account_created':
    case 'milestone_submitted':
      // Recipient can be any role (supervisor, coordinator, administrative
      // coordinator) — route to whichever home matches theirs. Notifications
      // of these types written before targetScreen existed fall back here.
      return getHomeRoute(role);
    default:
      return '';
  }
}

// Some destination tabs can jump straight to the specific item the
// notification is about, not just the tab it lives on — e.g. the Supervisor
// Projects tab opens the grading modal directly for a given milestoneId
// instead of leaving the supervisor to find the right project card among
// however many they have (see app/supervisor/dashboard/page.tsx's
// milestoneId search param handling). Screens with no such deep-link support
// are returned unchanged. Kept as a small explicit allowlist rather than a
// generic "append every related*Id" rule, since not every screen knows what
// to do with one (and a stray unused param is confusing on its own).
export function withDeepLinkParams(
  targetRoute: string,
  notif: Pick<Notif, 'targetScreen' | 'relatedMilestoneId' | 'relatedProjectId'>
): string {
  if (!targetRoute) return targetRoute;
  const extra = new URLSearchParams();
  if (notif.targetScreen === 'supervisor_projects' && notif.relatedMilestoneId) {
    extra.set('milestoneId', notif.relatedMilestoneId);
  } else if (notif.targetScreen === 'supervisor_applications' && notif.relatedProjectId) {
    // application_received carries no id of its own for the specific
    // application (see applicationController.ts) — the project is enough to
    // find and highlight whichever of that project's applications is still
    // pending, which in practice is exactly the one this notification is
    // about.
    extra.set('projectId', notif.relatedProjectId);
  }
  const qs = extra.toString();
  if (!qs) return targetRoute;
  return `${targetRoute}${targetRoute.includes('?') ? '&' : '?'}${qs}`;
}

export function initials(name: string): string {
  return (
    name
      .split(' ')
      .map((w) => w[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  );
}
