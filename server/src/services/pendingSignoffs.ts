// src/services/pendingSignoffs.ts
//
// Cross-role "what's waiting on me to sign off" resolver — the two
// configurable sign-off tiers added alongside the milestone-routing chain
// (examinerSignoffRole/finalGradeSignoffRole, see workflowTemplates.ts) are
// only ever listed today in gradSchoolHeadController.ts's own dashboard,
// unfiltered by uid (correct there only because grad_school_head is a
// cross-faculty catch-all). This is the generic version: given any
// authenticated user, which examinerRecommendations/defense milestones are
// they specifically authorized to act on right now, reusing the exact same
// resolveStaffForScope(role, resource, ids).includes(uid) idiom every
// sign-off endpoint already uses for its own authorization check.

import { PROPOSAL_APPROVAL_FORM } from './proposalApprovalForm.js';
import { db } from '../config/firebase.js';
import { resolveStaffForScope, type AuthUser, type ResourceScope } from './scopeAuthorization.js';
import { deriveProcessType, resolveFinalGradeSignoffRole, type ChainRole, type ChainStage, type FormFieldSpec } from './workflowTemplates.js';
import { isChainDriven } from './milestoneRouting.js';
import { formAwaitingSignoffs, formSignoffLabel, formSigners, formSignoffsComplete, nextFormSignoffRole } from './formSignoffs.js';
import { urgencyFromAge } from './studentProgress.js';

export interface PendingSignoffItem {
  id: string;
  type: 'examiners' | 'final_grade' | 'chain_stage' | 'form_signature' | 'form_final_approval';
  studentName: string;
  facultyId: string;
  title: string;
  submittedAt: string;
  urgency: 'low' | 'medium' | 'high';
  /** Only meaningful for type === 'chain_stage' — the current chain stage's
   *  own id/form fields, so the caller (PendingSignoffsWidget) knows whether
   *  to collect any answers before approving. See ChainStage.formFields in
   *  workflowTemplates.ts and approveChainMilestone in
   *  coordinatorController.ts, which persists them under
   *  stageFormData[stageId]. */
  stageId?: string;
  stageFormFields?: FormFieldSpec[];
  /** Only meaningful for type === 'chain_stage' — every chain_stage item
   *  today is a research_proposal milestone's 'approve' stage (see this
   *  query's own comment above), so the widget uses this alone to know
   *  whether to require the "I've read the proposal thoroughly" checkbox
   *  before Approve/Reject — only when the acting stage is 'supervisor'.
   *  See approveChainMilestone/rejectChainMilestone's own confirmedProposalRead
   *  gate in coordinatorController.ts, which this exists to satisfy. */
  stageRole?: ChainRole;
  /** Only meaningful for 'form_signature' / 'form_final_approval' — which
   *  form to open: the per-student evaluation form or the thesis opinion form. */
  formKind?: 'evaluation' | 'opinion';
  /** Only for 'form_signature' — the line the viewer signs. */
  formRoleLabelHe?: string;
  formRoleLabelEn?: string;
  /** Only for a chain_stage whose milestone is approved by signing a form
   *  (proposalApprovalForm.ts) — the widget opens the form instead. */
  signedForm?: string;
}

const SIGNED_FORM_AWAITING = new Set(['submitted', 'supervisor_graded']);

/** Chain roles with no approve/reject queue of their own — their chain stages
 *  are only ever actionable from this widget. */
const HEAD_CHAIN_ROLES = new Set<ChainRole>(['program_head', 'grad_school_head', 'school_head', 'division_head', 'dean']);

function resourceScopeOf(project: FirebaseFirestore.DocumentData, fallbackFacultyId: string): ResourceScope {
  return {
    facultyId: project.facultyId ?? fallbackFacultyId,
    major: project.major,
    degreeLevel: project.degreeType,
    processType: project.projectType,
  };
}

export async function resolveMyPendingSignoffs(user: AuthUser): Promise<PendingSignoffItem[]> {
  const [examinerRecsSnap, defenseMilestonesSnap, researchProposalsSnap, pendingFormsSnap, approvedThesesSnap, approveStageSnap, signedFormSnap] = await Promise.all([
    db.collection('examinerRecommendations').where('status', '==', 'coordinator_approved').get(),
    db.collection('milestones').where('type', '==', 'defense').where('status', '==', 'graded').get(),
    // Chain-driven 'approve' stages on the research_proposal milestone (the
    // Electrical Engineering staff-approval chain) — kept narrow to this one
    // milestone type for now, not every chain-driven milestone in the app;
    // generalize this query if a future chain needs the same treatment.
    db.collection('milestones').where('type', '==', 'research_proposal').get(),
    // Finished forms: a grade the supervisor confirmed, or a thesis every
    // examiner approved. Their defense milestone never reaches 'graded', so
    // the final_grade query above can't see them.
    db.collection('milestones').where('gradeOverride.status', '==', 'pending').get(),
    db.collection('milestones').where('opinionOutcome.result', '==', 'continue').get(),
    // Any other chain milestone parked on an 'approve' stage (statusForStage
    // → 'supervisor_graded') — e.g. the Electrical M.Sc. thesis's custom
    // "הצעת מחקר" / "דוח התזה" milestones, whose chain ends at program_head →
    // grad_school_head. Filtered below to head roles only: coordinator-tier
    // stages already have their own Pending tab on coordinator/home.
    db.collection('milestones').where('status', '==', 'supervisor_graded').get(),
    // Signed-form milestones (proposalApprovalForm.ts) — every stage of
    // theirs, the supervisor's included, is signed from the form, so they
    // are listed here whoever's turn it is.
    db.collection('milestones').where('signedForm', '==', PROPOSAL_APPROVAL_FORM).get(),
  ]);

  // Every cache below is scoped to this one call — avoids re-fetching the
  // same project doc, re-resolving the same role+resource combination, or
  // re-resolving the same template's finalGradeSignoffRole more than once
  // when many candidates share a faculty.
  const projectCache = new Map<string, FirebaseFirestore.DocumentData | null>();
  const getProject = async (projectId: string) => {
    if (projectCache.has(projectId)) return projectCache.get(projectId)!;
    const snap = await db.collection('projects').doc(projectId).get();
    const data = snap.exists ? snap.data()! : null;
    projectCache.set(projectId, data);
    return data;
  };

  const uidsCache = new Map<string, string[]>();
  const getResolvedUids = async (role: ChainRole, resource: ResourceScope, supervisorIds: string[]) => {
    // 'supervisor' resolves directly to the project's own supervisorId(s) —
    // no Firestore query, and caching it by resource alone (without
    // supervisorIds) would wrongly share one project's supervisor with
    // another's, so it's never cached.
    if (role === 'supervisor') return resolveStaffForScope(role, resource, supervisorIds);
    const key = `${role}|${resource.facultyId}|${resource.major ?? ''}|${resource.degreeLevel ?? ''}|${resource.processType ?? ''}`;
    if (uidsCache.has(key)) return uidsCache.get(key)!;
    const uids = await resolveStaffForScope(role, resource, supervisorIds);
    uidsCache.set(key, uids);
    return uids;
  };

  const signoffRoleCache = new Map<string, ChainRole>();
  const getFinalGradeSignoffRole = async (facultyId: string, processType: ReturnType<typeof deriveProcessType>, major: string | null) => {
    const key = `${facultyId}|${processType}|${major ?? ''}`;
    if (signoffRoleCache.has(key)) return signoffRoleCache.get(key)!;
    const role = await resolveFinalGradeSignoffRole(facultyId, processType, major);
    signoffRoleCache.set(key, role);
    return role;
  };

  const userNameCache = new Map<string, string>();
  const getUserName = async (uid: string) => {
    if (userNameCache.has(uid)) return userNameCache.get(uid)!;
    const snap = await db.collection('users').doc(uid).get();
    const name = snap.exists ? ((snap.data()?.displayName as string) ?? 'Unknown') : 'Unknown';
    userNameCache.set(uid, name);
    return name;
  };
  const studentNameFor = async (project: FirebaseFirestore.DocumentData | null) => {
    const ids: string[] = project?.enrolledStudentIds ?? [];
    if (ids.length === 0) return 'Unknown';
    const names = await Promise.all(ids.map(getUserName));
    return names.join(', ') || 'Unknown';
  };

  const items: PendingSignoffItem[] = [];

  for (const doc of examinerRecsSnap.docs) {
    const data = doc.data();
    const project = await getProject(data.projectId);
    if (!project) continue;
    const resource = resourceScopeOf(project, data.facultyId ?? '');
    const role: ChainRole = data.signoffRole ?? 'grad_school_head';
    const supervisorIds = [project.supervisorId].filter(Boolean);
    const uids = await getResolvedUids(role, resource, supervisorIds);
    if (!uids.includes(user.uid)) continue;

    items.push({
      id: doc.id,
      type: 'examiners',
      studentName: await studentNameFor(project),
      facultyId: resource.facultyId,
      title: data.projectTitleHe || data.projectTitleEn || project.titleHe || project.titleEn || '',
      submittedAt: data.createdAt?.toDate?.()?.toISOString?.() ?? '',
      urgency: urgencyFromAge(data.createdAt),
    });
  }

  for (const doc of defenseMilestonesSnap.docs) {
    const data = doc.data();
    if (data.finalGrade == null || data.gradeApproved) continue;
    const project = await getProject(data.projectId);
    if (!project) continue;
    const resource = resourceScopeOf(project, data.facultyId ?? '');
    const processType = deriveProcessType(project.degreeType, project.projectType);
    const role = await getFinalGradeSignoffRole(resource.facultyId, processType, project.major ?? null);
    const supervisorIds = [project.supervisorId].filter(Boolean);
    const uids = await getResolvedUids(role, resource, supervisorIds);
    if (!uids.includes(user.uid)) continue;

    items.push({
      id: doc.id,
      type: 'final_grade',
      studentName: await studentNameFor(project),
      facultyId: resource.facultyId,
      title: `${project.titleHe || project.titleEn || ''} — ${data.finalGrade}`,
      submittedAt: data.gradedAt?.toDate?.()?.toISOString?.() ?? '',
      urgency: urgencyFromAge(data.gradedAt),
    });
  }

  const otherChainDocs = approveStageSnap.docs.filter((doc) => {
    const data = doc.data();
    if (data.type === 'research_proposal') return false; // already in researchProposalsSnap
    const stage: ChainStage | undefined = (data.routing ?? [])[data.currentStageIndex ?? 0];
    if (data.signedForm) return false; // in signedFormDocs below
    return !!stage && HEAD_CHAIN_ROLES.has(stage.role);
  });
  const signedFormDocs = signedFormSnap.docs.filter((doc) => SIGNED_FORM_AWAITING.has(doc.data().status));
  for (const doc of [...researchProposalsSnap.docs, ...otherChainDocs, ...signedFormDocs]) {
    const data = doc.data();
    if (!isChainDriven(data)) continue;
    // A finished chain's currentStageIndex is left pointing at its own last
    // ('approve') stage forever — nothing advances it further once there's
    // no landedStage to move to (see approveChainMilestone in
    // coordinatorController.ts). Without this check, an already-finalized
    // proposal looked identical to a genuinely-pending one to everything
    // below, so it never left this list: the widget kept re-offering it,
    // Approve kept silently re-finalizing it as a no-op, forever.
    if (data.status === 'coordinator_approved') continue;
    const routing: ChainStage[] = data.routing ?? [];
    const stage = routing[data.currentStageIndex ?? 0];
    if (!stage || stage.action !== 'approve' || stage.role === 'committee') continue;
    const project = await getProject(data.projectId);
    if (!project) continue;
    const resource = resourceScopeOf(project, data.facultyId ?? '');
    const supervisorIds = [project.supervisorId].filter(Boolean);
    const uids = await getResolvedUids(stage.role as ChainRole, resource, supervisorIds);
    if (!uids.includes(user.uid)) continue;

    items.push({
      id: doc.id,
      type: 'chain_stage',
      studentName: await studentNameFor(project),
      facultyId: resource.facultyId,
      title: data.nameHe || data.nameEn || project.titleHe || project.titleEn || '',
      submittedAt: data.stageEnteredAt?.toDate?.()?.toISOString?.() ?? data.submittedAt?.toDate?.()?.toISOString?.() ?? '',
      urgency: urgencyFromAge(data.stageEnteredAt ?? data.submittedAt),
      stageId: stage.id,
      stageFormFields: stage.formFields ?? [],
      stageRole: stage.role,
      ...(data.signedForm ? { signedForm: data.signedForm } : {}),
    });
  }

  // Finished forms waiting on this user: their signature if staff still have
  // to sign, otherwise the final approval.
  for (const doc of [...pendingFormsSnap.docs, ...approvedThesesSnap.docs]) {
    const data = doc.data();
    if (data.gradeApproved) continue;
    const project = await getProject(data.projectId);
    if (!project || project.isArchived) continue;
    const resource = resourceScopeOf(project, data.facultyId ?? '');
    const base = {
      id: doc.id,
      studentName: await studentNameFor(project),
      facultyId: resource.facultyId,
      title: `${project.titleHe || project.titleEn || ''} — ${data.nameHe || data.nameEn || ''}`,
      submittedAt: data.gradeOverride?.proposedAt?.toDate?.()?.toISOString?.() ?? data.opinionOutcome?.decidedAt ?? '',
      urgency: urgencyFromAge(data.gradeOverride?.proposedAt ?? data.updatedAt),
      formKind: data.examinerOpinionForm ? 'opinion' as const : 'evaluation' as const,
    };
    const signingRole = formAwaitingSignoffs(data) ? nextFormSignoffRole(data) : null;
    if (signingRole) {
      if (!(await formSigners(signingRole, data, project)).includes(user.uid)) continue;
      const label = formSignoffLabel(signingRole);
      items.push({ ...base, type: 'form_signature', formRoleLabelHe: label.he, formRoleLabelEn: label.en });
    } else if (formSignoffsComplete(data)) {
      const role = await getFinalGradeSignoffRole(resource.facultyId, deriveProcessType(project.degreeType, project.projectType), project.major ?? null);
      // The queue this links to is the administrative coordinator's.
      if (role !== 'administrative_secretary') continue;
      if (!(await getResolvedUids(role, resource, [])).includes(user.uid)) continue;
      items.push({ ...base, type: 'form_final_approval' });
    }
  }

  return items;
}
