import admin from 'firebase-admin';
import { notificationEmailOf } from './userEmails.js';
import { db } from '../config/firebase.js';
import { getPrivateContact, writePrivateContact } from './privateContact.js';
import { sendNotificationEmail } from './emailService.js';
import { toE164IL, sendSms } from './smsService.js';
import { sendWhatsapp, isWhatsappConfigured } from './whatsappService.js';
import type { NotificationType } from './emailTemplates.js';
import { targetScreenFor, type NotificationTaskKind } from './notificationTargets.js';
import { resolveNotificationLinks } from './notificationLinks.js';
import { pendingTaskFields, taskModeFor } from './pendingTasks.js';
import { recordDeliveryOutcomes } from './systemHealth.js';
import { readPrefs, channelAllowed, sendsToDigest, type OptionalChannel } from './notificationPrefs.js';
import { queueDigestItem } from './emailDigest.js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

// 'opted_out' = the caller wanted this channel but the recipient switched it
// off for this category; 'digest' = held for their daily email digest (both
// from notificationPrefs.ts).
type DeliveryStatus = 'sent' | 'failed' | 'skipped' | 'invalid_number' | 'pending' | 'opted_out' | 'digest';

export interface NotifyChannels {
  inApp?: boolean;
  email?: boolean;
  push?:  boolean;
  sms?:   boolean;
  whatsapp?: boolean;
}

export interface NotifyParams {
  recipientId: string;
  type: NotificationType;
  /** Overrides the `type` field stored on the in-app notification doc, for
   *  flows whose in-app copy doesn't correspond to a real email template
   *  (e.g. 'milestone_coordinator_approved'). Defaults to `type`. */
  inAppType?: string;
  titleHe: string;
  titleEn: string;
  bodyHe:  string;
  bodyEn:  string;
  /** Overrides bodyHe/bodyEn for the push-notification channel only (the
   *  in-app notification doc and email keep the full bodyHe/bodyEn text).
   *  Use this whenever bodyHe/bodyEn embeds a grade, private comment, or
   *  rejection reason — many devices show push text on the lock screen
   *  without requiring unlock, so that content shouldn't go out over push
   *  even though it's fine for in-app/email. Falls back to bodyHe/bodyEn
   *  when omitted, so existing callers are unaffected. */
  pushBodyHe?: string;
  pushBodyEn?: string;
  relatedProjectId?:   string | null;
  relatedMilestoneId?: string | null;
  /** Ties the in-app notification to a chat thread the same way
   *  chatController.ts's sendDirectMessage does for 'new_message' — the chat
   *  list counts unread notifications by chatId, and opening the chat marks
   *  them read (markChatNotificationsAsRead). */
  chatId?: string | null;
  /** What kind of task this is, so notifyUser can resolve it to a
   *  role-specific dashboard screen (see notificationTargets.ts) using the
   *  recipient's own role — already fetched below regardless. Lets a
   *  notification's "Go to dashboard" link on the client land on the exact
   *  tab where the task lives, instead of always landing on that
   *  dashboard's default tab. Omit for notifications where that's not
   *  applicable (student-directed ones, informational-only ones). */
  taskKind?: NotificationTaskKind;
  /** The role(s) this notification actually concerns the recipient in, when
   *  the caller resolved them via a role-scoped fan-out (e.g.
   *  resolveStaffForScope('coordinator', ...)). A multi-role staff member's
   *  `role` field (used below to resolve targetScreen) is just their
   *  PRIMARY role — someone whose primary role is 'supervisor' but who also
   *  holds 'coordinator' in `roles[]` still gets matched into a coordinator
   *  fan-out, but without this hint targetScreenFor(user.role, taskKind)
   *  would resolve their *supervisor* screen (or nothing) instead of the
   *  coordinator one they were actually notified for — landing the "Go to"
   *  link on the wrong dashboard, or none at all. When given, and the
   *  recipient holds one of these roles (primary or in `roles[]`), that role
   *  is used instead of their primary `role` to resolve targetScreen. List
   *  every role the fan-out could have matched on (e.g.
   *  ['coordinator', 'administrative_secretary']) — order doesn't matter
   *  when they all resolve to the same screen for this taskKind. */
  taskRoleCandidates?: string[];
  /** Direct override for the resolved target screen — for destinations
   *  that don't depend on the recipient's role at all (e.g. a dedicated
   *  page like /committees, reachable the same way by whichever role
   *  happens to be a committee member). Takes precedence over `taskKind`
   *  when both are given; prefer `taskKind` whenever the destination
   *  actually is role-dependent. */
  targetScreen?: string;
  /** Extra placeholders for the email template body, beyond the
   *  auto-injected `name`. A value can be a plain (language-agnostic)
   *  string, or a `{he, en}` pair for content that's already stored
   *  bilingually (e.g. a project's titleHe/titleEn) — notify.ts resolves
   *  the recipient's own language internally (the caller doesn't know it
   *  in advance), so callers can't pre-pick a single string themselves. */
  emailData?: Record<string, string | { he: string; en: string }>;
  channels?: NotifyChannels;
}

/** Picks supervisor vs secondary_supervisor from how the recipient is named
 *  on the project itself. Project fan-outs pass both as candidates, and
 *  someone holding both roles would otherwise always resolve to the first
 *  one — lighting their supervisor badge for a project they're only the
 *  secondary supervisor of (or the other way round). Undefined when the
 *  project doesn't settle it, so the caller falls back to the plain
 *  candidate match. */
async function projectRelationRole(
  recipientId: string,
  projectId: string | null,
  candidates: string[] | undefined,
  rolesHeld: Set<string>,
): Promise<string | undefined> {
  if (!projectId || !candidates?.includes('supervisor') || !candidates.includes('secondary_supervisor')) return undefined;
  const project = (await db.collection('projects').doc(projectId).get().catch(() => null))?.data();
  if (!project) return undefined;
  if (project.supervisorId === recipientId && rolesHeld.has('supervisor')) return 'supervisor';
  if (project.secondarySupervisorId === recipientId && rolesHeld.has('secondary_supervisor')) return 'secondary_supervisor';
  return undefined;
}

/**
 * Single dispatcher for every outbound notification: writes the in-app
 * Firestore doc and attempts email/push/SMS/WhatsApp independently, then persists
 * what actually happened on each channel back onto that doc — so "did this
 * notification actually go out" is a Firestore read, not a guess from a
 * server log. See services/loginSecurity.ts for the precedent this
 * generalizes (persisted emailDelivery/emailDeliveryError).
 */
export async function notifyUser(params: NotifyParams): Promise<void> {
  const {
    recipientId, type, inAppType, titleHe, titleEn, bodyHe, bodyEn,
    pushBodyHe = bodyHe, pushBodyEn = bodyEn,
    relatedProjectId = null, relatedMilestoneId = null, chatId = null, emailData, channels, taskKind,
    taskRoleCandidates, targetScreen: targetScreenOverride,
  } = params;

  const userSnap = await db.collection('users').doc(recipientId).get();
  const user = userSnap.data();
  if (!user) {
    console.error(`notifyUser: recipient ${recipientId} has no user doc — nothing sent.`);
    return;
  }

  // What the caller asked for, narrowed by the recipient's own settings
  // (security/account types ignore those — see notificationPrefs.ts). In-app
  // is never subject to the recipient's settings.
  const prefs = readPrefs(user.notificationPrefs);
  const wantInApp = channels?.inApp !== false;
  // A record made from the roster that its person never used yet
  // (services/placeholderUsers.ts): in-app only, waiting for their first
  // sign-in — no emails/texts about a system they have no way into yet.
  const unusedAccount = user.isPlaceholder === true && type !== 'account_created';
  const callerWants = {
    email: !unusedAccount && channels?.email !== false,
    push: !unusedAccount && channels?.push !== false,
    sms: !unusedAccount && channels?.sms !== false,
    whatsapp: !unusedAccount && channels?.whatsapp !== false,
  };
  const optedOut = (channel: OptionalChannel) => callerWants[channel] && !channelAllowed(prefs, type, channel);
  const wantEmail = callerWants.email && !optedOut('email');
  const wantPush  = callerWants.push && !optedOut('push');
  const wantSms   = callerWants.sms && !optedOut('sms');
  const wantWhatsapp = callerWants.whatsapp && !optedOut('whatsapp');

  const lang: 'he' | 'en' = user.language === 'en' ? 'en' : 'he';
  const name = user.displayName ?? user.displayNameHe ?? '';
  const fullEmailData: Record<string, string> = { name };
  for (const [key, value] of Object.entries(emailData ?? {})) {
    fullEmailData[key] = typeof value === 'string' ? value : (lang === 'he' ? value.he : value.en);
  }

  // Prefer a taskRoleCandidates match (the role this notification actually
  // concerns the recipient in) over their primary `role` field — see the
  // NotifyParams doc comment for why a multi-role recipient needs this.
  const rolesHeld = new Set<string>([user.role, ...(Array.isArray(user.roles) ? user.roles : [])].filter(Boolean));
  const effectiveRole = (await projectRelationRole(recipientId, relatedProjectId, taskRoleCandidates, rolesHeld))
    ?? taskRoleCandidates?.find((r) => rolesHeld.has(r)) ?? user.role;
  const targetScreen = targetScreenOverride ?? (taskKind ? targetScreenFor(effectiveRole, taskKind) : null);

  // A real, clickable "go see it" link for the channels OUTSIDE the app
  // (email/SMS/WhatsApp) — in-app/push notifications already deep-link via
  // the client's own copy of this same targetScreen resolution, so they
  // don't need one appended to their body text. See notificationLinks.ts.
  const { webUrl, appUrl } = resolveNotificationLinks(user.role, type, targetScreen);
  if (webUrl) fullEmailData.webLink = webUrl;
  if (appUrl) fullEmailData.appLink = appUrl;
  const linkFooterHe = [
    webUrl ? `לצפייה, לחצו כאן: ${webUrl}` : null,
    appUrl ? `לצפייה באפליקציה, לחצו כאן: ${appUrl}` : null,
  ].filter(Boolean).join('\n');
  const linkFooterEn = [
    webUrl ? `To view, click here: ${webUrl}` : null,
    appUrl ? `To view in the app, click here: ${appUrl}` : null,
  ].filter(Boolean).join('\n');

  let notifRef: FirebaseFirestore.DocumentReference | null = null;
  if (wantInApp) {
    notifRef = db.collection('notifications').doc();
    // Actionable notifications stay "to do" (tab badge lit) until the work
    // is actually done, not just seen — see services/pendingTasks.ts.
    const taskFields = targetScreen
      ? await pendingTaskFields(taskModeFor({ type, taskKind, targetScreenOverride, relatedMilestoneId, relatedProjectId }), relatedMilestoneId).catch(() => ({}))
      : {};
    await notifRef.set({
      ...taskFields,
      recipientId,
      type: inAppType ?? type,
      titleHe, titleEn, bodyHe, bodyEn,
      isRead: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      relatedProjectId,
      relatedMilestoneId,
      ...(chatId ? { chatId } : {}),
      // Persisted alongside targetScreen so the client can switch its own
      // activeRole (same setActiveRole the sidebar's "Switch Role" section
      // uses — see lib/roleChrome.ts) to whichever role this notification
      // was actually resolved for, before navigating there. Without this, a
      // multi-role recipient whose CURRENT activeRole differs from
      // effectiveRole could land on the right URL but the wrong dashboard
      // chrome/data (e.g. the coordinator sidebar's own tab filters, which
      // key off activeRole, not the route) — same class of bug targetScreen
      // itself was added to fix for the link's destination.
      ...(targetScreen ? { targetScreen, targetRole: effectiveRole } : {}),
      emailDelivery: 'pending' satisfies DeliveryStatus,
      pushDelivery:  'pending' satisfies DeliveryStatus,
      smsDelivery:   'pending' satisfies DeliveryStatus,
      whatsappDelivery: 'pending' satisfies DeliveryStatus,
    });
  }

  const statuses: Record<string, string> = {};

  // ─── Email ──────────────────────────────────────────────────────────────
  if (optedOut('email')) {
    statuses.emailDelivery = 'opted_out';
  } else if (!wantEmail || !notificationEmailOf(user)) {
    statuses.emailDelivery = 'skipped';
  } else if (sendsToDigest(prefs, type)) {
    try {
      await queueDigestItem({
        recipientId,
        type,
        title: lang === 'he' ? titleHe : titleEn,
        body: lang === 'he' ? bodyHe : bodyEn,
      });
      statuses.emailDelivery = 'digest';
    } catch (err: any) {
      console.error(`notifyUser: digest queue failed for ${recipientId} [${type}]:`, err);
      statuses.emailDelivery = 'failed';
      statuses.emailDeliveryError = String(err?.message ?? err);
    }
  } else {
    try {
      // The address the user picked for notifications (services/userEmails.ts).
      await sendNotificationEmail({ toEmail: notificationEmailOf(user)!, type, lang, data: fullEmailData });
      statuses.emailDelivery = 'sent';
    } catch (err: any) {
      console.error(`notifyUser: email failed for ${recipientId} [${type}]:`, err);
      statuses.emailDelivery = 'failed';
      statuses.emailDeliveryError = String(err?.message ?? err);
    }
  }

  // Phone + push token live in users/{uid}/private/contact, not on the
  // profile (services/privateContact.ts).
  const contact = await getPrivateContact(recipientId, user);

  // ─── Push (Expo) ────────────────────────────────────────────────────────
  const pushToken: string | null = contact.expoPushToken;
  if (optedOut('push')) {
    statuses.pushDelivery = 'opted_out';
  } else if (!wantPush || !pushToken) {
    statuses.pushDelivery = 'skipped';
  } else {
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to:    pushToken,
          title: lang === 'he' ? titleHe : titleEn,
          body:  lang === 'he' ? pushBodyHe : pushBodyEn,
          data:  { type, relatedProjectId, relatedMilestoneId },
        }),
      });
      const json: any = await response.json().catch(() => null);
      if (json?.data?.status === 'error') {
        if (json.data.details?.error === 'DeviceNotRegistered') {
          await writePrivateContact(recipientId, { expoPushToken: null });
        }
        statuses.pushDelivery = 'failed';
        statuses.pushDeliveryError = String(json.data.message ?? json.data.details?.error ?? 'unknown Expo error');
      } else {
        statuses.pushDelivery = 'sent';
      }
    } catch (err: any) {
      console.error(`notifyUser: push failed for ${recipientId} [${type}]:`, err);
      statuses.pushDelivery = 'failed';
      statuses.pushDeliveryError = String(err?.message ?? err);
    }
  }

  // ─── SMS (Twilio) ───────────────────────────────────────────────────────
  const phoneRaw: string | null = contact.phoneNumber;
  if (optedOut('sms')) {
    statuses.smsDelivery = 'opted_out';
  } else if (!wantSms || !phoneRaw) {
    statuses.smsDelivery = 'skipped';
  } else {
    const e164 = toE164IL(phoneRaw);
    if (!e164) {
      statuses.smsDelivery = 'invalid_number';
    } else {
      try {
        const footer = lang === 'he' ? linkFooterHe : linkFooterEn;
        const smsText = `${lang === 'he' ? titleHe : titleEn}\n${lang === 'he' ? bodyHe : bodyEn}${footer ? `\n\n${footer}` : ''}`;
        await sendSms(e164, smsText);
        statuses.smsDelivery = 'sent';
      } catch (err: any) {
        console.error(`notifyUser: sms failed for ${recipientId} [${type}]:`, err);
        statuses.smsDelivery = 'failed';
        statuses.smsDeliveryError = String(err?.message ?? err);
      }
    }
  }

  // ─── WhatsApp (Twilio) ──────────────────────────────────────────────────
  if (optedOut('whatsapp')) {
    statuses.whatsappDelivery = 'opted_out';
  } else if (!wantWhatsapp || !phoneRaw || !isWhatsappConfigured()) {
    // No sender configured yet = channel inactive: skipped for everyone,
    // not a per-user failure (see whatsappService.ts isWhatsappConfigured).
    statuses.whatsappDelivery = 'skipped';
  } else {
    const e164 = toE164IL(phoneRaw);
    if (!e164) {
      statuses.whatsappDelivery = 'invalid_number';
    } else {
      try {
        // Sent as the approved template when one is configured (title, body
        // and link are its variables) — see whatsappService.ts.
        await sendWhatsapp(e164, {
          lang,
          title: lang === 'he' ? titleHe : titleEn,
          body: lang === 'he' ? bodyHe : bodyEn,
          link: webUrl,
        });
        statuses.whatsappDelivery = 'sent';
      } catch (err: any) {
        console.error(`notifyUser: whatsapp failed for ${recipientId} [${type}]:`, err);
        statuses.whatsappDelivery = 'failed';
        statuses.whatsappDeliveryError = String(err?.message ?? err);
      }
    }
  }

  if (notifRef) {
    await notifRef.update(statuses).catch((err) => {
      // Best-effort — never let the status write mask the sends above.
      console.error(`notifyUser: failed to persist delivery status for ${recipientId} [${type}]:`, err);
    });
  }
  // Daily per-channel counters for the admin System Health page.
  await recordDeliveryOutcomes(statuses);
}

/**
 * A milestone_action notification fans out to EVERY staff member in scope
 * (see resolveStaffForScope) — e.g. every coordinator in a faculty, not just
 * one. Once the milestone leaves the state that made it "awaiting your
 * review" for that targetScreen (approved/rejected/rerouted by whoever got
 * to it first), every OTHER recipient's own copy of that notification is
 * left unread forever: their sidebar badge (SidebarShell.tsx /
 * TAB_BADGE_TARGET_SCREENS) still shows a count, but the item that count
 * pointed at is no longer in their pending list. Call this right after any
 * transaction that resolves/advances a milestone off a stage, scoped to
 * that stage's own targetScreen(s) — never the milestone's whole
 * notification history, so a just-created notification for the SAME
 * milestone (e.g. telling the student their grade posted) is untouched.
 */
export async function clearStaleMilestoneNotifications(milestoneId: string, targetScreens: (string | null | undefined)[]): Promise<void> {
  const screens = [...new Set(targetScreens.filter((s): s is string => !!s))];
  if (!milestoneId || screens.length === 0) return;
  try {
    const snap = await db.collection('notifications')
      .where('relatedMilestoneId', '==', milestoneId)
      .where('isRead', '==', false)
      .where('targetScreen', 'in', screens)
      .get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.update(doc.ref, { isRead: true }));
    await batch.commit();
  } catch (err) {
    console.error(`clearStaleMilestoneNotifications: failed for milestone ${milestoneId} [${screens.join(',')}]:`, err);
  }
}
