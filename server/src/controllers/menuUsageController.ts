// src/controllers/menuUsageController.ts
// Menu-usage counting and its report — see services/menuUsage.ts.

import type { Response } from 'express';
import { getUserRoles, hasAnyRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { getMenuUsage, isMenuKey, isMenuPlatform, recordMenuClick, MENU_USAGE_PERIODS } from '../services/menuUsage.js';
import { L } from '../utils/localize.js';

/** POST /api/menu-usage { platform, role, key } — any signed-in user. `role`
 *  is the one whose menu they clicked in; it must be a role they hold. */
export const recordMenuUsage = async (req: AuthenticatedRequest, res: Response) => {
  const { platform, role, key } = req.body ?? {};
  if (!isMenuPlatform(platform) || !isMenuKey(key) || !getUserRoles(req.user).includes(role)) {
    return res.status(400).json({ error: L(req, 'Invalid menu usage entry.', 'רשומת שימוש בתפריט לא תקינה.') });
  }
  // Best effort: a lost count matters to no one, and a 5xx here would be
  // reported to the admins as a system error.
  await recordMenuClick(platform, role, key).catch((err) => console.error('recordMenuClick failed:', err));
  return res.status(200).json({ success: true });
};

/** GET /api/admin/menu-usage?days=7|30|90 — system_admin only. */
export const getMenuUsageAdmin = async (req: AuthenticatedRequest, res: Response) => {
  if (!hasAnyRole(req.user, ['system_admin'])) {
    return res.status(403).json({ message: L(req, 'Access denied: system_admin only.', 'הגישה נדחתה: מנהל מערכת בלבד.') });
  }
  const days = Number(req.query.days ?? 30);
  if (!(MENU_USAGE_PERIODS as readonly number[]).includes(days)) {
    return res.status(400).json({ message: L(req, 'Unknown period.', 'תקופה לא מוכרת.') });
  }
  try {
    return res.status(200).json(await getMenuUsage(days));
  } catch (error) {
    console.error('getMenuUsageAdmin error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load menu usage.', 'טעינת נתוני השימוש בתפריטים נכשלה.') });
  }
};
