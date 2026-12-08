// src/controllers/userEmailsController.ts
//
// Extra emails on an account and which one gets notifications
// (rules: services/userEmails.ts).
//
//   GET  /api/users/me/emails                     the caller's emails
//   POST /api/users/me/emails/request-code        { email } — code sent TO that address
//   POST /api/users/me/emails/verify              { email, code } — adds it
//   POST /api/users/me/emails/remove              { email }
//   PUT  /api/users/me/notification-email         { email }
//   GET  /api/admin/users/:id/emails              system_admin
//   POST /api/admin/users/:id/emails              system_admin adds { email } directly
//   POST /api/admin/users/:id/emails/remove       system_admin
//   PUT  /api/admin/users/:id/notification-email  system_admin
//
// The self endpoints act only on the uid from the verified ID token. Adding
// an address links the user to anything waiting for it (pendingSupervisorLink.ts).

import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import { linkPendingSupervisorAssignments } from '../services/pendingSupervisorLink.js';
import {
  getUserEmails, requestExtraEmailCode, verifyExtraEmailCode, addExtraEmail,
  removeExtraEmail, setNotificationEmail, normEmail, UserEmailError,
} from '../services/userEmails.js';

function isSystemAdmin(req: AuthenticatedRequest): boolean {
  return req.user?.role === 'system_admin' || (req.user?.roles ?? []).includes('system_admin');
}

function fail(req: AuthenticatedRequest, res: Response, error: unknown, what: string) {
  if (error instanceof UserEmailError) return res.status(400).json({ error: L(req, error.en, error.he) });
  console.error(`userEmails ${what} error:`, error);
  return res.status(500).json({ error: L(req, 'Something went wrong — try again.', 'משהו השתבש — יש לנסות שוב.') });
}

async function respondWithEmails(req: AuthenticatedRequest, res: Response, uid: string) {
  const emails = await getUserEmails(uid);
  if (!emails) return res.status(404).json({ error: L(req, 'User not found.', 'המשתמש לא נמצא.') });
  return res.json({ success: true, ...emails });
}

async function audit(req: AuthenticatedRequest, targetUid: string, action: 'user_email_added' | 'user_email_removed' | 'notification_email_changed', email: string) {
  await logAuditEvent({
    userId: req.user!.uid,
    userRole: req.user!.role ?? 'unknown',
    action,
    entityType: 'user',
    entityId: targetUid,
    newValue: { email, bySelf: req.user!.uid === targetUid },
    explanation: req.user!.uid === targetUid ? 'Changed by the user themself.' : 'Changed by system_admin.',
  }).catch((err) => console.error('userEmails audit failed:', err));
}

// ─── Self ───────────────────────────────────────────────────────────────────

export const getMyEmails = async (req: AuthenticatedRequest, res: Response) => {
  try { return await respondWithEmails(req, res, req.user!.uid); } catch (e) { return fail(req, res, e, 'getMyEmails'); }
};

export const requestMyEmailCode = async (req: AuthenticatedRequest, res: Response) => {
  try {
    await requestExtraEmailCode(req.user!.uid, req.body?.email);
    return res.json({ success: true });
  } catch (e) { return fail(req, res, e, 'requestMyEmailCode'); }
};

export const verifyMyEmailCode = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user!.uid;
  try {
    await verifyExtraEmailCode(uid, req.body?.email, req.body?.code);
    await audit(req, uid, 'user_email_added', normEmail(req.body?.email));
    await linkPendingSupervisorAssignments(uid);
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'verifyMyEmailCode'); }
};

export const removeMyEmail = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user!.uid;
  try {
    await removeExtraEmail(uid, req.body?.email);
    await audit(req, uid, 'user_email_removed', normEmail(req.body?.email));
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'removeMyEmail'); }
};

export const setMyNotificationEmail = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user!.uid;
  try {
    await setNotificationEmail(uid, req.body?.email);
    await audit(req, uid, 'notification_email_changed', normEmail(req.body?.email));
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'setMyNotificationEmail'); }
};

// ─── system_admin ───────────────────────────────────────────────────────────

function adminTarget(req: AuthenticatedRequest, res: Response): string | null {
  if (!isSystemAdmin(req)) {
    res.status(403).json({ error: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
    return null;
  }
  const id = req.params.id;
  if (!id || !isValidDocId(id)) {
    res.status(400).json({ error: L(req, 'userId is not valid', 'מזהה המשתמש אינו תקין.') });
    return null;
  }
  return id;
}

export const getUserEmailsAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const uid = adminTarget(req, res); if (!uid) return;
  try { return await respondWithEmails(req, res, uid); } catch (e) { return fail(req, res, e, 'getUserEmailsAdmin'); }
};

export const addUserEmailAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const uid = adminTarget(req, res); if (!uid) return;
  try {
    await addExtraEmail(uid, req.body?.email);
    await audit(req, uid, 'user_email_added', normEmail(req.body?.email));
    await linkPendingSupervisorAssignments(uid);
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'addUserEmailAdmin'); }
};

export const removeUserEmailAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const uid = adminTarget(req, res); if (!uid) return;
  try {
    await removeExtraEmail(uid, req.body?.email);
    await audit(req, uid, 'user_email_removed', normEmail(req.body?.email));
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'removeUserEmailAdmin'); }
};

export const setUserNotificationEmailAdmin = async (req: AuthenticatedRequest, res: Response) => {
  const uid = adminTarget(req, res); if (!uid) return;
  try {
    await setNotificationEmail(uid, req.body?.email);
    await audit(req, uid, 'notification_email_changed', normEmail(req.body?.email));
    return await respondWithEmails(req, res, uid);
  } catch (e) { return fail(req, res, e, 'setUserNotificationEmailAdmin'); }
};
