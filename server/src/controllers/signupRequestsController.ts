// controllers/signupRequestsController.ts
// Review screen for students who signed up without being on the
// approved-students list — see services/signupRequests.ts.

import type { Response } from 'express';
import { hasAnyRole, type AuthenticatedRequest } from '../middleware/auth.js';
import {
  approveSignupRequest, getApprovalFaculties, listSignupRequests, myRequestStatus, rejectSignupRequest,
  setApprovalFaculties, SignupRequestError,
} from '../services/signupRequests.js';
import { MAJORS_BY_FACULTY } from '../config/majors.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import { L } from '../utils/localize.js';

const REVIEWER_ROLES = ['administrative_secretary', 'system_admin'];
const MAX_REASON = 500;

const MESSAGES: Record<string, [en: string, he: string]> = {
  NOT_FOUND: ['Request not found.', 'הבקשה לא נמצאה.'],
  ALREADY_DECIDED: ['This request was already decided.', 'כבר התקבלה החלטה בבקשה זו.'],
  ALREADY_REGISTERED: ['An account with this ID number already exists, so this request can’t be approved.', 'כבר קיים חשבון עם מספר תעודת הזהות הזה, ולכן לא ניתן לאשר את הבקשה.'],
  LOGIN_CHANGED: ['The student’s login changed since they signed up. Ask them to sign up again.', 'פרטי ההתחברות של הסטודנט/ית השתנו מאז ההרשמה. יש לבקש להירשם שוב.'],
};

function fail(req: AuthenticatedRequest, res: Response, err: unknown, where: string) {
  if (err instanceof SignupRequestError) {
    const [en, he] = MESSAGES[err.code] ?? ['Request failed.', 'הבקשה נכשלה.'];
    return res.status(err.status).json({ code: err.code, message: L(req, en, he) });
  }
  console.error(`${where} error:`, err);
  return res.status(500).json({ message: L(req, 'Something went wrong. Please try again.', 'משהו השתבש. יש לנסות שוב.') });
}

function deny(req: AuthenticatedRequest, res: Response) {
  return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
}

// GET /api/signup-requests/mine — a signed-in login with no account yet.
export const getMySignupRequest = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?.email || !req.user.emailVerified) return res.status(200).json({ status: 'none', reason: null, canResubmit: true });
  try {
    return res.status(200).json(await myRequestStatus(req.user.email));
  } catch (err) { return fail(req, res, err, 'getMySignupRequest'); }
};

// GET /api/signup-requests?view=pending|decided
export const getSignupRequests = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, REVIEWER_ROLES)) return deny(req, res);
  try {
    const view = req.query.view === 'decided' ? 'decided' : 'pending';
    return res.status(200).json({ requests: await listSignupRequests(req.user, view) });
  } catch (err) { return fail(req, res, err, 'getSignupRequests'); }
};

// POST /api/signup-requests/:id/approve  { identityChecked: true }
export const approveSignupRequestHandler = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, REVIEWER_ROLES)) return deny(req, res);
  const { id } = req.params;
  if (!isValidDocId(id)) return fail(req, res, new SignupRequestError(404, 'NOT_FOUND'), '');
  if (req.body?.identityChecked !== true) {
    return res.status(400).json({ message: L(req, 'Confirm that you checked this student in HIT’s records.', 'יש לאשר שבדקת את הסטודנט/ית ברשומות של HIT.') });
  }
  try {
    return res.status(200).json({ success: true, ...(await approveSignupRequest(id, req.user)) });
  } catch (err) { return fail(req, res, err, 'approveSignupRequest'); }
};

// POST /api/signup-requests/:id/reject  { reason }
export const rejectSignupRequestHandler = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, REVIEWER_ROLES)) return deny(req, res);
  const { id } = req.params;
  if (!isValidDocId(id)) return fail(req, res, new SignupRequestError(404, 'NOT_FOUND'), '');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > MAX_REASON) {
    return res.status(400).json({ message: L(req, `Write a reason (up to ${MAX_REASON} characters).`, `יש לכתוב סיבה (עד ${MAX_REASON} תווים).`) });
  }
  try {
    return res.status(200).json({ success: true, ...(await rejectSignupRequest(id, req.user, reason)) });
  } catch (err) { return fail(req, res, err, 'rejectSignupRequest'); }
};

// GET /api/signup-requests/settings — which faculties accept requests.
export const getSignupRequestSettings = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) return deny(req, res);
  try {
    return res.status(200).json({ facultyIds: await getApprovalFaculties() });
  } catch (err) { return fail(req, res, err, 'getSignupRequestSettings'); }
};

// PUT /api/signup-requests/settings  { facultyIds }
export const putSignupRequestSettings = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, ['system_admin'])) return deny(req, res);
  const ids: unknown = req.body?.facultyIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && !!MAJORS_BY_FACULTY[id])) {
    return res.status(400).json({ message: L(req, 'Invalid faculty.', 'פקולטה לא תקינה.') });
  }
  try {
    const before = await getApprovalFaculties();
    const facultyIds = await setApprovalFaculties(ids, req.user.uid);
    await logAuditEvent({
      userId: req.user.uid, userRole: req.user.role, userDisplayName: req.user.displayName,
      action: 'signup_approval_settings_changed', entityType: 'system', entityId: 'signupApproval',
      oldValue: { facultyIds: before }, newValue: { facultyIds },
    });
    return res.status(200).json({ facultyIds });
  } catch (err) { return fail(req, res, err, 'putSignupRequestSettings'); }
};
