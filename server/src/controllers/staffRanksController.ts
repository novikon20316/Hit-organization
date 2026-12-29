// controllers/staffRanksController.ts
// Staff Ranks screen: a supervisor's academic title and rank, edited by the
// administrative coordinator and above. See services/staffRankEdit.ts.

import type { Response } from 'express';
import { hasAnyRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { listStaffRanks, RANK_EDITOR_ROLES, setStaffRank, StaffRankError } from '../services/staffRankEdit.js';
import { isValidDocId } from '../services/idValidation.js';
import { L } from '../utils/localize.js';

function fail(req: AuthenticatedRequest, res: Response, err: unknown) {
  if (err instanceof StaffRankError) {
    const n = err.theses;
    const [en, he] = ({
      INVALID: ['Choose a title and a rank.', 'יש לבחור תואר ודרגה.'],
      NOT_FOUND: ['Supervisor not found.', 'המנחה לא נמצא/ה.'],
      OUT_OF_SCOPE: ['This supervisor is not in your faculty.', 'המנחה אינו/ה בפקולטה שלך.'],
      OWN_RANK: ['You can’t change your own rank.', 'לא ניתן לשנות את הדרגה של עצמך.'],
      ADMIN_ONLY: ['Only a system admin can change this person’s rank.', 'רק מנהל/ת מערכת יכול/ה לשנות את הדרגה של משתמש/ת זה/זו.'],
      THESES_AFFECTED: [
        `This person supervises ${n} running thes${n === 1 ? 'is' : 'es'}. With this rank they can’t be put on new Electrical theses. The current ones stay with them.`,
        `המנחה מנחה כעת ${n === 1 ? 'תזה פעילה אחת' : `${n} תזות פעילות`}. בדרגה זו לא ניתן לשבץ אותם לתזות חדשות בהנדסת חשמל. התזות הקיימות יישארו אצלם.`,
      ],
    } as Record<string, [string, string]>)[err.code] ?? ['Request failed.', 'הבקשה נכשלה.'];
    return res.status(err.status).json({ code: err.code, message: L(req, en, he) });
  }
  console.error('staffRanks error:', err);
  return res.status(500).json({ message: L(req, 'Something went wrong. Please try again.', 'משהו השתבש. יש לנסות שוב.') });
}

const deny = (req: AuthenticatedRequest, res: Response) => res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });

// GET /api/admin/staff-ranks
export const getStaffRanks = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, RANK_EDITOR_ROLES)) return deny(req, res);
  try {
    return res.status(200).json({ staff: await listStaffRanks(req.user) });
  } catch (err) { return fail(req, res, err); }
};

// PUT /api/admin/staff-ranks/:id  { academicTitle, academicRank, confirm? }
export const putStaffRank = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, RANK_EDITOR_ROLES)) return deny(req, res);
  const { id } = req.params;
  if (!isValidDocId(id)) return fail(req, res, new StaffRankError(404, 'NOT_FOUND'));
  try {
    return res.status(200).json(await setStaffRank(req.user, id, req.body ?? {}));
  } catch (err) { return fail(req, res, err); }
};
