// src/controllers/thesisExamController.ts
//
// HTTP layer of the CS M.Sc. thesis exam flow — see services/thesisExam.ts.
// One role-agnostic page (/thesis-exam) lists every exam the caller takes part
// in, with the actions open to them: the supervisor nominates, the grad school
// head approves the nomination and the date, the program head approves the
// date, every participant picks dates, examiners fill the form, the
// supervisor gives the research grade; the final grade (by the template's
// milestone weights) then goes to the grad school head and, once approved,
// to the administrative coordinator's final approval. Outside examiners reach the same steps through their access
// token (the public handlers at the bottom, mounted on /api/examiner-access).

import type { Request, Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { isOtpSessionFresh } from '../services/examinerAccess.js';
import { logAuditEvent } from '../services/auditLog.js';
import { logProjectRecordEntry } from '../services/projectRecords.js';
import {
  THESIS_EXAMS,
  THESIS_EXAM_STATUSES,
  EXAM_NOMINATION,
  EXAM_NOMINATION_REVIEW,
  EXAM_AVAILABILITY,
  EXAM_DATE_COORDINATOR,
  EXAM_DATE_REVIEW,
  EXAM_DATE_FINAL_REVIEW,
  EXAM_SCHEDULED,
  EXAM_COMMITTEE_REVIEW,
  examinerCountFor,
  DATES_PER_PARTICIPANT,
  AVAILABILITY_WINDOW_DAYS,
  MIN_EXAM_MINUTES,
  ThesisExamError,
  type ThesisExamDoc,
  loadExam,
  gradSchoolHeadIds,
  programHeadIds,
  adminCoordinatorIds,
  setCoordinatorDate,
  internalExaminerCandidates,
  submitNomination,
  decideNomination,
  submitAvailability,
  decideDate,
  buildExamFormView,
  submitSupervisorExamGrade,
  submitChairExamForm,
  signChairExamForm,
  resolveSignToken,
  unsignedExaminers,
  EXAM_SIGNATURES,
  loadSupervisorExamGrade,
  supervisorGradeOpen,
  loadExamForms,
  examFormGate,
  enterLateParticipantDates,
  EXAM_FORMS_DONE_STATUSES,
  EXAM_GRADES_PENDING,
  EXAM_GRADE_REVIEW,
  EXAM_COORDINATOR_APPROVAL,
  EXAM_COMPLETED,
  buildExamGradeBreakdown,
  reviewExamFinalGrade,
  approveExamFinalGrade,
  MIN_PASSING_FINAL_GRADE,
  EXAM_SUPERVISOR_FIX,
  EXAM_FIX_COMMITTEE_REVIEW,
  examChairmanId,
  fixOpinionMemberIds,
  missingFixOpinionIds,
  submitSupervisorGradeFix,
  submitFixOpinion,
  decideGradeFix,
} from '../services/thesisExam.js';
import { getPrivateContact } from '../services/privateContact.js';
import { withinCoordinatorScope, type ResourceScope } from '../services/scopeAuthorization.js';

function sendError(req: Request, res: Response, err: unknown, en: string, he: string) {
  if (err instanceof ThesisExamError) return res.status(err.status).json({ ...(err.extra ?? {}), message: L(req, err.en, err.he) });
  console.error(en, err);
  return res.status(500).json({ message: L(req, en, he) });
}

async function nameOf(uid: string): Promise<string> {
  const d = (await db.collection('users').doc(uid).get()).data() ?? {};
  return d.displayName || d.displayNameHe || uid;
}

/** Caches "who holds role X for scope Y" for one request. */
function scopeRoleCache(forAuth = true) {
  const cache = new Map<string, Promise<string[]>>();
  return (role: 'grad_school_head' | 'program_head' | 'administrative_secretary', scope: ResourceScope) => {
    const k = `${role}|${JSON.stringify(scope)}`;
    if (!cache.has(k)) {
      cache.set(k, role === 'grad_school_head' ? gradSchoolHeadIds(scope, forAuth) : role === 'program_head' ? programHeadIds(scope, forAuth) : adminCoordinatorIds(scope, forAuth));
    }
    return cache.get(k)!;
  };
}

interface ViewerRelation {
  participantKey: string | null;
  isStudent: boolean;
  isSupervisor: boolean;
  isExaminer: boolean;
  isCommittee: boolean;
  isGradHead: boolean;
  isProgramHead: boolean;
  isAdminCoordinator: boolean;
}

/** What one viewer may see and do on one exam. Students see where it stands
 *  and their own picks; staff also see names; only the supervisor and the
 *  grad school head see the nominated outside examiners' emails. */
async function buildCard(exam: ThesisExamDoc, milestone: FirebaseFirestore.DocumentData, rel: ViewerRelation) {
  const project = (await db.collection('projects').doc(exam.projectId).get()).data() ?? {};
  const staff = !rel.isStudent || rel.isSupervisor || rel.isCommittee || rel.isGradHead || rel.isProgramHead || rel.isAdminCoordinator;
  const studentNames = await Promise.all(((milestone.studentIds ?? []) as string[]).map(nameOf));
  const supervisorName = milestone.supervisorId ? await nameOf(milestone.supervisorId) : '';

  const myUid = rel.participantKey?.startsWith('u:') ? rel.participantKey.slice(2) : null;
  const actions: string[] = [];
  if (exam.status === EXAM_NOMINATION && rel.isSupervisor) actions.push('nominate');
  if (exam.status === EXAM_NOMINATION_REVIEW && rel.isGradHead) actions.push('review_nomination');
  if (exam.status === EXAM_AVAILABILITY && rel.participantKey) actions.push('availability');
  const lateEntryOpen = exam.status === EXAM_AVAILABILITY && !!exam.lateEntry;
  const stillMissing = lateEntryOpen ? exam.participants.map((p, index) => ({ p, index })).filter(({ p }) => !exam.availability?.[p.key]) : [];
  if (lateEntryOpen && rel.isAdminCoordinator && stillMissing.length > 0) actions.push('late_entry');
  if (exam.status === EXAM_DATE_COORDINATOR && rel.isAdminCoordinator) actions.push('set_date');
  if (exam.status === EXAM_DATE_REVIEW && rel.isProgramHead) actions.push('review_date');
  if (exam.status === EXAM_DATE_FINAL_REVIEW && rel.isGradHead) actions.push('review_date');
  const formsDone = EXAM_FORMS_DONE_STATUSES.includes(exam.status);
  // Examiners grade nothing (since 2026-11-23): they see the project's
  // details and the form, and sign it once the chairman (the supervisor)
  // sent it. The supervisor fills it.
  if ((exam.status === EXAM_SCHEDULED || formsDone) && rel.isExaminer) actions.push('form');
  const mySignatureGiven = !!(rel.participantKey && exam.examinerSignatures?.[rel.participantKey]);
  if (exam.status === EXAM_SIGNATURES && rel.isExaminer && !mySignatureGiven) actions.push('sign');
  if ((exam.status === EXAM_SCHEDULED || (formsDone && !!exam.chairFormSubmittedAt)) && rel.isSupervisor && !rel.isExaminer) actions.push('chair_form');
  const unsigned = exam.status === EXAM_SIGNATURES ? await unsignedExaminers(exam) : [];
  if (rel.isAdminCoordinator && unsigned.some((u) => u.alertedAt)) actions.push('unsigned_examiners');
  if (formsDone && (rel.isCommittee || rel.isGradHead || rel.isProgramHead || rel.isAdminCoordinator)) actions.push('view_forms');
  if (exam.status === EXAM_GRADE_REVIEW && rel.isGradHead) actions.push('review_final_grade');
  if (exam.status === EXAM_COORDINATOR_APPROVAL && rel.isAdminCoordinator) actions.push('final_approval');
  // A denied grade: the supervisor fixes the research grade, then every
  // committee member but the chairman gives an opinion, then the chairman
  // decides.
  if (exam.status === EXAM_SUPERVISOR_FIX && rel.isSupervisor) actions.push('supervisor_fix');
  const inFixReview = exam.status === EXAM_FIX_COMMITTEE_REVIEW;
  const chairmanId = inFixReview || (exam.status === EXAM_SUPERVISOR_FIX && rel.isCommittee) ? await examChairmanId(exam, milestone) : null;
  const fixMemberIds = fixOpinionMemberIds(exam, chairmanId);
  const fixMissingIds = missingFixOpinionIds(exam, chairmanId);
  const isChairman = !!chairmanId && chairmanId === myUid;
  if (inFixReview && myUid && fixMemberIds.includes(myUid)) actions.push('fix_opinion');
  if (inFixReview && isChairman && fixMissingIds.length === 0) actions.push('fix_decide');
  // The research component (40%) is the supervisor's alone — examiners never see it.
  if (supervisorGradeOpen(exam) && rel.isSupervisor && !rel.isExaminer) actions.push('supervisor_grade');

  const showNomination = rel.isSupervisor || rel.isGradHead;
  const lastRejected = [...(exam.nominationHistory ?? [])].reverse().find((n) => n.decision === 'rejected') ?? null;
  const proposed = (exam.status === EXAM_DATE_REVIEW || exam.status === EXAM_DATE_FINAL_REVIEW) ? exam.commonSlots[exam.slotIndex] ?? null : null;
  const submittedKeys = Object.keys(exam.availability ?? {});
  const forms = exam.status === EXAM_SCHEDULED || formsDone ? await loadExamForms(exam) : {};
  const formGate = examFormGate(exam);
  const myForm = rel.participantKey && rel.isExaminer ? forms[rel.participantKey] : undefined;
  const supervisorGradeGiven = actions.includes('supervisor_grade') ? !!(await loadSupervisorExamGrade(exam.milestoneId)) : false;
  // How the final grade is made — for the people who sign it and the
  // supervisor; never examiners (it shows the supervisor's research grade)
  // nor, before the final approval, students. While grades are still
  // missing it's computed live so they can see what is missing.
  // The committee judges a grade fix, so it sees the grade while it does.
  const seesGrade = rel.isSupervisor || rel.isGradHead || rel.isProgramHead || rel.isAdminCoordinator
    || (rel.isCommittee && (inFixReview || exam.status === EXAM_SUPERVISOR_FIX));
  // Live while grades are missing, and during a fix review (the frozen one
  // still has the supervisor's old research grade).
  const liveBreakdown = exam.status === EXAM_GRADES_PENDING || exam.status === EXAM_COMMITTEE_REVIEW || exam.status === EXAM_SIGNATURES || inFixReview;
  const gradeBreakdown = seesGrade && formsDone
    ? (liveBreakdown ? await buildExamGradeBreakdown(exam, milestone) : exam.gradeBreakdown ?? null)
    : null;
  const fix = exam.supervisorFix;
  const supervisorFix = seesGrade && fix && (exam.status === EXAM_SUPERVISOR_FIX || inFixReview)
    ? {
      round: fix.round, requestedBy: fix.requestedBy, requestedByName: fix.requestedByName, reason: fix.reason, requestedAt: fix.requestedAt,
      previousResearch: fix.previousResearch, newResearch: fix.newResearch, note: fix.note, submittedAt: fix.submittedAt,
    }
    : null;
  const fixCommittee = inFixReview && (rel.isCommittee || rel.isGradHead || rel.isProgramHead || rel.isAdminCoordinator)
    ? {
      chairmanName: chairmanId ? await nameOf(chairmanId) : null,
      isChairman,
      members: await Promise.all(fixMemberIds.map(async (id) => {
        const o = exam.fixOpinions?.[id];
        return { name: o?.name || await nameOf(id), isMe: id === myUid, opinion: o ? { result: o.result, note: o.note, at: o.at } : null };
      })),
      missingNames: await Promise.all(fixMissingIds.map(nameOf)),
    }
    : null;

  return {
    milestoneId: exam.milestoneId,
    projectId: exam.projectId,
    projectTitleHe: project.titleHe || project.titleEn || '',
    projectTitleEn: project.titleEn || project.titleHe || '',
    milestoneNameHe: milestone.nameHe ?? '',
    milestoneNameEn: milestone.nameEn ?? '',
    studentNames,
    supervisorName,
    status: exam.status,
    actions,
    myRoles: {
      student: rel.isStudent, supervisor: rel.isSupervisor, examiner: rel.isExaminer, committee: rel.isCommittee,
      gradSchoolHead: rel.isGradHead, programHead: rel.isProgramHead, adminCoordinator: rel.isAdminCoordinator,
    },
    nomination: showNomination && exam.nomination
      ? {
        examiners: exam.nomination.examiners.map((e) => ({ type: e.type, name: e.name, email: e.email ?? null, institution: e.institution ?? null })),
        submittedByName: exam.nomination.submittedByName,
        submittedAt: exam.nomination.submittedAt,
      }
      : null,
    lastNominationRejection: showNomination && lastRejected && exam.status === EXAM_NOMINATION
      ? { reason: lastRejected.reason ?? '', decidedByName: lastRejected.decidedByName ?? '', decidedAt: lastRejected.decidedAt ?? '' }
      : null,
    examinerNames: staff ? exam.examiners.map((e) => e.name) : [],
    availabilityRound: exam.availabilityRound,
    window: exam.window,
    myAvailability: rel.participantKey ? exam.availability?.[rel.participantKey]?.entries ?? null : null,
    participantCount: exam.participants.length,
    submittedCount: submittedKeys.length,
    // Who still owes dates — staff only (it's about colleagues), never the
    // dates themselves.
    pendingParticipants: staff && exam.status === EXAM_AVAILABILITY
      ? exam.participants.filter((p) => !submittedKeys.includes(p.key)).map((p) => ({ name: p.name, roles: p.roles }))
      : [],
    proposedSlot: (rel.isGradHead || rel.isProgramHead || rel.isSupervisor || rel.isAdminCoordinator) ? proposed : null,
    slotSource: exam.slotSource ?? 'matched',
    // In exam_date_coordinator: 'set_hours' = a common window was found and
    // the coordinator sets the hours inside it (hoursWindow); else she sets
    // date and hours.
    coordinatorTask: exam.status === EXAM_DATE_COORDINATOR ? (exam.coordinatorTask ?? 'set_date') : null,
    hoursWindow: exam.status === EXAM_DATE_COORDINATOR && exam.coordinatorTask === 'set_hours' && staff ? exam.commonSlots[exam.slotIndex] ?? null : null,
    // Everyone's picks — only for the coordinator who has to set the time
    // because they didn't overlap.
    availabilityPicks: rel.isAdminCoordinator && exam.status === EXAM_DATE_COORDINATOR
      ? exam.participants.map((p) => ({ name: p.name, roles: p.roles, entries: exam.availability?.[p.key]?.entries ?? [] }))
      : [],
    pickDeadline: exam.status === EXAM_AVAILABILITY ? exam.pickDeadline ?? null : null,
    lateEntryDeadline: lateEntryOpen ? exam.lateEntry!.deadline : null,
    // Who the administrative coordinator has to call, with how to reach
    // them — only her, only while she can still enter their dates. `index`
    // (not the key) identifies them: an outside examiner's key embeds their
    // access token.
    lateParticipants: lateEntryOpen && rel.isAdminCoordinator
      ? await Promise.all(stillMissing.map(async ({ p, index }) => {
        const profile = p.uid ? (await db.collection('users').doc(p.uid).get()).data() ?? {} : {};
        const phone = p.uid ? (await getPrivateContact(p.uid, profile)).phoneNumber : null;
        return { index, name: p.name, roles: p.roles, email: (p.email ?? profile.email ?? null) as string | null, phone };
      }))
      : [],
    // Left out of the match after the coordinator's 24h — staff only.
    excludedNames: staff ? exam.participants.filter((p) => (exam.excludedKeys ?? []).includes(p.key)).map((p) => p.name) : [],
    remainingSlots: (rel.isGradHead || rel.isProgramHead) && proposed ? exam.commonSlots.length - exam.slotIndex - 1 : null,
    rejectedSlots: (rel.isGradHead || rel.isProgramHead || rel.isAdminCoordinator) ? (exam.rejectedSlots ?? []).filter((r) => exam.commonSlots.some((s) => s.date === r.slot.date && s.from === r.slot.from && s.to === r.slot.to)) : [],
    schedule: exam.schedule ? { date: exam.schedule.date, from: exam.schedule.from, to: exam.schedule.to } : null,
    formsSubmittedCount: Object.keys(forms).length,
    examinerCount: exam.examiners.length,
    myFormSubmitted: !!myForm,
    supervisorGradeGiven,
    chairFormSubmitted: !!exam.chairFormSubmittedAt,
    mySignatureGiven,
    signedCount: Object.keys(exam.examinerSignatures ?? {}).length,
    // Examiners who haven't signed: the administrative coordinator gets how
    // to reach them; other staff only the names.
    unsignedExaminers: rel.isAdminCoordinator
      ? unsigned.map((u) => ({ name: u.name, email: u.email, phone: u.phone, institution: u.institution, external: u.external, alertedAt: u.alertedAt }))
      : staff ? unsigned.map((u) => ({ name: u.name, email: null, phone: null, institution: null, external: u.external, alertedAt: null })) : [],
    formOpen: formGate.open,
    gradeBreakdown,
    gradeReview: seesGrade && exam.gradeReview
      ? { decision: exam.gradeReview.decision, reason: exam.gradeReview.reason, byName: exam.gradeReview.byName, at: exam.gradeReview.at }
      : null,
    finalApproval: (seesGrade || rel.isStudent) && exam.finalApproval
      ? { byName: exam.finalApproval.byName, at: exam.finalApproval.at, note: seesGrade ? exam.finalApproval.note : '' }
      : null,
    // A student sees their own final grade once it's finally approved.
    supervisorFix,
    fixCommittee,
    myFinalGrade: rel.isStudent && exam.status === EXAM_COMPLETED && myUid ? exam.gradeBreakdown?.finalGradeByStudent?.[myUid] ?? null : null,
    rules: { examinerCount: examinerCountFor(milestone), datesPerParticipant: DATES_PER_PARTICIPANT, windowDays: AVAILABILITY_WINDOW_DAYS, minExamMinutes: MIN_EXAM_MINUTES, minPassingFinalGrade: MIN_PASSING_FINAL_GRADE },
  };
}

// ─── GET /api/thesis-exam/mine ───────────────────────────────────────────────
export const getMyThesisExams = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  try {
    const snap = await db.collection(THESIS_EXAMS).where('status', 'in', [...THESIS_EXAM_STATUSES]).get();
    const heads = scopeRoleCache();
    const strict = scopeRoleCache(false);
    const cards = [];
    for (const doc of snap.docs) {
      const exam = doc.data() as ThesisExamDoc;
      const msSnap = await db.collection('milestones').doc(exam.milestoneId).get();
      if (!msSnap.exists) continue;
      const m = msSnap.data()!;
      const key = `u:${uid}`;
      const participant = exam.participants.find((p) => p.key === key);
      const rel: ViewerRelation = {
        participantKey: participant ? key : null,
        isStudent: (m.studentIds ?? []).includes(uid),
        isSupervisor: m.supervisorId === uid || m.secondarySupervisorId === uid,
        isExaminer: exam.examiners.some((e) => e.key === key),
        isCommittee: (exam.committeeMemberIds ?? []).includes(uid),
        isGradHead: (await heads('grad_school_head', exam.scope)).includes(uid),
        isProgramHead: (await heads('program_head', exam.scope)).includes(uid),
        isAdminCoordinator: (await heads('administrative_secretary', exam.scope)).includes(uid),
      };
      if (!Object.entries(rel).some(([k, v]) => k !== 'participantKey' && v) && !rel.participantKey) continue;
      // The head/coordinator lists above include system_admin (authorization
      // override). Whether the job is really THEIRS — for the alert strip
      // and Urgent Actions — is the strict list, without that override.
      const assigned = !!rel.participantKey || rel.isStudent || rel.isSupervisor || rel.isExaminer || rel.isCommittee
        || (await strict('grad_school_head', exam.scope)).includes(uid)
        || (await strict('program_head', exam.scope)).includes(uid)
        || (await strict('administrative_secretary', exam.scope)).includes(uid);
      cards.push({ ...(await buildCard(exam, m, rel)), viaSystemAdminOnly: !assigned });
    }
    // Things waiting on me first.
    cards.sort((a, b) => Number(b.actions.length > 0) - Number(a.actions.length > 0));
    return res.status(200).json({ exams: cards });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load thesis exams.', 'טעינת בחינות התזה נכשלה.');
  }
};

// ─── GET /api/thesis-exam/:milestoneId/overview ──────────────────────────────
// Oversight view for staff who aren't necessarily participants (system_admin,
// coordinator tier in scope) plus the exam's own staff: who the examiners are
// (the milestone card's examiner-opinions panel only ever knew about outside
// examiners' access tokens, so an internal examiner was invisible there) and,
// while dates are being picked, who still owes them. Names only, never the
// dates themselves.
const OVERVIEW_COORDINATOR_ROLES = ['coordinator', 'faculty_admin', 'administrative_secretary', 'system_admin'];

export const getThesisExamOverview = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId ?? '');
  try {
    const loaded = await loadExam(milestoneId);
    if (!loaded) return res.status(200).json({ exam: null });
    const { exam, milestone } = loaded;
    const allowed =
      (hasAnyRole(req.user, OVERVIEW_COORDINATOR_ROLES) && withinCoordinatorScope(req.user, exam.scope))
      || milestone.supervisorId === uid || milestone.secondarySupervisorId === uid
      || (exam.committeeMemberIds ?? []).includes(uid)
      || (await gradSchoolHeadIds(exam.scope, true)).includes(uid)
      || (await programHeadIds(exam.scope, true)).includes(uid)
      || (await adminCoordinatorIds(exam.scope, true)).includes(uid);
    if (!allowed) return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });

    const submittedKeys = Object.keys(exam.availability ?? {});
    const picking = exam.status === EXAM_AVAILABILITY;
    return res.status(200).json({
      exam: {
        status: exam.status,
        requiredExaminers: examinerCountFor(milestone),
        // Before approval only the nomination exists; after it, the onboarded list.
        examiners: await Promise.all((exam.examiners?.length ? exam.examiners : exam.nomination?.examiners ?? []).map(async (e) => {
          // Contact details for coordinator-tier oversight (system_admin
          // included) — the outside examiner's email/institution live only
          // in the server-only exam doc and their access token.
          const seeContact = hasAnyRole(req.user, OVERVIEW_COORDINATOR_ROLES);
          const internalEmail = seeContact && e.type === 'internal' && e.uid ? ((await db.collection('users').doc(e.uid).get()).data()?.email ?? null) : null;
          return {
            name: e.name,
            type: e.type,
            institution: e.institution || null,
            email: seeContact ? (e.type === 'external' ? e.email ?? null : internalEmail) : null,
            accessEmailSent: seeContact && e.type === 'external' && 'emailSent' in e ? !!(e as { emailSent?: boolean }).emailSent : null,
          };
        })),
        examinersApproved: (exam.examiners?.length ?? 0) > 0,
        availabilityRound: exam.availabilityRound ?? 0,
        window: exam.window,
        pickDeadline: picking ? exam.pickDeadline ?? null : null,
        lateEntryDeadline: picking && exam.lateEntry ? exam.lateEntry.deadline : null,
        excludedNames: exam.participants.filter((p) => (exam.excludedKeys ?? []).includes(p.key)).map((p) => p.name),
        coordinatorTask: exam.status === EXAM_DATE_COORDINATOR ? (exam.coordinatorTask ?? 'set_date') : null,
        hoursWindow: exam.status === EXAM_DATE_COORDINATOR && exam.coordinatorTask === 'set_hours' ? exam.commonSlots[exam.slotIndex] ?? null : null,
        participants: picking
          ? exam.participants.map((p) => ({ name: p.name, roles: p.roles, submitted: submittedKeys.includes(p.key) }))
          : [],
      },
    });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the thesis exam.', 'טעינת בחינת התזה נכשלה.');
  }
};

// ─── GET /api/thesis-exam/:milestoneId/examiner-candidates ───────────────────
export const getExaminerCandidates = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  try {
    const loaded = await loadExam(String(req.params.milestoneId));
    if (!loaded) return res.status(404).json({ message: L(req, 'Thesis exam not found.', 'בחינת התזה לא נמצאה.') });
    if (![loaded.milestone.supervisorId, loaded.milestone.secondarySupervisorId].includes(uid)) {
      return res.status(403).json({ message: L(req, "Only the project's supervisor may nominate examiners.", 'רק מנחה הפרויקט רשאי/ת למנות בוחנים.') });
    }
    return res.status(200).json({ candidates: await internalExaminerCandidates(loaded.milestone) });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the examiner list.', 'טעינת רשימת הבוחנים נכשלה.');
  }
};

async function audit(req: AuthenticatedRequest, milestoneId: string, action: string, data: Record<string, unknown>) {
  const loaded = await loadExam(milestoneId).catch(() => null);
  await logAuditEvent({
    userId: req.user!.uid,
    userRole: req.user!.role,
    action: 'thesis_exam_step',
    entityType: 'milestone',
    entityId: milestoneId,
    newValue: { step: action, ...data },
  }).catch((err) => console.error('thesisExam audit failed:', err));
  if (loaded) {
    await logProjectRecordEntry({
      projectId: loaded.exam.projectId,
      type: 'thesis_exam_step',
      actorId: req.user!.uid,
      actorRole: req.user!.role,
      data: { milestoneId, step: action, ...data },
    }).catch((err) => console.error('thesisExam record entry failed:', err));
  }
}

// ─── POST /api/thesis-exam/:milestoneId/nominate ─────────────────────────────
// Body: { examiners: [{ type: 'internal', uid } | { type: 'external', name, email, institution? }] }
export const nominateExaminers = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await submitNomination(milestoneId, { uid, name: await nameOf(uid) }, req.body?.examiners);
    await audit(req, milestoneId, 'examiners_nominated', {});
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, 'Failed to submit the nomination.', 'שליחת המינוי נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/nomination-decision ──────────────────
// Body: { decision: 'approve' | 'reject', reason? }
export const decideExaminerNomination = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const decision = req.body?.decision;
  if (decision !== 'approve' && decision !== 'reject') return res.status(400).json({ message: L(req, 'Invalid decision.', 'החלטה לא תקינה.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const result = await decideNomination(milestoneId, { uid, name: await nameOf(uid) }, decision, typeof req.body?.reason === 'string' ? req.body.reason : '');
    await audit(req, milestoneId, decision === 'approve' ? 'nomination_approved' : 'nomination_rejected', {});
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to record the decision.', 'שמירת ההחלטה נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/availability ─────────────────────────
// Body: { entries: [{ date: 'YYYY-MM-DD', from: 'HH:MM', to: 'HH:MM' } × 5] }
export const submitMyAvailability = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  try {
    const result = await submitAvailability(String(req.params.milestoneId), `u:${uid}`, req.body?.entries);
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to save your dates.', 'שמירת התאריכים נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/late-entry ───────────────────────────
// Body: { participant: <index from the card's lateParticipants>, entries: [1..5] }
// The administrative coordinator enters a late participant's dates after a
// call, during the 24h after the 48h deadline.
export const enterLateDates = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const actor = { uid, name: await nameOf(uid) };
    const result = await enterLateParticipantDates(milestoneId, actor, req.body?.participant, req.body?.entries);
    await audit(req, milestoneId, 'late_dates_entered', { participant: req.body?.participant, count: Array.isArray(req.body?.entries) ? req.body.entries.length : 0 });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to save the dates.', 'שמירת התאריכים נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/date-decision ────────────────────────
// Body: { decision: 'approve' | 'reject', reason? } — the program head, then
// the grad school head (the server knows whose turn it is).
export const decideExamDate = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const decision = req.body?.decision;
  if (decision !== 'approve' && decision !== 'reject') return res.status(400).json({ message: L(req, 'Invalid decision.', 'החלטה לא תקינה.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await decideDate(milestoneId, { uid, name: await nameOf(uid) }, decision, typeof req.body?.reason === 'string' ? req.body.reason : '');
    await audit(req, milestoneId, decision === 'approve' ? 'date_approved' : 'date_rejected', {});
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, 'Failed to record the decision.', 'שמירת ההחלטה נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/coordinator-date ─────────────────────
// Body: { date: 'YYYY-MM-DD', from: 'HH:MM', to: 'HH:MM', note? } — the
// administrative coordinator, when nobody's picks overlapped (or the heads
// rejected every common time). Goes to the program head, then the grad
// school head, like a matched time.
export const setExamDateByCoordinator = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await setCoordinatorDate(milestoneId, { uid, name: await nameOf(uid) }, req.body ?? {});
    await audit(req, milestoneId, 'coordinator_set_date', { date: req.body?.date, from: req.body?.from, to: req.body?.to });
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, 'Failed to set the time.', 'קביעת המועד נכשלה.');
  }
};

// ─── GET /api/thesis-exam/:milestoneId/form ──────────────────────────────────
export const getExamForm = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const loaded = await loadExam(milestoneId);
    if (!loaded) return res.status(404).json({ message: L(req, 'Thesis exam not found.', 'בחינת התזה לא נמצאה.') });
    const { exam } = loaded;
    const key = `u:${uid}`;
    const isSupervisor = [loaded.milestone.supervisorId, loaded.milestone.secondarySupervisorId].includes(uid);
    // A supervisor who also reviews (e.g. a committee member) opens their own
    // research grade explicitly.
    if (isSupervisor && req.query.as === 'supervisor') return res.status(200).json(await buildExamFormView(milestoneId, { kind: 'supervisor' }));
    if (exam.examiners.some((e) => e.key === key)) return res.status(200).json(await buildExamFormView(milestoneId, { kind: 'examiner', key }));
    // Once every form is in: the committee, the two heads and the
    // administrative coordinator may read them.
    const reviewer = (exam.committeeMemberIds ?? []).includes(uid)
      || (await gradSchoolHeadIds(exam.scope, true)).includes(uid)
      || (await programHeadIds(exam.scope, true)).includes(uid)
      || (await adminCoordinatorIds(exam.scope, true)).includes(uid);
    if (reviewer && EXAM_FORMS_DONE_STATUSES.includes(exam.status)) return res.status(200).json(await buildExamFormView(milestoneId, { kind: 'reviewer' }));
    // The supervisor sees only their own research grade, not the examiners' forms.
    if (isSupervisor) return res.status(200).json(await buildExamFormView(milestoneId, { kind: 'supervisor' }));
    return res.status(403).json({ message: L(req, 'You do not have access to these forms.', 'אין לך גישה לטפסים אלה.') });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the form.', 'טעינת הטופס נכשלה.');
  }
};

const EXAMINERS_DONT_GRADE = {
  en: "Examiners no longer fill in grades — the exam's chairman (the supervisor) fills the form, and the examiners sign it.",
  he: 'הבוחנים אינם ממלאים עוד ציונים — יו"ר הבחינה (המנחה) ממלא את הטופס, והבוחנים חותמים עליו.',
};

// ─── POST /api/thesis-exam/:milestoneId/form ─────────────────────────────────
// Retired 2026-11-23 — examiners don't grade any more.
export const submitMyExamForm = async (req: AuthenticatedRequest, res: Response) => {
  return res.status(410).json({ message: L(req, EXAMINERS_DONT_GRADE.en, EXAMINERS_DONT_GRADE.he) });
};

// ─── POST /api/thesis-exam/:milestoneId/chair-form ───────────────────────────
// Body: { components: { research, writing, defense: 1-100 }, comments? } —
// the supervisor as the exam's chairman. Sending = the chairman's signature;
// the examiners are then emailed to sign.
export const submitMyChairExamForm = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await submitChairExamForm(milestoneId, { uid, name: await nameOf(uid) }, req.body);
    await audit(req, milestoneId, 'exam_chair_form_submitted', {});
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, 'Failed to send the form.', 'שליחת הטופס נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/sign ─────────────────────────────────
// An internal examiner signs the chairman's form from inside the app.
export const signMyExamForm = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const result = await signChairExamForm(milestoneId, `u:${uid}`, 'app');
    await audit(req, milestoneId, 'exam_form_signed_by_examiner', { allIn: result.allIn });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to sign the form.', 'החתימה על הטופס נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/supervisor-grade ─────────────────────
// Body: { research: 1-100 } — the supervisor's research grade (40%).
export const submitMySupervisorExamGrade = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await submitSupervisorExamGrade(milestoneId, { uid, name: await nameOf(uid) }, req.body);
    await audit(req, milestoneId, 'exam_supervisor_grade_submitted', {});
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, "Failed to save the supervisor's grade.", 'שמירת ציון המנחה נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/final-grade-review ───────────────────
// Body: { decision: 'approve' | 'deny', reason? } — the grad school head, on
// the computed final grade and its breakdown.
export const reviewFinalGrade = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const decision = req.body?.decision;
  if (decision !== 'approve' && decision !== 'deny') return res.status(400).json({ message: L(req, 'Invalid decision.', 'החלטה לא תקינה.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const loaded = await loadExam(milestoneId);
    if (!loaded) return res.status(404).json({ message: L(req, 'Thesis exam not found.', 'בחינת התזה לא נמצאה.') });
    if (!(await gradSchoolHeadIds(loaded.exam.scope, true)).includes(uid)) {
      return res.status(403).json({ message: L(req, 'Only the grad school head may approve the final grade.', 'רק ראש בית הספר ללימודים מתקדמים רשאי/ת לאשר את הציון הסופי.') });
    }
    const result = await reviewExamFinalGrade(milestoneId, { uid, name: await nameOf(uid) }, decision, req.body?.reason);
    await audit(req, milestoneId, decision === 'approve' ? 'final_grade_approved_by_grad_head' : 'final_grade_denied_by_grad_head', { status: result.status });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to record the decision.', 'שמירת ההחלטה נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/final-approval ───────────────────────
// Body: { note? } — the administrative coordinator's final approval; closes
// the thesis and sends the grade to Michlol.
// ─── POST /api/thesis-exam/:milestoneId/supervisor-fix ───────────────────────
// Body: { research: 1-100, note? } — after a denial, the supervisor's fixed
// research grade; goes to the committee.
export const fixSupervisorGrade = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    await submitSupervisorGradeFix(milestoneId, { uid, name: await nameOf(uid) }, req.body);
    await audit(req, milestoneId, 'supervisor_grade_fixed', { research: req.body?.research });
    return res.status(200).json({ success: true });
  } catch (err) {
    return sendError(req, res, err, 'Failed to save the fixed grade.', 'שמירת הציון המתוקן נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/fix-opinion ──────────────────────────
// Body: { result: 'approve' | 'reject', note } — a committee member (not
// the chairman) on the supervisor's fix.
export const giveFixOpinion = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const result = await submitFixOpinion(milestoneId, { uid, name: await nameOf(uid) }, req.body);
    await audit(req, milestoneId, 'grade_fix_opinion', { result: req.body?.result });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to save your opinion.', 'שמירת חוות הדעת נכשלה.');
  }
};

// ─── POST /api/thesis-exam/:milestoneId/fix-decision ─────────────────────────
// Body: { result: 'approve' | 'reject', note } — the committee chairman,
// once every member gave an opinion.
export const decideFix = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const result = await decideGradeFix(milestoneId, { uid, name: await nameOf(uid) }, req.body);
    await audit(req, milestoneId, 'grade_fix_decision', { result: req.body?.result, status: result.status });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to record the decision.', 'שמירת ההחלטה נכשלה.');
  }
};

export const giveFinalApproval = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'משתמש לא מאומת.') });
  const milestoneId = String(req.params.milestoneId);
  try {
    const loaded = await loadExam(milestoneId);
    if (!loaded) return res.status(404).json({ message: L(req, 'Thesis exam not found.', 'בחינת התזה לא נמצאה.') });
    if (!(await adminCoordinatorIds(loaded.exam.scope, true)).includes(uid)) {
      return res.status(403).json({ message: L(req, 'Only the administrative coordinator may give the final approval.', 'רק הרכז/ת המנהלי/ת רשאי/ת לתת את האישור הסופי.') });
    }
    const result = await approveExamFinalGrade(milestoneId, { uid, name: await nameOf(uid) }, req.body?.note);
    await audit(req, milestoneId, 'final_grade_final_approval', { finalGradeByStudent: result.finalGradeByStudent });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to approve the grade.', 'אישור הציון נכשל.');
  }
};

// ─── Outside examiners (public, by access token) ─────────────────────────────

async function loadTokenExam(req: Request, res: Response) {
  const token = String(req.params.token ?? '');
  if (!token) { res.status(400).json({ message: L(req, 'Missing token.', 'חסר אסימון גישה.') }); return null; }
  const tokenSnap = await db.collection('examinerTokens').doc(token).get();
  if (!tokenSnap.exists) { res.status(404).json({ message: L(req, 'Invalid or unknown token.', 'אסימון לא תקין או לא מוכר.') }); return null; }
  const tokenDoc = tokenSnap.data()!;
  if (!isOtpSessionFresh(tokenDoc)) { res.status(403).json({ message: L(req, 'Please verify your access code first.', 'יש לאמת את קוד הגישה שלך תחילה.') }); return null; }
  const loaded = tokenDoc.milestoneId ? await loadExam(tokenDoc.milestoneId) : null;
  const key = `x:${token}`;
  if (!loaded || !loaded.exam.examiners.some((e) => e.key === key)) {
    // Not a thesis-exam invitation — the page simply doesn't show this part.
    res.status(200).json({ exam: null });
    return null;
  }
  return { token, key, tokenDoc, ...loaded };
}

/** GET /api/examiner-access/:token/thesis-exam */
export const getExternalThesisExam = async (req: Request, res: Response) => {
  try {
    const loaded = await loadTokenExam(req, res);
    if (!loaded) return;
    const card = await buildCard(loaded.exam, loaded.milestone, {
      participantKey: loaded.exam.participants.some((p) => p.key === loaded.key) ? loaded.key : null,
      isStudent: false, isSupervisor: false, isExaminer: true, isCommittee: false, isGradHead: false, isProgramHead: false, isAdminCoordinator: false,
    });
    // An outside examiner doesn't need the staff-only lists.
    return res.status(200).json({ exam: { ...card, pendingParticipants: [], examinerNames: [] } });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the thesis exam.', 'טעינת בחינת התזה נכשלה.');
  }
};

/** POST /api/examiner-access/:token/thesis-exam/availability */
export const submitExternalAvailability = async (req: Request, res: Response) => {
  try {
    const loaded = await loadTokenExam(req, res);
    if (!loaded) return;
    const result = await submitAvailability(loaded.exam.milestoneId, loaded.key, req.body?.entries);
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to save your dates.', 'שמירת התאריכים נכשלה.');
  }
};

/** GET /api/examiner-access/:token/thesis-exam/form */
export const getExternalExamForm = async (req: Request, res: Response) => {
  try {
    const loaded = await loadTokenExam(req, res);
    if (!loaded) return;
    return res.status(200).json(await buildExamFormView(loaded.exam.milestoneId, { kind: 'examiner', key: loaded.key }));
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the form.', 'טעינת הטופס נכשלה.');
  }
};

/** POST /api/examiner-access/:token/thesis-exam/form — retired 2026-11-23. */
export const submitExternalExamForm = async (req: Request, res: Response) => {
  return res.status(410).json({ message: L(req, EXAMINERS_DONT_GRADE.en, EXAMINERS_DONT_GRADE.he) });
};

/** POST /api/examiner-access/:token/thesis-exam/sign — an outside examiner
 *  signs from their access page. */
export const signExternalExamForm = async (req: Request, res: Response) => {
  try {
    const loaded = await loadTokenExam(req, res);
    if (!loaded) return;
    const result = await signChairExamForm(loaded.exam.milestoneId, loaded.key, 'access_page');
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to sign the form.', 'החתימה על הטופס נכשלה.');
  }
};

// ─── The emailed sign link (public; the token is the credential) ────────────
// GET shows the form, POST signs — a GET never signs, so a mail scanner that
// opens the link can't sign on the examiner's behalf.

/** GET /api/examiner-access/exam-sign/:signToken */
export const getExamSignPage = async (req: Request, res: Response) => {
  try {
    const target = await resolveSignToken(String(req.params.signToken ?? ''));
    if (!target) return res.status(404).json({ message: L(req, 'This signing link is invalid.', 'קישור החתימה אינו תקין.') });
    const view = await buildExamFormView(target.milestoneId, { kind: 'examiner', key: target.key });
    const loaded = await loadExam(target.milestoneId);
    const examinerName = loaded?.exam.examiners.find((e) => e.key === target.key)?.name ?? '';
    return res.status(200).json({ examinerName, view });
  } catch (err) {
    return sendError(req, res, err, 'Failed to load the form.', 'טעינת הטופס נכשלה.');
  }
};

/** POST /api/examiner-access/exam-sign/:signToken */
export const signExamByLink = async (req: Request, res: Response) => {
  try {
    const target = await resolveSignToken(String(req.params.signToken ?? ''));
    if (!target) return res.status(404).json({ message: L(req, 'This signing link is invalid.', 'קישור החתימה אינו תקין.') });
    const result = await signChairExamForm(target.milestoneId, target.key, 'email');
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return sendError(req, res, err, 'Failed to sign the form.', 'החתימה על הטופס נכשלה.');
  }
};
