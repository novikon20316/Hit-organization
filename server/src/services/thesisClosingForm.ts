// src/services/thesisClosingForm.ts
//
// "טופס מעקב בסיום תזה" — the Electrical M.Sc. thesis closing form
// (faculty's Word form "טופס סיכום וסגירת עבודת תזה"). Filled by the thesis
// supervisor only, and only once the thesis's final grade got its final
// approval: the defense milestone's gradeApproved, which for this template
// is given by the administrative coordinator (finalGradeSignoffRole
// 'administrative_secretary', see addElectricalThesisExaminerOpinionForm.ts).
//
// Auto-filled, read-only: student, supervisor(s), thesis title, the final
// approval date, the defense examiners with the institution staff entered
// when inviting them, and the final grade. Everything else is the
// supervisor's. On submit the form is signed with the same HMAC signature
// the evaluation forms use (evaluationSignature.ts) over the auto-filled
// values AND the answers, then locked; the faculty's administrative
// coordinator is notified.
//
// Stored server-only in thesisClosingForms/{projectId} (firestore.rules has
// no rule for it, so every client read is denied; the API is the only way in).

import { db } from '../config/firebase.js';
import { WEBSITE_URL } from '../config/links.js';
import { notifyUser } from './notify.js';
import { resolveStaffForScope, withinCoordinatorScope, type ResourceScope } from './scopeAuthorization.js';
import { signEvaluation, verifyEvaluationSignature, type EvaluationSignature } from './evaluationSignature.js';
import { deriveProcessType } from './workflowTemplates.js';
import { hasAnyRole, type AuthenticatedRequest } from '../middleware/auth.js';

export const THESIS_CLOSING_COLLECTION = 'thesisClosingForms';
const FACULTY_ID = 'electrical';
const MAJOR = 'electrical_engineering';
/** Internal examiners are staff of this institution — no institution is
 *  entered for them when they're invited. */
export const OWN_INSTITUTION_HE = 'מכון טכנולוגי חולון (HIT)';

export const PUBLICATION_OUTCOMES = ['published', 'accepted', 'under_review', 'other_output', 'none'] as const;
export type PublicationOutcome = (typeof PUBLICATION_OUTCOMES)[number];

const MAX_SHORT = 500;
const MAX_LONG = 5000;
const MAX_WORK_STEPS = 20;

export interface ThesisClosingAutoFill {
  studentNames: string[];
  supervisorNames: string[];
  thesisTitle: string;
  /** ISO — when the final grade got its final approval. */
  completionDate: string | null;
  /** "{name} - {institution}" per defense examiner. */
  examiners: Array<{ name: string; institution: string }>;
  finalGrade: number | null;
}

export interface ThesisClosingAnswers {
  workSteps: string[];
  publicationOutcomes: PublicationOutcome[];
  articleTitle: string;
  journalOrConference: string;
  publicationStatus: string;
  otherOutputs: string;
  generalImpression: string;
  confirmed: boolean;
}

type ProjectData = FirebaseFirestore.DocumentData;

/** Project is an Electrical M.Sc. thesis (not the M.Sc. project course, not B.Sc.). */
export function isElectricalThesisProject(project: ProjectData | undefined | null): boolean {
  if (!project || project.isArchived) return false;
  if (project.facultyId !== FACULTY_ID) return false;
  if (project.major && project.major !== MAJOR) return false;
  return deriveProcessType(project.degreeType, project.projectType) === 'msc_thesis';
}

export const ELECTRICAL_THESIS_SCOPE: ResourceScope = { facultyId: FACULTY_ID, major: MAJOR, degreeLevel: 'masters', processType: 'thesis' };

/** True when only "לא" is ticked — the publication fields are then skipped. */
export function publicationSkipped(outcomes: PublicationOutcome[]): boolean {
  return outcomes.length === 1 && outcomes[0] === 'none';
}

const iso = (ts: any): string | null => ts?.toDate?.()?.toISOString?.() ?? (typeof ts === 'string' ? ts : null);

async function displayName(uid: string | null | undefined): Promise<string | null> {
  if (!uid) return null;
  const u = (await db.collection('users').doc(uid).get()).data();
  return u?.displayName || u?.displayNameHe || u?.displayNameEn || null;
}

/** The project's defense milestone whose final grade was approved (newest
 *  approval if, unusually, there's more than one), or null. */
export async function approvedDefenseOf(projectId: string): Promise<{ id: string; data: FirebaseFirestore.DocumentData } | null> {
  const snap = await db.collection('milestones').where('projectId', '==', projectId).get();
  const approved = snap.docs
    .filter((d) => d.data().type === 'defense' && d.data().gradeApproved === true)
    .sort((a, b) => (b.data().gradeApprovedAt?.toMillis?.() ?? 0) - (a.data().gradeApprovedAt?.toMillis?.() ?? 0));
  const first = approved[0];
  return first ? { id: first.id, data: first.data() } : null;
}

/** Defense examiners with their institution — defensePanel first (internal
 *  uid / external examinerTokens id), falling back to examinerIds plus the
 *  milestone's own external examiner tokens for older milestones. */
async function defenseExaminers(defenseId: string, defense: FirebaseFirestore.DocumentData): Promise<Array<{ name: string; institution: string }>> {
  const out: Array<{ name: string; institution: string }> = [];
  const seen = new Set<string>();

  const external = async (tokenId: string, fallbackName: string) => {
    if (seen.has(`external:${tokenId}`)) return;
    seen.add(`external:${tokenId}`);
    const t = (await db.collection('examinerTokens').doc(tokenId).get()).data();
    if (t?.status === 'declined') return;
    out.push({ name: t?.examinerName || fallbackName || '—', institution: (t?.examinerInstitution ?? '').trim() });
  };
  const internal = async (uid: string, fallbackName: string) => {
    if (seen.has(`internal:${uid}`)) return;
    seen.add(`internal:${uid}`);
    out.push({ name: (await displayName(uid)) || fallbackName || '—', institution: OWN_INSTITUTION_HE });
  };

  const panel: Array<{ type?: string; ref?: string; displayName?: string }> = Array.isArray(defense.defensePanel) ? defense.defensePanel : [];
  if (panel.length > 0) {
    for (const p of panel) {
      if (!p.ref) continue;
      if (p.type === 'external') await external(p.ref, p.displayName ?? '');
      else await internal(p.ref, p.displayName ?? '');
    }
    return out;
  }
  for (const uid of (defense.examinerIds ?? []) as string[]) await internal(uid, '');
  const tokens = await db.collection('examinerTokens').where('milestoneId', '==', defenseId).get();
  for (const t of tokens.docs) await external(t.id, '');
  return out;
}

export async function buildAutoFill(project: ProjectData, defenseId: string, defense: FirebaseFirestore.DocumentData): Promise<ThesisClosingAutoFill> {
  const studentIds: string[] = project.enrolledStudentIds ?? defense.studentIds ?? [];
  const supervisorIds = [project.supervisorId, project.secondarySupervisorId].filter(Boolean) as string[];
  const [studentNames, supervisorNames, examiners] = await Promise.all([
    Promise.all(studentIds.map(displayName)),
    Promise.all(supervisorIds.map(displayName)),
    defenseExaminers(defenseId, defense),
  ]);
  const firstStudent = studentIds[0];
  const finalGrade = (firstStudent ? defense.finalGradeByStudent?.[firstStudent] : undefined) ?? defense.finalGrade ?? null;
  return {
    studentNames: studentNames.filter((n): n is string => !!n),
    supervisorNames: supervisorNames.filter((n): n is string => !!n),
    thesisTitle: project.titleHe || project.titleEn || '',
    completionDate: iso(defense.gradeApprovedAt),
    examiners,
    finalGrade: typeof finalGrade === 'number' ? finalGrade : null,
  };
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Validates the supervisor's answers. Returns the cleaned answers, or a
 *  Hebrew/English error naming the missing field. */
export function validateAnswers(body: any): { ok: true; answers: ThesisClosingAnswers } | { ok: false; he: string; en: string } {
  const workSteps = (Array.isArray(body?.workSteps) ? body.workSteps : [])
    .map((s: unknown) => str(s, MAX_LONG))
    .filter((s: string) => s.length > 0)
    .slice(0, MAX_WORK_STEPS);
  if (workSteps.length === 0) return { ok: false, he: 'יש למלא לפחות נקודה אחת בתיאור מהלך העבודה.', en: 'Describe the course of the work in at least one point.' };

  const rawOutcomes: unknown[] = Array.isArray(body?.publicationOutcomes) ? body.publicationOutcomes : [];
  const publicationOutcomes = PUBLICATION_OUTCOMES.filter((o) => rawOutcomes.includes(o));
  if (publicationOutcomes.length === 0) return { ok: false, he: 'יש לסמן לפחות תשובה אחת לשאלת הפרסום המדעי.', en: 'Tick at least one answer to the publication question.' };

  const skipped = publicationSkipped(publicationOutcomes);
  const articleTitle = skipped ? '' : str(body?.articleTitle, MAX_SHORT);
  const journalOrConference = skipped ? '' : str(body?.journalOrConference, MAX_SHORT);
  const publicationStatus = skipped ? '' : str(body?.publicationStatus, MAX_SHORT);
  const otherOutputs = skipped ? '' : str(body?.otherOutputs, MAX_LONG);
  if (!skipped) {
    if (!articleTitle) return { ok: false, he: 'יש למלא את שם המאמר.', en: 'Enter the article title.' };
    if (!journalOrConference) return { ok: false, he: 'יש למלא את שם כתב העת / הכנס.', en: 'Enter the journal / conference.' };
    if (!publicationStatus) return { ok: false, he: 'יש למלא את סטטוס הפרסום.', en: 'Enter the publication status.' };
  }

  const generalImpression = str(body?.generalImpression, MAX_LONG);
  if (!generalImpression) return { ok: false, he: 'יש למלא את ההתרשמות הכללית מעבודת התזה.', en: 'Enter your general impression of the thesis.' };
  if (body?.confirmed !== true) return { ok: false, he: 'יש לאשר שהפרטים בטופס משקפים את עבודת התזה ואת תוצריה.', en: 'Confirm that the details reflect the thesis and its outputs.' };

  return {
    ok: true,
    answers: { workSteps, publicationOutcomes, articleTitle, journalOrConference, publicationStatus, otherOutputs, generalImpression, confirmed: true },
  };
}

export type ViewerRole = 'supervisor' | 'staff';

/** Who's asking: the project's (primary or secondary) supervisor, read-only
 *  staff (administrative coordinator in scope, system admin), or nobody. */
export function viewerRoleFor(user: AuthenticatedRequest['user'], project: ProjectData): ViewerRole | null {
  if (!user) return null;
  if (project.supervisorId === user.uid || project.secondarySupervisorId === user.uid) return 'supervisor';
  if (hasAnyRole(user, ['system_admin'])) return 'staff';
  if (hasAnyRole(user, ['administrative_secretary']) && withinCoordinatorScope(user, {
    facultyId: project.facultyId ?? '',
    ...(project.major ? { major: project.major } : {}),
    degreeLevel: 'masters',
    processType: 'thesis',
  })) return 'staff';
  return null;
}

export function signedPayloadOf(autoFill: ThesisClosingAutoFill, answers: ThesisClosingAnswers): Record<string, unknown> {
  return { form: 'thesis_closing_v1', autoFill, answers };
}

export async function signThesisClosingForm(params: {
  defenseId: string;
  signerUid: string;
  facultyId: string;
  autoFill: ThesisClosingAutoFill;
  answers: ThesisClosingAnswers;
}): Promise<EvaluationSignature> {
  const signer = (await db.collection('users').doc(params.signerUid).get()).data() ?? {};
  return signEvaluation({
    milestoneId: params.defenseId,
    signerUid: params.signerUid,
    signerName: signer.displayName || signer.displayNameHe || params.signerUid,
    role: 'supervisor',
    positionHe: 'מנחה התזה — טופס מעקב בסיום תזה',
    positionEn: 'Thesis supervisor — thesis closing form',
    facultyId: signer.facultyId && signer.facultyId !== 'all' ? signer.facultyId : params.facultyId,
    scores: signedPayloadOf(params.autoFill, params.answers),
  });
}

export async function signatureValid(doc: FirebaseFirestore.DocumentData): Promise<boolean> {
  try {
    return await verifyEvaluationSignature(doc.defenseMilestoneId, doc.signature, signedPayloadOf(doc.autoFill, doc.answers));
  } catch {
    return false;
  }
}

export function formLink(projectId: string): string {
  return `${WEBSITE_URL}/thesis-closing-form?projectId=${encodeURIComponent(projectId)}`;
}

/** Tells the faculty's administrative coordinator(s) a form was submitted.
 *  Best-effort: a failure never undoes the submission. */
export async function notifyThesisClosingSubmitted(projectId: string, project: ProjectData, supervisorName: string, studentNames: string[]): Promise<void> {
  try {
    const supervisorIds = [project.supervisorId, project.secondarySupervisorId].filter(Boolean) as string[];
    const recipients = await resolveStaffForScope('administrative_secretary', {
      facultyId: project.facultyId ?? FACULTY_ID,
      ...(project.major ? { major: project.major } : {}),
      degreeLevel: 'masters',
      processType: 'thesis',
    }, supervisorIds, [], false);
    const student = studentNames.join(', ');
    const title = project.titleHe || project.titleEn || '';
    const link = formLink(projectId);
    await Promise.all(recipients.map((recipientId) => notifyUser({
      recipientId,
      type: 'general',
      titleHe: '📄 טופס מעקב בסיום תזה הוגש',
      titleEn: '📄 Thesis closing form submitted',
      bodyHe: `${supervisorName} מילא/ה וחתם/ה על טופס המעקב בסיום התזה של ${student} ("${title}").`,
      bodyEn: `${supervisorName} filled in and signed the thesis closing form for ${student} ("${title}").`,
      relatedProjectId: projectId,
      targetScreen: 'thesis_closing_form',
      // Plain text — the email escapes it; the "view" link is added from
      // targetScreen (notificationLinks.ts), and this one names the form.
      emailData: {
        message: {
          he: `${supervisorName} מילא/ה וחתם/ה על טופס המעקב בסיום התזה של ${student} ("${title}"). לצפייה בטופס: ${link}`,
          en: `${supervisorName} filled in and signed the thesis closing form for ${student} ("${title}"). View it here: ${link}`,
        },
      },
      channels: { inApp: true, email: true, push: true, sms: false, whatsapp: false },
    })));
  } catch (err) {
    console.error(`notifyThesisClosingSubmitted: failed for project ${projectId}:`, err);
  }
}
