// src/services/proposalApprovalForm.ts
//
// "טופס אישור הצעת מחקר לתואר שני עם תיזה" — the Electrical M.Sc. thesis
// milestone "אישור סופי של הצעת המחקר" (added after "הצעת מחקר" by
// addElectricalProposalApprovalMilestone.ts). The student only clicks send
// (submissionRequirement 'none'); then the milestone's chain
// supervisor → program_head → grad_school_head (all 'approve') each fill
// their own section of the form and sign it:
//
//   supervisor        — rank + affiliation (typed; affiliation pre-filled
//                       with HIT), the same for the co-supervisor if there
//                       is one (the co-supervisor never signs), and the
//                       statement "הנני מסכים כי הצעת מחקר זו תבוצע בהדרכתי".
//   program_head      — optional "ההצעה תוקנה לאור הערות הבודקים" checkbox.
//   grad_school_head  — optional comments.
//
// Everything else is auto-filled (student name split into first/last, ID
// number, academic unit, thesis titles, work type "מחקר (תזה)", supervisor
// names). The date at the top is the grad school head's signing date.
//
// Each signature is the HMAC signature of evaluationSignature.ts over the
// auto-filled values and every section up to and including the signer's own,
// so a later edit to anything a signer approved shows as an invalid
// signature. A head who rejects sends the form back to the supervisor (the
// chain's rejectTo); when the supervisor signs again, every later section is
// cleared, so the heads sign the corrected form afresh.
//
// Stored server-only in proposalApprovalForms/{milestoneId} (firestore.rules
// has no rule for it, so every client read is denied) — staff only, never
// the student. The chain itself still runs through coordinatorController.ts's
// approveChainMilestone / rejectChainMilestone, which call into here.

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { WEBSITE_URL } from '../config/links.js';
import { facultyName } from './studentProgress.js';
import { signEvaluation, verifyEvaluationSignature, type EvaluationSignature } from './evaluationSignature.js';
import { authorizeStageActor } from './milestoneRouting.js';
import { resolveMilestoneScope, withinCoordinatorScope, type ResourceScope } from './scopeAuthorization.js';
import { hasAnyRole, type AuthenticatedRequest } from '../middleware/auth.js';
import type { ChainStage } from './workflowTemplates.js';

/** Value of WorkflowMilestoneSpec.signedForm / milestone.signedForm. */
export const PROPOSAL_APPROVAL_FORM = 'ee_proposal_approval';
export const PROPOSAL_APPROVAL_COLLECTION = 'proposalApprovalForms';
export const OWN_INSTITUTION_HE = 'מכון טכנולוגי חולון (HIT)';

export const SECTION_ROLES = ['supervisor', 'program_head', 'grad_school_head'] as const;
export type SectionRole = (typeof SECTION_ROLES)[number];

const MAX_SHORT = 200;
const MAX_LONG = 3000;

export interface ProposalApprovalAutoFill {
  studentFirstName: string;
  studentLastName: string;
  studentIdNumber: string;
  academicUnitHe: string;
  titleHe: string;
  titleEn: string;
  /** Always 'thesis' — this form is only on the thesis track. */
  workType: 'thesis';
  supervisorName: string;
  /** null when the project has no co-supervisor. */
  coSupervisorName: string | null;
}

export interface SupervisorSection {
  rank: string;
  affiliation: string;
  coSupervisorRank: string;
  coSupervisorAffiliation: string;
  agreed: true;
}
export interface ProgramHeadSection {
  revisedPerReviewers: boolean;
}
export interface GradSchoolHeadSection {
  comments: string;
}
export type SectionAnswers = SupervisorSection | ProgramHeadSection | GradSchoolHeadSection;

export interface StoredSection {
  answers: SectionAnswers;
  signature: EvaluationSignature;
}

export interface ProposalApprovalFormDoc {
  milestoneId: string;
  projectId: string;
  facultyId: string;
  major: string | null;
  autoFill: ProposalApprovalAutoFill;
  sections: Partial<Record<SectionRole, StoredSection>>;
  /** Set when a head sent the form back to the supervisor; cleared when the
   *  supervisor signs again. */
  lastReturn?: { byRole: SectionRole; byName: string; reason: string; at: string } | null;
}

export function isProposalApprovalMilestone(milestone: FirebaseFirestore.DocumentData | undefined | null): boolean {
  return milestone?.signedForm === PROPOSAL_APPROVAL_FORM;
}

export function isSectionRole(role: string): role is SectionRole {
  return (SECTION_ROLES as readonly string[]).includes(role);
}

const POSITION: Record<SectionRole, { he: string; en: string }> = {
  supervisor: { he: 'מנחה אחראי/ת — טופס אישור הצעת מחקר', en: 'Responsible supervisor — research proposal approval form' },
  program_head: { he: 'יו"ר התכנית הפקולטית לתואר שני — טופס אישור הצעת מחקר', en: "Faculty master's program chair — research proposal approval form" },
  grad_school_head: { he: 'ראש ביה"ס ללימודי מוסמכים — טופס אישור הצעת מחקר', en: 'Head of the graduate school — research proposal approval form' },
};

async function userDoc(uid: string | null | undefined): Promise<FirebaseFirestore.DocumentData | null> {
  if (!uid) return null;
  return (await db.collection('users').doc(uid).get()).data() ?? null;
}

const nameOf = (u: FirebaseFirestore.DocumentData | null): string =>
  (u?.displayNameHe || u?.displayName || u?.displayNameEn || '').trim();

/** First word = first name, the rest = last name (the user chose this split;
 *  the system stores one full-name field). */
export function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: '', last: '' };
  return { first: parts[0]!, last: parts.slice(1).join(' ') };
}

export async function buildAutoFill(milestone: FirebaseFirestore.DocumentData): Promise<ProposalApprovalAutoFill> {
  const project = (await db.collection('projects').doc(milestone.projectId).get()).data() ?? {};
  const studentId: string | undefined = (project.enrolledStudentIds ?? milestone.studentIds ?? [])[0];
  const supervisorId: string | undefined = project.supervisorId ?? milestone.supervisorId;
  const coSupervisorId: string | undefined = project.secondarySupervisorId ?? milestone.secondarySupervisorId;
  const [student, supervisor, coSupervisor] = await Promise.all([userDoc(studentId), userDoc(supervisorId), userDoc(coSupervisorId)]);
  const { first, last } = splitName(nameOf(student));
  return {
    studentFirstName: first,
    studentLastName: last,
    studentIdNumber: String(student?.studentId ?? '').trim(),
    academicUnitHe: facultyName(project.facultyId ?? milestone.facultyId ?? '').he,
    titleHe: String(project.titleHe ?? '').trim(),
    titleEn: String(project.titleEn ?? '').trim(),
    workType: 'thesis',
    supervisorName: nameOf(supervisor),
    coSupervisorName: coSupervisorId ? nameOf(coSupervisor) || null : null,
  };
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

type Validated = { ok: true; answers: SectionAnswers } | { ok: false; he: string; en: string };

/** Validates one signer's section. `hasCoSupervisor` only matters for the
 *  supervisor section. */
export function validateSection(role: SectionRole, body: any, hasCoSupervisor: boolean): Validated {
  if (!body || typeof body !== 'object') {
    return { ok: false, he: 'יש למלא את הטופס לפני החתימה.', en: 'Fill in the form before signing.' };
  }
  if (role === 'supervisor') {
    const rank = str(body.rank, MAX_SHORT);
    const affiliation = str(body.affiliation, MAX_SHORT);
    if (!rank) return { ok: false, he: 'יש למלא את הדרגה של המנחה.', en: "Enter the supervisor's rank." };
    if (!affiliation) return { ok: false, he: 'יש למלא את ההשתייכות של המנחה.', en: "Enter the supervisor's affiliation." };
    if (body.agreed !== true) return { ok: false, he: 'יש לאשר את הצהרת המנחה.', en: "Confirm the supervisor's statement." };
    return {
      ok: true,
      answers: {
        rank,
        affiliation,
        coSupervisorRank: hasCoSupervisor ? str(body.coSupervisorRank, MAX_SHORT) : '',
        coSupervisorAffiliation: hasCoSupervisor ? str(body.coSupervisorAffiliation, MAX_SHORT) : '',
        agreed: true,
      },
    };
  }
  if (role === 'program_head') return { ok: true, answers: { revisedPerReviewers: body.revisedPerReviewers === true } };
  return { ok: true, answers: { comments: str(body.comments, MAX_LONG) } };
}

/** What a signer at `role` signs: the auto-fill plus every section up to and
 *  including their own. */
function signedPayloadOf(role: SectionRole, autoFill: ProposalApprovalAutoFill, answersByRole: Partial<Record<SectionRole, SectionAnswers>>): Record<string, unknown> {
  const upTo = SECTION_ROLES.slice(0, SECTION_ROLES.indexOf(role) + 1);
  const sections: Record<string, unknown> = {};
  for (const r of upTo) sections[r] = answersByRole[r] ?? null;
  return { form: 'ee_proposal_approval_v1', autoFill, sections };
}

export async function readForm(milestoneId: string): Promise<ProposalApprovalFormDoc | null> {
  return ((await db.collection(PROPOSAL_APPROVAL_COLLECTION).doc(milestoneId).get()).data() as ProposalApprovalFormDoc | undefined) ?? null;
}

/**
 * Validates and signs one section — called by approveChainMilestone BEFORE
 * its transaction (the HMAC key's first fetch runs its own transaction, which
 * can't nest). Returns the full doc to write, or an error. The chain's own
 * stage check in that transaction serializes signers, so the form read here
 * can't change under us: every earlier section belongs to a stage already
 * passed, and later sections are cleared below.
 */
export async function prepareSignedSection(params: {
  milestoneId: string;
  milestone: FirebaseFirestore.DocumentData;
  role: SectionRole;
  signerUid: string;
  body: unknown;
}): Promise<{ ok: true; doc: ProposalApprovalFormDoc; signature: EvaluationSignature } | { ok: false; he: string; en: string }> {
  const { milestoneId, milestone, role, signerUid } = params;
  const existing = await readForm(milestoneId);

  let autoFill: ProposalApprovalAutoFill;
  let sections: Partial<Record<SectionRole, StoredSection>>;
  if (role === 'supervisor') {
    // A (re-)signing supervisor starts the form over: fresh auto-fill, and
    // the heads must sign the corrected form again.
    autoFill = await buildAutoFill(milestone);
    sections = {};
  } else {
    if (!existing?.sections?.supervisor) {
      return { ok: false, he: 'המנחה טרם חתם/ה על הטופס.', en: 'The supervisor has not signed the form yet.' };
    }
    if (role === 'grad_school_head' && !existing.sections.program_head) {
      return { ok: false, he: 'יו"ר התכנית טרם חתם/ה על הטופס.', en: 'The program chair has not signed the form yet.' };
    }
    autoFill = existing.autoFill;
    sections = { ...existing.sections };
    // Anything after this signer is void once they sign again.
    for (const later of SECTION_ROLES.slice(SECTION_ROLES.indexOf(role) + 1)) delete sections[later];
  }

  const validated = validateSection(role, params.body, !!autoFill.coSupervisorName);
  if (!validated.ok) return validated;

  const answersByRole: Partial<Record<SectionRole, SectionAnswers>> = {};
  for (const r of SECTION_ROLES) if (sections[r]) answersByRole[r] = sections[r]!.answers;
  answersByRole[role] = validated.answers;

  const signer = (await userDoc(signerUid)) ?? {};
  const facultyId = milestone.facultyId || 'electrical';
  const signature = await signEvaluation({
    milestoneId,
    signerUid,
    signerName: signer.displayName || signer.displayNameHe || signerUid,
    role,
    positionHe: POSITION[role].he,
    positionEn: POSITION[role].en,
    facultyId: signer.facultyId && signer.facultyId !== 'all' ? signer.facultyId : facultyId,
    scores: signedPayloadOf(role, autoFill, answersByRole),
  });
  sections[role] = { answers: validated.answers, signature };

  const project = (await db.collection('projects').doc(milestone.projectId).get()).data() ?? {};
  return {
    ok: true,
    signature,
    doc: {
      milestoneId,
      projectId: milestone.projectId,
      facultyId,
      major: project.major ?? null,
      autoFill,
      sections,
      lastReturn: role === 'supervisor' ? null : existing?.lastReturn ?? null,
    },
  };
}

export function formRef(milestoneId: string) {
  return db.collection(PROPOSAL_APPROVAL_COLLECTION).doc(milestoneId);
}

/** Every section's signature checked against what's stored now. */
export async function sectionValidity(doc: ProposalApprovalFormDoc): Promise<Partial<Record<SectionRole, boolean>>> {
  const answersByRole: Partial<Record<SectionRole, SectionAnswers>> = {};
  for (const r of SECTION_ROLES) if (doc.sections?.[r]) answersByRole[r] = doc.sections[r]!.answers;
  const out: Partial<Record<SectionRole, boolean>> = {};
  for (const r of SECTION_ROLES) {
    const s = doc.sections?.[r];
    if (!s) continue;
    try {
      out[r] = await verifyEvaluationSignature(doc.milestoneId, s.signature, signedPayloadOf(r, doc.autoFill, answersByRole));
    } catch {
      out[r] = false;
    }
  }
  return out;
}

/** Called by rejectChainMilestone after a head sent the form back to the
 *  supervisor stage. That reroute already notifies the supervisor with the
 *  reason; this keeps it on the form too. Best-effort. */
export async function recordReturnToSupervisor(params: {
  milestoneId: string;
  byRole: SectionRole;
  byName: string;
  reason: string;
}): Promise<void> {
  const { milestoneId, byRole, byName, reason } = params;
  try {
    await formRef(milestoneId).set({
      lastReturn: { byRole, byName, reason, at: new Date().toISOString() },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (err) {
    console.error(`recordReturnToSupervisor: failed for milestone ${milestoneId}:`, err);
  }
}

export function formLink(milestoneId: string): string {
  return `${WEBSITE_URL}/proposal-approval-form?milestoneId=${encodeURIComponent(milestoneId)}`;
}

/** Who may open the form: anyone who can act on one of its chain stages
 *  (supervisor(s), program head, grad school head — system_admin included,
 *  via resolveStaffForScope), or coordinator-tier staff in scope. Never the
 *  student. Returns the viewer's resolved scope too. */
export async function canViewForm(
  user: AuthenticatedRequest['user'],
  milestoneId: string,
  milestone: FirebaseFirestore.DocumentData,
): Promise<{ allowed: boolean; resource: ResourceScope }> {
  const resource = (await resolveMilestoneScope(milestoneId)) ?? { facultyId: milestone.facultyId ?? '' };
  if (!user) return { allowed: false, resource };
  if (hasAnyRole(user, ['system_admin'])) return { allowed: true, resource };
  if (hasAnyRole(user, ['coordinator', 'administrative_secretary', 'faculty_admin']) && withinCoordinatorScope(user, resource)) {
    return { allowed: true, resource };
  }
  const supervisorIds = [milestone.supervisorId, milestone.secondarySupervisorId].filter(Boolean) as string[];
  const routing: ChainStage[] = milestone.routing ?? [];
  for (const stage of routing) {
    if (await authorizeStageActor(user, stage, resource, supervisorIds, milestone.examinerIds ?? [])) return { allowed: true, resource };
  }
  return { allowed: false, resource };
}
