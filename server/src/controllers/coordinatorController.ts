import admin from 'firebase-admin';
import { nextRejectionCount, milestoneNames } from '../services/milestoneRevisions.js';
import { maybeOpenThesisExamForProject } from '../services/thesisExam.js';
import { Request, Response } from 'express';
import { v2 as cloudinary } from 'cloudinary';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { assignExaminersAndNotify, createDefenseAccessGrant, ExaminerAssignmentInput } from '../services/examinerAccess.js';
import { createZoomMeeting, deleteZoomMeeting, getZoomStartUrl, isZoomConfigured, updateZoomMeeting } from '../services/zoomService.js';
import { sendNotificationEmail } from '../services/emailService.js';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { logAuditEvent } from '../services/auditLog.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import {
  resolveKeepExaminers,
  resolveReplaceExaminer,
  openDefenseSchedulingIfPanelReady,
  findDefenseMilestoneRef,
  reserveDefenseDate,
  validateReservedDate,
  COORDINATOR_PICK_ROLES,
  isCoordinatorPickMode,
  DEFENSE_DATE_COORDINATOR,
  DefenseDateError,
} from '../services/defenseScheduling.js';
import { hasActionGrant, withinCoordinatorScope, resolveProjectScope, resolveMilestoneScope, resolveStaffForScope, type ResourceScope } from '../services/scopeAuthorization.js';
import { deriveProcessType, resolveExaminerSignoffRole, isDefenseDateConfirmed, type ChainStage } from '../services/workflowTemplates.js';
import { authorizeStageActor, isAutoAdvanceStage, isChainDriven, isIdentityKeyedDefense, routingHasExaminerStage, scopeMismatchMessage, statusForStage } from '../services/milestoneRouting.js';
import { onEnterCommitteeStage } from './committeeReviewController.js';
import { resolveCommitteeForProject } from './committeeController.js';
import { notifyUser, clearStaleMilestoneNotifications } from '../services/notify.js';
import { targetScreenFor } from '../services/notificationTargets.js';
import { L } from '../utils/localize.js';
import { projectCardFields } from '../services/projectCardInfo.js';
import { isCsPilotMajor } from '../config/csPilot.js';
import { onSeminarChainComplete, seminarHandoffFields } from '../services/seminarScheduling.js';
import { formRef as proposalFormRef, isProposalApprovalMilestone, isSectionRole, prepareSignedSection, recordReturnToSupervisor } from '../services/proposalApprovalForm.js';

dayjs.extend(utc);
dayjs.extend(timezone);

// Matches the Firestore project document shape exactly
interface ProjectDocument {
  academicYear:       string;
  applicationIds:     string[];
  createdAt:          admin.firestore.Timestamp;
  degreeType:         string;
  deletedAt:          admin.firestore.Timestamp | null;
  descriptionEn:      string;
  descriptionHe:      string;
  enrolledStudentIds: string[];
  examinerIds:        string[];
  facultyId:          string;
  isArchived:         boolean;
  maxStudents:        number;
  projectType:        string;
  requiredSkills:     string[];
  semesterStart:      admin.firestore.Timestamp | null;
  status:             string;
  supervisorId:       string;
  titleEn:            string;
  titleHe:            string;
  updatedAt:          admin.firestore.Timestamp;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXISTING
// ─────────────────────────────────────────────────────────────────────────────

// Coordinator-tier actions (examiner assignment, milestone approval, defense-date
// resolution) — same role set already used by assignDefense below. None of these
// checked role at all before; any authenticated user (including a student) could
// reach them with just a valid login token.
const COORDINATOR_ROLES = ['coordinator', 'administrative_secretary', 'system_admin'];

// approveExaminerRecommendation/rejectExaminerRecommendation only — a
// program_head's own dashboard (program_head/dashboard/page.tsx's
// Approvals tab) surfaces the exact same pending examinerRecommendations
// its own masters students generate, but had no endpoint that could act on
// them (it was display-only). Scoped to just these two functions rather
// than widened into COORDINATOR_ROLES itself, which gates several other
// coordinator-only actions a program_head has no business reaching.
const EXAMINER_RECOMMENDATION_APPROVAL_ROLES = [...COORDINATOR_ROLES, 'program_head'];

// coordinatorApproveMilestone/coordinatorRejectMilestone's LEGACY (non-chain)
// branch only. Legacy milestones predate the configurable per-template
// approval chain (see milestoneRouting.ts's isChainDriven) and so have no
// `routing` to check a role against — administrative_secretary approving
// here used to fall through to the same hardcoded access as `coordinator`
// regardless of whether any template actually assigns her that
// responsibility. She's not an approver by default — only a workflow
// template naming her for a specific milestone type grants that (handled by
// the chain-driven branch's authorizeStageActor check, which reads the
// template's own configured role). Legacy milestones have no such config to
// consult, so they fall back to coordinator/system_admin only, same as
// before the chain feature existed.
const LEGACY_MILESTONE_APPROVAL_ROLES = ['coordinator', 'system_admin'];

/**
 * POST /api/coordinator/projects/:projectId/assign-examiners
 * Body: { examiners: ExaminerAssignmentInput[], milestoneId?: string, studentIds?: string[] }
 *   (legacy `{ examinerIds: string[] }` is still accepted and treated as all-internal)
 *
 * Internal examiners (existing app users) are written onto the project's
 * examinerIds array — they see the assignment in their own dashboard, same
 * as before. External examiners (no app account) get a one-time access
 * link emailed to them instead — see services/examinerAccess.ts.
 */
export const assignExaminers = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }

  const { projectId } = req.params;
  const { examiners, examinerIds, milestoneId, studentIds, lang, weights } = req.body;

  if (typeof projectId !== 'string' || !projectId) {
    return res.status(400).json({ message: L(req, 'Invalid or missing projectId', 'מזהה הפרויקט לא תקין או חסר') });
  }

  const examinerInputs: ExaminerAssignmentInput[] = Array.isArray(examiners)
    ? examiners
    : Array.isArray(examinerIds)
      ? examinerIds.map((uid: string) => ({ type: 'internal' as const, uid }))
      : [];

  if (examinerInputs.length === 0) {
    return res.status(400).json({ message: L(req, 'Invalid examiner list', 'רשימת הבוחנים אינה תקינה') });
  }

  try {
    const projectRef = db.collection('projects').doc(projectId);
    const projectSnap = await projectRef.get();

    if (!projectSnap.exists) {
      return res.status(404).json({ message: L(req, 'Project not found', 'הפרויקט לא נמצא') });
    }
    const project = projectSnap.data()!;

    const assignScope = { facultyId: project.facultyId, major: project.major, degreeLevel: project.degreeType, processType: project.projectType };
    if (!withinCoordinatorScope(req.user, assignScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', assignScope)) {
      return res.status(403).json({ message: L(req, 'This project is outside your assigned scope.', 'הפרויקט הזה מחוץ לתחום האחריות שהוקצה לך.') });
    }

    let thesisUrl = '';
    if (typeof milestoneId === 'string' && milestoneId) {
      const milestoneRef = db.collection('milestones').doc(milestoneId);
      const milestoneSnap = await milestoneRef.get();
      // MEDIUM FIX: milestoneId is caller-supplied and was never checked
      // against the projectId this request was already scope-validated
      // for — a coordinator with scope only over their own faculty's
      // project A could pass projectId: A (in-scope) but milestoneId
      // pointing at a different faculty's milestone B, silently
      // overwriting B's gradeWeights and leaking B's fileUrls[0] into the
      // assignment email sent to A's newly-invited examiner.
      if (milestoneSnap.exists && milestoneSnap.data()?.projectId !== projectId) {
        return res.status(400).json({ message: L(req, 'milestoneId does not belong to this project.', 'מזהה אבן הדרך אינו משויך לפרויקט זה.') });
      }
      thesisUrl = milestoneSnap.data()?.fileUrls?.[0] ?? '';

      // Optional custom grade weights (web's AssignExaminersModal / mobile's
      // equivalent both collect and validate these client-side, but nothing
      // ever sent them on until this was wired up). Only meaningful once
      // graders are actually assigned — computeWeightedFinalGrade /
      // computeIdentityWeightedFinalGrade reads it off the milestone doc
      // when submitMilestoneGrade finishes scoring. Fractions re-validated
      // here since the client-side 100% check is only a UX nicety.
      //
      // BUG FIX: `milestoneId` here is the FINAL_REPORT milestone (the one
      // whose approval opens this modal — see its own fileUrls lookup just
      // above), but grading/scheduling happens on a SEPARATE `type:
      // 'defense'` milestone doc for the same project (found by
      // findDefenseMilestoneRef, same as defenseScheduling.ts's own lookup).
      // Writing gradeWeights onto milestoneRef (final_report) previously
      // landed on a doc nothing ever reads scoring weights from — configured
      // weights silently never took effect, always falling back to
      // gradeEngine.ts's default split regardless of what a coordinator
      // entered. Resolve and write onto the actual defense doc instead.
      //
      // Shape depends on the milestone's model: legacy defense milestones
      // persist the old {supervisorWeight, examiner1Weight, examiner2Weight}
      // triple; identity-keyed ones (examinerScores present) persist a
      // single per-examiner {supervisorWeight, examinerWeight} — accept
      // either input key name (examiner1/2Weight are always configured
      // equal in practice, no client offers asymmetric slots) and persist
      // whichever shape this milestone expects.
      if (weights && typeof weights === 'object' && milestoneSnap.exists) {
        const supervisorWeight = Number(weights.supervisorWeight);
        const examinerWeight = Number(weights.examinerWeight ?? weights.examiner1Weight ?? weights.examiner2Weight);
        if (![supervisorWeight, examinerWeight].every((w) => Number.isFinite(w) && w >= 0)) {
          return res.status(400).json({ message: L(req, 'Invalid grade weights.', 'משקלי הציון אינם תקינים.') });
        }
        // Panel size is configurable per faculty/degree (see
        // workflowTemplates.ts's examinerCount) — total examiner allocation
        // is examinerInputs.length * examinerWeight either way, since every
        // examiner slot shares the same weight (see IdentityGradeWeights).
        if (Math.abs(supervisorWeight + examinerInputs.length * examinerWeight - 1) > 0.01) {
          return res.status(400).json({ message: L(req, 'Grade weights must sum to 100%.', 'סכום משקלי הציון צריך להיות 100%.') });
        }
        try {
          const defenseRef = await findDefenseMilestoneRef(projectId);
          const defenseSnap = await defenseRef.get();
          const gradeWeights = isIdentityKeyedDefense(defenseSnap.data() ?? {})
            ? { supervisorWeight, examinerWeight }
            : { supervisorWeight, examiner1Weight: examinerWeight, examiner2Weight: examinerWeight };
          await defenseRef.update({ gradeWeights });
        } catch (err) {
          // No 'defense' milestone exists yet for this project — same
          // best-effort tolerance as openDefenseSchedulingIfPanelReady below;
          // don't fail the whole examiner-assignment request over it.
          console.error(`Failed to persist gradeWeights for project ${projectId}:`, err);
        }
      }
    }

    const resolvedStudentIds: string[] = Array.isArray(studentIds) && studentIds.length
      ? studentIds
      : project.enrolledStudentIds ?? [];
    const studentSnaps = await Promise.all(
      resolvedStudentIds.map((sid: string) => db.collection('users').doc(sid).get())
    );
    const studentName = studentSnaps.map((s) => s.data()?.displayName).filter(Boolean).join(', ');

    const result = await assignExaminersAndNotify(examinerInputs, {
      projectId,
      thesisTitle: project.titleHe || project.titleEn || '',
      studentName,
      milestoneId: typeof milestoneId === 'string' ? milestoneId : undefined,
      thesisUrl,
      lang: lang === 'en' ? 'en' : 'he',
    });

    await projectRef.update({
      examinerIds: result.internalUids,
      examinerNames: result.examinerNames,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // Propagate the same panel onto every OTHER examiner-graded milestone
    // for this project (e.g. a Poster-session milestone using the new
    // 'examiner' ChainRole — see workflowTemplates.ts) — the defense
    // milestone keeps its own independent population via assignDefense's
    // defensePanel-driven flow, untouched, so it's explicitly excluded here.
    try {
      const otherExaminerMilestonesSnap = await db.collection('milestones')
        .where('projectId', '==', projectId)
        .where('requiresExaminers', '==', true)
        .get();
      await Promise.all(
        otherExaminerMilestonesSnap.docs
          .filter((d) => d.data().type !== 'defense')
          .map((d) => d.ref.update({
            examinerIds: result.internalUids,
            examinerNames: result.examinerNames,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          }))
      );
    } catch (err) {
      console.error(`assignExaminers: failed to propagate examinerIds onto non-defense milestones for project ${projectId}:`, err);
    }

    await openDefenseSchedulingIfPanelReady(projectId, result);

    // Examiner assignment was never written to any audit trail before this —
    // logAuditEvent had no matching action, so this is a new gap-fill as
    // well as the project-record entry itself.
    await logAuditEvent({
      userId: req.user!.uid,
      userRole: req.user!.role,
      action: 'examiner_assigned',
      entityType: 'project',
      entityId: projectId,
      newValue: { internalUids: result.internalUids, externalNotified: result.externalNotified.map((e) => e.email) },
    });
    await logProjectRecordEntry({
      projectId,
      type: 'examiner_assigned',
      actorId: req.user!.uid,
      actorRole: req.user!.role,
      data: {
        milestoneId: typeof milestoneId === 'string' ? milestoneId : null,
        internalUids: result.internalUids,
        externalNotified: result.externalNotified.map((e) => ({ name: e.name, email: e.email })),
        externalFailed: result.externalFailed.map((e) => ({ name: e.name, email: e.email })),
      },
    });

    res.status(200).json({
      message: 'Examiners assigned',
      internalAssigned: result.internalUids,
      externalNotified: result.externalNotified,
      externalFailed: result.externalFailed,
    });
  } catch (error) {
    console.error('Assignment failed:', error);
    res.status(500).json({ message: L(req, 'Failed to assign examiners', 'מינוי הבוחנים נכשל') });
  }
};

/**
 * GET /api/coordinator/examiner-recommendations
 * Pending examiner recommendations submitted by supervisors in the
 * coordinator's own faculty. Called by coordinator/home.tsx.
 */
export const getCoordinatorExaminerRecommendations = async (req: AuthenticatedRequest, res: Response) => {
  // Previously missing entirely — any authenticated user with a facultyId
  // (including a student) could reach this. Bring it in line with its
  // sibling coordinator endpoints.
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  if (!req.user.facultyId && req.user.coordinatorScopes.length === 0) {
    return res.status(400).json({ message: L(req, 'Coordinator has no facultyId assigned.', 'לרכז לא הוקצתה פקולטה.') });
  }

  try {
    const isSystemAdmin = hasAnyRole(req.user, ['system_admin']);
    // Narrow to the coordinator's assigned coordinatorScopes' faculties when
    // configured (see scopeAuthorization.ts) — otherwise falls back to their
    // own real facultyId. WIDENING BUG FIX: only a genuine system_admin
    // (whose facultyId is 'all' because they legitimately see everything)
    // skips the filter below. administrative_secretary's facultyId is ALSO
    // the literal string 'all' (see CROSS_FACULTY_ROLES in
    // userController.ts) but that's a provisioning sentinel, not a grant —
    // her real scope lives in coordinatorScopes. With none assigned yet, the
    // old code fell back to `[facultyId]` = `['all']`, which then satisfied
    // the `!scopeFacultyIds.includes('all')` check below and skipped the
    // filter entirely — silently handing her every faculty's pending
    // recommendations instead of none.
    const scopeFacultyIds = [...new Set(
      req.user.coordinatorScopes.length > 0
        ? req.user.coordinatorScopes.map((s) => s.facultyId)
        : (req.user.facultyId && req.user.facultyId !== 'all' ? [req.user.facultyId] : [])
    )];

    let query: FirebaseFirestore.Query = db.collection('examinerRecommendations').where('status', '==', 'pending');
    if (!isSystemAdmin) {
      if (scopeFacultyIds.length === 0) {
        // No scope assigned yet — nothing to see, not "everything".
        return res.status(200).json({ recommendations: [] });
      }
      query = query.where('facultyId', 'in', scopeFacultyIds.slice(0, 10));
    }
    const snap = await query.get();

    const recommendations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return res.status(200).json({ recommendations });
  } catch (error: any) {
    console.error('getCoordinatorExaminerRecommendations error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load examiner recommendations.', 'טעינת המלצות הבוחנים נכשלה.') });
  }
};

/**
 * POST /api/coordinator/examiner-recommendations/:id/approve
 * Approves the supervisor's recommended examiner list. Internal examiners
 * are assigned onto the project (same effect as assignExaminers); external
 * examiners each get a one-time access link emailed to them.
 */
export const approveExaminerRecommendation = async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const coordinatorId = req.user?.uid;
  if (!coordinatorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, EXAMINER_RECOMMENDATION_APPROVAL_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing recommendation id.', 'חסר מזהה המלצה.') });

  try {
    const recRef  = db.collection('examinerRecommendations').doc(id);
    const recSnap = await recRef.get();
    if (!recSnap.exists) return res.status(404).json({ message: L(req, 'Recommendation not found.', 'ההמלצה לא נמצאה.') });

    const rec = recSnap.data()!;
    if (rec.status !== 'pending') {
      return res.status(400).json({ message: L(req, `Recommendation already ${rec.status}.`, `ההמלצה כבר טופלה (סטטוס: ${rec.status}).`) });
    }

    const projectId  = rec.projectId;
    const projectSnap = await db.collection('projects').doc(projectId).get();
    if (!projectSnap.exists) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    const project = projectSnap.data()!;

    const approveScope = { facultyId: project.facultyId, major: project.major, degreeLevel: project.degreeType, processType: project.projectType };
    if (!withinCoordinatorScope(req.user, approveScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', approveScope)) {
      return res.status(403).json({ message: L(req, 'This recommendation is outside your assigned scope.', 'ההמלצה הזו מחוץ לתחום האחריות שהוקצה לך.') });
    }

    const studentSnaps = await Promise.all(
      (project.enrolledStudentIds ?? []).map((sid: string) => db.collection('users').doc(sid).get())
    );
    const studentName = studentSnaps.map((s) => s.data()?.displayName).filter(Boolean).join(', ');

    // Some faculties require a second sign-off on the recommended examiner
    // list before invitations actually go out — configurable per template
    // (see workflowTemplates.ts's examinerSignoffRole; defaults to
    // grad_school_head for msc_thesis, none for everything else, matching
    // this app's original hardcoded behavior). Snapshotting the resolved
    // role onto the recommendation doc now means the second-tier approver
    // doesn't shift if the template changes again later.
    const processType = deriveProcessType(project.degreeType, project.projectType);
    const signoffRole = await resolveExaminerSignoffRole(project.facultyId, processType, project.major ?? null);
    if (signoffRole) {
      // Transaction, not a plain update(): two near-simultaneous approve
      // calls on the same pending recommendation could otherwise both pass
      // the `rec.status !== 'pending'` check above before either writes.
      try {
        await db.runTransaction(async (transaction) => {
          const freshSnap = await transaction.get(recRef);
          if (freshSnap.data()?.status !== 'pending') throw new Error('ALREADY_DECIDED');
          transaction.update(recRef, {
            status: 'coordinator_approved',
            coordinatorApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
            coordinatorApprovedBy: coordinatorId,
            signoffRole,
          });
        });
      } catch (err: any) {
        if (err?.message === 'ALREADY_DECIDED') {
          return res.status(400).json({ message: L(req, `Recommendation already ${(await recRef.get()).data()?.status}.`, `ההמלצה כבר טופלה (סטטוס: ${(await recRef.get()).data()?.status}).`) });
        }
        throw err;
      }
      await logAuditEvent({
        userId: coordinatorId,
        userRole: req.user!.role,
        action: 'examiner_approval_requested',
        entityType: 'examinerRecommendation',
        entityId: id,
        newValue: { projectId, processType, signoffRole },
      });
      return res.status(200).json({
        success: true,
        message: `Approved — awaiting sign-off (${signoffRole}) before invitations are sent.`,
        requiresFurtherApproval: true,
        signoffRole,
      });
    }

    // Atomically claim this recommendation before sending any invitations —
    // two near-simultaneous approve calls on the same pending recommendation
    // could otherwise both pass the `rec.status !== 'pending'` check above
    // and both email the same external examiners. The lock is cleared again
    // if anything below throws, so a failed attempt can still be retried.
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(recRef);
        const freshData = freshSnap.data();
        if (freshData?.status !== 'pending' || freshData?.approvalInProgress) throw new Error('ALREADY_DECIDED');
        transaction.update(recRef, { approvalInProgress: true });
      });
    } catch (err: any) {
      if (err?.message === 'ALREADY_DECIDED') {
        return res.status(400).json({ message: L(req, `Recommendation already ${(await recRef.get()).data()?.status}.`, `ההמלצה כבר טופלה (סטטוס: ${(await recRef.get()).data()?.status}).`) });
      }
      throw err;
    }

    try {
      const examinerInputs: ExaminerAssignmentInput[] = (rec.recommendedExaminers ?? []).map((ex: any) =>
        ex.type === 'internal'
          ? { type: 'internal' as const, uid: ex.internalUserId }
          : { type: 'external' as const, name: ex.name, email: ex.email, institution: ex.institution }
      );

      const result = await assignExaminersAndNotify(examinerInputs, {
        projectId,
        thesisTitle: rec.projectTitleHe || rec.projectTitleEn || project.titleHe || '',
        studentName,
        lang: 'he',
      });

      await db.collection('projects').doc(projectId).update({
        examinerIds: result.internalUids,
        examinerNames: result.examinerNames,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      await openDefenseSchedulingIfPanelReady(projectId, result);

      await recRef.update({
        status:     'approved',
        decidedAt:  admin.firestore.FieldValue.serverTimestamp(),
        decidedBy:  coordinatorId,
        approvalInProgress: admin.firestore.FieldValue.delete(),
      });

      return res.status(200).json({
        success: true,
        message: 'Recommendation approved.',
        internalAssigned: result.internalUids,
        externalNotified: result.externalNotified,
        externalFailed:   result.externalFailed,
      });
    } catch (err) {
      await recRef.update({ approvalInProgress: admin.firestore.FieldValue.delete() }).catch(() => {});
      throw err;
    }
  } catch (error: any) {
    console.error('approveExaminerRecommendation error:', error);
    return res.status(500).json({ message: L(req, 'Failed to approve recommendation.', 'אישור ההמלצה נכשל.') });
  }
};

/**
 * POST /api/coordinator/examiner-recommendations/:id/reject
 * No examiners are assigned — the coordinator will pick examiners manually
 * via assign-examiners instead.
 */
export const rejectExaminerRecommendation = async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const coordinatorId = req.user?.uid;
  if (!coordinatorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, EXAMINER_RECOMMENDATION_APPROVAL_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing recommendation id.', 'חסר מזהה המלצה.') });

  try {
    const recRef  = db.collection('examinerRecommendations').doc(id);
    const recSnap = await recRef.get();
    if (!recSnap.exists) return res.status(404).json({ message: L(req, 'Recommendation not found.', 'ההמלצה לא נמצאה.') });
    const rec = recSnap.data()!;

    const rejectScope = (await resolveProjectScope(rec.projectId)) ?? { facultyId: rec.facultyId ?? '' };
    if (!withinCoordinatorScope(req.user, rejectScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', rejectScope)) {
      return res.status(403).json({ message: L(req, 'This recommendation is outside your assigned scope.', 'ההמלצה הזו מחוץ לתחום האחריות שהוקצה לך.') });
    }

    // Transaction, not a plain update(): unlike its approveExaminerRecommendation
    // sibling, this never checked rec.status at all — a reject racing in
    // after a concurrent approve (which may have already invited external
    // examiners / assigned internal ones and set status: 'approved') could
    // still flip status back to 'rejected', leaving the recommendation
    // looking rejected in the UI while real invitations already went out
    // and can't be un-sent.
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(recRef);
        if (freshSnap.data()?.status !== 'pending') {
          throw new Error('ALREADY_DECIDED');
        }
        transaction.update(recRef, {
          status:    'rejected',
          decidedAt: admin.firestore.FieldValue.serverTimestamp(),
          decidedBy: coordinatorId,
        });
      });
    } catch (err: any) {
      if (err?.message === 'ALREADY_DECIDED') {
        return res.status(400).json({ message: L(req, `Recommendation already ${(await recRef.get()).data()?.status}.`, `ההמלצה כבר טופלה (סטטוס: ${(await recRef.get()).data()?.status}).`) });
      }
      throw err;
    }

    return res.status(200).json({ success: true, message: 'Recommendation rejected.' });
  } catch (error: any) {
    console.error('rejectExaminerRecommendation error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reject recommendation.', 'דחיית ההמלצה נכשלה.') });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// NEW — 4 missing functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/coordinator/dashboard
 * Returns all projects in the coordinator's faculty, with their milestones
 * stitched in, plus a count of milestones pending coordinator review.
 * Called by coordinator/home.tsx on mount alongside GET /api/users/profile.
 */
export const getCoordinatorDashboard = async (req: AuthenticatedRequest, res: Response) => {
  const coordinatorId = req.user?.uid;
  if (!coordinatorId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }

  try {
    const coordinatorSnap = await db.collection('users').doc(coordinatorId).get();
    if (!coordinatorSnap.exists) return res.status(404).json({ message: L(req, 'Coordinator user record not found.', 'רשומת המשתמש של הרכז לא נמצאה.') });

    const coordinatorData = coordinatorSnap.data();
    const facultyId = coordinatorData?.facultyId;
    if (!facultyId) return res.status(400).json({ message: L(req, 'Coordinator has no facultyId assigned.', 'לרכז לא הוקצתה פקולטה.') });

    // BUG FIX: this used to query straight off the account's own facultyId
    // field, which is just the user's "home" faculty (e.g. from a supervisor
    // role) and is independent of where they actually hold coordinator
    // authority. A user who's a coordinator in one faculty but also a
    // supervisor (or any other role) in another, with their facultyId field
    // set to that other faculty, could see and act on that other faculty's
    // projects/milestones here — the coordinator dashboard's real scope must
    // come from coordinatorScopes, same as getCoordinatorExaminerRecommendations
    // above. A coordinator with no coordinatorScopes configured falls back to
    // their own facultyId, same as withinCoordinatorScope's fallback in
    // scopeAuthorization.ts.
    const coordinatorScopes = coordinatorData?.coordinatorScopes ?? [];
    const scopeFacultyIds: string[] = coordinatorScopes.length
      ? Array.from(new Set(coordinatorScopes.map((s: { facultyId: string }) => s.facultyId)))
      : [facultyId];
    const isAllFaculties = scopeFacultyIds.includes('all');

    let projectsQuery: FirebaseFirestore.Query = db.collection('projects');
    let milestonesQuery: FirebaseFirestore.Query = db.collection('milestones');
    if (!isAllFaculties) {
      // Firestore 'in' caps at 10 values — matches the same cap already
      // applied in getCoordinatorExaminerRecommendations above.
      projectsQuery = projectsQuery.where('facultyId', 'in', scopeFacultyIds.slice(0, 10));
      milestonesQuery = milestonesQuery.where('facultyId', 'in', scopeFacultyIds.slice(0, 10));
    }

    const [projectsSnap, milestonesSnap, notifSnap] = await Promise.all([
      projectsQuery.get(),
      milestonesQuery.get(),
      db.collection('notifications')
        .where('recipientId', '==', coordinatorId)
        .where('isRead', '==', false)
        .get(),
    ]);

    // Archived projects (see services/projectErasure.ts) never showed up
    // filtered before — isArchived/deletedAt existed but nothing read them.
    // Firestore can't query `isArchived == false` directly since older
    // project docs predate the field entirely (a missing field never
    // matches an equality filter), so this excludes in-memory instead.
    const activeProjectDocs = projectsSnap.docs.filter((doc) => !doc.data().isArchived);

    // ── Index projects by ID for O(1) lookup ──────────────────────────────
    const projectsById: Record<string, any> = {};
    activeProjectDocs.forEach((doc) => {
      projectsById[doc.id] = { id: doc.id, ...doc.data() };
    });

    // ── Collect all unique userIds we need to resolve ─────────────────────
    // (supervisors + enrolled students across all projects)
    const userIdsToFetch = new Set<string>();
    activeProjectDocs.forEach((doc) => {
      const data = doc.data();
      if (data.supervisorId) userIdsToFetch.add(data.supervisorId);
      (data.enrolledStudentIds ?? []).forEach((id: string) => userIdsToFetch.add(id));
    });

    // ── Batch-fetch all users in parallel (one call per user, all parallel) ─
    const userSnaps = await Promise.all(
      [...userIdsToFetch].map((uid) => db.collection('users').doc(uid).get())
    );
    const usersById: Record<string, string> = {}; // uid → displayName
    userSnaps.forEach((snap) => {
      if (snap.exists) usersById[snap.id] = snap.data()?.displayName ?? 'Unknown';
    });

    // ── Build enriched structures in one pass over milestones ─────────────
    const milestonesByProject: Record<string, any[]> = {};
    const pendingMilestones: any[] = [];

    milestonesSnap.docs.forEach((doc) => {
      const data = doc.data();
      const pid  = data.projectId;
      const project = projectsById[pid];
      // Not in projectsById means either archived (filtered out above) or
      // gone — either way it shouldn't surface as a ghost pending-milestone
      // with blank project info.
      if (!project) return;

      // Raw milestone docs have no studentNames of their own (that's derived
      // from the project's enrolledStudentIds) — compute it once here so
      // every milestone nested under project.milestones[] has it, not just
      // the ones that make it into pendingMilestones below. The Defenses tab
      // (coordinator/home.tsx) reads milestone.studentNames off every bucket
      // sourced from project.milestones[], including ones that never touch
      // pendingMilestones (stuck-pending, awaiting-date, scheduled-upcoming,
      // expired-ungraded) — omitting it crashed that tab with "Cannot read
      // property 'join' of undefined".
      const studentNames = (project?.enrolledStudentIds ?? [])
        .map((id: string) => usersById[id] ?? id);

      if (!milestonesByProject[pid]) milestonesByProject[pid] = [];
      milestonesByProject[pid].push({ id: doc.id, ...data, studentNames });

      // ── pendingMilestones: submitted, supervisor_graded, graded, or coordinator_approved ──
      if (
        data.status === 'submitted' ||
        data.status === 'supervisor_graded' ||
        data.status === 'graded' ||
        data.status === 'coordinator_approved'
      ) {
        pendingMilestones.push({
          id:               doc.id,
          projectId:        pid,
          projectTitleHe:   project?.titleHe   ?? '',
          projectTitleEn:   project?.titleEn   ?? '',
          facultyId:        data.facultyId     ?? project?.facultyId ?? '',
          type:             data.type,
          // Snapshotted from the workflow template at enrollment (see
          // services/projectEnrollment.ts) — the only real name a custom
          // (`custom_xxxxx`-typed) milestone has; the client's MILESTONE_LABEL
          // map only covers the 5 legacy built-in types.
          nameHe:           data.nameHe ?? null,
          nameEn:           data.nameEn ?? null,
          status:           data.status,
          submittedAt:      data.submittedAt?.toDate?.()?.toISOString() ?? null,
          // Chain-driven milestones (see services/milestoneRouting.ts) can
          // sit at a status this array's own filter matches (e.g.
          // 'supervisor_graded') while their CURRENT stage is actually owned
          // by a different role/action — the coordinator dashboard's Pending
          // tab needs these to tell "genuinely awaiting my approval right
          // now" apart from "just happens to share a coarse status string".
          routing:          data.routing ?? null,
          currentStageIndex: data.currentStageIndex ?? 0,
          chainPrecheckComplete: data.chainPrecheckComplete ?? false,

          // ── The fields the frontend was missing ──────────────────────
          supervisorScore:   data.supervisorScore   ?? null,
          supervisorComment: data.supervisorComment ?? null,
          submissionNote:    data.submissionNote    ?? null,
          fileUrls:          data.fileUrls          ?? [],
          revisionHistory:   data.revisionHistory   ?? [],
          // The research-proposal form's own field spec + the student's
          // submitted values (see addResearchProposalStudentForm.ts) — lets
          // PendingMilestoneCard.tsx render the filled-in document instead of
          // just the generic submissionNote/fileUrls.
          studentFormFields: data.studentFormFields ?? null,
          studentFormData:   data.studentFormData   ?? null,
          supervisorSignedByName: data.supervisorSignedByName ?? null,
          supervisorSignedAt: data.supervisorSignedAt?.toDate?.()?.toISOString() ?? null,

          studentNames,
          studentIds:        project?.enrolledStudentIds ?? [],
          supervisorId:      project?.supervisorId       ?? '',
          supervisorName:    project?.supervisorId
                               ? (usersById[project.supervisorId] ?? 'Unknown')
                               : 'Unassigned',

          examinerIds:       data.examinerIds     ?? [],
          examinerScores:    data.examinerScores  ?? null,
          examiner1Score:    data.examiner1Score  ?? null,
          examiner2Score:    data.examiner2Score  ?? null,
          gradeWeights:      data.gradeWeights    ?? null,
          dueDate:           data.dueDate        ?? null,
          // The resolved defense date (see defenseScheduling.ts's
          // finalizeMatchedDate) is written to `dueDate` (read just above),
          // the same field every other milestone type's due date lives in —
          // only expose it here once the status confirms that actually
          // happened (see isDefenseDateConfirmed).
          defenseDate:       isDefenseDateConfirmed(data.status) ? (data.dueDate ?? null) : null,
          defenseRoom:       data.defenseRoom    ?? null,
        });
      }
    });

    // ── Build final projects list (same as before, now using cached data) ──
    // Semester + supervisor names (main first) for each project card.
    const cardFields = await projectCardFields(activeProjectDocs.map((d) => d.data()), usersById);
    const projects = activeProjectDocs.map((doc, docIndex) => {
      const data = doc.data() as ProjectDocument;
      return {
        id:                 doc.id,
        academicYear:       data.academicYear,
        ...cardFields[docIndex]!,
        applicationIds:     data.applicationIds,
        createdAt:          data.createdAt,
        degreeType:         data.degreeType,
        descriptionEn:      data.descriptionEn,
        descriptionHe:      data.descriptionHe,
        enrolledStudentIds: data.enrolledStudentIds,
        examinerIds:        data.examinerIds ?? [],
        facultyId:          data.facultyId,
        isArchived:         data.isArchived,
        maxStudents:        data.maxStudents,
        projectType:        data.projectType,
        requiredSkills:     data.requiredSkills,
        semesterStart:      data.semesterStart,
        status:             data.status,
        supervisorId:       data.supervisorId,
        titleEn:            data.titleEn,
        titleHe:            data.titleHe,
        updatedAt:          data.updatedAt,
        supervisorName:     data.supervisorId
                              ? (usersById[data.supervisorId] ?? 'Unknown')
                              : 'Unassigned',
        milestones:         milestonesByProject[doc.id] ?? [],
      };
    });

    return res.status(200).json({
      facultyId,
      projects,
      pendingMilestones,        // ← now populated correctly
      unreadCount: notifSnap.size,
      stats: {
        totalProjects:      projects.length,
        activeProjects:     projects.filter((p) => p.status === 'active' || p.status === 'in_progress').length,
        pendingReviewCount: pendingMilestones.length,
      },
    });

  } catch (error: any) {
    console.error('getCoordinatorDashboard error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load coordinator dashboard.', 'טעינת לוח הבקרה של הרכז נכשלה.') });
  }
};

/** Shared by both the legacy last-stage approve and the chain's last-stage
 *  approve — grade is already final by this point, notify student(s) with
 *  their grade plus the supervisor, best-effort (a notify failure must never
 *  turn an already-committed approval into a 500). */
export async function notifyMilestoneApprovalComplete(
  milestone: FirebaseFirestore.DocumentData, milestoneId: string,
  // 'supervisor_grade': the chain ended on the supervisor's own grade stage
  // (no approval stage after it — e.g. Electrical's "ספר הפרויקט"), so no
  // coordinator approved anything: the student is told the grade was
  // published, and the supervisor isn't told about their own action.
  closedBy: 'approval' | 'supervisor_grade' = 'approval',
): Promise<void> {
  if (closedBy === 'supervisor_grade') {
    const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
    const finalGradeByStudent: Record<string, number> | undefined = milestone.finalGradeByStudent;
    await Promise.all(((milestone.studentIds ?? []) as string[]).map(async (studentId) => {
      const grade = finalGradeByStudent?.[studentId] ?? milestone.finalGrade;
      try {
        await notifyUser({
          recipientId: studentId,
          type: 'milestone_graded',
          titleHe: 'אבן דרך נוקדה',
          titleEn: 'Milestone graded',
          bodyHe: `המנחה נתן/ה ציון לאבן הדרך "${milestoneTitle.he}"${grade != null ? `: ${grade}` : ''}. בדוק/י בטאב הציונים של הפרויקט שלך.`,
          bodyEn: `Your supervisor graded milestone "${milestoneTitle.en}"${grade != null ? `: ${grade}` : ''}. Check your project's Grades section.`,
          pushBodyHe: `אבן הדרך "${milestoneTitle.he}" נוקדה. פתח/י את האפליקציה לפרטים.`,
          pushBodyEn: `Your milestone "${milestoneTitle.en}" was graded. Open the app for details.`,
          relatedProjectId: milestone.projectId ?? null,
          relatedMilestoneId: milestoneId,
          emailData: { milestoneTitle, grade: grade != null ? String(grade) : '' },
          taskKind: 'grade_published',
        });
      } catch (notifyError) {
        console.error(`notifyMilestoneApprovalComplete: student notify failed for ${studentId} on milestone ${milestoneId}:`, notifyError);
      }
    }));
    return;
  }
  const projectId: string | undefined = milestone.projectId;
  const supervisorId: string | undefined = milestone.supervisorId;
  const studentIds: string[] = milestone.studentIds ?? [];
  const finalGradeByStudent: Record<string, number> | undefined = milestone.finalGradeByStudent;
  const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
  const comment: string | undefined = milestone.coordinatorComment;

  await Promise.all(studentIds.map(async (studentId) => {
    try {
      const grade = finalGradeByStudent?.[studentId] ?? milestone.finalGrade;
      await notifyUser({
        recipientId: studentId,
        type: 'milestone_graded',
        titleHe: 'אבן דרך אושרה על ידי הרכז',
        titleEn: 'Milestone approved by coordinator',
        bodyHe: `אבן הדרך "${milestoneTitle.he}" אושרה${grade != null ? ` עם ציון ${grade}` : ''}. בדוק/י בטאב הציונים של הפרויקט שלך.${comment ? ` הערת הרכז: ${comment}` : ''}`,
        bodyEn: `Your milestone "${milestoneTitle.en}" has been approved${grade != null ? ` with grade ${grade}` : ''}. Check your project's Grades section.${comment ? ` Coordinator's comment: ${comment}` : ''}`,
        // PRIVACY FIX: grade + coordinator comment shouldn't sit on a lock
        // screen — push gets a generic body, full text stays in-app/email.
        pushBodyHe: `אבן הדרך "${milestoneTitle.he}" אושרה. פתח/י את האפליקציה לפרטים.`,
        pushBodyEn: `Your milestone "${milestoneTitle.en}" has been approved. Open the app for details.`,
        relatedProjectId: projectId ?? null,
        relatedMilestoneId: milestoneId,
        emailData: { milestoneTitle, grade: grade != null ? String(grade) : '' },
        taskKind: 'grade_published',
      });
    } catch (notifyError) {
      console.error(`notifyMilestoneApprovalComplete: student notify failed for ${studentId} on milestone ${milestoneId}:`, notifyError);
    }
  }));

  if (supervisorId) {
    try {
      await notifyUser({
        recipientId: supervisorId,
        type: 'milestone_approved_supervisor',
        inAppType: 'milestone_graded',
        titleHe: 'אבן דרך אושרה',
        titleEn: 'Milestone approved',
        bodyHe: `הרכז אישר את אבן הדרך "${milestoneTitle.he}".`,
        bodyEn: `The coordinator approved milestone "${milestoneTitle.en}".`,
        relatedProjectId: projectId ?? null,
        relatedMilestoneId: milestoneId,
        emailData: { milestoneTitle },
        channels: { sms: false },
        // Same as coordinatorApproveMilestone's supervisor notice: gives the
        // email its "click to view" link and the in-app one its destination
        // (the supervisor's projects). Not an action kind — no to-do badge.
        taskKind: 'grade_published',
        taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
      });
    } catch (notifyError) {
      console.error(`notifyMilestoneApprovalComplete: supervisor notify failed for ${supervisorId} on milestone ${milestoneId}:`, notifyError);
    }
  }
}

/** Chain-aware branch of coordinatorApproveMilestone — advances to the next
 *  configured stage, or (on the chain's last stage) finalizes exactly like
 *  the legacy path does, reusing the same 'coordinator_approved' status and
 *  notification regardless of which role actually approved it. */
/** CS pilot (see config/csPilot.ts) — the supervisor's own station's
 *  decision as the STUDENT sees it: the typed comment and/or the Word/PDF
 *  comments file(s) attached to it. A single field overwritten on every
 *  supervisor-station action (not keyed per round), so a resubmission never
 *  shows the previous round's comment files as if they were current.
 *  stageAttachments[stage.id] keeps its own (staff-facing) record alongside. */
function supervisorReviewFeedbackEntry(decision: 'approve' | 'reject', comment: string, fileUrls: string[], decidedByName: string | undefined) {
  return {
    decision,
    comment,
    fileUrls,
    decidedAt: admin.firestore.Timestamp.now(),
    decidedByName: decidedByName ?? '',
  };
}

async function approveChainMilestone(
  req: AuthenticatedRequest, res: Response, milestoneId: string, milestone: FirebaseFirestore.DocumentData, actorId: string, comment?: string,
  recommendation?: 'approved' | 'approved_conditionally',
  // This stage's own form answers (see ChainStage.formFields in
  // workflowTemplates.ts) — e.g. a supervisor's "courses still needed" text,
  // or a coordinator's committee-member names. Distinct from comment/
  // recommendation above (an older, coordinator/tri-state-specific
  // mechanism, left as-is) — persisted unconditionally under
  // stageFormData[stage.id] on every stage transition, not just the
  // terminal one, so an earlier stage's answers survive later approvals.
  stageFormData?: Record<string, unknown>,
  // Optional file(s) the actor attaches alongside their approval (e.g. a
  // signed form scan) — never required. Persisted under
  // stageAttachments[stage.id], parallel to stageFormData above, so an
  // earlier stage's attachment survives later stages' own approvals. See
  // GradeMilestoneModal.tsx's approve-stage file field. Lazy (not a resolved
  // array) so the actual Cloudinary upload only happens once this function's
  // own authorizeStageActor check below has passed — the caller doesn't
  // know yet whether this request will even be authorized.
  getAttachmentUrls?: () => Promise<string[]>,
  // Research-proposal-only gate, mirrors projectController.ts's
  // submitMilestoneGrade's own 'grade'-stage version of this check — a
  // supervisor must tick "I have read the proposal thoroughly" before an
  // approve/reject stage of theirs on a research_proposal milestone is
  // accepted. Meaningless (ignored) for every other role/milestone type.
  confirmedProposalRead?: boolean,
  // The signer's section of a milestone's signed form (see
  // proposalApprovalForm.ts) — required, and only read, when the milestone
  // has signedForm set.
  signedFormSection?: unknown,
): Promise<Response> {
  const routing: ChainStage[] = milestone.routing;
  const currentStageIndex: number = milestone.currentStageIndex ?? 0;
  const stage = routing[currentStageIndex];
  if (!stage || stage.action !== 'approve') {
    return res.status(400).json({ message: L(req, 'This milestone is not currently awaiting an approval.', 'אבן דרך זו אינה ממתינה כעת לאישור.') });
  }

  if (milestone.type === 'research_proposal' && stage.role === 'supervisor' && !confirmedProposalRead) {
    return res.status(400).json({
      message: L(req, 'Please confirm you have read the proposal thoroughly before submitting your decision.', 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת ההחלטה.'),
      messageHe: 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת ההחלטה.',
      messageEn: 'Please confirm you have read the proposal thoroughly before submitting your decision.',
    });
  }

  const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: milestone.facultyId ?? '' };
  // Includes the secondary supervisor (if any) alongside the primary — a
  // 'supervisor' stage has always resolved to the primary only until now,
  // silently excluding a real secondary supervisor from ever signing/grading
  // anything. Purely additive: widens who CAN act, never removes the
  // primary's own standing access. See ChainStage.requireAllAssignedSupervisors
  // for the separate "both must independently sign" behavior this also
  // enables for a stage that opts into it.
  const projectSupervisorIds = [milestone.supervisorId, milestone.secondarySupervisorId].filter(Boolean);
  const authorized = await authorizeStageActor(req.user, stage, resource, projectSupervisorIds, milestone.examinerIds ?? []);
  if (!authorized) return res.status(403).json({ message: scopeMismatchMessage(stage, resource) });

  // Signed-form milestone: this approval IS the signer's signature on their
  // section of the form — refused without it (e.g. from a generic approve
  // button), so nobody can pass the stage without signing.
  let signedForm: Awaited<ReturnType<typeof prepareSignedSection>> | null = null;
  if (isProposalApprovalMilestone(milestone)) {
    if (!isSectionRole(stage.role)) {
      return res.status(400).json({ message: L(req, 'This form has no section for this approval stage.', 'לשלב אישור זה אין חלק בטופס.') });
    }
    // The form has one supervisor signature line — the responsible
    // supervisor's. The co-supervisor is named on it but never signs.
    if (stage.role === 'supervisor' && milestone.supervisorId && actorId !== milestone.supervisorId) {
      return res.status(403).json({ message: L(req, 'Only the responsible supervisor signs this form.', 'רק המנחה האחראי/ת חותם/ת על טופס זה.') });
    }
    if (signedFormSection === undefined || signedFormSection === null) {
      return res.status(400).json({
        code: 'SIGNED_FORM_REQUIRED',
        message: L(req, 'This milestone is approved by filling in and signing the research proposal approval form — open the form to sign.', 'אבן דרך זו מאושרת במילוי וחתימה על טופס אישור הצעת המחקר — יש לפתוח את הטופס ולחתום.'),
        formMilestoneId: milestoneId,
      });
    }
    signedForm = await prepareSignedSection({ milestoneId, milestone, role: stage.role, signerUid: actorId, body: signedFormSection });
    if (!signedForm.ok) return res.status(400).json({ message: L(req, signedForm.en, signedForm.he) });
  }
  const attachmentUrls = (await getAttachmentUrls?.()) ?? [];

  // Same required/non-locked rule milestoneController.ts's submitMilestone
  // already applies to studentFormFields — a locked (autoFill) field is
  // never actually typed by the actor, so it's excluded from this check.
  const stageFields = stage.formFields ?? [];
  if (stageFields.length > 0) {
    const missing = stageFields.filter((f) =>
      f.required && !f.locked && (stageFormData?.[f.key] === undefined || stageFormData?.[f.key] === null || stageFormData?.[f.key] === '')
    );
    if (missing.length > 0) {
      return res.status(400).json({ message: L(req, `Missing required field(s): ${missing.map((f) => f.labelEn).join(', ')}`, `שדות חובה חסרים: ${missing.map((f) => f.labelEn).join(', ')}`) });
    }
  }

  const milestoneRef = db.collection('milestones').doc(milestoneId);
  let previousStatus: string | undefined;
  let finalized = false;
  let finalizedMilestone: FirebaseFirestore.DocumentData | undefined;
  let enteredCommitteeStage = false;
  // Captured so the next stage's actor(s) can be notified once the
  // transaction commits — a non-final stage advance had no notification at
  // all before this (only the terminal 'coordinator_approved' did), so
  // e.g. a supervisor's research_proposal sign-off never told the
  // coordinator it was now their turn.
  let advancedToStage: ChainStage | undefined;
  // Every administrative_secretary 'notify' stage the chain auto-advanced
  // through on this call (see isAutoAdvanceStage) — each gets its own FYI
  // notification after commit, distinct from advancedToStage's "awaiting
  // your review" one, since she never has anything to act on.
  let autoNotifiedStages: ChainStage[] = [];
  // Set when this call finished a requiresExaminers milestone's pre-check-
  // only chain (no 'examiner' stage in its own routing — e.g. defense, see
  // isChainDriven's doc comment) — the milestone isn't actually complete,
  // just handed off to its own examiner scheduling/grading engine, so the
  // normal finalize/notify path below is skipped in favor of a distinct
  // "ready for examiners" notification.
  let precheckCompleted = false;
  // Set when this call finished a seminar milestone's chain — handed to the
  // administrative coordinator to book a date, not finished (see
  // seminarScheduling.ts). Same skip of the finalize path as precheckCompleted.
  let seminarHandedOff = false;
  // Set when this stage requires more than one signer independently — either
  // supervisor dual-sign (opt-in, see ChainStage.requireAllAssignedSupervisors)
  // or an 'examiner' stage (always, every assigned examiner — a panel, not a
  // single-actor role, same reasoning as the multi-examiner grading path in
  // projectController.ts) — and this actor wasn't the last one needed. The
  // stage deliberately does not advance, so none of the normal finalize/
  // next-stage handling below runs.
  let partialSignoff = false;
  let awaitingSignerUids: string[] = [];

  try {
    await db.runTransaction(async (transaction) => {
      const freshSnap = await transaction.get(milestoneRef);
      if (!freshSnap.exists) throw new Error('Milestone not found.');
      const fresh = freshSnap.data()!;
      const freshRouting: ChainStage[] = fresh.routing ?? [];
      const freshIndex: number = fresh.currentStageIndex ?? 0;
      const currentStage = freshRouting[freshIndex];
      if (!currentStage || currentStage.id !== stage.id) {
        throw new Error('This milestone has moved on from this approval stage — refresh and try again.');
      }
      previousStatus = fresh.status;

      // Only meaningful when this stage opted into requireAllAssignedSupervisors
      // AND the project actually has a secondary supervisor — otherwise this
      // is exactly today's single-actor "first one wins" stage, unchanged.
      const secondarySupervisorId: string | undefined = fresh.secondarySupervisorId || undefined;
      const dualSignRequired = stage.role === 'supervisor' && !!stage.requireAllAssignedSupervisors && !!secondarySupervisorId;
      // An 'examiner' stage is always a panel, never a single-actor role —
      // unlike supervisor dual-sign (opt-in, primary+secondary only), every
      // uid in the milestone's own assigned examinerIds must independently
      // approve before the stage advances, with no authoring toggle needed.
      const examinerAllSignRequired = stage.role === 'examiner';
      const multiSignRequired = dualSignRequired || examinerAllSignRequired;
      // Which field on the milestone doc holds each signer's own stamp —
      // reuses the existing supervisorApprovals map for that case, and a
      // parallel examinerApprovals map for an examiner-panel stage.
      const approvalsField = examinerAllSignRequired ? 'examinerApprovals' : 'supervisorApprovals';
      const requiredUids: string[] = dualSignRequired
        ? ([fresh.supervisorId, secondarySupervisorId].filter(Boolean) as string[])
        : examinerAllSignRequired
        ? ((fresh.examinerIds ?? []) as string[])
        : [];
      let stillMissingUids: string[] = [];
      if (multiSignRequired) {
        const alreadySigned = new Set(Object.keys(fresh[approvalsField] ?? {}));
        alreadySigned.add(actorId);
        stillMissingUids = requiredUids.filter((uid) => !alreadySigned.has(uid));
      }

      const update: Record<string, any> = {};
      if (multiSignRequired) {
        // Each signer's own stamp, keyed by uid — distinct from the flat
        // {role}SignedAt/ByName fields below, which are only ever set once
        // EVERY required uid is present here (i.e. the stage is actually
        // complete), same as every other stage's single-actor stamp.
        update[`${approvalsField}.${actorId}`] = {
          signedAt: admin.firestore.FieldValue.serverTimestamp(),
          signedByName: req.user?.displayName ?? '',
        };
      }
      if (stageFormData && Object.keys(stageFormData).length > 0) {
        update[`stageFormData.${stage.id}`] = stageFormData;
      }
      if (attachmentUrls && attachmentUrls.length > 0) {
        update[`stageAttachments.${stage.id}`] = attachmentUrls;
      }
      if (stage.role === 'supervisor' && isCsPilotMajor((resource as ResourceScope).major)) {
        update.supervisorReviewFeedback = supervisorReviewFeedbackEntry('approve', comment ?? '', attachmentUrls, req.user?.displayName);
      }

      if (stillMissingUids.length > 0) {
        transaction.update(milestoneRef, update);
        awaitingSignerUids = stillMissingUids;
        partialSignoff = true;
        return;
      }

      update.stageEnteredAt = admin.firestore.FieldValue.serverTimestamp();
      // Deterministic signature stamp (see examinerSignature.ts's
      // examinerSignatureStyle) — only the name + timestamp are persisted;
      // the stylized color/font are recomputed client-side on every view,
      // never stored as an image. Generic across every role a chain stage
      // can name (was hardcoded to just supervisor/coordinator until the
      // Electrical Engineering research-proposal chain added division_head/
      // program_head/dean stages that need the exact same treatment) —
      // field names stay e.g. supervisorSignedAt/coordinatorSignedByName for
      // those two roles, unchanged from before this generalization.
      update[`${stage.role}SignedAt`] = admin.firestore.FieldValue.serverTimestamp();
      update[`${stage.role}SignedByName`] = req.user?.displayName ?? '';
      if (fresh.type === 'research_proposal' && stage.role === 'supervisor') {
        update.supervisorConfirmedReadAt = admin.firestore.FieldValue.serverTimestamp();
      }

      // Walk past any administrative_secretary 'notify' stage(s) immediately
      // following this one — they auto-approve themselves the instant the
      // chain reaches them (see isAutoAdvanceStage), so the milestone never
      // actually parks on one awaiting an action that will never come.
      let landedIndex = freshIndex + 1;
      let landedStage = freshRouting[landedIndex];
      const autoStages: ChainStage[] = [];
      while (landedStage && isAutoAdvanceStage(landedStage)) {
        update[`${landedStage.role}SignedAt`] = admin.firestore.FieldValue.serverTimestamp();
        update[`${landedStage.role}SignedByName`] = 'System (auto-approved)';
        autoStages.push(landedStage);
        landedIndex += 1;
        landedStage = freshRouting[landedIndex];
      }
      autoNotifiedStages = autoStages;

      if (landedStage) {
        update.currentStageIndex = landedIndex;
        update.status = statusForStage(landedStage);
        enteredCommitteeStage = landedStage.role === 'committee';
        advancedToStage = landedStage;
      } else if (fresh.requiresExaminers && !routingHasExaminerStage(freshRouting)) {
        // Pre-check-only chain finished (defense's shape) — this isn't the
        // milestone completing, just the handoff point: the untouched
        // examiner scheduling/grading engine (assignExaminers ->
        // defenseScheduling.ts, or isIdentityKeyedDefense's own scoring) is
        // now allowed to start. Deliberately does NOT set
        // 'coordinator_approved'/finalized — see isChainDriven.
        update.chainPrecheckComplete = true;
        precheckCompleted = true;
      } else if (fresh.seminarScheduling) {
        Object.assign(update, seminarHandoffFields(freshRouting));
        seminarHandedOff = true;
      } else {
        update.status = 'coordinator_approved';
        update.coordinatorApprovedAt = admin.firestore.FieldValue.serverTimestamp();
        update.coordinatorId = actorId;
        if (comment) update.coordinatorComment = comment;
        if (recommendation) update.coordinatorRecommendation = recommendation;
        finalized = true;
        finalizedMilestone = { ...fresh, ...update };
      }
      if (signedForm?.ok) {
        transaction.set(proposalFormRef(milestoneId), { ...signedForm.doc, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
      transaction.update(milestoneRef, update);
    });

    if (partialSignoff) {
      if (awaitingSignerUids.length > 0) {
        const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
        const signerTargetScreen = targetScreenFor(stage.role, 'milestone_action');
        const isExaminerStage = stage.role === 'examiner';
        await Promise.all(awaitingSignerUids.map((uid) =>
          notifyUser({
            recipientId: uid,
            type: 'milestone_submitted',
            titleHe: 'ממתין לחתימתך',
            titleEn: 'Awaiting your signature',
            bodyHe: isExaminerStage
              ? `בוחן/ת אחר/ת חתם/ה על "${milestoneTitle.he}" — ממתין כעת לחתימתך.`
              : `המנחה השני חתם על "${milestoneTitle.he}" — ממתין כעת לחתימתך.`,
            bodyEn: isExaminerStage
              ? `A fellow examiner signed off on "${milestoneTitle.en}" — now awaiting your signature.`
              : `The other supervisor signed "${milestoneTitle.en}" — now awaiting your signature.`,
            relatedProjectId: milestone.projectId ?? null,
            relatedMilestoneId: milestoneId,
            ...(signerTargetScreen ? { targetScreen: signerTargetScreen } : {}),
            emailData: { milestoneTitle },
          }).catch((notifyError) => {
            console.error(`approveChainMilestone: co-signer notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
          })
        ));
      }
      await logAuditEvent({
        userId: actorId,
        userRole: req.user?.role ?? stage.role,
        action: 'milestone_approved',
        entityType: 'milestone',
        entityId: milestoneId,
        oldValue: { status: previousStatus ?? null },
        newValue: { stageId: stage.id, partialSignoff: true },
      });
      return res.status(200).json({
        success: true,
        partialSignoff: true,
        message: 'Your signature was recorded — waiting for the other supervisor to also sign before this stage advances.',
      });
    }

    // The stage that just approved is no longer "awaiting review" for
    // anyone else who was fanned a notification about it — see
    // clearStaleMilestoneNotifications's own doc comment.
    await clearStaleMilestoneNotifications(milestoneId, [targetScreenFor(stage.role, 'milestone_action')]);

    await logAuditEvent({
      userId: actorId,
      userRole: req.user?.role ?? stage.role,
      action: 'milestone_approved',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { status: previousStatus ?? null },
      newValue: { stageId: stage.id, finalized },
    });
    await logProjectRecordEntry({
      projectId: milestone.projectId,
      type: 'milestone_approved',
      actorId,
      actorRole: req.user?.role ?? stage.role,
      data: { milestoneId, stageId: stage.id, finalized },
    });

    if (finalized && finalizedMilestone) {
      await notifyMilestoneApprovalComplete(finalizedMilestone, milestoneId);
    }
    if (enteredCommitteeStage) {
      const freshMilestone = (await milestoneRef.get()).data()!;
      await onEnterCommitteeStage(milestoneId, freshMilestone);
    }
    // Non-final stage advance, no committee (that flow notifies its own
    // members via onEnterCommitteeStage above) — let whoever is authorized
    // at the newly-current stage know it's awaiting them.
    if (!finalized && advancedToStage && advancedToStage.role !== 'committee') {
      // includeSystemAdmin: false — notification fan-out, not an
      // authorization check; system_admin only wants system-detected
      // errors/bugs or feedback-tab messages. See resolveStaffForScope's
      // doc comment.
      const nextActorIds = await resolveStaffForScope(
        advancedToStage.role, resource, projectSupervisorIds, milestone.examinerIds ?? [], false
      );
      const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
      // Resolved from the STAGE's role, not the recipient's own stored
      // profile role — a multi-role user (e.g. someone who is both a
      // supervisor and a coordinator) is being notified specifically in
      // their advancedToStage.role capacity here, and targetScreenFor keyed
      // on their own primary `role` field can land on the wrong dashboard
      // entirely for that person (see notify.ts's own taskKind path, which
      // has exactly that gap — this bypasses it with a direct override).
      const nextStageTargetScreen = targetScreenFor(advancedToStage.role, 'milestone_action');
      await Promise.all(nextActorIds.map((uid) =>
        notifyUser({
          recipientId: uid,
          type: 'milestone_submitted',
          titleHe: 'ממתין לבדיקתך',
          titleEn: 'Awaiting your review',
          bodyHe: `אבן הדרך "${milestoneTitle.he}" ממתינה כעת לבדיקתך.`,
          bodyEn: `Milestone "${milestoneTitle.en}" is now awaiting your review.`,
          relatedProjectId: milestone.projectId ?? null,
          relatedMilestoneId: milestoneId,
          ...(nextStageTargetScreen ? { targetScreen: nextStageTargetScreen } : {}),
          emailData: { milestoneTitle },
        }).catch((notifyError) => {
          console.error(`approveChainMilestone: next-stage notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
        })
      ));

      // "Replace Committee Member" — the chain just put this project in
      // front of her; if its supervisor is ALSO on the committee that will
      // review it, this is the checkpoint to catch and fix that before it
      // becomes a real conflict at the committee stage. See
      // services/committeeConflicts.ts for the same check her tab's list
      // endpoint runs (this is the proactive "you have something new" ping;
      // that endpoint is the authoritative, always-current list).
      if (advancedToStage.role === 'administrative_secretary' && milestone.projectId) {
        try {
          const projectSnap = await db.collection('projects').doc(milestone.projectId).get();
          const project = projectSnap.exists ? projectSnap.data()! : null;
          const committee = project ? await resolveCommitteeForProject(project) : null;
          const conflictedId = committee && project
            ? [project.supervisorId, project.secondarySupervisorId].find(
                (id) => id && (committee.chairmanId === id || committee.memberIds.includes(id))
              )
            : undefined;
          if (conflictedId) {
            await Promise.all(nextActorIds.map((uid) =>
              notifyUser({
                recipientId: uid,
                type: 'general',
                inAppType: 'committee_member_conflict',
                titleHe: '⚠️ ניגוד עניינים בוועדה',
                titleEn: '⚠️ Committee conflict of interest',
                bodyHe: `המנחה של "${project!.titleHe ?? project!.titleEn ?? ''}" הוא גם חבר בוועדה שתבחן את הפרויקט. יש להחליף אותו.`,
                bodyEn: `The supervisor of "${project!.titleEn ?? project!.titleHe ?? ''}" is also on the committee reviewing it. Replace them.`,
                relatedProjectId: milestone.projectId,
                relatedMilestoneId: milestoneId,
                channels: { email: false, sms: false },
                taskKind: 'committee_conflict',
              }).catch((notifyError) => {
                console.error(`approveChainMilestone: committee-conflict notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
              })
            ));
          }
        } catch (conflictErr) {
          console.error(`approveChainMilestone: committee-conflict check failed for milestone ${milestoneId}:`, conflictErr);
        }
      }
    }

    // Auto-advanced administrative_secretary 'notify' stage(s) — she was
    // never awaiting anything, so this is a plain FYI, not an "awaiting your
    // review" prompt (no taskKind — there's no task).
    if (autoNotifiedStages.length > 0) {
      const secretaryIds = await resolveStaffForScope(
        'administrative_secretary', resource, projectSupervisorIds, milestone.examinerIds ?? [], false
      );
      const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
      const secretaryTargetScreen = targetScreenFor('administrative_secretary', 'milestone_action');
      await Promise.all(secretaryIds.map((uid) =>
        notifyUser({
          recipientId: uid,
          type: 'milestone_submitted',
          inAppType: 'milestone_administrative_secretary_fyi',
          titleHe: 'לידיעתך',
          titleEn: 'For your information',
          bodyHe: `אבן הדרך "${milestoneTitle.he}" אושרה על ידי המנחה.`,
          bodyEn: `Milestone "${milestoneTitle.en}" was approved by the supervisor.`,
          relatedProjectId: milestone.projectId ?? null,
          relatedMilestoneId: milestoneId,
          ...(secretaryTargetScreen ? { targetScreen: secretaryTargetScreen } : {}),
          emailData: { milestoneTitle },
        }).catch((notifyError) => {
          console.error(`approveChainMilestone: administrative_secretary FYI notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
        })
      ));
    }

    // Pre-check chain finished for a requiresExaminers milestone (defense's
    // shape) — let whoever assigns examiners know it's ready, distinct from
    // both the "milestone approved" and "awaiting your review" copy above,
    // since neither is true here: nobody approved a finished milestone, and
    // nobody is stuck waiting on a chain stage — the next real step is
    // assigning examiners (coordinatorController.ts's assignExaminers).
    if (seminarHandedOff) {
      await onSeminarChainComplete(milestoneId, milestone);
    }

    if (precheckCompleted) {
      const coordinatorIds = await resolveStaffForScope('coordinator', resource, projectSupervisorIds, milestone.examinerIds ?? [], false);
      const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };
      const coordinatorTargetScreen = targetScreenFor('coordinator', 'milestone_action');
      await Promise.all(coordinatorIds.map((uid) =>
        notifyUser({
          recipientId: uid,
          type: 'milestone_submitted',
          inAppType: 'milestone_ready_for_examiners',
          titleHe: 'מוכן למינוי בוחנים',
          titleEn: 'Ready to assign examiners',
          bodyHe: `הבדיקות המקדימות עבור "${milestoneTitle.he}" הושלמו — ניתן כעת למנות בוחנים.`,
          bodyEn: `Pre-checks for "${milestoneTitle.en}" are complete — examiners can now be assigned.`,
          relatedProjectId: milestone.projectId ?? null,
          relatedMilestoneId: milestoneId,
          ...(coordinatorTargetScreen ? { targetScreen: coordinatorTargetScreen } : {}),
          emailData: { milestoneTitle },
        }).catch((notifyError) => {
          console.error(`approveChainMilestone: ready-for-examiners notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
        })
      ));
    }

    return res.status(200).json({
      success: true,
      message: finalized
        ? 'Milestone approved by coordinator.'
        : precheckCompleted
        ? 'Pre-checks complete — ready to assign examiners.'
        : seminarHandedOff
        ? 'Approved — the administrative coordinator will set the seminar date.'
        : 'Stage approved — advanced to the next reviewer.',
    });
  } catch (error: any) {
    console.error('approveChainMilestone error:', error);
    return res.status(500).json({ message: L(req, 'Failed to approve milestone.', 'אישור אבן הדרך נכשל.') });
  }
}

/**
 * POST /api/coordinator/milestones/:milestoneId/approve
 * Coordinator approves a submitted milestone.
 * Notifies the student and the supervisor.
 * Called by coordinator/home.tsx.
 */
export const coordinatorApproveMilestone = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const coordinatorId = req.user?.uid;
  // Optional — approval stays binary (no tri-state "conditionally approved"
  // status), but staff can attach a reason, e.g. "approved provided the
  // bibliography is expanded before the defense." See ApproveMilestoneModal.tsx.
  const comment: string | undefined = typeof req.body?.comment === 'string' ? req.body.comment.trim() || undefined : undefined;
  // Tri-state recommendation — currently only meaningful for
  // research_proposal's coordinator_sign stage (see
  // ProposalRecommendationModal.tsx): "פרויקט לא מאושר" isn't sent here at
  // all, it calls the reject endpoint instead (which already mandates a
  // reason). 'approved_conditionally' mandates a comment — an unconditional
  // approve's comment stays optional, same as every other milestone type.
  const recommendation: 'approved' | 'approved_conditionally' | undefined =
    req.body?.recommendation === 'approved' || req.body?.recommendation === 'approved_conditionally'
      ? req.body.recommendation
      : undefined;
  if (recommendation === 'approved_conditionally' && !comment) {
    return res.status(400).json({ message: L(req, 'A comment describing the conditions is required for a conditional approval.', 'נדרשת הערה המתארת את התנאים לאישור מותנה.') });
  }
  // The current stage's own form answers (see ChainStage.formFields) — e.g.
  // a supervisor's "courses still needed" text or a coordinator's
  // committee-member names. Validated against the stage's own field list
  // inside approveChainMilestone, not here.
  let stageFormData: Record<string, unknown> | undefined;
  if (req.body?.stageFormData && typeof req.body.stageFormData === 'object') {
    stageFormData = req.body.stageFormData;
  }
  // See approveChainMilestone's own doc comment — only meaningful for a
  // research_proposal milestone's supervisor stage, validated there.
  const confirmedProposalRead = req.body?.confirmedProposalRead === true || req.body?.confirmedProposalRead === 'true';
  // See approveChainMilestone's signedFormSection param.
  const signedFormSection: unknown = req.body?.signedFormSection ?? undefined;

  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing milestoneId.', 'מזהה אבן הדרך לא תקין או חסר.') });
  }
  if (!coordinatorId) {
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  }

  // Optional file(s) the actor attaches alongside their approval — never
  // required, same "attach for the record" treatment as
  // projectController.ts's submitMilestoneGrade's own optional grade file.
  // Only ever present when the client sent multipart (uploadMiddleware is a
  // no-op for a plain JSON body — see routes/coordinator.ts).
  //
  // Upload is deliberately lazy (not run here) — this point in the function
  // is before either branch below (chain-driven or legacy) has confirmed the
  // caller is actually authorized to act on this milestone. Each branch
  // calls getAttachmentUrls() itself, once its own authorization check has
  // passed, so an unauthorized/invalid request never triggers a real
  // Cloudinary upload. Memoized so a branch that calls it more than once
  // still only uploads each file once.
  const attachmentFiles = ((req as any).files as Express.Multer.File[]) ?? [];
  let attachmentUrlsPromise: Promise<string[]> | null = null;
  const getAttachmentUrls = (): Promise<string[]> => {
    if (!attachmentUrlsPromise) {
      attachmentUrlsPromise = Promise.all(attachmentFiles.map(async (file) => {
        const base64 = file.buffer.toString('base64');
        const dataUri = `data:${file.mimetype};base64,${base64}`;
        const result = await cloudinary.uploader.upload(dataUri, { resource_type: 'raw', folder: 'stageAttachments' });
        return result.secure_url;
      }));
    }
    return attachmentUrlsPromise;
  };

  // Chain-driven (non-defense) milestone — the stage acting now might not be
  // coordinator-tier at all (could be faculty_admin, grad_school_head, ...),
  // so this bypasses the COORDINATOR_ROLES gate below entirely in favor of
  // authorizeStageActor, which checks the milestone's own configured chain.
  const preSnap = await db.collection('milestones').doc(milestoneId).get();
  if (!preSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  const preData = preSnap.data()!;
  if (isChainDriven(preData)) {
    return approveChainMilestone(req, res, milestoneId, preData, coordinatorId, comment, recommendation, stageFormData, getAttachmentUrls, confirmedProposalRead, signedFormSection);
  }

  if (!req.user || !hasAnyRole(req.user, LEGACY_MILESTONE_APPROVAL_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }

  const approveMilestoneScope = await resolveMilestoneScope(milestoneId);
  if (!approveMilestoneScope) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  if (!withinCoordinatorScope(req.user, approveMilestoneScope) && !hasActionGrant(req.user, 'approve_milestones', approveMilestoneScope)) {
    return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
  }

  let previousStatus: string | undefined;
  // Captured from the transaction's read so email/push/SMS (external I/O —
  // never allowed inside db.runTransaction) can fire after it commits.
  let approvedMilestone: FirebaseFirestore.DocumentData | undefined;
  try {
    await db.runTransaction(async (transaction) => {
      const milestoneRef = db.collection('milestones').doc(milestoneId);
      const milestoneSnap = await transaction.get(milestoneRef);

      if (!milestoneSnap.exists) {
        throw new Error('Milestone not found.');
      }

      const milestone = milestoneSnap.data()!;
      previousStatus = milestone.status;
      approvedMilestone = milestone;

      // 1. Update milestone status
      transaction.update(milestoneRef, {
        status: 'coordinator_approved',
        coordinatorApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
        coordinatorId,
        ...(comment ? { coordinatorComment: comment } : {}),
      });
    });

    // See clearStaleMilestoneNotifications's doc comment — this milestone's
    // notification fanned out to every coordinator/administrative_secretary
    // in scope, not just this one; the others' copies are now stale.
    await clearStaleMilestoneNotifications(milestoneId, [targetScreenFor('coordinator', 'milestone_action')]);

    await logAuditEvent({
      userId: coordinatorId,
      userRole: req.user?.role ?? 'coordinator',
      action: 'milestone_approved',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { status: previousStatus ?? null },
      newValue: { status: 'coordinator_approved', ...(comment ? { comment } : {}) },
    });
    if (approvedMilestone) {
      // A CS thesis exam waiting on this approval opens now (thesisExam.ts).
      await maybeOpenThesisExamForProject(approvedMilestone.projectId).catch((err) => console.error('approveMilestone: thesis exam open failed:', err));
      await logProjectRecordEntry({
        projectId: approvedMilestone.projectId,
        type: 'milestone_approved',
        actorId: coordinatorId,
        actorRole: req.user?.role ?? 'coordinator',
        data: { milestoneId, ...(comment ? { comment } : {}) },
      });
    }

    // Notify students (grade is already final by the time a coordinator
    // approves — see projectController.ts's submitMilestoneGrade) + the
    // supervisor, best-effort — a notify failure must never turn an
    // already-committed approval into a 500.
    if (approvedMilestone) {
      const milestone = approvedMilestone;
      const projectId: string | undefined = milestone.projectId;
      const supervisorId: string | undefined = milestone.supervisorId;
      const studentIds: string[] = milestone.studentIds ?? [];
      const finalGradeByStudent: Record<string, number> | undefined = milestone.finalGradeByStudent;
      const milestoneTitle = { he: milestone.nameHe ?? milestone.type ?? '', en: milestone.nameEn ?? milestone.type ?? '' };

      await Promise.all(studentIds.map(async (studentId) => {
        try {
          const grade = finalGradeByStudent?.[studentId] ?? milestone.finalGrade;
          await notifyUser({
            recipientId: studentId,
            type: 'milestone_graded',
            titleHe: 'אבן דרך אושרה על ידי הרכז',
            titleEn: 'Milestone approved by coordinator',
            bodyHe: `אבן הדרך "${milestoneTitle.he}" אושרה${grade != null ? ` עם ציון ${grade}` : ''}. בדוק/י בטאב הציונים של הפרויקט שלך.${comment ? ` הערת הרכז: ${comment}` : ''}`,
            bodyEn: `Your milestone "${milestoneTitle.en}" has been approved${grade != null ? ` with grade ${grade}` : ''}. Check your project's Grades section.${comment ? ` Coordinator's comment: ${comment}` : ''}`,
            pushBodyHe: `אבן הדרך "${milestoneTitle.he}" אושרה. פתח/י את האפליקציה לפרטים.`,
            pushBodyEn: `Your milestone "${milestoneTitle.en}" has been approved. Open the app for details.`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            emailData: { milestoneTitle, grade: grade != null ? String(grade) : '' },
            taskKind: 'grade_published',
          });
        } catch (notifyError) {
          console.error(`coordinatorApproveMilestone: student notify failed for ${studentId} on milestone ${milestoneId}:`, notifyError);
        }
      }));

      if (supervisorId) {
        try {
          await notifyUser({
            recipientId: supervisorId,
            type: 'milestone_approved_supervisor',
            inAppType: 'milestone_graded',
            titleHe: 'אבן דרך אושרה',
            titleEn: 'Milestone approved',
            bodyHe: `הרכז אישר את אבן הדרך "${milestoneTitle.he}".`,
            bodyEn: `The coordinator approved milestone "${milestoneTitle.en}".`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            emailData: { milestoneTitle },
            channels: { sms: false },
            taskKind: 'grade_published',
            // recipientId is the project's supervisor specifically — see
            // notify.ts's NotifyParams doc comment on why a multi-role
            // recipient needs this hint rather than their primary `role`.
            taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
          });
        } catch (notifyError) {
          console.error(`coordinatorApproveMilestone: supervisor notify failed for ${supervisorId} on milestone ${milestoneId}:`, notifyError);
        }
      }
    }

    return res.status(200).json({ success: true, message: 'Milestone approved by coordinator.' });
  } catch (error: any) {
    console.error('coordinatorApproveMilestone error:', error);
    return res.status(500).json({ message: L(req, 'Failed to approve milestone.', 'אישור אבן הדרך נכשל.') });
  }
};

/** Chain-aware branch of coordinatorRejectMilestone. `rejectTo === 'student'`
 *  behaves exactly like the legacy path (status:'rejected', chain restarts
 *  at stage 0, student+supervisor notified). Any other rejectTo is a silent
 *  staff-internal reroute: currentStageIndex jumps to that stage, status
 *  becomes whatever that stage's action maps to, and ONLY that stage's
 *  resolved staff are notified — the student sees no rejection at all. */
async function rejectChainMilestone(
  req: AuthenticatedRequest, res: Response, milestoneId: string, milestone: FirebaseFirestore.DocumentData, actorId: string, reason: string,
  // Optional file(s) attached alongside the rejection — see
  // approveChainMilestone's identical getAttachmentUrls param (lazy for the
  // same reason: don't upload before this function's own authorization
  // check below has passed).
  getAttachmentUrls?: () => Promise<string[]>,
  // See approveChainMilestone's identical param — same research_proposal/
  // supervisor-only gate, applied to a rejection too.
  confirmedProposalRead?: boolean,
): Promise<Response> {
  const routing: ChainStage[] = milestone.routing;
  const currentStageIndex: number = milestone.currentStageIndex ?? 0;
  const stage = routing[currentStageIndex];
  if (!stage || stage.action !== 'approve') {
    return res.status(400).json({ message: L(req, 'This milestone is not currently awaiting an approval, so it cannot be rejected here.', 'אבן דרך זו אינה ממתינה כעת לאישור, ולכן לא ניתן לדחות אותה כאן.') });
  }

  if (milestone.type === 'research_proposal' && stage.role === 'supervisor' && !confirmedProposalRead) {
    return res.status(400).json({
      message: L(req, 'Please confirm you have read the proposal thoroughly before submitting your decision.', 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת ההחלטה.'),
      messageHe: 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת ההחלטה.',
      messageEn: 'Please confirm you have read the proposal thoroughly before submitting your decision.',
    });
  }

  const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: milestone.facultyId ?? '' };
  // Either supervisor may reject on their own — unlike approving, rejection
  // has no "both must agree" requirement (see approveChainMilestone's
  // dualSignRequired branch), so simply widening who's authorized here is
  // sufficient.
  const projectSupervisorIds = [milestone.supervisorId, milestone.secondarySupervisorId].filter(Boolean);
  const authorized = await authorizeStageActor(req.user, stage, resource, projectSupervisorIds, milestone.examinerIds ?? []);
  if (!authorized) return res.status(403).json({ message: scopeMismatchMessage(stage, resource) });
  const attachmentUrls = (await getAttachmentUrls?.()) ?? [];

  const rejectsToStudent = stage.rejectTo === 'student';
  const targetIndex = rejectsToStudent ? -1 : routing.findIndex((s) => s.id === stage.rejectTo);
  if (!rejectsToStudent && targetIndex === -1) {
    // Should never happen — workflowTemplateController.ts's validateRoutingChain
    // rejects a rejectTo that doesn't resolve to a real stage id at proposal
    // time. Fail closed rather than silently mis-routing if it somehow does.
    return res.status(400).json({ message: L(req, "This stage's configured rejection target no longer exists in the chain.", 'יעד הדחייה המוגדר לשלב זה אינו קיים יותר בשרשרת האישורים.') });
  }

  const milestoneRef = db.collection('milestones').doc(milestoneId);
  let previousStatus: string | undefined;
  let rejectedMilestone: FirebaseFirestore.DocumentData | undefined;
  let rejectionNumber: number | null = null;

  try {
    await db.runTransaction(async (transaction) => {
      const freshSnap = await transaction.get(milestoneRef);
      if (!freshSnap.exists) throw new Error('Milestone not found.');
      const fresh = freshSnap.data()!;
      const freshRouting: ChainStage[] = fresh.routing ?? [];
      const freshIndex: number = fresh.currentStageIndex ?? 0;
      const currentStage = freshRouting[freshIndex];
      if (!currentStage || currentStage.id !== stage.id) {
        throw new Error('This milestone has moved on from this approval stage — refresh and try again.');
      }
      previousStatus = fresh.status;
      rejectedMilestone = fresh;
      const feedbackUpdate = stage.role === 'supervisor' && isCsPilotMajor((resource as ResourceScope).major)
        ? { supervisorReviewFeedback: supervisorReviewFeedbackEntry('reject', reason, attachmentUrls, req.user?.displayName) }
        : {};

      if (rejectsToStudent) {
        transaction.update(milestoneRef, {
          status: 'rejected',
          rejectionCount: (rejectionNumber = nextRejectionCount(fresh)),
          currentStageIndex: 0,
          coordinatorRejectedAt: admin.firestore.FieldValue.serverTimestamp(),
          coordinatorId: actorId,
          rejectionReason: reason,
          stageEnteredAt: admin.firestore.FieldValue.serverTimestamp(),
          // A resubmission restarts the whole chain at stage 0 (see
          // submitMilestone/submitStudentMilestone) — any partial dual-sign
          // stamps from THIS round must not silently count toward the next
          // round's own requireAllAssignedSupervisors check.
          supervisorApprovals: {},
          ...(attachmentUrls && attachmentUrls.length > 0 ? { [`stageAttachments.${stage.id}`]: attachmentUrls } : {}),
          ...feedbackUpdate,
        });

        const studentIds: string[] = fresh.studentIds ?? [];
        studentIds.forEach((studentId) => {
          transaction.set(db.collection('notifications').doc(), {
            recipientId: studentId,
            type: 'milestone_coordinator_rejected',
            titleHe: 'אבן דרך נדחתה',
            titleEn: 'Milestone rejected',
            bodyHe: `אבן הדרך "${fresh.nameEn ?? fresh.type}" נדחתה. סיבה: ${reason}`,
            bodyEn: `Milestone "${fresh.nameEn ?? fresh.type}" was rejected. Reason: ${reason}`,
            isRead: false,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            relatedProjectId: fresh.projectId ?? null,
            relatedMilestoneId: milestoneId,
            chatId: null,
          });
        });
        if (fresh.supervisorId) {
          transaction.set(db.collection('notifications').doc(), {
            recipientId: fresh.supervisorId,
            type: 'milestone_coordinator_rejected',
            titleHe: 'אבן דרך נדחתה על ידי הרכז',
            titleEn: 'Milestone rejected by coordinator',
            bodyHe: `הרכז דחה את אבן הדרך "${fresh.nameEn ?? fresh.type}". סיבה: ${reason}`,
            bodyEn: `The coordinator rejected milestone "${fresh.nameEn ?? fresh.type}". Reason: ${reason}`,
            isRead: false,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            relatedProjectId: fresh.projectId ?? null,
            relatedMilestoneId: milestoneId,
            chatId: null,
          });
        }
      } else {
        const targetStage = freshRouting[targetIndex]!;
        transaction.update(milestoneRef, {
          status: statusForStage(targetStage),
          currentStageIndex: targetIndex,
          stageEnteredAt: admin.firestore.FieldValue.serverTimestamp(),
          // Deliberately no coordinatorRejectedAt/rejectionReason/status:
          // 'rejected' here — this is an internal staff reroute, not a
          // student-facing rejection (see the "fully silent" scope decision).
          ...(attachmentUrls && attachmentUrls.length > 0 ? { [`stageAttachments.${stage.id}`]: attachmentUrls } : {}),
          ...feedbackUpdate,
        });
      }
    });

    // The stage being left (rejected to student, or silently rerouted
    // elsewhere) is no longer "awaiting review" for anyone else who was
    // fanned a notification about it — see clearStaleMilestoneNotifications.
    await clearStaleMilestoneNotifications(milestoneId, [targetScreenFor(stage.role, 'milestone_action')]);

    await logAuditEvent({
      userId: actorId,
      userRole: req.user?.role ?? stage.role,
      action: 'milestone_rejected',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { status: previousStatus ?? null },
      newValue: { stageId: stage.id, rejectTo: stage.rejectTo },
      explanation: reason,
    });
    if (rejectedMilestone) {
      await logProjectRecordEntry({
        projectId: rejectedMilestone.projectId,
        type: 'milestone_rejected',
        actorId,
        actorRole: req.user?.role ?? stage.role,
        data: { milestoneId, stageId: stage.id, reason, ...milestoneNames(rejectedMilestone), ...(rejectionNumber != null ? { rejectionNumber } : {}) },
      });
    }

    // Silent reroute's notification needs an async role→uid resolution, so
    // it happens after the transaction commits — same "external I/O never
    // inside db.runTransaction" rule the legacy path already follows.
    if (!rejectsToStudent && rejectedMilestone) {
      const targetStage = routing[targetIndex]!;
      // Signed form sent back to the supervisor: keep why on the form itself,
      // shown at the top of the form until the supervisor signs again.
      if (isProposalApprovalMilestone(rejectedMilestone) && isSectionRole(stage.role)) {
        await recordReturnToSupervisor({ milestoneId, byRole: stage.role, byName: req.user?.displayName ?? '', reason });
      }
      // A committee target has no broadly-held 'committee' role to resolve
      // via resolveStaffForScope (it'd just return empty) — needs its own
      // resolve+notify, same as the approve path above.
      if (targetStage.role === 'committee') {
        const freshMilestone = (await milestoneRef.get()).data()!;
        await onEnterCommitteeStage(milestoneId, freshMilestone);
        return res.status(200).json({ success: true, message: 'Milestone routed back internally.' });
      }
      // includeSystemAdmin: false — notification fan-out, not an
      // authorization check; system_admin only wants system-detected
      // errors/bugs or feedback-tab messages. See resolveStaffForScope's
      // doc comment.
      const targetUids = await resolveStaffForScope(targetStage.role, resource, projectSupervisorIds, milestone.examinerIds ?? [], false);
      const milestoneTitle = { he: rejectedMilestone.nameHe ?? rejectedMilestone.type ?? '', en: rejectedMilestone.nameEn ?? rejectedMilestone.type ?? '' };
      // Resolved from the STAGE's role directly (same as the approve path's
      // nextStageTargetScreen above), not each recipient's own primary
      // `role` field — targetUids can include a multi-role staff member
      // matched on targetStage.role while their profile's primary role is
      // something else, which would otherwise send their "Go to" link to
      // the wrong dashboard (or nowhere).
      const rerouteTargetScreen = targetScreenFor(targetStage.role, 'milestone_action');
      await Promise.all(targetUids.map(async (uid) => {
        try {
          await notifyUser({
            recipientId: uid,
            type: 'general',
            titleHe: 'אבן דרך הוחזרה אליך לבדיקה',
            titleEn: 'A milestone was routed back to you',
            bodyHe: `אבן הדרך "${milestoneTitle.he}" הוחזרה לבדיקתך. סיבה: ${reason}`,
            bodyEn: `Milestone "${milestoneTitle.en}" was routed back to you for review. Reason: ${reason}`,
            // PRIVACY FIX: the rejection reason is free text and shouldn't
            // sit on a lock screen — push gets a generic body, full text
            // stays in-app/email via bodyHe/bodyEn above.
            pushBodyHe: `אבן הדרך "${milestoneTitle.he}" הוחזרה לבדיקתך. פתח/י את האפליקציה לפרטים.`,
            pushBodyEn: `Milestone "${milestoneTitle.en}" was routed back to you for review. Open the app for details.`,
            relatedProjectId: rejectedMilestone!.projectId ?? null,
            relatedMilestoneId: milestoneId,
            channels: { email: false, sms: false },
            ...(rerouteTargetScreen ? { targetScreen: rerouteTargetScreen } : { taskKind: 'milestone_action' }),
          });
        } catch (notifyError) {
          console.error(`rejectChainMilestone: reroute notify failed for ${uid} on milestone ${milestoneId}:`, notifyError);
        }
      }));
    }

    return res.status(200).json({
      success: true,
      message: rejectsToStudent ? 'Milestone rejected.' : 'Milestone routed back internally.',
    });
  } catch (error: any) {
    console.error('rejectChainMilestone error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reject milestone.', 'דחיית אבן הדרך נכשלה.') });
  }
}

/**
 * POST /api/coordinator/milestones/:milestoneId/reject
 * Coordinator rejects a submitted milestone with a reason.
 * Body: { reason: string }
 * Notifies the student and the supervisor.
 * Called by coordinator/home.tsx.
 */
export const coordinatorRejectMilestone = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const { reason: rawReason } = req.body;
  const coordinatorId = req.user?.uid;
  // See approveChainMilestone's own doc comment — only meaningful for a
  // research_proposal milestone's supervisor stage, validated there.
  const confirmedProposalRead = req.body?.confirmedProposalRead === true || req.body?.confirmedProposalRead === 'true';

  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing milestoneId.', 'מזהה אבן הדרך לא תקין או חסר.') });
  }
  if (!coordinatorId) {
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  }
  // Optional file(s) attached alongside the rejection — see
  // coordinatorApproveMilestone's identical lazy getAttachmentUrls handling
  // (deferred so an unauthorized/invalid request never triggers a real
  // Cloudinary upload).
  const attachmentFiles = ((req as any).files as Express.Multer.File[]) ?? [];

  // CS pilot (see config/csPilot.ts): a comments file may stand in for the
  // typed reason — the supervisor writes their comments either inline or in
  // a Word/PDF file. Every other department still requires the typed reason.
  let reason: string = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (!reason) {
    const scope = attachmentFiles.length > 0 ? await resolveMilestoneScope(milestoneId) : null;
    if (!scope || !isCsPilotMajor(scope.major)) {
      return res.status(400).json({ message: L(req, 'A rejection reason is required.', 'נדרשת סיבת דחייה.') });
    }
    reason = L(req, 'See the attached comments file.', 'ראו את קובץ ההערות המצורף.');
  }

  let attachmentUrlsPromise: Promise<string[]> | null = null;
  const getAttachmentUrls = (): Promise<string[]> => {
    if (!attachmentUrlsPromise) {
      attachmentUrlsPromise = Promise.all(attachmentFiles.map(async (file) => {
        const base64 = file.buffer.toString('base64');
        const dataUri = `data:${file.mimetype};base64,${base64}`;
        const result = await cloudinary.uploader.upload(dataUri, { resource_type: 'raw', folder: 'stageAttachments' });
        return result.secure_url;
      }));
    }
    return attachmentUrlsPromise;
  };

  const preSnap = await db.collection('milestones').doc(milestoneId).get();
  if (!preSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  const preData = preSnap.data()!;
  if (isChainDriven(preData)) {
    return rejectChainMilestone(req, res, milestoneId, preData, coordinatorId, reason, getAttachmentUrls, confirmedProposalRead);
  }

  if (!req.user || !hasAnyRole(req.user, LEGACY_MILESTONE_APPROVAL_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }

  const rejectMilestoneScope = await resolveMilestoneScope(milestoneId);
  if (!rejectMilestoneScope) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  if (!withinCoordinatorScope(req.user, rejectMilestoneScope) && !hasActionGrant(req.user, 'approve_milestones', rejectMilestoneScope)) {
    return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
  }

  let previousStatus: string | undefined;
  let rejectedProjectId: string | undefined;
  let legacyRejectionNumber: number | null = null;
  let legacyRejectedNames: Record<string, string> = {};
  try {
    await db.runTransaction(async (transaction) => {
      const milestoneRef = db.collection('milestones').doc(milestoneId);
      const milestoneSnap = await transaction.get(milestoneRef);

      if (!milestoneSnap.exists) {
        throw new Error('Milestone not found.');
      }

      const milestone = milestoneSnap.data()!;
      const { projectId, supervisorId } = milestone;
      const studentIds: string[] = milestone.studentIds ?? [];
      previousStatus = milestone.status;
      rejectedProjectId = projectId;
      legacyRejectedNames = milestoneNames(milestone);

      // 1. Revert milestone to pending so it can be resubmitted
      transaction.update(milestoneRef, {
        status: 'rejected',
        rejectionCount: (legacyRejectionNumber = nextRejectionCount(milestone)),
        coordinatorRejectedAt: admin.firestore.FieldValue.serverTimestamp(),
        coordinatorId,
        rejectionReason: reason,
      });

      // 2. Notify each student
      studentIds.forEach((studentId) => {
        const notifRef = db.collection('notifications').doc();
        transaction.set(notifRef, {
          recipientId: studentId,
          type: 'milestone_coordinator_rejected',
          titleHe: 'אבן דרך נדחתה',
          titleEn: 'Milestone rejected',
          bodyHe: `אבן הדרך "${milestone.nameEn ?? milestone.type}" נדחתה. סיבה: ${reason}`,
          bodyEn: `Milestone "${milestone.nameEn ?? milestone.type}" was rejected. Reason: ${reason}`,
          isRead: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          relatedProjectId: projectId ?? null,
          relatedMilestoneId: milestoneId,
          chatId: null,
        });
      });

      // 3. Notify supervisor
      if (supervisorId) {
        const supNotifRef = db.collection('notifications').doc();
        transaction.set(supNotifRef, {
          recipientId: supervisorId,
          type: 'milestone_coordinator_rejected',
          titleHe: 'אבן דרך נדחתה על ידי הרכז',
          titleEn: 'Milestone rejected by coordinator',
          bodyHe: `הרכז דחה את אבן הדרך "${milestone.nameEn ?? milestone.type}". סיבה: ${reason}`,
          bodyEn: `The coordinator rejected milestone "${milestone.nameEn ?? milestone.type}". Reason: ${reason}`,
          isRead: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          relatedProjectId: projectId ?? null,
          relatedMilestoneId: milestoneId,
          chatId: null,
        });
      }
    });

    // See clearStaleMilestoneNotifications's doc comment — this milestone's
    // notification fanned out to every coordinator/administrative_secretary
    // in scope, not just this one; the others' copies are now stale.
    await clearStaleMilestoneNotifications(milestoneId, [targetScreenFor('coordinator', 'milestone_action')]);

    await logAuditEvent({
      userId: coordinatorId,
      userRole: req.user?.role ?? 'coordinator',
      action: 'milestone_rejected',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { status: previousStatus ?? null },
      newValue: { status: 'rejected' },
      explanation: reason,
    });
    if (rejectedProjectId) {
      await logProjectRecordEntry({
        projectId: rejectedProjectId,
        type: 'milestone_rejected',
        actorId: coordinatorId,
        actorRole: req.user?.role ?? 'coordinator',
        data: { milestoneId, reason, ...legacyRejectedNames, ...(legacyRejectionNumber != null ? { rejectionNumber: legacyRejectionNumber } : {}) },
      });
    }

    return res.status(200).json({ success: true, message: 'Milestone rejected.' });
  } catch (error: any) {
    console.error('coordinatorRejectMilestone error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reject milestone.', 'דחיית אבן הדרך נכשלה.') });
  }
};

// Buildings 1-9 exist physically, but building 9 is under construction and
// not usable for defenses yet — keep this list as the single source of
// truth so the allowed range only needs to change here once 9 reopens.
export const DEFENSE_ALLOWED_BUILDINGS = ['1', '2', '3', '4', '5', '6', '7', '8'];

/**
 * POST /api/coordinator/projects/:projectId/assign-defense
 * (also mounted at /api/project-coordinator/... and /api/admin/... for the
 * administrative coordinator and system_admin roles — same handler, same rules)
 * Create-or-update for a defense's logistics. First call (milestone at
 * `defense_date_set`, date already locked in by the examiner date-matching
 * flow in services/defenseScheduling.ts) moves it to `scheduled`; later calls
 * (still `scheduled`, nobody graded yet) edit it in place.
 * Body: {
 *   mode: 'in_person' | 'zoom' | 'hybrid',
 *   date?: 'YYYY-MM-DD'      — only to MOVE the agreed date,
 *   time: 'HH:mm',
 *   building?, room?         — required for in_person / hybrid,
 *   durationMinutes?         — default 90,
 *   manualZoomLink?          — zoom/hybrid when the Zoom API isn't configured,
 * }
 * Legacy body { time, room, building, onlineDefenseLink? } (older mobile
 * builds) is still accepted: no mode → in_person, or hybrid when a link came along.
 * A Zoom meeting is created/updated/deleted through services/zoomService.ts.
 * Notifies the student(s), supervisor, internal examiners in-app, and emails
 * external examiners; a date move also re-issues their defense-day access codes.
 */
export const assignDefense = async (req: AuthenticatedRequest, res: Response) => {
  const { projectId } = req.params;
  const body = req.body ?? {};
  const coordinatorId = req.user?.uid;

  if (!projectId || typeof projectId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing projectId.', 'מזהה הפרויקט לא תקין או חסר.') });
  }
  if (!coordinatorId) {
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  }
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'You do not have permission to set defense logistics.', 'אין לך הרשאה להגדיר את פרטי ההגנה הלוגיסטיים.') });
  }
  const defenseScope = await resolveProjectScope(projectId);
  if (!defenseScope) {
    return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
  }
  if (!withinCoordinatorScope(req.user, defenseScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', defenseScope)) {
    return res.status(403).json({ message: L(req, 'This project is outside your assigned scope.', 'הפרויקט הזה מחוץ לתחום האחריות שהוקצה לך.') });
  }

  // ── Normalize + validate the body ──────────────────────────────────────────
  const legacyLink = typeof body.onlineDefenseLink === 'string' ? body.onlineDefenseLink.trim() : '';
  const mode: DefenseMode = DEFENSE_MODES.includes(body.mode) ? body.mode : legacyLink ? 'hybrid' : 'in_person';
  const time = typeof body.time === 'string' ? body.time.trim() : '';
  const building = body.building != null ? String(body.building).trim() : '';
  const room = typeof body.room === 'string' ? body.room.trim() : '';
  const manualZoomLink = typeof body.manualZoomLink === 'string' && body.manualZoomLink.trim() ? body.manualZoomLink.trim() : legacyLink;
  const durationMinutes = Number.isInteger(body.durationMinutes) && body.durationMinutes >= 15 && body.durationMinutes <= 480 ? body.durationMinutes : 90;
  const requestedDate = typeof body.date === 'string' && body.date ? body.date : null;
  const needsPlace = mode !== 'zoom';
  const needsOnline = mode !== 'in_person';

  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return res.status(400).json({ message: L(req, 'Time must be in HH:MM format.', 'השעה חייבת להיות בפורמט HH:MM.') });
  }
  if (needsPlace) {
    if (!room || !building) {
      return res.status(400).json({ message: L(req, 'Room and building are required for an in-person or hybrid defense.', 'יש לציין חדר ובניין להגנה פרונטלית או היברידית.') });
    }
    if (!DEFENSE_ALLOWED_BUILDINGS.includes(building)) {
      return res.status(400).json({
        message: L(req, 'Building 9 is under construction and unavailable. Please choose a building from 1-8.', 'בניין 9 נמצא בבנייה ואינו זמין. יש לבחור בניין מתוך 1-8.'),
      });
    }
  }
  if (manualZoomLink && !/^https?:\/\//i.test(manualZoomLink)) {
    return res.status(400).json({ message: L(req, 'The meeting link must be a valid http(s) URL.', 'הקישור לפגישה חייב להיות כתובת URL תקינה (http/https).') });
  }
  if (needsOnline && !isZoomConfigured() && !manualZoomLink) {
    return res.status(400).json({ message: L(req, 'Automatic Zoom is not configured — please paste a meeting link.', 'יצירת Zoom אוטומטית אינה מוגדרת — יש להדביק קישור לפגישה.') });
  }
  if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    return res.status(400).json({ message: L(req, 'Date must be in YYYY-MM-DD format.', 'התאריך חייב להיות בפורמט YYYY-MM-DD.') });
  }
  if (requestedDate && dayjs.tz(requestedDate, DEFENSE_TZ).isBefore(dayjs().tz(DEFENSE_TZ).startOf('day'))) {
    // Name the date (DD/MM/YYYY): an en-US browser's date field reads 07/12 as 12 July.
    const shown = dayjs.tz(requestedDate, DEFENSE_TZ).format('DD/MM/YYYY');
    return res.status(400).json({ message: L(req, `The defense date ${shown} (day/month/year) has already passed — check the day/month order.`, `תאריך ההגנה ${shown} (יום/חודש/שנה) כבר עבר — שימו לב לסדר היום והחודש.`) });
  }

  let createdMeetingId: string | null = null;
  try {
    const defenseMilestonesSnap = await db.collection('milestones')
      .where('projectId', '==', projectId)
      .where('type', '==', 'defense')
      .limit(1)
      .get();
    if (defenseMilestonesSnap.empty) {
      return res.status(404).json({ message: L(req, 'No defense milestone found for this project.', 'לא נמצאה אבן דרך של הגנה לפרויקט זה.') });
    }
    const defenseMilestoneRef = defenseMilestonesSnap.docs[0]!.ref;

    // Pre-read outside the transaction only to drive the Zoom API calls
    // (network calls can't run inside a Firestore transaction); the
    // transaction below re-reads and re-checks the same state.
    let pre = defenseMilestonesSnap.docs[0]!.data();
    // Coordinator-picks defense (Electrical M.Sc. project): the administrative
    // coordinator sets the time, place and format, not the faculty coordinator.
    if (isCoordinatorPickMode(pre) && !hasAnyRole(req.user, COORDINATOR_PICK_ROLES)) {
      return res.status(403).json({ message: L(req, 'Only the administrative coordinator sets this defense\'s details.', 'את פרטי ההגנה הזו קובעת הרכזת האדמיניסטרטיבית בלבד.') });
    }
    // Its date not decided yet (picks still coming in, or waiting on her): one
    // save of her Schedule Defense form sets the date first — same rules as
    // the decision window (reserveDefenseDate: shared dates only when there
    // are some) — and then the logistics below.
    if (isCoordinatorPickMode(pre) && (pre.status === 'awaiting_defense_date' || pre.status === DEFENSE_DATE_COORDINATOR)) {
      if (!requestedDate) {
        return res.status(400).json({ message: L(req, 'Choose the defense date.', 'יש לבחור את תאריך ההגנה.') });
      }
      const invalidDate = validateReservedDate(requestedDate);
      if (invalidDate) return res.status(400).json({ message: L(req, invalidDate.en, invalidDate.he) });
      try {
        await reserveDefenseDate(defenseMilestoneRef.id, coordinatorId, requestedDate, { mayDecidePicks: true });
      } catch (error) {
        if (error instanceof DefenseDateError) return res.status(error.status).json({ message: L(req, error.en, error.he) });
        throw error;
      }
      await logProjectRecordEntry({
        projectId,
        type: 'defense_date_resolved',
        actorId: coordinatorId,
        actorRole: req.user!.role,
        data: { milestoneId: defenseMilestoneRef.id, date: requestedDate, how: 'reserved_by_coordinator' },
      });
      pre = (await defenseMilestoneRef.get()).data() ?? pre;
    }
    const preCheck = checkDefenseEditable(pre);
    if (preCheck) {
      return res.status(409).json({ message: L(req, preCheck.en, preCheck.he) });
    }
    const currentDateISO: string | null = pre.dueDate?.toDate ? dayjs(pre.dueDate.toDate()).tz(DEFENSE_TZ).format('YYYY-MM-DD') : null;
    const dateISO = requestedDate ?? currentDateISO;
    if (!dateISO) {
      return res.status(400).json({ message: L(req, 'The defense has no date yet.', 'להגנה עדיין אין תאריך.') });
    }
    const dateChanged = !!currentDateISO && dateISO !== currentDateISO;
    const isEdit = pre.status === 'scheduled';

    // ── Zoom meeting lifecycle ───────────────────────────────────────────────
    const existingZoom: DefenseZoomMeeting | null = pre.zoomMeeting ?? null;
    let zoomMeeting: DefenseZoomMeeting | null = null;
    let onlineLink: string | null = null;
    let zoomWarning: string | null = null;
    if (needsOnline) {
      if (manualZoomLink) {
        // Staff pasted their own link — an API meeting we made earlier is now unused.
        if (existingZoom?.createdBy === 'api' && existingZoom.meetingId) {
          await deleteZoomMeeting(existingZoom.meetingId).catch((e) => console.error('Zoom delete failed:', e));
        }
        zoomMeeting = { meetingId: null, passcode: null, createdBy: 'manual' };
        onlineLink = manualZoomLink;
      } else {
        const projectData = (await db.collection('projects').doc(projectId).get()).data();
        const meetingInput = {
          topic: `Defense — ${projectData?.titleEn || projectData?.titleHe || projectId}`,
          startLocal: `${dateISO}T${time}:00`,
          durationMin: durationMinutes,
        };
        if (existingZoom?.createdBy === 'api' && existingZoom.meetingId) {
          await updateZoomMeeting(existingZoom.meetingId, meetingInput);
          zoomMeeting = existingZoom;
          onlineLink = pre.onlineDefenseLink ?? null;
        } else {
          const created = await createZoomMeeting(meetingInput);
          createdMeetingId = created.meetingId;
          zoomMeeting = { meetingId: created.meetingId, passcode: created.passcode, createdBy: 'api' };
          onlineLink = created.joinUrl;
        }
      }
    } else if (existingZoom?.createdBy === 'api' && existingZoom.meetingId) {
      // Back to in-person — don't leave a dangling meeting in the Zoom account.
      await deleteZoomMeeting(existingZoom.meetingId).catch((e) => {
        console.error('Zoom delete failed:', e);
        zoomWarning = 'zoom_delete_failed';
      });
    }

    const newDueDate = admin.firestore.Timestamp.fromDate(dayjs.tz(dateISO, DEFENSE_TZ).startOf('day').toDate());
    const logistics = {
      defenseMode: mode,
      defenseTime: time,
      defenseRoom: needsPlace ? room : null,
      defenseBuilding: needsPlace ? building : null,
      onlineDefenseLink: onlineLink,
      zoomMeeting,
      defenseDurationMinutes: durationMinutes,
    };
    const text = describeDefenseLogistics({ dateISO, time, mode, room: logistics.defenseRoom, building: logistics.defenseBuilding, link: onlineLink });

    let externalMembers: DefensePanelMember[] = [];
    await db.runTransaction(async (transaction) => {
      const projectRef = db.collection('projects').doc(projectId);
      const projectSnap = await transaction.get(projectRef);
      if (!projectSnap.exists) throw new Error('Project not found.');
      const project = projectSnap.data()!;

      const milestoneSnap = await transaction.get(defenseMilestoneRef);
      const milestone = milestoneSnap.data()!;
      const check = checkDefenseEditable(milestone);
      if (check) throw new Error(check.en);

      const studentIds: string[] = project.enrolledStudentIds ?? [];
      const supervisorId: string | null = project.supervisorId ?? null;
      const panel: DefensePanelMember[] = milestone.defensePanel ?? [];
      const internalExaminerIds = panel.filter((m) => m.type === 'internal').map((m) => m.ref);
      const examinerNames = panel.map((m) => m.displayName);
      externalMembers = panel.filter((m) => m.type === 'external' && !!m.email);

      const historyEntry = {
        changedBy: coordinatorId,
        changedAt: admin.firestore.Timestamp.now(),
        mode,
        time,
        room: logistics.defenseRoom,
        building: logistics.defenseBuilding,
        date: dateISO,
        dateChanged,
        onlineDefenseLink: onlineLink,
      };

      // 1. Stamp logistics onto the project document
      transaction.update(projectRef, {
        ...logistics,
        ...(dateChanged ? { defenseDate: newDueDate } : {}),
        defenseExaminerIds: internalExaminerIds,
        status: 'defense_scheduled',
        defenseSchedulingState: 'scheduled',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // 2. Stamp logistics onto the defense milestone
      transaction.update(defenseMilestoneRef, {
        ...logistics,
        ...(dateChanged ? { dueDate: newDueDate, 'dateMatching.finalDate': newDueDate } : {}),
        examinerIds: internalExaminerIds,
        examinerNames,
        status: 'scheduled',
        defenseLogisticsHistory: admin.firestore.FieldValue.arrayUnion(historyEntry),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // 3. Notify students, supervisor, and each internal examiner in-app
      //    (external examiners get an email after commit — they have no
      //    in-app notifications inbox)
      const recipients = new Set([...studentIds, ...(supervisorId ? [supervisorId] : []), ...internalExaminerIds]);
      recipients.forEach((recipientId) => {
        transaction.set(db.collection('notifications').doc(), {
          recipientId,
          type: 'defense_scheduled',
          priority: dateChanged ? 'high' : 'normal',
          titleHe: isEdit ? 'פרטי ההגנה שונו' : 'פרטי ההגנה עודכנו',
          titleEn: isEdit ? 'Defense details changed' : 'Defense logistics set',
          bodyHe: `${dateChanged ? 'מועד ההגנה הוזז. ' : ''}${text.he}`,
          bodyEn: `${dateChanged ? 'The defense date was moved. ' : ''}${text.en}`,
          isRead: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          relatedProjectId: projectId,
          relatedMilestoneId: defenseMilestoneRef.id,
          chatId: null,
        });
      });
    });
    createdMeetingId = null; // committed — the meeting is now referenced

    // Post-commit: external examiners (email can't run inside a transaction).
    for (const member of externalMembers) {
      if (dateChanged) {
        await reissueDefenseAccessGrants(defenseMilestoneRef.id, projectId, member, dateISO)
          .catch((err) => console.error(`Failed to re-issue defense-day access for ${member.email}:`, err));
      }
      await sendNotificationEmail({
        toEmail: member.email!,
        type: 'defense_logistics_updated',
        lang: 'he',
        data: { name: member.displayName, date: dayjs.tz(dateISO, DEFENSE_TZ).format('DD/MM/YYYY'), time, details: text.heDetails, link: onlineLink ?? '' },
      }).catch((err) => console.error(`Failed to email defense logistics to ${member.email}:`, err));
    }

    return res.status(200).json({
      success: true,
      message: 'Defense logistics saved successfully.',
      onlineDefenseLink: onlineLink,
      ...(zoomWarning ? { warning: zoomWarning } : {}),
    });
  } catch (error: any) {
    if (createdMeetingId) await deleteZoomMeeting(createdMeetingId).catch((e) => console.error('Zoom rollback delete failed:', e));
    console.error('assignDefense error:', error);
    if (String(error?.message ?? '').startsWith('Zoom ')) {
      return res.status(502).json({ message: L(req, 'Could not create the Zoom meeting. Try again, or paste a meeting link instead.', 'לא ניתן היה ליצור את פגישת ה-Zoom. נסו שוב או הדביקו קישור לפגישה.') });
    }
    return res.status(500).json({ message: L(req, 'Failed to save defense logistics.', 'שמירת פרטי ההגנה נכשלה.') });
  }
};

/**
 * GET /api/coordinator/milestones/:milestoneId/zoom-start-url
 * Fresh Zoom host link for staff ("Open as host") — the start_url carries a
 * short-lived token, so it's fetched on demand and never stored on a doc
 * students/examiners can read.
 */
export const getDefenseZoomStartUrl = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing milestoneId.', 'מזהה אבן הדרך לא תקין או חסר.') });
  }
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  const scope = await resolveMilestoneScope(milestoneId);
  if (!scope) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  if (!withinCoordinatorScope(req.user, scope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', scope)) {
    return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
  }
  try {
    const milestone = (await db.collection('milestones').doc(milestoneId).get()).data();
    const meetingId: string | null = milestone?.zoomMeeting?.createdBy === 'api' ? milestone.zoomMeeting.meetingId : null;
    if (!meetingId || !isZoomConfigured()) {
      return res.status(404).json({ message: L(req, 'This defense has no system-created Zoom meeting.', 'להגנה זו אין פגישת Zoom שנוצרה על ידי המערכת.') });
    }
    return res.status(200).json({ startUrl: await getZoomStartUrl(meetingId) });
  } catch (error) {
    console.error('getDefenseZoomStartUrl error:', error);
    return res.status(502).json({ message: L(req, 'Could not reach Zoom.', 'לא ניתן היה להתחבר ל-Zoom.') });
  }
};

/** GET /api/coordinator/defense-config — tells the staff form whether to say
 *  "the meeting is created automatically" or show a paste-a-link field. */
export const getDefenseConfig = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  return res.status(200).json({ zoomConfigured: isZoomConfigured() });
};

const DEFENSE_TZ = 'Asia/Jerusalem';
const DEFENSE_MODES: readonly string[] = ['in_person', 'zoom', 'hybrid'];
type DefenseMode = 'in_person' | 'zoom' | 'hybrid';
interface DefenseZoomMeeting { meetingId: string | null; passcode: string | null; createdBy: 'api' | 'manual' }
interface DefensePanelMember { type: 'internal' | 'external'; ref: string; displayName: string; email?: string }

/** Null when logistics may be (re)set; otherwise the bilingual reason. */
function checkDefenseEditable(milestone: FirebaseFirestore.DocumentData): { en: string; he: string } | null {
  if (milestone.status !== 'defense_date_set' && milestone.status !== 'scheduled') {
    return { en: 'Defense details can only be set after the date is confirmed and before grading starts.', he: 'ניתן לקבוע את פרטי ההגנה רק לאחר אישור התאריך ולפני תחילת מתן הציונים.' };
  }
  const grading = milestone.examinerGrading ?? {};
  if (Object.values(grading).some((g: any) => g?.gradedAt)) {
    return { en: 'An examiner has already graded this defense — its details can no longer be changed.', he: 'בוחן כבר נתן ציון להגנה זו — לא ניתן עוד לשנות את פרטיה.' };
  }
  return null;
}

/** One place for the mode-aware notification text, so HE and EN stay in sync. */
function describeDefenseLogistics(p: { dateISO: string; time: string; mode: DefenseMode; room: string | null; building: string | null; link: string | null }) {
  const date = dayjs.tz(p.dateISO, DEFENSE_TZ).format('DD/MM/YYYY');
  const placeHe = `חדר ${p.room ?? ''}, בניין ${p.building ?? ''}`;
  const placeEn = `room ${p.room ?? ''}, building ${p.building ?? ''}`;
  const heDetails = p.mode === 'zoom'
    ? 'ההגנה תתקיים בזום.'
    : p.mode === 'hybrid'
      ? `ההגנה תתקיים ב${placeHe}, עם אפשרות להשתתפות בזום.`
      : `ההגנה תתקיים ב${placeHe}.`;
  const enDetails = p.mode === 'zoom'
    ? 'The defense will be held on Zoom.'
    : p.mode === 'hybrid'
      ? `The defense will be held in ${placeEn}, with the option to join on Zoom.`
      : `The defense will be held in ${placeEn}.`;
  const linkSuffix = p.link ? ` ${p.link}` : '';
  return {
    he: `ההגנה ב-${date} בשעה ${p.time}. ${heDetails}${linkSuffix}`,
    en: `Defense on ${date} at ${p.time}. ${enDetails}${linkSuffix}`,
    heDetails,
  };
}

/** Date moved → the external examiner's defense-day code for the old day is
 *  useless (and would open on the wrong day); revoke it and issue a new one
 *  (createDefenseAccessGrant also emails the new link). */
async function reissueDefenseAccessGrants(milestoneId: string, projectId: string, member: DefensePanelMember, dateISO: string): Promise<void> {
  const existing = await db.collection('defenseAccessGrants')
    .where('milestoneId', '==', milestoneId)
    .where('originExaminerTokenCode', '==', member.ref)
    .get();
  await Promise.all(existing.docs
    .filter((d) => d.data().status !== 'revoked')
    .map((d) => d.ref.update({ status: 'revoked', revokedAt: new Date().toISOString(), revokedReason: 'defense_date_changed' })));
  await createDefenseAccessGrant({
    originExaminerTokenCode: member.ref,
    projectId,
    milestoneId,
    examinerName: member.displayName,
    examinerEmail: member.email!,
    examinerLanguage: 'he',
    defenseDateISO: dateISO,
  });
}

/**
 * POST /api/coordinator/milestones/:milestoneId/resolve-date-conflict
 * Resolves a defense milestone stuck in `date_conflict` (the 2 examiners
 * had no common date). Body:
 *   { action: 'keep_examiners' }
 *   { action: 'replace_examiner'; replacedExaminerKey: string; newExaminer: ExaminerAssignmentInput }
 */
export const resolveDefenseDateConflict = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const { action, replacedExaminerKey, newExaminer } = req.body;
  const coordinatorId = req.user?.uid;

  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing milestoneId.', 'מזהה אבן הדרך לא תקין או חסר.') });
  }
  if (!coordinatorId) {
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  }
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  const conflictScope = await resolveMilestoneScope(milestoneId);
  if (!conflictScope) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  if (!withinCoordinatorScope(req.user, conflictScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', conflictScope)) {
    return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
  }

  try {
    if (action === 'keep_examiners') {
      const { date } = await resolveKeepExaminers(milestoneId, coordinatorId);
      return res.status(200).json({ success: true, message: 'Defense date auto-selected.', date });
    }

    if (action === 'replace_examiner') {
      if (!replacedExaminerKey || typeof replacedExaminerKey !== 'string') {
        return res.status(400).json({ message: L(req, 'replacedExaminerKey is required.', 'נדרש מזהה הבוחן המוחלף.') });
      }
      if (!newExaminer || typeof newExaminer !== 'object') {
        return res.status(400).json({ message: L(req, 'newExaminer is required.', 'נדרש בוחן חדש.') });
      }
      await resolveReplaceExaminer(milestoneId, coordinatorId, replacedExaminerKey, newExaminer as ExaminerAssignmentInput);
      return res.status(200).json({ success: true, message: 'Examiner replaced — awaiting new date submission.' });
    }

    return res.status(400).json({ message: L(req, "action must be 'keep_examiners' or 'replace_examiner'.", "הפעולה חייבת להיות 'keep_examiners' או 'replace_examiner'.") });
  } catch (error: any) {
    console.error('resolveDefenseDateConflict error:', error);
    return res.status(500).json({ message: L(req, 'Failed to resolve date conflict.', 'פתרון התנגשות התאריכים נכשל.') });
  }
};

/**
 * POST /api/coordinator/milestones/:milestoneId/reserve-defense-date
 * Body: { date: 'YYYY-MM-DD' }
 * The coordinator fixes the defense date herself instead of waiting for the
 * examiners' candidate dates — see services/defenseScheduling.ts's
 * reserveDefenseDate for which states allow it. Leaves the defense at
 * 'defense_date_set', ready for assignDefense's time/place step.
 */
export const reserveDefenseDateHandler = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const date = req.body?.date;
  const coordinatorId = req.user?.uid;

  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid or missing milestoneId.', 'מזהה אבן הדרך לא תקין או חסר.') });
  }
  if (!coordinatorId) {
    return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  }
  if (!req.user || !hasAnyRole(req.user, COORDINATOR_ROLES)) {
    return res.status(403).json({ message: L(req, 'Access denied: coordinator only.', 'הגישה נדחתה: רכז בלבד.') });
  }
  const reserveScope = await resolveMilestoneScope(milestoneId);
  if (!reserveScope) {
    return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  }
  if (!withinCoordinatorScope(req.user, reserveScope) && !hasActionGrant(req.user, 'assign_supervisor_examiner', reserveScope)) {
    return res.status(403).json({ message: L(req, 'This milestone is outside your assigned scope.', 'אבן דרך זו מחוץ לתחום האחריות שהוקצה לך.') });
  }
  const invalid = validateReservedDate(date);
  if (invalid) return res.status(400).json({ message: L(req, invalid.en, invalid.he) });

  try {
    await reserveDefenseDate(milestoneId, coordinatorId, date as string, {
      mayDecidePicks: hasAnyRole(req.user, COORDINATOR_PICK_ROLES),
    });
    const milestone = (await db.collection('milestones').doc(milestoneId).get()).data();
    if (milestone?.projectId) {
      await logProjectRecordEntry({
        projectId: milestone.projectId,
        type: 'defense_date_resolved',
        actorId: coordinatorId,
        actorRole: req.user.role,
        data: { milestoneId, date, how: 'reserved_by_coordinator' },
      });
    }
    return res.status(200).json({ success: true, message: 'Defense date reserved.', date });
  } catch (error: any) {
    if (error instanceof DefenseDateError) {
      return res.status(error.status).json({ message: L(req, error.en, error.he) });
    }
    console.error('reserveDefenseDate error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reserve the defense date.', 'שריון מועד ההגנה נכשל.') });
  }
};