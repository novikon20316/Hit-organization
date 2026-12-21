// backend/controllers/examinerController.ts
import { Request, Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import admin from 'firebase-admin';
import { submitCandidateDatesAndResolve, examinerKeyOf } from '../services/defenseScheduling.js';
import { logAuditEvent } from '../services/auditLog.js';
import { academicYearToHebrew } from '../services/hebrewYear.js';
import { isDefenseDateConfirmed } from '../services/workflowTemplates.js';
import { isStaffMember } from '../services/twoFactorEnforcement.js';
import { loadOpinions, opinionPanel } from '../services/examinerOpinion.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import { effectiveFacultyIds } from '../services/scopeAuthorization.js';

const db = admin.firestore();

/**
 * GET /api/examiner/dashboard
 * FIX: was reading examinerId from req.params — frontend sends no param,
 * it relies on the auth token. Now reads uid from req.user instead.
 */
export const getExaminerDashboard = async (req: AuthenticatedRequest, res: Response) => {
  const examinerId = req.user?.uid; // <-- FIXED: was const { examinerId } = req.params

  if (!examinerId) {
    return res.status(401).json({ message: L(req, 'Unauthorized: missing examiner identity.', 'המשתמש אינו מאומת: לא ניתן לזהות את הבוחן.') });
  }

  try {
    const milestonesSnap = await db.collection('milestones')
      .where('examinerIds', 'array-contains', examinerId)
      .get();

    if (milestonesSnap.empty) {
      return res.status(200).json({ milestones: [] });
    }

    const assignedMilestones = await Promise.all(
      milestonesSnap.docs.map(async (milestoneDoc) => {
        const milestoneData = milestoneDoc.data();
        // Legacy positional milestones: which of the two slots is this examiner's.
        const myLegacyIndex = (milestoneData.examinerIds ?? [])[0] === examinerId ? 1 : 2;

        let projectTitleHe = 'Unknown';
        let projectTitleEn = 'Unknown';
        // Data-Science-only paper-form fields (see ExaminerEvaluationModal.tsx's
        // isDataScience header block) — harmless to compute for every faculty,
        // the client decides whether to render them.
        let academicYear: string | null = null;
        let academicYearHebrew: string | null = null;
        let projectStartDate: string | null = null;
        let major: string | null = null;

        if (milestoneData.projectId) {
          const projectSnap = await db.collection('projects').doc(milestoneData.projectId).get();
          if (projectSnap.exists) {
            const projectData = projectSnap.data();
            projectTitleHe = projectData?.titleHe || 'Unknown';
            projectTitleEn = projectData?.titleEn || 'Unknown';
            academicYear = projectData?.academicYear ?? null;
            academicYearHebrew = academicYearToHebrew(academicYear);
            projectStartDate = projectData?.projectStartDate?.toDate?.().toISOString?.() ?? null;
            major = projectData?.major ?? null;
          }
        }

        // Supervisor + student display names, looked up live (the milestone
        // doc carries only their uids).
        const nameOf = async (uid: string | undefined) => {
          if (!uid) return '';
          const snap = await db.collection('users').doc(uid).get();
          return (snap.data()?.displayName || snap.data()?.displayNameHe || '') as string;
        };
        const [supervisorDisplayName, ...studentDisplayNames] = await Promise.all([
          nameOf(milestoneData.supervisorId),
          ...((milestoneData.studentIds ?? []) as string[]).map(nameOf),
        ]);
        const peopleNames = { supervisor: supervisorDisplayName ?? '', students: studentDisplayNames.filter(Boolean) };

        // Cross-milestone summary ("grades & files by milestone") for this
        // examiner's expanded card — mobile/app/examinor/home.tsx has always
        // read this off milestoneHistory, but nothing ever wrote it, so it
        // was always empty. Computed here from the sibling milestones of the
        // same project rather than stored, since it's just a projection of
        // data that already lives on those other milestone docs.
        let milestoneHistory: Array<{ type: string; nameHe: string | null; nameEn: string | null; grade: number | null; approved: boolean; supervisorScore: number | null; supervisorComment: string; fileUrls: string[]; status: string }> = [];
        if (milestoneData.projectId) {
          const siblingsSnap = await db.collection('milestones')
            .where('projectId', '==', milestoneData.projectId)
            .get();
          // Sorted by the workflow's milestone order — Firestore returns them
          // in doc-id order, which made the "latest document" on the
          // examiner's defense summary effectively random (it showed the
          // project proposal instead of the final project book).
          milestoneHistory = siblingsSnap.docs
            .filter((d) => d.id !== milestoneDoc.id)
            .sort((a, b) => (a.data().order ?? 0) - (b.data().order ?? 0))
            .map((d) => {
              const sib = d.data();
              // The milestone's own grade. Chain-driven milestones (every
              // current template) never fill supervisorScore — their grade
              // is finalGrade (or per student) — so reading supervisorScore
              // alone showed "not graded yet" on fully graded milestones.
              const byStudent = Object.values((sib.finalGradeByStudent ?? {}) as Record<string, unknown>).filter((g): g is number => typeof g === 'number');
              const grade: number | null = typeof sib.finalGrade === 'number' ? sib.finalGrade
                : byStudent.length ? Math.round((byStudent.reduce((a, b) => a + b, 0) / byStudent.length) * 100) / 100
                : typeof sib.supervisorScore === 'number' ? sib.supervisorScore
                : null;
              return {
                type: sib.type,
                // Snapshotted from the workflow template at enrollment —
                // the only real name a custom milestone type has (see
                // lib/milestoneLabel.ts's milestoneDisplayName).
                nameHe: sib.nameHe ?? null,
                nameEn: sib.nameEn ?? null,
                grade,
                approved: sib.status === 'coordinator_approved' || sib.status === 'completed',
                // Kept for app builds that read only this field — now the
                // same effective grade.
                supervisorScore: grade,
                supervisorComment: sib.supervisorComment ?? '',
                fileUrls: sib.fileUrls ?? [],
                status: sib.status,
              };
            });
        }

        return {
          id: milestoneDoc.id,
          projectId: milestoneData.projectId,
          projectTitleHe,
          projectTitleEn,
          academicYear,
          academicYearHebrew,
          projectStartDate,
          major,
          facultyId: milestoneData.facultyId || '',
          type: milestoneData.type,
          // Snapshotted from the workflow template at enrollment (see
          // services/projectEnrollment.ts) — the only real name a custom
          // milestone type has; the client's MILESTONE_LABEL map only covers
          // the 5 legacy built-in types.
          nameHe: milestoneData.nameHe ?? null,
          nameEn: milestoneData.nameEn ?? null,
          status: milestoneData.status,
          // Never written onto milestone docs at enrollment — resolved live
          // from the user docs (see peopleNames below), falling back to any
          // legacy denormalized copy.
          studentNames: peopleNames.students.length ? peopleNames.students : milestoneData.studentNames || [],
          studentIds: milestoneData.studentIds || [],
          supervisorId: milestoneData.supervisorId,
          supervisorScore: milestoneData.supervisorScore || null,
          supervisorName: peopleNames.supervisor || milestoneData.supervisorName || 'Unknown',
          examinerIds: milestoneData.examinerIds || [],
          // Per-milestone configured grading rubric (see workflowTemplates.ts's
          // GradingComponentSpec) — empty means GradeExaminerModal falls back
          // to its hardcoded default rubric.
          gradingComponents: milestoneData.gradingComponents || [],
          // Identity-keyed defense milestones (post-generalization) carry
          // examinerScores instead — echoed alongside the legacy fields
          // (which stay null/absent for a new-model milestone) so the client
          // can branch on whichever is present. Only THIS examiner's own
          // entries (fixed 2026-11-08): a co-examiner's score is theirs alone
          // until the panel is done, same rule as examinerEvaluations below.
          // panelProgress carries the one thing the others may know — how
          // many have submitted.
          examinerScores: milestoneData.examinerScores
            ? (milestoneData.examinerScores[examinerId] !== undefined ? { [examinerId]: milestoneData.examinerScores[examinerId] } : {})
            : null,
          examiner1Score: myLegacyIndex === 1 ? milestoneData.examiner1Score || null : null,
          examiner2Score: myLegacyIndex === 2 ? milestoneData.examiner2Score || null : null,
          examiner1GradeId: myLegacyIndex === 1 ? milestoneData.examiner1GradeId || null : null,
          examiner2GradeId: myLegacyIndex === 2 ? milestoneData.examiner2GradeId || null : null,
          panelProgress: await panelProgress(milestoneDoc.id, milestoneData),
          gradeWeights: milestoneData.gradeWeights || null,
          // Three-rubric final-grade workflow (see workflowTemplates.ts's
          // finalGradeComponents) — empty/absent means this milestone still
          // uses the single shared gradingComponents rubric above.
          finalGradeComponents: milestoneData.finalGradeComponents ?? null,
          // Thesis examiner opinion form (see services/examinerOpinion.ts) —
          // only whether THIS examiner already submitted, never the others'.
          hasExaminerOpinionForm: !!milestoneData.examinerOpinionForm,
          myOpinionSubmitted: milestoneData.examinerOpinionForm
            ? (await db.collection('examinerOpinions').doc(`${milestoneDoc.id}__${examinerId}`).get()).exists
            : false,
          // Generic chain-routing milestones (see milestoneRouting.ts's
          // isChainDriven — e.g. the examiner-only 'poster' milestone type)
          // carry neither examinerScores nor finalGradeComponents, so the
          // client needs these to tell "already graded" apart from "not yet"
          // — see AssignmentCard.tsx's `graded` computation.
          stageScores: milestoneData.stageScores
            ? Object.fromEntries(Object.entries(milestoneData.stageScores as Record<string, { gradedBy?: string }>).filter(([, e]) => e?.gradedBy === examinerId))
            : null,
          routing: milestoneData.routing ?? null,
          // No-supervisor-stage milestones (see workflowTemplates.ts's
          // examinerOnlyGrading) plus their non-scored yes/no Q&A form, if
          // configured — see ExaminerFormFieldsModal.tsx.
          examinerOnlyGrading: milestoneData.examinerOnlyGrading ?? false,
          examinerFormFields: milestoneData.examinerFormFields ?? [],
          // Only this examiner's own answers, same "no peeking at a
          // co-examiner's submission" reasoning as examinerEvaluations below.
          examinerFormAnswers: milestoneData.examinerFormAnswers?.[examinerId]
            ? { [examinerId]: milestoneData.examinerFormAnswers[examinerId] }
            : {},
          // Only this examiner's own entry — a co-examiner's rubric
          // scores/comments are examiner-only content too, not just
          // off-limits to the student/supervisor.
          examinerEvaluations: milestoneData.examinerEvaluations?.[examinerId]
            ? { [examinerId]: milestoneData.examinerEvaluations[examinerId] }
            : {},
          milestoneHistory,
          revisionHistory: milestoneData.revisionHistory ?? [],
          // dueDate is a plain target date until the panel's dates actually
          // match (defenseScheduling.ts's finalizeMatchedDate then overwrites
          // it) — only surface it as "the defense date" once that's real,
          // see isDefenseDateConfirmed's own comment.
          defenseDate: isDefenseDateConfirmed(milestoneData.status) ? milestoneData.dueDate?.toDate?.().toISOString?.() ?? null : null,
          defenseRoom: milestoneData.defenseRoom ?? null,
          defenseBuilding: milestoneData.defenseBuilding ?? null,
          defenseTime: milestoneData.defenseTime ?? null,
          onlineDefenseLink: milestoneData.onlineDefenseLink ?? null,
          defenseMode: milestoneData.defenseMode ?? null,
          zoomMeeting: milestoneData.zoomMeeting ?? null,
          defensePanel: milestoneData.defensePanel ?? [],
          dateMatching: milestoneData.dateMatching ?? null,
          // Independent parallel signoff (see workflowTemplates.ts's
          // preGradeSignoffs) — a plain one-shot approval, only meaningful
          // for examinerIds[0] ("examiner #1"). See AssignmentCard.tsx.
          preGradeSignoffs: milestoneData.preGradeSignoffs ?? null,
          examinerOneSignoff: milestoneData.examinerOneSignoff ?? null,
        };
      })
    );

    res.status(200).json({ milestones: assignedMilestones });

  } catch (error) {
    console.error('Failed to fetch examiner dashboard:', error);
    res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
  }
};

/** How many of the panel have submitted their grade/form/opinion — a count
 *  only, never who or what (E1, agreed 2026-11-08). Mirrors the shapes the
 *  examiner client checks for "already graded". */
async function panelProgress(milestoneId: string, m: FirebaseFirestore.DocumentData): Promise<{ submitted: number; total: number }> {
  const panel: string[] = m.examinerIds ?? [];
  const total = Math.max(panel.length, (m.defensePanel ?? []).length);
  let submitted = 0;
  if (m.examinerOpinionForm) {
    const keys = (await opinionPanel(m)).map((p) => p.key);
    submitted = Object.keys(await loadOpinions(milestoneId, keys)).length;
  } else if (m.finalGradeComponents) {
    submitted = Object.values(m.examinerEvaluations ?? {}).filter((e: any) => e?.project && e?.defense).length;
  } else if ((m.examinerFormFields ?? []).length > 0) {
    submitted = Object.keys(m.examinerFormAnswers ?? {}).length;
  } else if (m.stageScores) {
    submitted = new Set(Object.values(m.stageScores as Record<string, { gradedBy?: string }>).map((e) => e?.gradedBy).filter((g) => g && panel.includes(g))).size;
  } else if (m.examinerScores) {
    submitted = Object.values(m.examinerScores).filter((v) => v != null).length;
  } else {
    submitted = [m.examiner1Score, m.examiner2Score].filter((v) => v != null).length;
  }
  return { submitted: Math.min(submitted, total), total };
}

/**
 * POST /api/examiner/milestones/:milestoneId/defense-dates
 * Internal examiner submits their candidate defense dates. Delegates to the
 * shared defenseScheduling service so internal and external examiners are
 * resolved through the exact same matching logic.
 * Body: { candidateDates: string[] }  (ISO 'YYYY-MM-DD', Sun-Thu only)
 */
export const submitDefenseDates = async (req: AuthenticatedRequest, res: Response) => {
  const { milestoneId } = req.params;
  const { candidateDates } = req.body;
  const examinerUid = req.user?.uid;

  if (!milestoneId || typeof milestoneId !== 'string') {
    return res.status(400).json({ message: L(req, 'Missing required milestoneId parameter.', 'חסר פרמטר milestoneId נדרש.') });
  }
  if (!examinerUid) {
    return res.status(401).json({ message: L(req, 'Unauthorized: Unable to verify examiner credentials.', 'המשתמש אינו מאומת: לא ניתן לאמת את פרטי הבוחן.') });
  }

  try {
    const examinerKey = examinerKeyOf({ type: 'internal', ref: examinerUid });
    const result = await submitCandidateDatesAndResolve(milestoneId, examinerKey, candidateDates);
    await logAuditEvent({
      userId: examinerUid,
      userRole: req.user?.role ?? 'internal_examiner',
      action: 'examiner_dates_submitted',
      entityType: 'milestone',
      entityId: milestoneId,
      newValue: { candidateDates },
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error: any) {
    console.error('submitDefenseDates error:', error);
    return res.status(400).json({ message: clientMessage(error, L(req, 'Failed to submit candidate dates.', 'שליחת התאריכים המוצעים נכשלה.')) });
  }
};

export const getList = async (req: AuthenticatedRequest, res: Response) => {
  // Staff-only (coordinator/home.tsx, supervisor/dashboard.tsx, the Reports
  // examiner filter) — no legitimate caller is a student, and this used to
  // have no role check at all, letting any authenticated account pull the
  // raw user doc (phoneNumber, expoPushToken, etc.) of every internal
  // examiner in the system.
  if (!isStaffMember(req.user?.role, req.user?.roles ?? [])) {
    return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
  }
  try {
    // Internal examiners are app users whose `roles` array includes
    // 'internal_examiner' (see VALID_ROLES) — not a literal role of 'examiner'.
    const examinersSnap = await db.collection('users')
      .where('roles', 'array-contains', 'internal_examiner')
      .get();
    // Scoped to exactly what callers use (ExaminerUser in
    // coordinator/home/types.ts: id/displayName/email/facultyId) rather than
    // spreading the raw doc — this previously leaked phoneNumber,
    // expoPushToken, coordinatorScopes, and every other profile field to
    // every caller.
    // ?for=coordinator (the coordinator's defenses screen): only examiners
    // who may examine in one of the caller's own faculties — their own
    // facultyId or an extra internalExaminerFacultyIds grant. Other
    // faculties' examiners never appear there. A caller with no real
    // faculty scope (e.g. system admin) still gets everyone.
    const callerFaculties = req.query.for === 'coordinator'
      ? [...new Set((req.user?.coordinatorScopes ?? []).length > 0
          ? req.user!.coordinatorScopes.map((s) => s.facultyId)
          : req.user?.facultyId && req.user.facultyId !== 'all' ? [req.user.facultyId] : [])]
        .filter((f) => f && f !== 'all')
      : [];
    const inCallerFaculties = (data: FirebaseFirestore.DocumentData) => {
      if (callerFaculties.length === 0) return true;
      const eff = effectiveFacultyIds(data, 'internalExaminerFacultyIds');
      return eff === 'all' || eff.some((f) => callerFaculties.includes(f));
    };
    const examiners = examinersSnap.docs.filter((doc) => inCallerFaculties(doc.data())).map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        displayName: data.displayName ?? '',
        displayNameHe: data.displayNameHe ?? null,
        displayNameEn: data.displayNameEn ?? null,
        email: data.email ?? '',
        facultyId: data.facultyId ?? null,
      };
    });
    // Both call sites (coordinator/home.tsx, supervisor/dashboard.tsx) expect
    // res.data to be the array itself, not wrapped in { examiners }.
    res.status(200).json(examiners);
  } catch (error) {
    console.error('Failed to fetch examiners:', error);
    res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
  }
}