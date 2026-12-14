// src/scripts/addElectricalProposalApprovalMilestone.ts
//
// Electrical M.Sc. thesis (2026-12-14, per the faculty): a new milestone
// "אישור סופי של הצעת המחקר" right after "הצעת מחקר".
//  - The student only clicks send (submissionRequirement 'none').
//  - supervisor → program_head → grad_school_head each fill and sign their
//    part of "טופס אישור הצעת מחקר לתואר שני עם תיזה" (signedForm
//    'ee_proposal_approval', see services/proposalApprovalForm.ts).
//  - A head's rejection goes back to the supervisor; the supervisor's goes
//    back to the student. No grade. Due the same day as "הצעת מחקר".
//
// Proposes + approves a new msc_thesis version (applyMode 'from_now_on',
// milestones after "הצעת מחקר" renumbered), then, for every in-progress
// Electrical M.Sc. thesis project:
//  - re-pins workflowTemplateRefs to the new version;
//  - creates the new milestone as 'pending' (after "הצעת מחקר", due with it)
//    and shifts the order of every later milestone by one — only where it
//    still fits: the milestone that follows "הצעת מחקר" today hasn't started
//    (still 'pending'). Otherwise the project is listed and left alone.
//
// SAFE BY DEFAULT: dry run unless you pass --apply. Push and deploy the code
// (signedForm handling) BEFORE running with --apply.
//
// Usage (from server/):
//   npx tsx src/scripts/addElectricalProposalApprovalMilestone.ts          # dry run
//   npx tsx src/scripts/addElectricalProposalApprovalMilestone.ts --apply  # writes

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { resolveStaffForScope } from '../services/scopeAuthorization.js';
import { resolveMilestoneOrder } from '../services/workflowTemplates.js';
import {
  approveWorkflowTemplate,
  findApprovedTemplateId,
  proposeWorkflowTemplate,
  type MilestoneRoutingSpec,
  type WorkflowMilestoneSpec,
} from '../services/workflowTemplates.js';
import { PROPOSAL_APPROVAL_FORM } from '../services/proposalApprovalForm.js';

const APPLY = process.argv.includes('--apply');
const SEED_ACTOR = 'system-seed-script:addElectricalProposalApprovalMilestone';
const FACULTY_ID = 'electrical';
const MAJOR = 'electrical_engineering';
const PROCESS_TYPE = 'msc_thesis';

const PROPOSAL_NAME = 'הצעת מחקר';
const NEW_TYPE = 'custom_proposal_final_approval';
const NEW_NAME_HE = 'אישור סופי של הצעת המחקר';
const NEW_NAME_EN = 'Final approval of the research proposal';

const ROUTING: MilestoneRoutingSpec = [
  { id: 'supervisor', role: 'supervisor', action: 'approve', rejectTo: 'student' },
  { id: 'program_head', role: 'program_head', action: 'approve', rejectTo: 'supervisor' },
  { id: 'grad_school_head', role: 'grad_school_head', action: 'approve', rejectTo: 'supervisor' },
];

async function main() {
  const current = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
  if (!current) throw new Error(`No approved ${FACULTY_ID}/${PROCESS_TYPE}/major=${MAJOR} template.`);
  console.log(`Current template ${current.id}`);
  const sorted = [...current.milestones].sort((a, b) => a.order - b.order);
  for (const m of sorted) console.log(`  ${m.order}. ${m.nameHe} [${m.type}] due+${m.dueDaysFromStart}d submission=${m.submissionRequirement ?? '-'}`);

  if (sorted.some((m) => m.signedForm === PROPOSAL_APPROVAL_FORM || m.type === NEW_TYPE)) {
    throw new Error('The template already has the proposal approval milestone — nothing to do.');
  }
  const proposal = sorted.find((m) => m.nameHe.trim() === PROPOSAL_NAME);
  if (!proposal) throw new Error(`Template has no milestone named "${PROPOSAL_NAME}".`);
  const newOrder = proposal.order + 1;

  const newSpec: WorkflowMilestoneSpec = {
    type: NEW_TYPE,
    nameHe: NEW_NAME_HE,
    nameEn: NEW_NAME_EN,
    order: newOrder,
    dueDaysFromStart: proposal.dueDaysFromStart,
    ...(proposal.dateMode === 'fixed' && proposal.fixedDate ? { dateMode: 'fixed' as const, fixedDate: proposal.fixedDate } : {}),
    // "Same due date as הצעת מחקר" — kept in step if its date changes later.
    syncDueDateWith: proposal.type,
    requiresExaminers: false,
    submissionRequirement: 'none',
    routing: ROUTING,
    signedForm: PROPOSAL_APPROVAL_FORM,
  };
  const milestones: WorkflowMilestoneSpec[] = [
    ...sorted.map((m) => (m.order >= newOrder ? { ...m, order: m.order + 1 } : m)),
    newSpec,
  ].sort((a, b) => a.order - b.order);
  console.log('\nNew template:');
  for (const m of milestones) console.log(`  ${m.order}. ${m.nameHe}${m.type === NEW_TYPE ? '   ← NEW' : ''}`);

  for (const role of ['program_head', 'grad_school_head'] as const) {
    const uids = await resolveStaffForScope(role, { facultyId: FACULTY_ID, major: MAJOR, degreeLevel: 'masters', processType: 'thesis' }, [], [], false);
    const emails = await Promise.all(uids.map(async (uid) => (await db.collection('users').doc(uid).get()).data()?.email ?? uid));
    console.log(`  ${role}: ${uids.length} signer(s) — ${emails.join(', ') || 'NONE (chain would stall here)'}`);
  }

  let templateId = current.id;
  if (APPLY) {
    const { id } = await proposeWorkflowTemplate({
      facultyId: FACULTY_ID,
      processType: PROCESS_TYPE,
      major: MAJOR,
      milestones,
      createdBy: SEED_ACTOR,
      note: 'New milestone "אישור סופי של הצעת המחקר" after "הצעת מחקר": student sends only; supervisor → program head → grad school head fill and sign the research proposal approval form.',
      applyMode: 'from_now_on',
      ...(current.defaultRouting ? { defaultRouting: current.defaultRouting } : {}),
      ...(current.finalReportSignatureRoles ? { finalReportSignatureRoles: current.finalReportSignatureRoles } : {}),
      ...(current.examinerSignoffRole ? { examinerSignoffRole: current.examinerSignoffRole } : {}),
      ...(current.finalGradeSignoffRole ? { finalGradeSignoffRole: current.finalGradeSignoffRole } : {}),
      ...(current.firstStepMode ? { firstStepMode: current.firstStepMode } : {}),
      ...(current.supervisorSelectionRequiresApproval != null ? { supervisorSelectionRequiresApproval: current.supervisorSelectionRequiresApproval } : {}),
    });
    await approveWorkflowTemplate(id, SEED_ACTOR);
    const resolved = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
    if (resolved?.id !== id) throw new Error(`Self-check failed: resolved to ${resolved?.id ?? 'null'}, expected ${id}.`);
    templateId = id;
    console.log(`✓ approved as ${id}`);
  }

  const projects = await db.collection('projects').where('facultyId', '==', FACULTY_ID).get();
  for (const projectDoc of projects.docs) {
    const p = projectDoc.data();
    if (p.status !== 'in_progress' || p.degreeType !== 'masters' || p.projectType !== 'thesis' || p.isArchived) continue;
    if (p.major && p.major !== MAJOR) continue;
    console.log(`\nproject ${projectDoc.id} "${p.titleHe ?? p.titleEn ?? ''}"`);

    const msSnap = await db.collection('milestones').where('projectId', '==', projectDoc.id).get();
    const docs = msSnap.docs.slice().sort((a, b) => resolveMilestoneOrder(a.data()) - resolveMilestoneOrder(b.data()));
    for (const d of docs) console.log(`  ${resolveMilestoneOrder(d.data())}. ${d.data().nameHe} [${d.data().status}]`);

    const batch = db.batch();
    let created = false;
    if (docs.some((d) => d.data().signedForm === PROPOSAL_APPROVAL_FORM || d.data().type === NEW_TYPE)) {
      console.log('  already has the milestone — skipped');
    } else {
      const proposalIdx = docs.findIndex((d) => (d.data().nameHe ?? '').trim() === PROPOSAL_NAME);
      const next = proposalIdx === -1 ? undefined : docs[proposalIdx + 1];
      if (proposalIdx === -1) {
        console.log(`  ⚠️ no "${PROPOSAL_NAME}" milestone — skipped`);
      } else if (next && next.data().status !== 'pending') {
        console.log(`  ⚠️ "${next.data().nameHe}" already ${next.data().status} — the new milestone would land behind work already done; skipped`);
      } else {
        const prop = docs[proposalIdx]!.data();
        const propOrder = resolveMilestoneOrder(prop);
        for (const d of docs.slice(proposalIdx + 1)) {
          batch.update(d.ref, { order: resolveMilestoneOrder(d.data()) + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        const ref = db.collection('milestones').doc();
        batch.set(ref, {
          projectId: projectDoc.id,
          studentIds: prop.studentIds ?? p.enrolledStudentIds ?? [],
          supervisorId: p.supervisorId ?? prop.supervisorId ?? null,
          ...(p.secondarySupervisorId ? { secondarySupervisorId: p.secondarySupervisorId } : {}),
          facultyId: p.facultyId ?? FACULTY_ID,
          type: NEW_TYPE,
          nameHe: NEW_NAME_HE,
          nameEn: NEW_NAME_EN,
          order: propOrder + 1,
          status: 'pending',
          dueDate: prop.dueDate ?? null,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          finalGrade: null,
          fileUrls: [],
          supervisorScore: null,
          submissionRequirement: 'none',
          routing: ROUTING,
          currentStageIndex: 0,
          stageScores: {},
          stageEnteredAt: admin.firestore.FieldValue.serverTimestamp(),
          signedForm: PROPOSAL_APPROVAL_FORM,
        });
        created = true;
        console.log(`  + "${NEW_NAME_HE}" at order ${propOrder + 1} (due with "${PROPOSAL_NAME}"); ${docs.length - proposalIdx - 1} later milestone(s) shifted by one`);
      }
    }

    const refs: Array<{ degreeType: string; projectType: string; templateId: string }> = p.workflowTemplateRefs ?? [];
    const match = (r: { degreeType: string; projectType: string }) => r.degreeType === p.degreeType && r.projectType === p.projectType;
    const newRefs = refs.some(match)
      ? refs.map((r) => (match(r) ? { ...r, templateId } : r))
      : [...refs, { degreeType: p.degreeType, projectType: p.projectType, templateId }];
    batch.update(projectDoc.ref, { workflowTemplateRefs: newRefs, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    if (APPLY) {
      await batch.commit();
      console.log(`  ✓ applied (${created ? 'milestone created, ' : ''}template ref → ${templateId})`);
    }
  }
  if (!APPLY) console.log('\nDry run only — re-run with --apply to write.');
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('addElectricalProposalApprovalMilestone failed:', err);
  process.exit(1);
});
