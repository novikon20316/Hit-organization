// src/controllers/projectController.ts
// Removed broken: import { Message } from 'protobufjs'

import { Response } from 'express';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import admin from 'firebase-admin';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';

dayjs.extend(utc);
dayjs.extend(timezone);
// Institution is in Israel — matches defenseScheduling.ts/examinerAccessController.ts's own TZ.
const TZ = 'Asia/Jerusalem';
import { logAuditEvent } from '../services/auditLog.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import { computeWeightedFinalGrade, computeIdentityWeightedFinalGrade, computeExaminerOnlyGrade, computeFinalGradeByStudent, computePerStudentAutoGrades, averageGrade, DEFAULT_INDIVIDUAL_WEIGHT } from '../services/gradeEngine.js';
import { buildRevisionArchiveUpdate, isOpenForStudentSubmission, SUBMISSION_LOCKED_MESSAGE, thesisExamSubmitBlock } from '../services/milestoneRevisions.js';
import { resolveMilestoneScope, withinCoordinatorScope, facultyIdMatches, resolveProjectScope, resolveStaffForScope, canManageProjectInScope } from '../services/scopeAuthorization.js';
import { rolesOf, ADMIN_TIER_ROLES } from '../config/permissionScopes.js';
import { notifyUser } from '../services/notify.js';
import { targetScreenFor } from '../services/notificationTargets.js';
import { isSeminarInProgress, onSeminarChainComplete, seminarHandoffFields } from '../services/seminarScheduling.js';
import { authorizeStageActor, computeChainFinalGrade, computeGradingComponentsScore, isChainDriven, isIdentityKeyedDefense, isIdentityKeyedExaminerOnly, routingHasExaminerStage } from '../services/milestoneRouting.js';
import type { ChainStage, GradingComponentSpec, FormFieldSpec, MilestoneFileType } from '../services/workflowTemplates.js';
import { submissionRequirementMet, resolveMilestoneOrder, resolveProjectTemplateMilestones, fileMatchesAllowedTypes, MILESTONE_FILE_TYPES } from '../services/workflowTemplates.js';
import { onMilestoneNeedsParallelSignoffs } from '../services/parallelSignoffs.js';
import { notifyExaminersOfResubmission } from '../services/examinerOpinion.js';
import { resolveEffectiveTrack } from '../config/studentTrack.js';
import { notifyMilestoneApprovalComplete } from './coordinatorController.js';
import { uploadPrivateMilestoneFile } from '../services/milestoneFiles.js';
import { projectCardFields } from '../services/projectCardInfo.js';

const db = admin.firestore();

const MILESTONE_PROGRESS: Record<string, number> = {
  research_proposal: 25,
  progress_report:   50,
  final_report:      75,
  defense:           100,
};

// Mirrors web/lib/roles.ts's PERMISSION_MAP: view_all_projects (cross-faculty,
// no ownership needed) vs. view_faculty_projects (same-faculty only) vs.
// view_own_project (supervisor/secondary_supervisor — ownership only, no
// blanket bypass). Keep in sync with studentController.ts's copy.
//
// administrative_secretary is deliberately NOT in FULL_ACCESS_ROLES — see
// studentController.ts's copy of this comment. She's scoped below via
// withinCoordinatorScope to her actually-assigned facultyId/major(s).
const FULL_ACCESS_ROLES = [
  'coordinator', 'program_head', 'faculty_admin', 'grad_school_head', 'system_admin',
];
const FACULTY_SCOPED_ROLES = ['internal_examiner'];

// Used only by getProjects below to decide who may opt out of the default
// status='active' filter — unrelated to the per-project access checks above.
const STAFF_ROLES = [
  'supervisor', 'secondary_supervisor', 'coordinator', 'administrative_secretary',
  'program_head', 'internal_examiner', 'faculty_admin', 'grad_school_head', 'system_admin',
];

// ─── Get student project ──────────────────────────────────────────────────────
export const getStudentProject = async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const requester = req.user;
  if (!requester) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Invalid projectId', 'מזהה הפרויקט אינו תקין.') });

  try {
    const snap = await db.collection('projects').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Project not found', 'הפרויקט לא נמצא.') });

    const project = snap.data()!;
    const isOwnProject =
      project.supervisorId === requester.uid ||
      project.secondarySupervisorId === requester.uid ||
      (project.enrolledStudentIds ?? []).includes(requester.uid);
    const hasFullAccess = hasAnyRole(requester, FULL_ACCESS_ROLES);
    // Own faculty, an explicit 'all', or any extra faculty granted via
    // internalExaminerFacultyIds (see facultyIdMatches).
    const hasFacultyAccess =
      hasAnyRole(requester, FACULTY_SCOPED_ROLES) &&
      facultyIdMatches(requester, project.facultyId ?? '', 'internalExaminerFacultyIds');
    const hasCoordinatorScopeAccess =
      hasAnyRole(requester, ['administrative_secretary']) &&
      withinCoordinatorScope(requester, { facultyId: project.facultyId ?? '', major: project.major || undefined });
    if (!isOwnProject && !hasFullAccess && !hasFacultyAccess && !hasCoordinatorScopeAccess) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });
    }

    return res.status(200).json({ id: snap.id, ...project });
  } catch (error) {
    return res.status(500).json({ message: L(req, 'Failed to load project', 'טעינת הפרויקט נכשלה.') });
  }
};

// ─── Submit milestone grade ───────────────────────────────────────────────────
// Deliberately NOT wired to the granular edit_grades grant (see
// services/scopeAuthorization.ts): the score field written (supervisorScore
// vs examiner1Score vs examiner2Score) is derived from WHICH assigned grader
// uid matches, not a role/grant — a delegate submitting under someone else's
// slot would mislabel the grades collection's audit trail (graderId would be
// the delegate, but the field/graderRole would claim to be the actual
// supervisor/examiner). Correcting a grade on someone's behalf needs its own
// designed "override" path, not a silent reuse of this identity-dispatch one.
export const submitMilestoneGrade = async (req: AuthenticatedRequest, res: Response) => {
  const uid         = (req as any).user?.uid;
  const { milestoneId } = req.params;
  // Destructure the detailed grading criteria and grade from your mobile client payload
  // reason is optional on first submission; required when a supervisor is
  // overwriting a score they already submitted (enforced further down, once
  // we know whether this is an edit) — see the "update grade" flow.
  const { givenScore, comments, projectId, reason } = req.body;
  // Research-proposal-only gate (see the chain-driven branch below) — a
  // supervisor must tick "I have read the proposal thoroughly" before their
  // grade is accepted. Arrives as a real boolean over JSON, or the string
  // 'true' when this request is multipart (an optional grade file attached).
  const confirmedProposalRead = req.body.confirmedProposalRead === true || req.body.confirmedProposalRead === 'true';
  // Multipart (uploadMiddleware) when an optional file is attached alongside
  // the grade — FormData fields arrive as strings, so `criteria` needs
  // JSON.parse there; a plain JSON body (no file) keeps working as-is. Same
  // pattern as submitSupervisorEvaluation's own `scores` field.
  let criteria: any;
  if (typeof req.body.criteria === 'string') {
    try {
      criteria = JSON.parse(req.body.criteria);
    } catch {
      return res.status(400).json({ message: L(req, 'Invalid criteria payload', 'מבנה קריטריוני הציון אינו תקין.') });
    }
  } else {
    criteria = req.body.criteria;
  }

  // criteria is optional — an examiner grading via their own rubric sends
  // only givenScore, with no criteria breakdown at all.
  const grade = criteria
    ? (Number(criteria.clarity) || 0) + (Number(criteria.methodology) || 0) +
      (Number(criteria.feasibility) || 0) + (Number(criteria.innovation) || 0) +
      (Number(criteria.writing) || 0)
    : undefined;
  // Fallback to extract the final score from either property name safely
  const finalScore = givenScore !== undefined && givenScore !== null ? givenScore : grade;

  if (finalScore === undefined || finalScore === null) {
    return res.status(400).json({ message: L(req, 'Missing givenScore', 'חסר ציון שהוזן.') });
  }
  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid milestoneId', 'מזהה אבן הדרך אינו תקין.') });
  }
  // A generous sanity ceiling, not the real bound — most rubrics sum to 100,
  // but a gradingComponents rubric can legitimately sum higher (e.g. the
  // Industrial Engineering & Management presentation rubric sums to 105).
  // The real per-rubric bound is enforced later: per-component range checks
  // inside computeGradingComponentsScore for any milestone with
  // gradingComponents configured, or this same 0-100 expectation implicitly
  // for the legacy positional branch (no rubric) at the bottom of this
  // function, which trusts givenScore directly.
  if (Number.isNaN(Number(finalScore)) || Number(finalScore) < 0 || Number(finalScore) > 1000) {
    return res.status(400).json({ message: L(req, 'Grade must be a valid non-negative number.', 'הציון חייב להיות מספר תקין שאינו שלילי.') });
  }

  try {
    const milestoneRef  = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found', 'אבן הדרך לא נמצאה.') });

    const data        = milestoneSnap.data() || {};
    const supervisorId= data.supervisorId;
    const examinerIds: string[] = data.examinerIds ?? [];

    // Examiner-opinion milestones (the thesis defense — see
    // services/examinerOpinion.ts) take no numeric grade here: examiners
    // submit an opinion and the administrative coordinator enters the grade.
    // Only their (approve-only) pre-check chain still runs through here.
    if (data.examinerOpinionForm && !isChainDriven(data)) {
      return res.status(400).json({ message: L(req, 'This milestone is evaluated through the examiner opinion form.', 'אבן דרך זו מוערכת באמצעות טופס חוות דעת הבוחן.') });
    }

    // Optional file(s) the grader attaches alongside the grade (e.g. an
    // annotated/marked-up copy of the student's submission, PDF or Word) —
    // never required, same "attach for the record" treatment as
    // submitSupervisorEvaluation's own optional file. Stored at the
    // milestone's root as `supervisorGradeFileUrls` regardless of which
    // branch below ends up handling the grade, so downstream viewers don't
    // need to know which grading path produced it.
    //
    // Upload is deliberately lazy (not run here) — this point in the function
    // is before any of the branches below have confirmed the caller is
    // actually authorized to grade this milestone. Each branch calls
    // getGradeFileUrls() itself, once its own authorization check has
    // passed, so an unauthorized/invalid request never triggers a real
    // Cloudinary upload. Memoized so a branch that calls it more than once
    // still only uploads each file once.
    const gradeFiles = ((req as any).files as Express.Multer.File[]) ?? [];
    let gradeFileUrlsPromise: Promise<string[]> | null = null;
    const getGradeFileUrls = (): Promise<string[]> => {
      if (!gradeFileUrlsPromise) {
        // L8: private (authenticated) — opened through POST
        // /api/milestones/:id/file-url, see services/milestoneFiles.ts.
        gradeFileUrlsPromise = Promise.all(gradeFiles.map((file) => uploadPrivateMilestoneFile(file, 'gradeFiles')));
      }
      return gradeFileUrlsPromise;
    };

    // Once a grad-school-head has signed off on the computed final grade
    // (gradSchoolHeadController.ts's approveFinalGrade), it must not be
    // silently overwritten — a real edit needs an authorized, reasoned
    // unlock first (see revertFinalGradeApproval), which resets this flag.
    if (data.gradeApproved) {
      return res.status(409).json({
        message: L(req, 'This grade has already been approved by the grad school head and cannot be edited directly. Ask the grad school head to unlock it for correction first.', 'הציון כבר אושר על ידי ראש בית הספר ללימודים מתקדמים ולא ניתן לערוך אותו ישירות. יש לבקש מראש בית הספר לשחרר אותו לתיקון.'),
      });
    }

    // Chain-driven (non-defense) milestone — read who's allowed to grade at
    // its current stage from the configured chain instead of the hardcoded
    // supervisor/examiner1/examiner2 dispatch below. Defense milestones and
    // any milestone created before this feature shipped (no `routing`
    // snapshot) fall straight through to the original logic, unchanged.
    if (isChainDriven(data)) {
      const routing: ChainStage[] = data.routing;
      const currentStageIndex: number = data.currentStageIndex ?? 0;
      const stage = routing[currentStageIndex];
      if (!stage || stage.action !== 'grade') {
        return res.status(400).json({ message: L(req, 'This milestone is not currently awaiting a grade submission.', 'אבן דרך זו אינה ממתינה כעת להגשת ציון.') });
      }

      // See workflowTemplates.ts's preGradeSignoffs doc comment — independent
      // parallel signoffs (committee chair decision, examiner #1 approval)
      // that must both be recorded before the FIRST grade stage (currentStageIndex
      // 0) can be submitted. Only meaningful there — a later grade stage (e.g.
      // a second co-grader) was never gated by this in the first place.
      const preGradeSignoffs: { committee?: boolean; examinerOne?: boolean } | undefined = data.preGradeSignoffs;
      if (preGradeSignoffs && currentStageIndex === 0) {
        const missing: string[] = [];
        if (preGradeSignoffs.committee && !data.committeeChairDecision) missing.push('committee chair decision');
        if (preGradeSignoffs.examinerOne && !data.examinerOneSignoff) missing.push('examiner #1 sign-off');
        if (missing.length > 0) {
          return res.status(400).json({
            message: L(req, `Awaiting ${missing.join(' and ')} before this milestone can be graded.`, 'לא ניתן לדרג אבן דרך זו לפני קבלת החלטת יו"ר הוועדה וחתימת הבוחן הראשי.'),
            messageHe: 'לא ניתן לדרג אבן דרך זו לפני קבלת החלטת יו"ר הוועדה וחתימת הבוחן הראשי.',
            messageEn: `Awaiting ${missing.join(' and ')} before this milestone can be graded.`,
          });
        }
      }

      const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: data.facultyId ?? '' };
      // Matches today's own supervisor-only eligibility exactly (the legacy
      // dispatch below never considered a secondary supervisor either) —
      // widening to include one is a separate, later enhancement.
      const projectSupervisorIds = [data.supervisorId].filter(Boolean);
      const authorized = await authorizeStageActor(req.user, stage, resource, projectSupervisorIds, examinerIds);
      if (!authorized) return res.status(403).json({ message: L(req, 'Not authorized to grade this milestone at its current stage.', 'אין הרשאה לדרג אבן דרך זו בשלב הנוכחי שלה.') });

      // A research_proposal milestone's supervisor stage must not be graded
      // on autopilot — the supervisor has to actively confirm they read the
      // student's proposal thoroughly before their grade is accepted. Scoped
      // to this one milestone type/role; every other grade stage (progress
      // reports, defense, examiner panels, ...) is unaffected.
      if (data.type === 'research_proposal' && stage.role === 'supervisor' && !confirmedProposalRead) {
        return res.status(400).json({
          message: L(req, 'Please confirm you have read the proposal thoroughly before submitting your grade.', 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת הציון.'),
          messageHe: 'יש לאשר שקראת את הצעת המחקר לעומק לפני הגשת הציון.',
          messageEn: 'Please confirm you have read the proposal thoroughly before submitting your grade.',
        });
      }

      const gradeFileUrls = await getGradeFileUrls();

      // A milestone with its own configured rubric (see workflowTemplates.ts's
      // GradingComponentSpec) computes its score SERVER-SIDE from the
      // submitted per-component criteria — the same integrity bar every other
      // final-grade computation in this file already holds to, rather than
      // trusting whatever givenScore the client computed. An unconfigured
      // milestone keeps today's exact behavior: trust the client's givenScore.
      let scoreValue: number;
      let criteriaBreakdown: Record<string, { score: number; maxScore: number; weight: number }> | undefined;
      const gradingComponents: GradingComponentSpec[] = data.gradingComponents ?? [];
      if (gradingComponents.length > 0) {
        try {
          const computed = computeGradingComponentsScore(gradingComponents, criteria ?? {});
          scoreValue = computed.total;
          criteriaBreakdown = computed.breakdown;
        } catch (err: any) {
          return res.status(400).json({ message: clientMessage(err, 'Invalid grading criteria.') });
        }
      } else {
        scoreValue = Number(givenScore);
      }
      const gradesRef = db.collection('grades').doc();
      let responseStatus = '';
      // Set only for an 'examiner' grade stage where this submitter wasn't
      // the last assigned examiner still owed a score — see the isExaminerStage
      // branch below.
      let partialExaminerSignoff = false;
      let awaitingExaminerUids: string[] = [];
      let finalStageScore = scoreValue;
      // Set when this grade stage was the last one in a requiresExaminers
      // milestone's pre-check-only chain (defense's shape) — see the
      // routingHasExaminerStage branch below.
      let precheckCompleted = false;
      let seminarHandedOff = false;
      // Set when this grade hands the milestone on to a later sign-off stage
      // (e.g. supervisor:grade → coordinator:approve) — that stage's actors
      // are told it's now awaiting them, same as approveChainMilestone does.
      let advancedToStage: ChainStage | undefined;
      // Set when this grade was the chain's last stage and finalized the
      // milestone — the student is told after the transaction commits.
      let finalizedByGrade: FirebaseFirestore.DocumentData | undefined;

      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        if (!freshSnap.exists) throw new Error('Milestone not found.');
        const fresh = freshSnap.data()!;
        const freshRouting: ChainStage[] = fresh.routing ?? [];
        const freshIndex: number = fresh.currentStageIndex ?? 0;
        const currentStage = freshRouting[freshIndex];
        if (!currentStage || currentStage.id !== stage.id) {
          throw new Error('This milestone has moved on from this grading stage — refresh and try again.');
        }

        const priorStageScores: Record<string, any> = fresh.stageScores ?? {};
        const priorEntry = priorStageScores[currentStage.id] ?? {};

        // An 'examiner' grade stage is a panel, not a single-actor role —
        // every uid in the milestone's own assigned examinerIds grades
        // independently, and the stage only finalizes (combining their
        // scores into one) once all of them have submitted. Mirrors the
        // legacy identity-keyed examiner-only grading's own "every assigned
        // examiner must submit" rule (isIdentityKeyedExaminerOnly below),
        // now generalized to any chain-driven 'examiner' grade stage.
        const isExaminerStage = currentStage.role === 'examiner';
        let stageScoreEntry: Record<string, any>;

        if (isExaminerStage) {
          const freshExaminerIds: string[] = fresh.examinerIds ?? [];
          const priorExaminerScores: Record<string, any> = priorEntry.examinerScores ?? {};
          if (priorExaminerScores[uid]) {
            throw new Error('You have already submitted your grade for this stage.');
          }
          const nextExaminerScores: Record<string, any> = {
            ...priorExaminerScores,
            [uid]: {
              score: scoreValue,
              comments: comments?.trim() ?? '',
              gradedAt: admin.firestore.FieldValue.serverTimestamp(),
              ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}),
            },
          };
          const stillMissing = freshExaminerIds.filter((id) => !nextExaminerScores[id]);
          if (stillMissing.length > 0) {
            transaction.update(milestoneRef, {
              [`stageScores.${currentStage.id}.examinerScores`]: nextExaminerScores,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            transaction.set(gradesRef, {
              milestoneId, projectId, graderId: uid, graderRole: currentStage.role,
              comments: comments?.trim() ?? '',
              isFinalized: false,
              submittedAt: admin.firestore.FieldValue.serverTimestamp(),
              grading: { total: Math.round(scoreValue), ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}) },
            });
            partialExaminerSignoff = true;
            awaitingExaminerUids = stillMissing;
            responseStatus = 'awaiting_co_examiner';
            return;
          }
          // Every examiner has now submitted — combine their scores (simple
          // mean, the same combining rule computeChainFinalGrade already
          // applies across stages) into this stage's own contribution.
          const scores = Object.values(nextExaminerScores).map((s: any) => s.score as number);
          finalStageScore = scores.reduce((sum, s) => sum + s, 0) / scores.length;
          stageScoreEntry = { score: finalStageScore, examinerScores: nextExaminerScores, gradedAt: admin.firestore.FieldValue.serverTimestamp() };
        } else {
          stageScoreEntry = {
            score: scoreValue,
            comments: comments?.trim() ?? '',
            gradedBy: uid,
            gradedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}),
            // Only ever true here — the gate above already rejected the
            // request otherwise for a research_proposal supervisor stage,
            // and this is simply omitted for every other stage/milestone.
            ...(data.type === 'research_proposal' && currentStage.role === 'supervisor' ? { confirmedRead: true } : {}),
          };
        }

        const stageScores = { ...priorStageScores, [currentStage.id]: stageScoreEntry };
        const nextStage = freshRouting[freshIndex + 1];
        const update: Record<string, any> = {
          stageScores,
          stageEnteredAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          ...(gradeFileUrls.length > 0 ? { supervisorGradeFileUrls: gradeFileUrls } : {}),
        };

        if (nextStage && nextStage.action === 'grade') {
          // Another grade stage follows immediately (e.g. two co-graders in
          // sequence) — advance and keep waiting, this grading round isn't
          // finalized yet.
          update.currentStageIndex = freshIndex + 1;
          update.status = 'submitted';
          responseStatus = 'submitted';
        } else if (!nextStage && fresh.requiresExaminers && !routingHasExaminerStage(freshRouting)) {
          // A pre-check-only chain (defense's shape) happened to end on a
          // 'grade' action — unusual (an 'approve' stage is the expected
          // last pre-check), but handled the same way as
          // approveChainMilestone's finalize branch: this isn't the
          // milestone's real grade, just a handoff point, so no finalGrade
          // is computed/stored here — the untouched examiner scheduling/
          // grading engine owns that once assignExaminers runs.
          update.chainPrecheckComplete = true;
          responseStatus = 'awaiting_examiners';
          precheckCompleted = true;
        } else if (!nextStage && fresh.seminarScheduling) {
          // A seminar whose chain ends on a grade — see approveChainMilestone's
          // identical branch; the grade stands, the milestone isn't done yet.
          update.finalGrade = computeChainFinalGrade(stageScores);
          update.gradedAt   = admin.firestore.FieldValue.serverTimestamp();
          Object.assign(update, seminarHandoffFields(freshRouting));
          responseStatus = 'graded';
          seminarHandedOff = true;
        } else if (!nextStage && !fresh.requiresExaminers) {
          // The chain ENDS on this grade (e.g. Electrical's "ספר הפרויקט":
          // student submits, supervisor grades, nobody approves after) —
          // finalize here exactly like approveChainMilestone's last stage
          // does (same 'coordinator_approved' done-status every report and
          // unlock check reads), instead of parking at 'graded', which is
          // the "awaiting approval" state nobody would ever act on.
          update.finalGrade = computeChainFinalGrade(stageScores);
          update.gradedAt   = admin.firestore.FieldValue.serverTimestamp();
          update.status     = 'coordinator_approved';
          update.coordinatorApprovedAt = admin.firestore.FieldValue.serverTimestamp();
          update.closedByFinalGradeStage = true;
          responseStatus     = 'graded';
          finalizedByGrade = { ...fresh, ...update, finalGrade: update.finalGrade };
        } else {
          update.finalGrade = computeChainFinalGrade(stageScores);
          update.gradedAt   = admin.firestore.FieldValue.serverTimestamp();
          update.status     = 'graded';
          responseStatus     = 'graded';
          if (nextStage) {
            update.currentStageIndex = freshIndex + 1;
            advancedToStage = nextStage;
          }
        }

        transaction.update(milestoneRef, update);
        transaction.set(gradesRef, {
          milestoneId, projectId, graderId: uid, graderRole: currentStage.role,
          comments: comments?.trim() ?? '',
          isFinalized: responseStatus === 'graded',
          submittedAt: admin.firestore.FieldValue.serverTimestamp(),
          grading: { total: Math.round(finalStageScore), ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}) },
        });
      });

      if (partialExaminerSignoff) {
        const milestoneTitle = { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' };
        const examinerTargetScreen = targetScreenFor('examiner', 'milestone_action');
        await Promise.all(awaitingExaminerUids.map((examinerUid) =>
          notifyUser({
            recipientId: examinerUid,
            type: 'milestone_submitted',
            titleHe: 'ממתין לציונך',
            titleEn: 'Awaiting your grade',
            bodyHe: `בוחן/ת אחר/ת דירג/ה את "${milestoneTitle.he}" — ממתין כעת לציונך.`,
            bodyEn: `A fellow examiner graded "${milestoneTitle.en}" — now awaiting your grade.`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            ...(examinerTargetScreen ? { targetScreen: examinerTargetScreen } : {}),
            emailData: { milestoneTitle },
          }).catch((notifyError) => {
            console.error(`submitMilestoneGrade: co-examiner notify failed for ${examinerUid} on milestone ${milestoneId}:`, notifyError);
          })
        ));
        await logAuditEvent({
          userId: uid,
          userRole: req.user?.role ?? stage.role,
          action: 'grade_entered',
          entityType: 'milestone',
          entityId: milestoneId,
          newValue: { stageId: stage.id, score: scoreValue, partialExaminerSignoff: true },
        });
        return res.status(200).json({
          success: true,
          status: 'awaiting_co_examiner',
          message: 'Your grade was recorded — waiting for the other examiner(s) to also grade before this stage finalizes.',
        });
      }

      if (advancedToStage && advancedToStage.role !== 'committee') {
        const stage = advancedToStage;
        const nextActorIds = await resolveStaffForScope(stage.role, resource, [data.supervisorId].filter(Boolean), data.examinerIds ?? [], false);
        const milestoneTitle = { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' };
        const nextStageTargetScreen = targetScreenFor(stage.role, 'milestone_action');
        await Promise.all(nextActorIds.filter((id) => id !== uid).map((actorUid) =>
          notifyUser({
            recipientId: actorUid,
            type: 'milestone_submitted',
            titleHe: 'ממתין לבדיקתך',
            titleEn: 'Awaiting your review',
            bodyHe: `אבן הדרך "${milestoneTitle.he}" ממתינה כעת לבדיקתך.`,
            bodyEn: `Milestone "${milestoneTitle.en}" is now awaiting your review.`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            ...(nextStageTargetScreen ? { targetScreen: nextStageTargetScreen } : {}),
            emailData: { milestoneTitle },
          }).catch((notifyError) => {
            console.error(`submitMilestoneGrade: next-stage notify failed for ${actorUid} on milestone ${milestoneId}:`, notifyError);
          })
        ));
      }

      if (seminarHandedOff) {
        await onSeminarChainComplete(milestoneId, data);
      }

      if (finalizedByGrade) {
        await notifyMilestoneApprovalComplete(finalizedByGrade, milestoneId, 'supervisor_grade');
      }

      if (precheckCompleted) {
        const coordinatorIds = await resolveStaffForScope('coordinator', resource, [data.supervisorId].filter(Boolean), data.examinerIds ?? [], false);
        const milestoneTitle = { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' };
        const coordinatorTargetScreen = targetScreenFor('coordinator', 'milestone_action');
        await Promise.all(coordinatorIds.map((coordinatorUid) =>
          notifyUser({
            recipientId: coordinatorUid,
            type: 'milestone_submitted',
            inAppType: 'milestone_ready_for_examiners',
            titleHe: 'מוכן למינוי בוחנים',
            titleEn: 'Ready to assign examiners',
            bodyHe: `הבדיקות המקדימות עבור "${milestoneTitle.he}" הושלמו — ניתן כעת למנות בוחנים.`,
            bodyEn: `Pre-checks for "${milestoneTitle.en}" are complete — examiners can now be assigned.`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            ...(coordinatorTargetScreen ? { targetScreen: coordinatorTargetScreen } : {}),
            emailData: { milestoneTitle },
          }).catch((notifyError) => {
            console.error(`submitMilestoneGrade: ready-for-examiners notify failed for ${coordinatorUid} on milestone ${milestoneId}:`, notifyError);
          })
        ));
      }

      await logAuditEvent({
        userId: uid,
        userRole: req.user?.role ?? stage.role,
        action: 'grade_entered',
        entityType: 'milestone',
        entityId: milestoneId,
        newValue: { stageId: stage.id, score: finalStageScore },
      });
      await logProjectRecordEntry({
        projectId,
        type: 'grade_submitted',
        actorId: uid,
        actorRole: req.user?.role ?? stage.role,
        data: { milestoneId, stageId: stage.id, score: finalStageScore },
      });

      return res.status(200).json({ success: true, status: responseStatus });
    }

    // Identity-keyed defense milestone (created after the examiner1Score/
    // examiner2Score generalization) — dispatch off uid membership in
    // examinerIds rather than array position. Legacy defense milestones (no
    // examinerScores field) fall straight through to the original positional
    // dispatch below, unchanged.
    if (isIdentityKeyedDefense(data)) {
      const isSupervisor = uid === supervisorId;
      const isExaminer    = examinerIds.includes(uid);
      if (!isSupervisor && !isExaminer) {
        return res.status(403).json({ message: L(req, 'Not authorized to grade this milestone', 'אין הרשאה לדרג אבן דרך זו.') });
      }
      // Submitting is final for an examiner — unlike the supervisor's
      // reason-required "update grade" below, they can't change their mind.
      if (!isSupervisor && data.examinerScores?.[uid] != null) {
        return res.status(409).json({ message: L(req, 'You already submitted your grade — it can no longer be changed.', 'כבר הגשת את הציון שלך — לא ניתן לשנות אותו.') });
      }
      const gradeFileUrls = await getGradeFileUrls();

      // A supervisor overwriting a grade they already submitted must say why
      // — the reason is what the "update grade" UI surfaces to the student
      // and what the (separately built) project record will show later.
      if (isSupervisor && data.supervisorScore != null && !reason?.trim()) {
        return res.status(400).json({ message: L(req, 'A reason is required when updating an existing grade.', 'יש לציין סיבה בעת עדכון ציון קיים.') });
      }

      // Same server-side rubric computation as the chain-driven branch above
      // — see its comment for why this doesn't just trust the client's
      // givenScore once a rubric is configured.
      let scoreValue: number;
      let criteriaBreakdown: Record<string, { score: number; maxScore: number; weight: number }> | undefined;
      const gradingComponents: GradingComponentSpec[] = data.gradingComponents ?? [];
      if (gradingComponents.length > 0) {
        try {
          const computed = computeGradingComponentsScore(gradingComponents, criteria ?? {});
          scoreValue = computed.total;
          criteriaBreakdown = computed.breakdown;
        } catch (err: any) {
          return res.status(400).json({ message: clientMessage(err, 'Invalid grading criteria.') });
        }
      } else {
        scoreValue = Number(givenScore);
      }
      const gradesRef  = db.collection('grades').doc();
      let responseStatus = '';
      let previousScore: number | null = null;
      let isFinalized = false;

      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        if (!freshSnap.exists) throw new Error('Milestone not found.');
        const fresh = freshSnap.data()!;
        if (fresh.gradeApproved) {
          throw new Error('This grade has already been approved by the grad school head and cannot be edited directly.');
        }

        const freshExaminerIds: string[] = fresh.examinerIds ?? [];
        const freshExaminerScores: Record<string, { score: number; comments: string }> = fresh.examinerScores ?? {};

        const update: Record<string, any> = {
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        let nextSupervisorScore: number | null = fresh.supervisorScore ?? null;
        let nextExaminerScores = freshExaminerScores;

        if (isSupervisor) {
          previousScore = fresh.supervisorScore ?? null;
          update.supervisorScore   = scoreValue;
          // Only overwrite the comment shown to the student when the caller
          // actually sent one — the "update grade" flow only sends a score
          // and a change reason, and must not silently blank out the
          // supervisor's original feedback text.
          if (comments !== undefined) update.supervisorComment = comments.trim();
          update.status            = 'supervisor_graded';
          if (criteriaBreakdown) update.supervisorCriteria = criteriaBreakdown;
          if (gradeFileUrls.length > 0) update.supervisorGradeFileUrls = gradeFileUrls;
          nextSupervisorScore = scoreValue;
        } else {
          previousScore = freshExaminerScores[uid]?.score ?? null;
          nextExaminerScores = {
            ...freshExaminerScores,
            [uid]: {
              score: scoreValue,
              comments: comments?.trim() ?? '',
              ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}),
            },
          };
          update.examinerScores = nextExaminerScores;
        }

        const allDone =
          nextSupervisorScore !== null &&
          freshExaminerIds.every((id) => nextExaminerScores[id] != null);

        if (allDone) {
          update.status     = 'graded';
          update.gradedAt   = admin.firestore.FieldValue.serverTimestamp();
          update.finalGrade = computeIdentityWeightedFinalGrade(
            nextSupervisorScore!,
            nextExaminerScores,
            fresh.gradeWeights ?? null,
          );

          const studentIds: string[] = fresh.studentIds ?? [];
          update.finalGradeByStudent = computeFinalGradeByStudent(
            studentIds,
            update.finalGrade,
            fresh.individualScores ?? null,
            fresh.individualWeight ?? DEFAULT_INDIVIDUAL_WEIGHT,
          );
        }

        isFinalized     = allDone;
        responseStatus  = update.status ?? fresh.status ?? '';

        transaction.update(milestoneRef, update);
        transaction.set(gradesRef, {
          milestoneId, projectId, graderId: uid,
          graderRole: isSupervisor ? 'supervisor' : 'examiner',
          comments: comments?.trim() ?? '',
          isFinalized: allDone,
          submittedAt: admin.firestore.FieldValue.serverTimestamp(),
          grading: { total: Math.round(scoreValue), ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}) },
          ...(reason?.trim() ? { changeReason: reason.trim() } : {}),
        });
      });

      await logAuditEvent({
        userId: uid,
        userRole: req.user?.role ?? (isSupervisor ? 'supervisor' : 'examiner'),
        action: previousScore !== null ? 'grade_changed' : 'grade_entered',
        entityType: 'milestone',
        entityId: milestoneId,
        oldValue: { score: previousScore },
        newValue: { score: scoreValue, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
      });
      await logProjectRecordEntry({
        projectId,
        type: previousScore !== null ? 'grade_changed' : 'grade_submitted',
        actorId: uid,
        actorRole: req.user?.role ?? (isSupervisor ? 'supervisor' : 'examiner'),
        data: { milestoneId, score: scoreValue, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
      });

      // A supervisor editing a grade they'd already submitted — tell the
      // student(s) it changed and why. First-time grading isn't announced
      // here (matches today's behavior); only genuine edits are.
      if (isSupervisor && previousScore !== null) {
        const studentIds: string[] = data.studentIds ?? [];
        const milestoneTitle = { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' };
        await Promise.all(studentIds.map((studentId) =>
          notifyUser({
            recipientId: studentId,
            type: 'milestone_graded',
            titleHe: 'המנחה עדכן את הציון שלך',
            titleEn: 'Your supervisor updated your grade',
            bodyHe: `המנחה עדכן את הציון עבור "${milestoneTitle.he}" ל-${scoreValue}. סיבה: ${reason!.trim()}`,
            bodyEn: `Your supervisor updated the grade for "${milestoneTitle.en}" to ${scoreValue}. Reason: ${reason!.trim()}`,
            pushBodyHe: `המנחה עדכן את הציון עבור "${milestoneTitle.he}". פתח/י את האפליקציה לפרטים.`,
            pushBodyEn: `Your supervisor updated the grade for "${milestoneTitle.en}". Open the app for details.`,
            relatedProjectId: projectId ?? null,
            relatedMilestoneId: milestoneId,
            emailData: { milestoneTitle, grade: String(scoreValue) },
            taskKind: 'grade_published',
          }).catch((err) => console.error(`submitMilestoneGrade: student notify failed for ${studentId} on ${milestoneId}:`, err))
        ));
      }

      return res.status(200).json({ success: true, status: responseStatus, isFinalized });
    }

    // Examiner-only milestone (see workflowTemplates.ts's examinerOnlyGrading)
    // — no supervisor stage at all; finalizes once every assigned examiner
    // has independently submitted their own score. Deliberately a separate
    // branch from the identity-keyed defense one above (not a broadened
    // version of it) so that branch's supervisor-score requirement can never
    // apply to a milestone that has no supervisor stage.
    if (isIdentityKeyedExaminerOnly(data)) {
      if (!examinerIds.includes(uid)) {
        return res.status(403).json({ message: L(req, 'Not authorized to grade this milestone', 'אין הרשאה לדרג אבן דרך זו.') });
      }

      // Same "reason required to overwrite" guard as the identity-keyed
      // defense branch above.
      const existingScore = data.examinerScores?.[uid]?.score ?? null;
      if (existingScore != null && !reason?.trim()) {
        return res.status(400).json({ message: L(req, 'A reason is required when updating an existing grade.', 'יש לציין סיבה בעת עדכון ציון קיים.') });
      }

      let scoreValue: number;
      let criteriaBreakdown: Record<string, { score: number; maxScore: number; weight: number }> | undefined;
      const gradingComponents: GradingComponentSpec[] = data.gradingComponents ?? [];
      if (gradingComponents.length > 0) {
        try {
          const computed = computeGradingComponentsScore(gradingComponents, criteria ?? {});
          scoreValue = computed.total;
          criteriaBreakdown = computed.breakdown;
        } catch (err: any) {
          return res.status(400).json({ message: clientMessage(err, 'Invalid grading criteria.') });
        }
      } else {
        scoreValue = Number(givenScore);
      }

      const gradesRef = db.collection('grades').doc();
      let responseStatus = '';
      let previousScore: number | null = null;
      let isFinalized = false;

      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        if (!freshSnap.exists) throw new Error('Milestone not found.');
        const fresh = freshSnap.data()!;
        if (fresh.gradeApproved) {
          throw new Error('This grade has already been approved by the grad school head and cannot be edited directly.');
        }

        const freshExaminerIds: string[] = fresh.examinerIds ?? [];
        const freshExaminerScores: Record<string, { score: number; comments: string; criteria?: Record<string, { score: number; maxScore: number; weight: number }> }> = fresh.examinerScores ?? {};
        previousScore = freshExaminerScores[uid]?.score ?? null;

        const nextExaminerScores: typeof freshExaminerScores = {
          ...freshExaminerScores,
          [uid]: {
            score: scoreValue,
            comments: comments?.trim() ?? '',
            ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}),
          },
        };

        const update: Record<string, any> = {
          examinerScores: nextExaminerScores,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        const allDone = freshExaminerIds.length > 0 && freshExaminerIds.every((id) => nextExaminerScores[id] != null);

        if (allDone) {
          update.status     = 'graded';
          update.gradedAt   = admin.firestore.FieldValue.serverTimestamp();
          update.finalGrade = computeExaminerOnlyGrade(nextExaminerScores);

          const studentIds: string[] = fresh.studentIds ?? [];
          update.finalGradeByStudent = computeFinalGradeByStudent(
            studentIds,
            update.finalGrade,
            fresh.individualScores ?? null,
            fresh.individualWeight ?? DEFAULT_INDIVIDUAL_WEIGHT,
          );
        } else {
          update.status = 'submitted';
        }

        isFinalized     = allDone;
        responseStatus  = update.status;

        transaction.update(milestoneRef, update);
        transaction.set(gradesRef, {
          milestoneId, projectId, graderId: uid, graderRole: 'examiner',
          comments: comments?.trim() ?? '',
          isFinalized: allDone,
          submittedAt: admin.firestore.FieldValue.serverTimestamp(),
          grading: { total: Math.round(scoreValue), ...(criteriaBreakdown ? { criteria: criteriaBreakdown } : {}) },
          ...(reason?.trim() ? { changeReason: reason.trim() } : {}),
        });
      });

      await logAuditEvent({
        userId: uid,
        userRole: req.user?.role ?? 'examiner',
        action: previousScore !== null ? 'grade_changed' : 'grade_entered',
        entityType: 'milestone',
        entityId: milestoneId,
        oldValue: { score: previousScore },
        newValue: { score: scoreValue, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
      });
      await logProjectRecordEntry({
        projectId,
        type: previousScore !== null ? 'grade_changed' : 'grade_submitted',
        actorId: uid,
        actorRole: req.user?.role ?? 'examiner',
        data: { milestoneId, score: scoreValue, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
      });

      return res.status(200).json({ success: true, status: responseStatus, isFinalized });
    }

    const updatePayload: Record<string, any> = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    let graderRole = '';
    let scoreField = '';

    if (uid === supervisorId) {
      // Same "reason required to overwrite" guard as the identity-keyed
      // defense branch above — see its comment.
      if (data.supervisorScore != null && !reason?.trim()) {
        return res.status(400).json({ message: L(req, 'A reason is required when updating an existing grade.', 'יש לציין סיבה בעת עדכון ציון קיים.') });
      }
      graderRole = 'supervisor';
      scoreField = 'supervisorScore';
      updatePayload.supervisorScore   = Number(givenScore);
      // Only overwrite the comment shown to the student when the caller
      // actually sent one — see the identical guard above.
      if (comments !== undefined) updatePayload.supervisorComment = comments.trim();
      updatePayload.status            = 'supervisor_graded';
      const gradeFileUrls = await getGradeFileUrls();
      if (gradeFileUrls.length > 0) updatePayload.supervisorGradeFileUrls = gradeFileUrls;
    } else if (examinerIds[0] === uid) {
      graderRole = 'examiner1';
      scoreField = 'examiner1Score';
      updatePayload.examiner1Score    = Number(givenScore);
      updatePayload.examiner1Comments = comments?.trim() ?? '';
    } else if (examinerIds[1] === uid) {
      graderRole = 'examiner2';
      scoreField = 'examiner2Score';
      updatePayload.examiner2Score    = Number(givenScore);
      updatePayload.examiner2Comments = comments?.trim() ?? '';
    } else {
      return res.status(403).json({ message: L(req, 'Not authorized to grade this milestone', 'אין הרשאה לדרג אבן דרך זו.') });
    }
    const previousScore = data[scoreField] ?? null;

    // Check if all graders are done
    const next = { ...data, ...updatePayload };
    const allDone =
      next.supervisorScore  !== null &&
      (examinerIds.length < 1 || next.examiner1Score !== null) &&
      (examinerIds.length < 2 || next.examiner2Score !== null);

    if (allDone) {
      updatePayload.status   = 'graded';
      updatePayload.gradedAt = admin.firestore.FieldValue.serverTimestamp();
      // Real weighted final grade — previously nothing ever computed or wrote
      // this field. Uses the milestone's own gradeWeights if configured,
      // otherwise a sensible default split by examiner count.
      updatePayload.finalGrade = computeWeightedFinalGrade(
        {
          supervisorScore: next.supervisorScore,
          examiner1Score: next.examiner1Score,
          examiner2Score: next.examiner2Score,
        },
        examinerIds.length,
        data.gradeWeights ?? null,
      );

      // Group projects: layer each student's individual component (if a
      // supervisor/examiner already recorded one via submitIndividualGrade)
      // on top of the shared group grade — see computeFinalGradeByStudent.
      const studentIds: string[] = data.studentIds ?? [];
      updatePayload.finalGradeByStudent = computeFinalGradeByStudent(
        studentIds,
        updatePayload.finalGrade,
        data.individualScores ?? null,
        data.individualWeight ?? DEFAULT_INDIVIDUAL_WEIGHT,
      );
    }
    const gradeDocumentPayload = {
      milestoneId,
      projectId,
      graderId: uid,
      graderRole,
      comments: comments?.trim() ?? '',
      isFinalized: allDone, 
      submittedAt: admin.firestore.FieldValue.serverTimestamp(),
      grading: {
        clarity: Math.round(Number(criteria?.clarity ?? finalScore)),
        feasibility: Math.round(Number(criteria?.feasibility ?? finalScore)),
        innovation: Math.round(Number(criteria?.innovation ?? finalScore)),
        methodology: Math.round(Number(criteria?.methodology ?? finalScore)),
        writing: Math.round(Number(criteria?.writing ?? finalScore)),
        total: Math.round(Number(finalScore))
      },
      ...(reason?.trim() ? { changeReason: reason.trim() } : {}),
    };
    // Execute updates using a batch to guarantee consistency across collections
    const batch = db.batch();
    
    // 1. Update the parent milestone record
    batch.update(milestoneRef, updatePayload);
    
    // 2. Generate and write a unique document into the 'grades' collection
    const newGradeRef = db.collection('grades').doc();
    batch.set(newGradeRef, gradeDocumentPayload);

    await batch.commit();

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? graderRole,
      action: previousScore !== null ? 'grade_changed' : 'grade_entered',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { [scoreField]: previousScore },
      newValue: { [scoreField]: Number(givenScore), ...(reason?.trim() ? { reason: reason.trim() } : {}) },
    });
    await logProjectRecordEntry({
      projectId,
      type: previousScore !== null ? 'grade_changed' : 'grade_submitted',
      actorId: uid,
      actorRole: req.user?.role ?? graderRole,
      data: { milestoneId, score: Number(givenScore), ...(reason?.trim() ? { reason: reason.trim() } : {}) },
    });

    // Supervisor editing a grade they'd already submitted — notify the
    // student(s). Same "only announce genuine edits" rule as the
    // identity-keyed branch above.
    if (uid === supervisorId && previousScore !== null) {
      const studentIds: string[] = data.studentIds ?? [];
      const milestoneTitle = { he: data.nameHe ?? data.type ?? '', en: data.nameEn ?? data.type ?? '' };
      await Promise.all(studentIds.map((studentId) =>
        notifyUser({
          recipientId: studentId,
          type: 'milestone_graded',
          titleHe: 'המנחה עדכן את הציון שלך',
          titleEn: 'Your supervisor updated your grade',
          bodyHe: `המנחה עדכן את הציון עבור "${milestoneTitle.he}" ל-${Number(givenScore)}. סיבה: ${reason!.trim()}`,
          bodyEn: `Your supervisor updated the grade for "${milestoneTitle.en}" to ${Number(givenScore)}. Reason: ${reason!.trim()}`,
          pushBodyHe: `המנחה עדכן את הציון עבור "${milestoneTitle.he}". פתח/י את האפליקציה לפרטים.`,
          pushBodyEn: `Your supervisor updated the grade for "${milestoneTitle.en}". Open the app for details.`,
          relatedProjectId: projectId ?? null,
          relatedMilestoneId: milestoneId,
          emailData: { milestoneTitle, grade: String(Number(givenScore)) },
          taskKind: 'grade_published',
        }).catch((err) => console.error(`submitMilestoneGrade: student notify failed for ${studentId} on ${milestoneId}:`, err))
      ));
    }

    return res.status(200).json({
      success: true,
      status: updatePayload.status ?? data.status
    });
  } catch (error) {
    console.error('submitMilestoneGrade error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit grade', 'שליחת הציון נכשלה.') });
  }
};

// ─── Three-rubric final-grade workflow (defense milestones with a template-
// configured finalGradeComponents — data_science, as of this writing) ────────
// Separate from submitMilestoneGrade's identity-keyed defense branch above,
// which stays exactly as-is for every faculty that hasn't configured this:
// instead of ONE shared rubric every grader scores against, three independent
// rubrics (supervisor / examiner-on-the-written-project / examiner-on-the-
// oral-defense) combine via their own template-configured weights into the
// milestone's autoCalculatedFinalGrade — see workflowTemplates.ts's
// WorkflowMilestoneSpec.finalGradeComponents doc comment for the full model,
// and supervisorController.ts's decideFinalGrade for what happens once it's
// computed (the supervisor approves it or proposes an override).

/** Re-checks completion (supervisor eval + every examiner's both evals) and,
 *  the first time all of them are in, computes and writes
 *  autoCalculatedFinalGrade, notifying the supervisor it's ready for their
 *  decision. Wrapped in a transaction so two near-simultaneous submissions
 *  (e.g. both examiners finishing at once) can't double-notify or race. */
export async function maybeFinalizeAutoCalculatedGrade(milestoneRef: FirebaseFirestore.DocumentReference): Promise<void> {
  let shouldNotify = false;
  let autoGrade = 0;
  let supervisorId = '';

  await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(milestoneRef);
    if (!snap.exists) return;
    const data = snap.data()!;
    if (data.autoCalculatedFinalGrade != null) return; // already computed
    const rubrics = data.finalGradeComponents;
    if (!rubrics) return;

    const supervisorEval = data.supervisorEvaluation;
    if (!supervisorEval) return;

    // The full panel's identities — internal uids from examinerIds, PLUS any
    // external examiner's token (examinerEvaluations is keyed by token for an
    // external submission — see examinerAccessController.ts's
    // submitExternalExaminerEvaluation, which counts toward this same
    // computed grade exactly like an internal examiner's submission).
    // defensePanel's external members carry the token in `ref`; internal
    // members there duplicate what's already in examinerIds, so a Set dedupes.
    const examinerIds: string[] = data.examinerIds ?? [];
    const externalIds: string[] = (data.defensePanel ?? [])
      .filter((p: { type?: string; ref?: string }) => p.type === 'external' && p.ref)
      .map((p: { ref: string }) => p.ref);
    const allIds = Array.from(new Set([...examinerIds, ...externalIds]));

    const examinerEvals: Record<string, { project?: { total: number }; defense?: { total: number } }> = data.examinerEvaluations ?? {};
    const allExaminersDone = allIds.length > 0 && allIds.every((id) => examinerEvals[id]?.project && examinerEvals[id]?.defense);
    if (!allExaminersDone) return;

    const examinerProjectAvg = allIds.reduce((sum, id) => sum + examinerEvals[id]!.project!.total, 0) / allIds.length;
    const examinerDefenseAvg = allIds.reduce((sum, id) => sum + examinerEvals[id]!.defense!.total, 0) / allIds.length;

    // Per-student form (finalGradeComponents.perStudent): one grade per
    // student from their own raw points; autoCalculatedFinalGrade keeps the
    // team average for readers that predate per-student grades.
    let autoByStudent: Record<string, number> | null = null;
    if (rubrics.perStudent) {
      autoByStudent = computePerStudentAutoGrades(data as any, allIds);
      autoGrade = averageGrade(autoByStudent);
    } else {
      autoGrade = Math.round(
        (supervisorEval.total * rubrics.supervisorEvaluation.weight +
          examinerProjectAvg * rubrics.examinerProjectEvaluation.weight +
          examinerDefenseAvg * rubrics.examinerDefenseEvaluation.weight) / 100
      );
    }

    transaction.update(milestoneRef, {
      autoCalculatedFinalGrade: autoGrade,
      ...(autoByStudent ? { autoCalculatedFinalGradeByStudent: autoByStudent } : {}),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    shouldNotify = true;
    supervisorId = data.supervisorId ?? '';
  });

  if (shouldNotify && supervisorId) {
    try {
      await db.collection('notifications').add({
        recipientId: supervisorId,
        type: 'final_grade_ready_for_review',
        titleHe: '🎓 הציון הסופי המחושב מוכן לבדיקה',
        titleEn: '🎓 Computed Final Grade Ready for Review',
        bodyHe: `כל ההערכות הוגשו והציון הסופי המחושב (${autoGrade}) מוכן לאישורך או לשינוי.`,
        bodyEn: `All evaluations are in — the computed final grade (${autoGrade}) is ready for your approval or override.`,
        isRead: false,
        relatedMilestoneId: milestoneRef.id,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        targetScreen: 'supervisor_signoffs',
      });
    } catch (notifyErr) {
      console.error('maybeFinalizeAutoCalculatedGrade: failed to notify supervisor:', notifyErr);
    }
  }
}

// ─── POST /api/projects/milestones/:milestoneId/supervisor-evaluation ────────
export const submitSupervisorEvaluation = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const { milestoneId } = req.params;
  // Multipart (uploadMiddleware) when an optional file is attached alongside
  // the rubric — FormData fields arrive as strings, so `scores` needs
  // JSON.parse there; a plain JSON body (no file) keeps working as-is.
  const scores = typeof req.body.scores === 'string' ? JSON.parse(req.body.scores) : req.body.scores;
  const comment = req.body.comment;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!milestoneId || typeof milestoneId !== 'string') return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן הדרך אינו תקין.') });

  try {
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const data = milestoneSnap.data()!;

    if (data.type !== 'defense' || !data.finalGradeComponents) {
      return res.status(400).json({ message: L(req, 'This milestone does not use the three-rubric final-grade workflow.', 'אבן דרך זו אינה משתמשת בתהליך הציון הסופי מבוסס שלושת המחוונים.') });
    }
    // Per-student milestones are filled through the evaluation form instead
    // (evaluationFormController.ts) — a single shared score here would leave
    // byStudent empty and every student's grade at zero.
    if (data.finalGradeComponents.perStudent) {
      return res.status(400).json({ message: L(req, 'This milestone is graded per student through the evaluation form.', 'אבן דרך זו מוערכת לפי סטודנט דרך טופס ההערכה.') });
    }
    if (data.supervisorId !== uid) {
      return res.status(403).json({ message: L(req, "Only this project's supervisor may submit this evaluation.", 'רק המנחה של פרויקט זה רשאי/ת להגיש הערכה זו.') });
    }
    if (data.gradeApproved) {
      return res.status(409).json({ message: L(req, 'This grade has already been finalized.', 'הציון הזה כבר הפך לסופי.') });
    }

    const rubric: GradingComponentSpec[] = data.finalGradeComponents.supervisorEvaluation.components;
    let computed;
    try {
      computed = computeGradingComponentsScore(rubric, scores ?? {});
    } catch (err: any) {
      return res.status(400).json({ message: clientMessage(err, 'Invalid evaluation scores.') });
    }

    // Optional file attached alongside the online rubric (e.g. the completed
    // paper form, for the record) — never required, the rubric alone drives
    // the computed grade. See uploadMiddleware (shared with submitStaffRecord).
    const files = ((req as any).files as Express.Multer.File[]) ?? [];
    const fileUrls: string[] = [];
    for (const file of files) {
      // L8: private (authenticated), see services/milestoneFiles.ts.
      fileUrls.push(await uploadPrivateMilestoneFile(file, 'evaluationRecords'));
    }

    await milestoneRef.update({
      supervisorEvaluation: {
        scores: computed.breakdown,
        total: computed.total,
        comment: comment?.trim() ?? '',
        ...(fileUrls.length > 0 ? { fileUrls } : {}),
        submittedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await maybeFinalizeAutoCalculatedGrade(milestoneRef);

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? 'supervisor',
      action: 'supervisor_evaluation_submitted',
      entityType: 'milestone',
      entityId: milestoneId,
      newValue: { total: computed.total },
    });

    return res.status(200).json({ success: true, total: computed.total });
  } catch (error: any) {
    console.error('submitSupervisorEvaluation error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit evaluation.', 'שליחת ההערכה נכשלה.') });
  }
};

// ─── POST /api/projects/milestones/:milestoneId/examiner-evaluation ──────────
// Body: { kind: 'project' | 'defense', scores, comment? } plus an optional
// attached file (multipart, field 'files') — 'project' scores the written
// project/thesis (Project_examiner), 'defense' scores the oral defense
// performance (Project_defence_slides); an examiner submits both,
// independently, each averaged across every assigned examiner once all are in.
export const submitExaminerEvaluation = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const { milestoneId } = req.params;
  const { kind, comment } = req.body;
  // Multipart (uploadMiddleware) when an optional file is attached alongside
  // the rubric — FormData fields arrive as strings, so `scores` needs
  // JSON.parse there; a plain JSON body (no file) keeps working as-is.
  const scores = typeof req.body.scores === 'string' ? JSON.parse(req.body.scores) : req.body.scores;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!milestoneId || typeof milestoneId !== 'string') return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן הדרך אינו תקין.') });
  if (kind !== 'project' && kind !== 'defense') return res.status(400).json({ message: L(req, 'kind must be "project" or "defense".', 'הסוג חייב להיות "project" או "defense".') });

  try {
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const data = milestoneSnap.data()!;

    if (data.type !== 'defense' || !data.finalGradeComponents) {
      return res.status(400).json({ message: L(req, 'This milestone does not use the three-rubric final-grade workflow.', 'אבן דרך זו אינה משתמשת בתהליך הציון הסופי מבוסס שלושת המחוונים.') });
    }
    // Per-student milestones are filled through the evaluation form instead
    // (evaluationFormController.ts) — a single shared score here would leave
    // byStudent empty and every student's grade at zero.
    if (data.finalGradeComponents.perStudent) {
      return res.status(400).json({ message: L(req, 'This milestone is graded per student through the evaluation form.', 'אבן דרך זו מוערכת לפי סטודנט דרך טופס ההערכה.') });
    }
    const examinerIds: string[] = data.examinerIds ?? [];
    if (!examinerIds.includes(uid)) {
      return res.status(403).json({ message: L(req, 'Only an examiner assigned to this defense may submit this evaluation.', 'רק בוחן/ת שהוקצה/ה להגנה זו רשאי/ת להגיש הערכה זו.') });
    }
    if (data.gradeApproved) {
      return res.status(409).json({ message: L(req, 'This grade has already been finalized.', 'הציון הזה כבר הפך לסופי.') });
    }
    // Submitting is final — an examiner can't change a score once given.
    if (data.examinerEvaluations?.[uid]?.[kind]) {
      return res.status(409).json({ message: L(req, 'You already submitted this evaluation — it can no longer be changed.', 'כבר הגשת הערכה זו — לא ניתן לשנות אותה.') });
    }

    // CRITICAL FIX: no examiner (internal or external — see the identical
    // check in examinerAccessController.ts's submitExternalExaminerEvaluation)
    // could previously be stopped from submitting a score before the
    // defense had even happened — this was only ever a cosmetic client-side
    // gate (AssignmentCard.tsx's isBeforeDefense), never enforced here, so
    // anyone calling this endpoint directly could grade a defense that
    // hasn't occurred yet. Evaluation opens once a date has actually been
    // agreed (dueDate set by defenseScheduling.ts's finalizeMatchedDate) AND
    // only from that calendar day onward (Asia/Jerusalem), not the moment
    // it's scheduled for some future date.
    if (!data.dueDate) {
      return res.status(403).json({ message: L(req, 'Evaluation opens once a defense date has been agreed and set.', 'ההערכה תיפתח רק לאחר שנקבע מועד הגנה.') });
    }
    const defenseDay = dayjs(data.dueDate.toDate()).tz(TZ).startOf('day');
    if (dayjs().tz(TZ).isBefore(defenseDay)) {
      return res.status(403).json({ message: L(req, `Evaluation opens on the agreed defense date (${defenseDay.format('DD/MM/YYYY')}).`, `ההערכה תיפתח במועד ההגנה שנקבע (${defenseDay.format('DD/MM/YYYY')}).`) });
    }

    // Project_examiner.docx (data_science's digitized paper form) makes
    // "הערכה מילולית והערות" mandatory, unlike every other faculty's
    // examiner comment, which stays optional — see ExaminerEvaluationModal.tsx's
    // matching client-side check.
    if (data.facultyId === 'data_science' && kind === 'project' && !comment?.trim()) {
      return res.status(400).json({ message: L(req, 'A written comment is required.', 'יש לכתוב הערה מילולית.') });
    }

    const rubric: GradingComponentSpec[] = kind === 'project'
      ? data.finalGradeComponents.examinerProjectEvaluation.components
      : data.finalGradeComponents.examinerDefenseEvaluation.components;
    let computed;
    try {
      computed = computeGradingComponentsScore(rubric, scores ?? {});
    } catch (err: any) {
      return res.status(400).json({ message: clientMessage(err, 'Invalid evaluation scores.') });
    }

    // Optional file attached alongside the online rubric (e.g. the completed
    // paper form, for the record) — never required, the rubric alone drives
    // the computed grade. See uploadMiddleware (shared with submitStaffRecord).
    const files = ((req as any).files as Express.Multer.File[]) ?? [];
    const fileUrls: string[] = [];
    for (const file of files) {
      // L8: private (authenticated), see services/milestoneFiles.ts.
      fileUrls.push(await uploadPrivateMilestoneFile(file, 'evaluationRecords'));
    }

    await milestoneRef.update({
      [`examinerEvaluations.${uid}.${kind}`]: {
        scores: computed.breakdown,
        total: computed.total,
        comment: comment?.trim() ?? '',
        ...(fileUrls.length > 0 ? { fileUrls } : {}),
        submittedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await maybeFinalizeAutoCalculatedGrade(milestoneRef);

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? 'internal_examiner',
      action: 'examiner_evaluation_submitted',
      entityType: 'milestone',
      entityId: milestoneId,
      newValue: { kind, total: computed.total },
    });

    return res.status(200).json({ success: true, total: computed.total });
  } catch (error: any) {
    console.error('submitExaminerEvaluation error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit evaluation.', 'שליחת ההערכה נכשלה.') });
  }
};

// ─── Submit examiner form answers (see workflowTemplates.ts's examinerFormFields) ──
// Sibling of submitExaminerEvaluation, for milestones whose examiners fill in
// a configurable online form instead of a numeric rubric — anything from
// yes/no screening questions (e.g. the Industrial Engineering & Management
// "Presentation 1" evaluation) to free-text/number/date fields, per each
// field's own `type` (same field-type set as staffFormFields — see
// submitStaffRecord). Every assigned examiner answers independently; the
// milestone finalizes (status 'graded', no finalGrade — this milestone type
// never produces a score) once every assigned examiner has answered.
export const submitExaminerFormAnswers = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const { milestoneId } = req.params;
  const { answers } = req.body as { answers?: Record<string, { value?: unknown; comment?: string }> };
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!milestoneId || typeof milestoneId !== 'string') return res.status(400).json({ message: L(req, 'Invalid milestoneId.', 'מזהה אבן הדרך אינו תקין.') });
  if (!answers || typeof answers !== 'object') return res.status(400).json({ message: L(req, 'Invalid answers.', 'התשובות אינן תקינות.') });

  try {
    const milestoneRef = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
    const data = milestoneSnap.data()!;

    const fields: FormFieldSpec[] = data.examinerFormFields ?? [];
    if (fields.length === 0) {
      return res.status(400).json({ message: L(req, 'This milestone does not use the examiner form-answers workflow.', 'אבן דרך זו אינה משתמשת בתהליך טופס תשובות הבוחן.') });
    }
    const examinerIds: string[] = data.examinerIds ?? [];
    if (!examinerIds.includes(uid)) {
      return res.status(403).json({ message: L(req, 'Only an examiner assigned to this milestone may submit this form.', 'רק בוחן/ת שהוקצה/ה לאבן דרך זו רשאי/ת להגיש טופס זה.') });
    }
    if (data.gradeApproved) {
      return res.status(409).json({ message: L(req, 'This evaluation has already been finalized.', 'ההערכה הזו כבר הפכה לסופית.') });
    }

    // Server-side re-validation of every field's answer, driven by its own
    // `type` — never trust the client's own enabled/disabled state. 'yesno'
    // keeps its dedicated value check plus the commentRequiredOn rule; every
    // other type (text/textarea/date/number/table) just needs a non-empty
    // value when the field is required, same lightweight rule
    // submitStaffRecord already applies to staffFormFields.
    const cleanAnswers: Record<string, { value: unknown; comment?: string }> = {};
    for (const f of fields) {
      const raw = answers[f.key];
      const value = raw?.value;
      if (f.type === 'yesno') {
        if (value !== 'yes' && value !== 'no') {
          return res.status(400).json({ message: L(req, `A yes/no answer is required for "${f.labelEn}".`, `יש לבחור תשובת כן/לא עבור "${f.labelEn}".`) });
        }
        const comment = (raw?.comment ?? '').toString().trim();
        if (f.commentRequiredOn === value && !comment) {
          return res.status(400).json({ message: L(req, `A comment is required for "${f.labelEn}".`, `יש להוסיף הערה עבור "${f.labelEn}".`) });
        }
        cleanAnswers[f.key] = comment ? { value, comment } : { value };
      } else if (f.type === 'table') {
        const rows = Array.isArray(value) ? value : [];
        if (f.required && rows.length === 0) {
          return res.status(400).json({ message: L(req, `At least one row is required for "${f.labelEn}".`, `יש להוסיף שורה אחת לפחות עבור "${f.labelEn}".`) });
        }
        cleanAnswers[f.key] = { value: rows };
      } else {
        const strValue = value === undefined || value === null ? '' : String(value).trim();
        if (f.required && !strValue) {
          return res.status(400).json({ message: L(req, `An answer is required for "${f.labelEn}".`, `יש למלא תשובה עבור "${f.labelEn}".`) });
        }
        cleanAnswers[f.key] = { value: strValue };
      }
    }

    const wasAlreadyAnswered = data.examinerFormAnswers?.[uid] != null;
    let responseStatus = '';
    let isFinalized = false;

    await db.runTransaction(async (transaction) => {
      const freshSnap = await transaction.get(milestoneRef);
      if (!freshSnap.exists) throw new Error('Milestone not found.');
      const fresh = freshSnap.data()!;
      if (fresh.gradeApproved) {
        throw new Error('This evaluation has already been finalized.');
      }

      const freshExaminerIds: string[] = fresh.examinerIds ?? [];
      const freshAnswers: Record<string, Record<string, { value: unknown; comment?: string }>> = fresh.examinerFormAnswers ?? {};
      const nextAnswers = { ...freshAnswers, [uid]: cleanAnswers };

      const update: Record<string, any> = {
        examinerFormAnswers: nextAnswers,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      const allDone = freshExaminerIds.length > 0 && freshExaminerIds.every((id) => nextAnswers[id] != null);
      update.status = allDone ? 'graded' : 'submitted';
      if (allDone) update.gradedAt = admin.firestore.FieldValue.serverTimestamp();

      isFinalized    = allDone;
      responseStatus = update.status;

      transaction.update(milestoneRef, update);
    });

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? 'internal_examiner',
      action: wasAlreadyAnswered ? 'grade_changed' : 'grade_entered',
      entityType: 'milestone',
      entityId: milestoneId,
      newValue: { answers: cleanAnswers },
    });
    if (data.projectId) {
      await logProjectRecordEntry({
        projectId: data.projectId,
        type: wasAlreadyAnswered ? 'grade_changed' : 'grade_submitted',
        actorId: uid,
        actorRole: req.user?.role ?? 'internal_examiner',
        data: { milestoneId },
      });
    }

    return res.status(200).json({ success: true, status: responseStatus, isFinalized });
  } catch (error: any) {
    console.error('submitExaminerFormAnswers error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit examiner form.', 'שליחת טופס הבוחן נכשלה.') });
  }
};

// ─── Submit individual (per-student) grade component — group projects ────────
// Spec: alongside the shared group components, a group project allows personal
// components (e.g. the oral defense's individual impression) so members of the
// same group can end up with different final grades. This layers a per-student
// score on top of whatever group score submitMilestoneGrade already computed,
// without touching the single-student ("individual project") grading path.
export const submitIndividualGrade = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const { milestoneId } = req.params;
  const { studentId, score, comments } = req.body;

  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid milestoneId', 'מזהה אבן הדרך אינו תקין.') });
  }
  if (!studentId || typeof studentId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid studentId', 'מזהה הסטודנט אינו תקין.') });
  }
  const numericScore = Number(score);
  if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 100) {
    return res.status(400).json({ message: L(req, 'score must be a number between 0 and 100', 'הציון חייב להיות מספר בין 0 ל-100.') });
  }

  try {
    const milestoneRef  = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found', 'אבן הדרך לא נמצאה.') });

    const data: any = milestoneSnap.data() ?? {};
    const examinerIds: string[] = data.examinerIds ?? [];
    const studentIds: string[]  = data.studentIds ?? [];

    const isGrader = uid === data.supervisorId || examinerIds.includes(uid);
    if (!isGrader) {
      return res.status(403).json({ message: L(req, 'Not authorized to grade this milestone', 'אין הרשאה לדרג אבן דרך זו.') });
    }
    // Same lock as submitMilestoneGrade — an individual component can't be
    // adjusted post-approval without an authorized unlock either, since it
    // feeds directly into finalGradeByStudent.
    if (data.gradeApproved) {
      return res.status(409).json({
        message: L(req, 'This grade has already been approved by the grad school head and cannot be edited directly. Ask the grad school head to unlock it for correction first.', 'הציון כבר אושר על ידי ראש בית הספר ללימודים מתקדמים ולא ניתן לערוך אותו ישירות. יש לבקש מראש בית הספר לשחרר אותו לתיקון.'),
      });
    }
    if (!studentIds.includes(studentId)) {
      return res.status(400).json({ message: L(req, 'studentId is not part of this milestone', 'מזהה הסטודנט אינו חלק מאבן דרך זו.') });
    }

    // Transaction, not a plain update(): finalGradeByStudent is a derived
    // map recomputed from EVERY teammate's individualScores, not a
    // per-student dot-path write. Two examiners grading different teammates
    // within moments of each other could otherwise both read the same stale
    // individualScores, each compute a finalGradeByStudent containing only
    // their own teammate, and the second update() would silently wipe out
    // the first's just-computed blended grade. Re-reads fresh inside the
    // transaction so the recomputed map always includes every score
    // actually committed so far.
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        const freshData: any = freshSnap.data() ?? {};
        if (freshData.gradeApproved) throw new Error('ALREADY_APPROVED');

        const updatePayload: Record<string, any> = {
          [`individualScores.${studentId}`]: numericScore,
          [`individualComments.${studentId}`]: (comments ?? '').toString().trim(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        // If the shared group grade is already finalized, recompute every
        // student's blended grade immediately — otherwise it's picked up the
        // next time submitMilestoneGrade finishes the group scoring.
        if (freshData.finalGrade != null) {
          const nextIndividualScores = { ...(freshData.individualScores ?? {}), [studentId]: numericScore };
          updatePayload.finalGradeByStudent = computeFinalGradeByStudent(
            freshData.studentIds ?? studentIds,
            freshData.finalGrade,
            nextIndividualScores,
            freshData.individualWeight ?? DEFAULT_INDIVIDUAL_WEIGHT,
          );
        }

        transaction.update(milestoneRef, updatePayload);
      });
    } catch (err: any) {
      if (err?.message === 'ALREADY_APPROVED') {
        return res.status(409).json({
          message: L(req, 'This grade has already been approved by the grad school head and cannot be edited directly. Ask the grad school head to unlock it for correction first.', 'הציון כבר אושר על ידי ראש בית הספר ללימודים מתקדמים ולא ניתן לערוך אותו ישירות. יש לבקש מראש בית הספר לשחרר אותו לתיקון.'),
        });
      }
      throw err;
    }

    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? '',
      action: 'grade_entered',
      entityType: 'milestone',
      entityId: milestoneId,
      oldValue: { [`individualScores.${studentId}`]: data.individualScores?.[studentId] ?? null },
      newValue: { [`individualScores.${studentId}`]: numericScore },
    });
    await logProjectRecordEntry({
      projectId: data.projectId,
      type: data.individualScores?.[studentId] != null ? 'grade_changed' : 'grade_submitted',
      actorId: uid,
      actorRole: req.user?.role ?? '',
      data: { milestoneId, studentId, score: numericScore },
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('submitIndividualGrade error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit individual grade', 'שליחת הציון האישי נכשלה.') });
  }
};

// ─── Submit milestone (student) ───────────────────────────────────────────────
export const submitStudentMilestone = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const { fileUrls, submissionNote, formData } = req.body;
  const studentId = req.user?.uid;

  if (!studentId) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Invalid milestoneId', 'מזהה אבן הדרך אינו תקין.') });
  }

  try {
    const milestoneRef  = db.collection('milestones').doc(milestoneId);
    const milestoneSnap = await milestoneRef.get();
    if (!milestoneSnap.exists) return res.status(404).json({ message: L(req, 'Milestone not found', 'אבן הדרך לא נמצאה.') });

    const milestoneData = milestoneSnap.data() ?? {};
    const studentIds: string[] = milestoneData.studentIds ?? [];
    if (!studentIds.includes(studentId)) {
      return res.status(403).json({ message: L(req, 'Forbidden.', 'הגישה נדחתה.') });
    }

    // Team milestone — same lock as the web submit route
    // (milestoneController.ts's submitMilestone): once any teammate has
    // submitted, block the rest until it's rejected or fully approved.
    // A seminar has no submission — the administrative coordinator sets the
    // date (services/seminarScheduling.ts).
    if (milestoneData.seminarScheduling || isSeminarInProgress(milestoneData.status)) {
      return res.status(409).json({ message: L(req, 'The seminar has no submission — the administrative coordinator sets its date.', 'לסמינר אין הגשה — הרכזת האדמיניסטרטיבית קובעת את מועדו.') });
    }
    // Same thesis-exam guard as the web route — this route used to lack it,
    // so the exam milestone could be submitted into the generic chain.
    const examBlock = thesisExamSubmitBlock(milestoneData);
    if (examBlock) {
      return res.status(409).json({ message: L(req, examBlock.en, examBlock.he), messageHe: examBlock.he, messageEn: examBlock.en });
    }

    if (!isOpenForStudentSubmission(milestoneData.status)) {
      if (studentIds.length > 1) {
        return res.status(409).json({
          message: L(req, 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.', 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.'),
          messageHe: 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.',
          messageEn: 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.',
        });
      }
      // Solo milestone under review or approved — same lock as
      // milestoneController.ts's submitMilestone (see isOpenForStudentSubmission).
      return res.status(409).json({
        message: L(req, SUBMISSION_LOCKED_MESSAGE.en, SUBMISSION_LOCKED_MESSAGE.he),
        messageHe: SUBMISSION_LOCKED_MESSAGE.he,
        messageEn: SUBMISSION_LOCKED_MESSAGE.en,
      });
    }

    // Same structured-form branch as the web route
    // (milestoneController.ts's submitMilestone) — a milestone with
    // studentFormFields configured is submitted as `formData`, not
    // fileUrls/submissionNote, and validated against its own field list
    // instead of the generic submissionRequirement check below.
    const studentFormFieldsSpec: FormFieldSpec[] = milestoneData.studentFormFields ?? [];
    const isStructuredFormMilestone = studentFormFieldsSpec.length > 0;
    let studentFormData: Record<string, unknown> | undefined;

    if (isStructuredFormMilestone) {
      if (!formData || typeof formData !== 'object') {
        return res.status(400).json({ message: L(req, 'formData is required for this milestone.', 'יש למלא את נתוני הטופס עבור אבן דרך זו.') });
      }
      studentFormData = formData;
      const missing = studentFormFieldsSpec.filter(
        (f) => f.required && !f.locked && (studentFormData![f.key] === undefined || studentFormData![f.key] === null || studentFormData![f.key] === '')
      );
      if (missing.length > 0) {
        return res.status(400).json({ message: L(req, `Missing required field(s): ${missing.map((f) => f.labelEn).join(', ')}`, `שדות חובה חסרים: ${missing.map((f) => f.labelEn).join(', ')}`) });
      }
    } else {
      const hasFile = Array.isArray(fileUrls) && fileUrls.length > 0;
      const hasComment = typeof submissionNote === 'string' && submissionNote.trim().length > 0;
      if (!submissionRequirementMet(milestoneData.submissionRequirement, hasFile, hasComment)) {
        return res.status(400).json({ message: L(req,
          'This milestone requires ' + (milestoneData.submissionRequirement === 'both' ? 'a file and a comment.' : `a ${milestoneData.submissionRequirement}.`),
          'אבן דרך זו מחייבת ' + (milestoneData.submissionRequirement === 'both' ? 'קובץ והערה.' : `${milestoneData.submissionRequirement === 'comment' ? 'הערה' : 'קובץ'}.`)
        ) });
      }

      // Same allowedFileTypes restriction as milestoneController.ts's
      // submitMilestone — this route receives already-uploaded URLs rather
      // than raw file buffers, so there's no real MIME type to check; the
      // URL's own extension (fileMatchesAllowedTypes' fallback) is all
      // that's available here.
      // A milestone with a blank form to fill (see studentFormCheck.ts) is
      // checked by reading the uploaded file itself, which only the
      // multipart route (milestoneController.ts's submitMilestone) has.
      if (hasFile && milestoneData.studentFormTemplate && milestoneData.studentFormTemplate.mode !== 'example') {
        const messageHe = 'את הטופס של אבן דרך זו יש להגיש דרך כפתור "הגשת אבן דרך".';
        const messageEn = 'Submit this milestone\'s form through the "Submit milestone" button.';
        return res.status(400).json({ message: L(req, messageEn, messageHe), messageHe, messageEn });
      }
      if (hasFile) {
        const allowedFileTypes: MilestoneFileType[] | undefined = milestoneData.allowedFileTypes;
        const rejectedUrl = (fileUrls as string[]).find((url) => !fileMatchesAllowedTypes(allowedFileTypes, '', url.split('?')[0] ?? url));
        if (rejectedUrl) {
          const allowedLabelsEn = (allowedFileTypes ?? []).map((k) => MILESTONE_FILE_TYPES.find((t) => t.key === k)?.labelEn).filter(Boolean).join(', ');
          const allowedLabelsHe = (allowedFileTypes ?? []).map((k) => MILESTONE_FILE_TYPES.find((t) => t.key === k)?.labelHe).filter(Boolean).join(', ');
          return res.status(400).json({
            message: L(req, `This milestone only accepts: ${allowedLabelsEn}.`, `אבן דרך זו מקבלת רק: ${allowedLabelsHe}.`),
            messageHe: `אבן דרך זו מקבלת רק: ${allowedLabelsHe}.`,
            messageEn: `This milestone only accepts: ${allowedLabelsEn}.`,
          });
        }
      }
    }

    // Re-checked atomically against a fresh read, right before the write
    // that actually locks this milestone to 'submitted' — same race as
    // milestoneController.ts's submitMilestone: two teammates submitting
    // within milliseconds of each other could otherwise both pass the
    // teammate-lock guard above and both reach here, with the second commit
    // silently overwriting the first's just-submitted note/files/form data
    // (and archiving the WRONG outgoing round).
    let archiveUpdate: Record<string, any> | null | undefined;
    try {
      await db.runTransaction(async (transaction) => {
        const freshSnap = await transaction.get(milestoneRef);
        const freshData: any = freshSnap.data() ?? {};
        if (!isOpenForStudentSubmission(freshData.status)) {
          throw new Error(studentIds.length > 1 ? 'TEAMMATE_ALREADY_SUBMITTED' : 'SUBMISSION_LOCKED');
        }

        // Preserve the outgoing round before it's overwritten — see
        // services/milestoneRevisions.ts.
        archiveUpdate = buildRevisionArchiveUpdate(freshData);

        transaction.update(milestoneRef, {
          // A thesis the coordinator sent back after the examiners' opinions
          // (examinerOpinionController.ts's sendThesisBackForCorrections)
          // returns to where it was in the defense flow, not to 'submitted'.
          status:         freshData.statusBeforeSendBack ?? 'submitted',
          ...(freshData.statusBeforeSendBack !== undefined ? { statusBeforeSendBack: admin.firestore.FieldValue.delete() } : {}),
          submittedAt:    admin.firestore.FieldValue.serverTimestamp(),
          fileUrls:       fileUrls       ?? [],
          submissionNote: submissionNote ?? '',
          ...(studentFormData ? { studentFormData } : {}),
          ...(archiveUpdate ?? {}),
          // Chain-driven milestones restart the chain on every fresh submission
          // (first-time or resubmission after a student-facing rejection) — the
          // grader(s) evaluate the new content from stage 0, not wherever a
          // previous round left off. supervisorApprovals resets alongside
          // stageScores for the same reason — see milestoneController.ts's
          // identical addition in submitMilestone.
          ...(isChainDriven(freshData)
            ? { currentStageIndex: 0, stageScores: {}, supervisorApprovals: {}, stageEnteredAt: admin.firestore.FieldValue.serverTimestamp() }
            : {}),
          // Same preGradeSignoffs reset as the web submit route
          // (milestoneController.ts's submitMilestone) — see its comment.
          ...(freshData.preGradeSignoffs
            ? { committeeChairDecision: null, examinerOneSignoff: null, parallelCommitteeId: null }
            : {}),
        });
      });
    } catch (err: any) {
      if (err?.message === 'TEAMMATE_ALREADY_SUBMITTED') {
        return res.status(409).json({
          message: L(req, 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.', 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.'),
          messageHe: 'חבר/ת קבוצה כבר הגיש/ה את אבן הדרך הזו. יש להמתין לבדיקה ואישור לפני הגשה נוספת.',
          messageEn: 'A teammate already submitted this milestone. Wait for it to be graded and approved before submitting again.',
        });
      }
      if (err?.message === 'SUBMISSION_LOCKED') {
        return res.status(409).json({
          message: L(req, SUBMISSION_LOCKED_MESSAGE.en, SUBMISSION_LOCKED_MESSAGE.he),
          messageHe: SUBMISSION_LOCKED_MESSAGE.he,
          messageEn: SUBMISSION_LOCKED_MESSAGE.en,
        });
      }
      throw err;
    }

    // A corrected thesis after the coordinator sent it back — tell the
    // examiners who now owe a new opinion (see services/examinerOpinion.ts).
    if (milestoneData.examinerOpinionForm && milestoneData.statusBeforeSendBack !== undefined) {
      await notifyExaminersOfResubmission(milestoneId);
    }

    // Independent of the chain — see workflowTemplates.ts's preGradeSignoffs
    // doc comment and milestoneController.ts's submitMilestone (same hook).
    if (milestoneData.preGradeSignoffs) {
      const freshMilestone = (await milestoneRef.get()).data()!;
      await onMilestoneNeedsParallelSignoffs(milestoneId, freshMilestone);
    }

    // Same project-title propagation as the web submit route
    // (milestoneController.ts's submitMilestone) — see its comment.
    if (milestoneData.type === 'research_proposal' && milestoneData.projectId
      && typeof studentFormData?.projectNameHe === 'string' && typeof studentFormData?.projectNameEn === 'string') {
      await db.collection('projects').doc(milestoneData.projectId).update({
        titleHe: studentFormData.projectNameHe,
        titleEn: studentFormData.projectNameEn,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    await logProjectRecordEntry({
      projectId: milestoneData.projectId,
      type: archiveUpdate ? 'milestone_resubmitted' : 'milestone_submitted',
      actorId: studentId,
      actorRole: 'student',
      data: {
        milestoneId,
        milestoneType: milestoneData.type,
        milestoneName: { he: milestoneData.nameHe ?? milestoneData.type, en: milestoneData.nameEn ?? milestoneData.type },
        note: submissionNote ?? '',
        fileCount: Array.isArray(fileUrls) ? fileUrls.length : 0,
        // The actual submitted file(s), not just a count — see
        // milestoneController.ts's submitMilestone's identical addition.
        fileUrls: Array.isArray(fileUrls) ? fileUrls : [],
      },
    });

    // ── Notify supervisor + coordinator/administrative-coordinator staff ───
    // This mobile-facing route used to send no staff notification at all —
    // see the web equivalent (controllers/milestoneController.ts's
    // submitMilestone) for the same enrichment applied there.
    const supervisorId   = milestoneData.supervisorId ?? null;
    const projectId      = milestoneData.projectId    ?? null;
    const milestoneTitle = { he: milestoneData.nameHe ?? milestoneData.type, en: milestoneData.nameEn ?? milestoneData.type };
    const projectTitle   = { he: milestoneData.projectTitleHe ?? '', en: milestoneData.projectTitleEn ?? '' };
    const submittedFileCount = Array.isArray(fileUrls) ? fileUrls.length : 0;

    const [studentSnapForNotify, supervisorSnapForNotify] = await Promise.all([
      db.collection('users').doc(studentId).get(),
      supervisorId ? db.collection('users').doc(supervisorId).get() : Promise.resolve(null),
    ]);
    const studentName    = studentSnapForNotify.data()?.displayName || 'Unknown student';
    const supervisorName = supervisorSnapForNotify?.data()?.displayName || null;

    const dueDateForNotify: Date | null = milestoneData.dueDate?.toDate?.() ?? null;
    const timingText = { he: '', en: '' };
    if (dueDateForNotify) {
      const diffDays = Math.round((dueDateForNotify.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
      if (diffDays > 0) {
        timingText.he = `הוגש ${diffDays} ${diffDays === 1 ? 'יום' : 'ימים'} לפני המועד האחרון.`;
        timingText.en = `Submitted ${diffDays} day${diffDays === 1 ? '' : 's'} before the due date.`;
      } else if (diffDays < 0) {
        const lateDays = Math.abs(diffDays);
        timingText.he = `הוגש באיחור של ${lateDays} ${lateDays === 1 ? 'יום' : 'ימים'}.`;
        timingText.en = `Submitted ${lateDays} day${lateDays === 1 ? '' : 's'} late.`;
      } else {
        timingText.he = 'הוגש ביום המועד האחרון.';
        timingText.en = 'Submitted on the due date.';
      }
    }

    // Unlike the web submit route (multer), files here are already uploaded
    // by the mobile client before this call — only their URLs arrive in the
    // body, with no original filename attached, so the file line can only
    // report how many were attached, not their names.
    const filesLineHe = submittedFileCount > 0
      ? `קבצים: ${submittedFileCount} ${submittedFileCount === 1 ? 'קובץ צורף' : 'קבצים צורפו'}`
      : 'קבצים: לא צורפו קבצים';
    const filesLineEn = submittedFileCount > 0
      ? `Files: ${submittedFileCount} file${submittedFileCount === 1 ? '' : 's'} attached`
      : 'Files: No files attached';

    const staffBody = {
      he: [
        `${studentName} הגיש/ה את "${milestoneTitle.he}".`,
        projectTitle.he ? `פרויקט: ${projectTitle.he}` : null,
        supervisorName ? `מנחה: ${supervisorName}` : null,
        timingText.he || null,
        filesLineHe,
      ].filter(Boolean).join('\n'),
      en: [
        `${studentName} submitted "${milestoneTitle.en}".`,
        projectTitle.en ? `Project: ${projectTitle.en}` : null,
        supervisorName ? `Supervisor: ${supervisorName}` : null,
        timingText.en || null,
        filesLineEn,
      ].filter(Boolean).join('\n'),
    };

    // Same student receipt as the web submit route
    // (milestoneController.ts's submitMilestone) — see its comment.
    await notifyUser({
      recipientId: studentId,
      type: 'milestone_submission_confirmed',
      titleHe: 'ההגשה שלך התקבלה ✅',
      titleEn: 'Your Submission Was Received ✅',
      bodyHe:  `ההגשה שלך עבור "${milestoneTitle.he}" התקבלה בהצלחה.`,
      bodyEn:  `Your submission for "${milestoneTitle.en}" was successfully received.`,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      emailData: { milestoneTitle, projectTitle },
      channels: { sms: false },
    });

    if (supervisorId) {
      await notifyUser({
        recipientId: supervisorId,
        type: 'milestone_submitted',
        titleHe: 'הגשה חדשה ממתינה לבדיקה 📤',
        titleEn: 'New Milestone Submission 📤',
        bodyHe:  `סטודנט הגיש את "${milestoneTitle.he}".`,
        bodyEn:  `A student submitted "${milestoneTitle.en}".`,
        relatedProjectId: projectId,
        relatedMilestoneId: milestoneId,
        emailData: { milestoneTitle, projectTitle },
        taskKind: 'milestone_action',
        // recipientId is the project's supervisor specifically — see
        // milestoneController.ts's identical fix and notify.ts's
        // NotifyParams doc comment for why a multi-role recipient needs
        // this hint rather than their primary `role` field.
        taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
      });
    }

    // See the identical change in milestoneController.ts's submitMilestone
    // (the web submit route) — this used to be a hand-rolled in-app+push
    // path with no email, but none of these staff carry an expoPushToken
    // (only the mobile app registers one), so push silently no-opped and
    // they only ever got an unread in-app bell they had no reason to check.
    // Routed through notifyUser now so they get a real email too; SMS stays
    // off to avoid fanning a paid channel out on every submission.
    //
    // Only the ONE coordinator-tier recipient(s) genuinely up next get
    // notified — see the identical product decision + comment in
    // milestoneController.ts's submitMilestone: these emails are for
    // supervisor + the actual approver + the student's own receipt above,
    // not a broadcast to every coordinator/administrative-coordinator merely
    // covering this project's faculty/major.
    const notifyStaffMilestoneSubmitted = (recipientId: string) => notifyUser({
      recipientId,
      type: 'milestone_submitted',
      inAppType: 'milestone_submitted',
      titleHe: 'הגשה חדשה ממתינה לבדיקה 📤',
      titleEn: 'New Milestone Submission 📤',
      bodyHe:  staffBody.he,
      bodyEn:  staffBody.en,
      relatedProjectId: projectId,
      relatedMilestoneId: milestoneId,
      emailData: { milestoneTitle, projectTitle },
      taskKind: 'milestone_action',
      // Recipients here are matched via resolveStaffForScope('coordinator'/
      // 'administrative_secretary', ...) below — a multi-role staff member
      // can be matched that way while their primary `role` field says
      // something else entirely, so the destination has to be resolved
      // against the role they were actually matched under (see notify.ts's
      // NotifyParams doc comment), not just their primary role.
      taskRoleCandidates: ['coordinator', 'administrative_secretary'],
      channels: { sms: false },
    });

    const projectScope = await resolveProjectScope(projectId);
    if (projectScope) {
      // includeSystemAdmin: false — notification fan-out, not an
      // authorization check; system_admin only wants system-detected
      // errors/bugs or feedback-tab messages. See resolveStaffForScope's doc
      // comment.
      const [coordinatorIds, adminCoordinatorIds] = await Promise.all([
        resolveStaffForScope('coordinator', projectScope, supervisorId ? [supervisorId] : [], [], false),
        resolveStaffForScope('administrative_secretary', projectScope, supervisorId ? [supervisorId] : [], [], false),
      ]);
      // A fresh submission always restarts a chain-driven milestone at stage
      // 0 — that stage's role is the only one this specific submission is
      // actually "awaiting review" by. Only recipients matched under THAT
      // role are notified — the other pool is dropped entirely.
      const firstStageRole = isChainDriven(milestoneData) ? milestoneData.routing[0]?.role : 'coordinator';
      // Any other first stage (supervisor, examiner, ...) isn't coordinator-
      // tier work yet — the coordinator tier hears about it once the chain
      // actually reaches them (approveChainMilestone's next-stage notify).
      const actionablePool = firstStageRole === 'administrative_secretary' ? adminCoordinatorIds
        : firstStageRole === 'coordinator' ? coordinatorIds
        : [];
      const staffRecipientIds = [...new Set(actionablePool)].filter((id) => id !== supervisorId);
      await Promise.all(staffRecipientIds.map((id) => notifyStaffMilestoneSubmitted(id)));
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ message: L(req, 'Milestone submission failed', 'הגשת אבן הדרך נכשלה.') });
  }
};

export const getProjects = async (req: AuthenticatedRequest, res: Response) => {
  try {
    let degreeType: unknown = req.query.degreeType;
    // Default to 'active' so an omitted filter doesn't dump draft/archived
    // projects to whoever calls this. Staff is judged on roles[] too, not
    // just the primary role (a multi-role account was treated as a student).
    // A non-staff caller is pinned to 'active' whatever they pass — any other
    // value (e.g. 'archived') used to return those projects' full documents.
    const callerRoles = rolesOf(req.user);
    const canSeeAllStatuses = callerRoles.some((r) => STAFF_ROLES.includes(r) || ADMIN_TIER_ROLES.includes(r));
    const requestedStatus = typeof req.query.status === 'string' ? req.query.status : 'active';
    const status = !canSeeAllStatuses ? 'active' : (requestedStatus === 'all' ? undefined : requestedStatus);

    // This endpoint has no role gate at all — any authenticated user,
    // including a student, can call it — and `degreeType` above is
    // caller-supplied. A masters student must never be able to browse
    // bachelors-only projects (or vice versa) by passing a different
    // ?degreeType=, or by omitting the filter entirely (which previously
    // returned every degree level unfiltered). For a non-staff caller, their
    // own degreeType always wins here, ignoring whatever the query string
    // asked for.
    let effectiveTrack: 'thesis' | 'project' | null = null;
    let facultyId: unknown = typeof req.query.facultyId === 'string' ? req.query.facultyId : undefined;
    if (!canSeeAllStatuses) {
      const uid = req.user?.uid;
      const userSnap = uid ? await db.collection('users').doc(uid).get() : null;
      const userData = userSnap?.data();
      degreeType = userData?.degreeType ?? degreeType;
      // Same pinning for faculty — the student browse screens only ever
      // show their own faculty's projects.
      if (userData?.facultyId && userData.facultyId !== 'all') facultyId = userData.facultyId;
      if (userData) effectiveTrack = resolveEffectiveTrack(userData);
    }

    // Start with a reference to the projects collection
    let projectsQuery: FirebaseFirestore.Query = db.collection('projects');

    // Dynamically apply filters based on what the frontend requested
    if (status) {
      projectsQuery = projectsQuery.where('status', '==', status);
    }
    if (facultyId) {
      projectsQuery = projectsQuery.where('facultyId', '==', facultyId);
    }
    if (degreeType) {
      // Canonical field is the `degreeTypes` array (a project can legitimately
      // target more than one degree level at once — see NewProjectModal.tsx's
      // checkboxes); array-contains matches both that and the common case of
      // a single-degree project, same convention as useStudentData.ts's own
      // browse query.
      projectsQuery = projectsQuery.where('degreeTypes', 'array-contains', degreeType);
    }

    // Execute the query
    const snapshot = await projectsQuery.get();

    // Map the documents into a clean array
    let projects = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    // A student's thesis/project track is fixed (see config/studentTrack.ts)
    // — Firestore only allows one array-contains clause per query (already
    // spent on degreeTypes above), so this is filtered in-memory rather than
    // as a second where() clause, same as the major convenience-filter every
    // client-side browse query already does.
    if (effectiveTrack) {
      projects = projects.filter((p: any) => {
        const types: string[] = p.projectTypes ?? (p.projectType ? [p.projectType] : []);
        return types.length === 0 || types.includes(effectiveTrack);
      });
    }

    // Semester + supervisor names (main first, then secondary) for the cards.
    const withCardFields = async <T extends { supervisorId?: string | null; secondarySupervisorId?: string | null; semester?: unknown }>(list: T[]) => {
      const fields = await projectCardFields(list);
      return list.map((p, i) => ({ ...p, ...fields[i]! }));
    };

    if (!canSeeAllStatuses) {
      // Students get only the browse-card fields (web/app/student/home/types.ts's
      // ProjectProposal) — never the internal fields of a full project doc.
      const BROWSE_FIELDS = [
        'id', 'titleHe', 'titleEn', 'descriptionHe', 'descriptionEn', 'supervisorId', 'supervisorName',
        'facultyId', 'major', 'degreeType', 'degreeTypes', 'projectType', 'projectTypes', 'NumberOfStudents',
        'requiredSkills', 'prerequisites', 'status', 'academicYear', 'projectFileUrl',
        'semester', 'supervisorNames',
      ];
      const browse = (await withCardFields(projects as any[])).map((p: any) => Object.fromEntries(BROWSE_FIELDS.filter((f) => p[f] !== undefined).map((f) => [f, p[f]])));
      return res.status(200).json({ projects: browse });
    }

    // Active projects are the shared browse catalog every staff role sees.
    // Anything else (drafts, archived, status=all) is confined to what the
    // caller's role covers: system_admin everything, managers/coordinators
    // their scope, supervisors their own projects. Used to be open to any
    // staff account for every faculty.
    const caller = req.user!;
    const uid = caller.uid;
    const isSupervisorRole = callerRoles.includes('supervisor') || callerRoles.includes('secondary_supervisor');
    projects = projects.filter((p: any) => {
      if (p.status === 'active') return true;
      if (isSupervisorRole && (p.supervisorId === uid || p.secondarySupervisorId === uid)) return true;
      return canManageProjectInScope(caller, {
        facultyId: p.facultyId ?? '',
        major: p.major || undefined,
        degreeLevel: p.degreeType || undefined,
        processType: p.projectType || undefined,
      });
    });

    // Return the data exactly how the frontend expects it: { projects: [...] }
    return res.status(200).json({ projects: await withCardFields(projects as any[]) });

  } catch (error: any) {
    console.error('Error fetching projects list:', error);
    return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
  }
};

const ACTIVE_PROJECTS_ROLES = ['coordinator', 'faculty_admin', 'admin', 'system_admin'];
const ACTIVE_PROJECTS_UNRESTRICTED_ROLES = ['admin', 'system_admin'];

export const getActiveProjects = async(req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;

  // Verify coordinator/admin roles
  if (!hasAnyRole(req.user, ACTIVE_PROJECTS_ROLES)) {
    return res.status(403).json({ message: L(req, 'Unauthorized access', 'גישה לא מורשית.') });
  }

  try {
    // A coordinator/faculty_admin oversees one faculty (or a handful, via
    // coordinatorScopes) — this tab should default to every project in that
    // scope, not just ones they personally supervise, so they can see what
    // other supervisors in their faculty are running too. 'admin'/
    // 'system_admin' stay unrestricted (system-wide), matching their
    // behavior everywhere else. facultyId 'all' (administrative-coordinator-
    // style provisioning) is likewise unrestricted rather than an empty/
    // no-match scope.
    let unrestricted = hasAnyRole(req.user, ACTIVE_PROJECTS_UNRESTRICTED_ROLES);
    let facultyIds: string[] = [];
    if (!unrestricted) {
      const coordinatorScopes = req.user?.coordinatorScopes ?? [];
      facultyIds = coordinatorScopes.length > 0
        ? [...new Set(coordinatorScopes.map((s) => s.facultyId))]
        : (req.user?.facultyId ? [req.user.facultyId] : []);
      if (facultyIds.includes('all')) unrestricted = true;
    }

    if (!unrestricted && facultyIds.length === 0) {
      return res.status(200).json({ InProgress: [] });
    }

    // 1. Fetch active projects. status:'active' means "open for applications,
    // not yet enrolled" (see workflowTemplateRetroactiveApply.ts) — an
    // enrolled, ongoing project is 'in_progress'. This endpoint matched only
    // 'active' before, so it always returned zero rows against real data;
    // every sibling "how many active projects" tally (coordinatorController's
    // activeProjects count, projectCoordinatorController/programHeadController/
    // gradSchoolHeadController's isActive checks) treats both as active, so
    // this does too. Firestore allows only one 'in'/'array-contains-any'
    // clause per query, and it's already spent on status, so faculty scoping
    // is applied in-memory below instead of as a second 'in' clause.
    const projectsSnap = await db.collection('projects')
      .where('status', 'in', ['active', 'in_progress'])
      .get();

    if (projectsSnap.empty) {
      return res.status(200).json({ InProgress: [] });
    }

    let rawProjects = projectsSnap.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      // Archived projects (services/projectErasure.ts) keep their last
      // status, which is usually still 'in_progress' — exclude them here too,
      // matching getCoordinatorDashboard's identical isArchived filter.
      .filter((p: any) => !p.isArchived);
    if (!unrestricted) {
      rawProjects = rawProjects.filter((p: any) => facultyIds.includes(p.facultyId));
    }

    if (rawProjects.length === 0) {
      return res.status(200).json({ InProgress: [] });
    }

    // 2. Map through projects and construct per-student relational data structures
    const inProgressPromises = rawProjects.map(async (project: any) => {

      // A. Fetch all milestones linked to this specific project, plus this
      // project's own resolved template (for each milestone type's
      // percentOfFinalGrade — the ProjectStageChain view's "weight" column).
      const [milestonesSnap, templateMilestones] = await Promise.all([
        db.collection('milestones').where('projectId', '==', project.id).get(),
        resolveProjectTemplateMilestones(project),
      ]);
      const weightByType: Record<string, number> = {};
      templateMilestones.forEach((tm) => {
        weightByType[tm.type] = tm.percentOfFinalGrade ?? (tm.type === 'defense' ? 100 : 0);
      });

      const allProjectMilestones = milestonesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      // B. Fetch every student enrolled in this project — via the project
      // doc's own enrolledStudentIds, not a reverse query on the student's
      // scalar activeProjectId — a team project has several students
      // enrolled at once, and only enrolledStudentIds reflects that. Every
      // other dashboard endpoint here already reads enrolledStudentIds
      // directly for this reason (see coordinatorController.ts,
      // supervisorController.ts's getSupervisorProjectDetail).
      const enrolledStudentIds: string[] = project.enrolledStudentIds ?? [];
      const studentDocs = (await Promise.all(
        enrolledStudentIds.map((sid: string) => db.collection('users').doc(sid).get())
      )).filter((snap) => snap.exists);

      // C. Process milestones and progress per individual student
      const studentsArray = studentDocs.map(studentDoc => {
        const studentId = studentDoc.id;
        const studentData = studentDoc.data();

        // Filter out milestones belonging explicitly to this student document ID
        const studentMilestones = allProjectMilestones.filter((m: any) => {
          return Array.isArray(m.studentIds) && m.studentIds.includes(studentId);
        });

        // Sort this specific student's milestones chronologically
        studentMilestones.sort(
          (a: any, b: any) => resolveMilestoneOrder(a) - resolveMilestoneOrder(b)
        );

        // Calculate individual progress percentage
        const completedCount = studentMilestones.filter((m: any) => 
          m.status === 'completed' || m.status === 'coordinator_approved'
        ).length;
        
        const studentProgress = studentMilestones.length > 0 
          ? Math.round((completedCount / studentMilestones.length) * 100) 
          : 0;

        // Map milestones to match the exact keys expected by the expanded frontend rows.
        // Group projects: a student's own finalGradeByStudent entry (set once their
        // individual component is recorded — see computeFinalGradeByStudent) takes
        // priority over the shared group finalGrade, so members of the same group
        // can show different grades even though the milestone itself is one document.
        const formattedMilestones = studentMilestones.map((m: any) => ({
          // Lets staff act on this milestone (e.g. add earlier submitted files).
          id: m.id,
          fileCount: Array.isArray(m.fileUrls) ? m.fileUrls.length : 0,
          type: m.type,
          // Snapshotted from the workflow template at enrollment — the only
          // real name a custom milestone type has (see
          // lib/milestoneLabel.ts's milestoneDisplayName).
          nameHe: m.nameHe ?? null,
          nameEn: m.nameEn ?? null,
          status: m.status,
          supervisorScore: m.finalGradeByStudent?.[studentId] ?? m.finalGrade ?? m.supervisorScore ?? null,
          percentOfFinalGrade: weightByType[m.type] ?? 0,
          dueDate: m.dueDate?.toDate?.()?.toISOString() ?? null,
          submittedAt: m.submittedAt?.toDate?.()?.toISOString() ?? null,
        }));

        return {
          id: studentId,
          name: studentData?.displayName || 'Unknown Student',
          progress: studentProgress,
          milestones: formattedMilestones
        };
      });

      // D. Fetch Supervisor Name Fallback if needed
      let supervisorName = project.supervisorName || '';
      if (!supervisorName && project.supervisorId) {
        const supDoc = await db.collection('users').doc(project.supervisorId).get();
        supervisorName = supDoc.data()?.displayName || 'Unknown Supervisor';
      }

      // E. Assemble the complete project object matching the target frontend parameters
      return {
        id: project.id,
        projectTitleHe: project.titleHe || '',
        projectTitleEn: project.titleEn || '',
        facultyId: project.facultyId || '',
        supervisorId: project.supervisorId || '',
        supervisorName,
        // Semester + supervisor names (main first) for the card.
        academicYear: project.academicYear ?? null,
        ...(await projectCardFields([project]))[0]!,
        status: project.status,
        createdAt: project.createdAt?.toDate?.()?.toISOString() ?? null,
        // Editable-field snapshot for the coordinator's "fix a human error"
        // Edit Project control (see EditProjectModal.tsx) — mirrors
        // updateSupervisorProject's own EDITABLE_PROJECT_FIELDS allowlist.
        // Both `maxStudents` and `NumberOfStudents` coexist in real data with
        // no migration; this normalizes to one client-facing field.
        descriptionHe: project.descriptionHe || '',
        descriptionEn: project.descriptionEn || '',
        degreeType: project.degreeType || '',
        projectType: project.projectType || '',
        requiredSkills: project.requiredSkills ?? [],
        maxStudents: project.maxStudents ?? project.NumberOfStudents ?? 1,
        // Roster-import leftovers to fix (services/placeholderTitle.ts).
        importedFromRoster: project.importedFromRoster === true,
        titleIsPlaceholder: project.titleIsPlaceholder === true,
        startDateMissing: project.startDateMissing === true,
        projectStartDate: project.projectStartDate?.toDate?.()?.toISOString() ?? null,
        students: studentsArray // Custom nested block containing targeted progress loops
      };
    });

    // Resolve asynchronous batch lookups
    const inProgressArray = await Promise.all(inProgressPromises);
    // Return the final data payload matching the client wrapper requirement
    return res.status(200).json({ InProgress: inProgressArray });

  } catch (error: any) {
    console.error('Error fetching projects list:', error);
    return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
  }
};