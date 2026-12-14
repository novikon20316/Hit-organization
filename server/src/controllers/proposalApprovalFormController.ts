// src/controllers/proposalApprovalFormController.ts
//
// "טופס אישור הצעת מחקר" — see services/proposalApprovalForm.ts.
//   GET /api/proposal-approval-forms/:milestoneId — the form, for its signers
//       and coordinator-tier staff in scope (never the student).
// Signing is the chain approval itself: POST /api/coordinator/:milestoneId/approve
// with { signedFormSection }; sending it back is the chain rejection.
import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { isValidDocId } from '../services/idValidation.js';
import { authorizeStageActor } from '../services/milestoneRouting.js';
import type { ChainStage } from '../services/workflowTemplates.js';
import {
  buildAutoFill,
  canViewForm,
  isProposalApprovalMilestone,
  isSectionRole,
  readForm,
  sectionValidity,
} from '../services/proposalApprovalForm.js';

const AWAITING_STATUSES = new Set(['submitted', 'supervisor_graded']);

export const getProposalApprovalForm = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const { milestoneId } = req.params;
  if (!isValidDocId(milestoneId)) return res.status(400).json({ message: L(req, 'Invalid milestone.', 'מזהה אבן הדרך אינו תקין.') });
  res.set('Cache-Control', 'no-store');
  try {
    const milestone = (await db.collection('milestones').doc(milestoneId).get()).data();
    if (!milestone) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    if (!isProposalApprovalMilestone(milestone)) {
      return res.status(404).json({ code: 'NOT_APPLICABLE', message: L(req, 'This milestone has no approval form.', 'לאבן דרך זו אין טופס אישור.') });
    }
    const { allowed, resource } = await canViewForm(req.user, milestoneId, milestone);
    if (!allowed) return res.status(403).json({ message: L(req, 'You do not have access to this form.', 'אין לך גישה לטופס זה.') });

    const routing: ChainStage[] = milestone.routing ?? [];
    const stage = routing[milestone.currentStageIndex ?? 0];
    const awaiting = !!stage && stage.action === 'approve' && AWAITING_STATUSES.has(milestone.status) && isSectionRole(stage.role);
    const currentRole = awaiting ? stage!.role : null;
    const supervisorIds = [milestone.supervisorId, milestone.secondarySupervisorId].filter(Boolean) as string[];
    // Only the responsible supervisor signs the supervisor line (see
    // approveChainMilestone) — the co-supervisor may view, not sign.
    const supervisorOnlyPrimary = currentRole === 'supervisor' && !!milestone.supervisorId && req.user.uid !== milestone.supervisorId;
    const canSign = awaiting && !supervisorOnlyPrimary
      && await authorizeStageActor(req.user, stage!, resource, supervisorIds, milestone.examinerIds ?? []);

    const stored = await readForm(milestoneId);
    // While the supervisor is still to sign, show the live auto-fill (what
    // their signature will cover); after that, what was signed.
    const signedAutoFill = stored?.sections?.supervisor ? stored.autoFill : null;
    const autoFill = signedAutoFill ?? await buildAutoFill(milestone);
    const sections = stored?.sections ?? {};
    const validity = stored ? await sectionValidity(stored) : {};

    return res.status(200).json({
      milestoneId,
      projectId: milestone.projectId ?? null,
      milestoneName: { he: milestone.nameHe ?? '', en: milestone.nameEn ?? '' },
      status: milestone.status ?? 'pending',
      approved: milestone.status === 'coordinator_approved',
      currentRole,
      canSign,
      autoFill,
      sections,
      validity,
      lastReturn: stored?.lastReturn ?? null,
      finalApprovalDate: sections.grad_school_head?.signature?.signedAt ?? null,
    });
  } catch (error) {
    console.error('getProposalApprovalForm error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the form.', 'טעינת הטופס נכשלה.') });
  }
};
