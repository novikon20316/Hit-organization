// src/scripts/electricalProjectBookSupervisorOnly.ts
//
// Electrical & Electronics Engineering, 2026-12-06: the "ספר הפרויקט"
// milestone is only the student's submission and the supervisor's grade —
// no coordinator approval. It used to inherit the template's defaultRouting
// (supervisor grade → coordinator approve); it now gets its own one-stage
// chain. Every other milestone keeps its chain.
//
// Only the M.Sc. project template has a separate book milestone; the B.Sc.
// template grades the book as a component of its defense form, so there is
// nothing to change there (the script checks and reports it).
//
// SAFE BY DEFAULT: dry run unless you pass --apply. New enrollments only
// (applyMode 'from_now_on'); run syncElectricalTestProjectsToTemplates.ts
// afterwards for the existing (test) projects.
//
// Usage (from server/):
//   npx tsx src/scripts/electricalProjectBookSupervisorOnly.ts           # dry run
//   npx tsx src/scripts/electricalProjectBookSupervisorOnly.ts --apply   # writes

import {
  findApprovedTemplateId,
  proposeWorkflowTemplate,
  approveWorkflowTemplate,
  type MilestoneRoutingSpec,
  type ProcessType,
} from '../services/workflowTemplates.js';

const APPLY = process.argv.includes('--apply');
const SEED_ACTOR = 'system-seed-script:electricalProjectBookSupervisorOnly';
const FACULTY_ID = 'electrical';
const MAJOR = 'electrical_engineering';
const BOOK_NAME = 'ספר הפרויקט';

const SUPERVISOR_ONLY: MilestoneRoutingSpec = [
  { id: 'supervisor', role: 'supervisor', action: 'grade', rejectTo: 'student' },
];

async function main() {
  for (const processType of ['bsc_project', 'msc_project'] as ProcessType[]) {
    const current = await findApprovedTemplateId(FACULTY_ID, processType, MAJOR);
    if (!current) throw new Error(`No approved ${FACULTY_ID}/${processType}/major=${MAJOR} template.`);
    const book = current.milestones.find((m) => m.nameHe?.trim() === BOOK_NAME);
    if (!book) {
      console.log(`${processType}: template ${current.id} has no "${BOOK_NAME}" milestone — nothing to change.`);
      continue;
    }
    if (JSON.stringify(book.routing ?? null) === JSON.stringify(SUPERVISOR_ONLY)) {
      console.log(`${processType}: "${BOOK_NAME}" (${book.type}) is already supervisor-only.`);
      continue;
    }
    const before = (book.routing ?? current.defaultRouting ?? []).map((s) => `${s.role}:${s.action}`).join(' → ') || 'DEFAULT_ROUTING';
    console.log(`${processType}: template ${current.id}, "${BOOK_NAME}" (${book.type}) chain ${before} → supervisor:grade`);
    if (!APPLY) continue;

    const milestones = current.milestones.map((m) => (m.type === book.type ? { ...m, routing: SUPERVISOR_ONLY } : m));
    const { id } = await proposeWorkflowTemplate({
      facultyId: FACULTY_ID,
      processType,
      major: MAJOR,
      milestones,
      createdBy: SEED_ACTOR,
      note: `"${BOOK_NAME}": student submits, supervisor grades — no coordinator approval.`,
      applyMode: 'from_now_on',
      ...(current.finalReportSignatureRoles ? { finalReportSignatureRoles: current.finalReportSignatureRoles } : {}),
      ...(current.defaultRouting ? { defaultRouting: current.defaultRouting } : {}),
      ...(current.examinerSignoffRole ? { examinerSignoffRole: current.examinerSignoffRole } : {}),
      ...(current.finalGradeSignoffRole ? { finalGradeSignoffRole: current.finalGradeSignoffRole } : {}),
      ...(current.firstStepMode ? { firstStepMode: current.firstStepMode } : {}),
      ...(current.supervisorSelectionRequiresApproval != null ? { supervisorSelectionRequiresApproval: current.supervisorSelectionRequiresApproval } : {}),
    });
    await approveWorkflowTemplate(id, SEED_ACTOR);
    const resolved = await findApprovedTemplateId(FACULTY_ID, processType, MAJOR);
    if (resolved?.id !== id) throw new Error(`Self-check failed: ${processType} resolved to ${resolved?.id ?? 'null'}, expected ${id}.`);
    const check = resolved.milestones.find((m) => m.type === book.type);
    if (JSON.stringify(check?.routing ?? null) !== JSON.stringify(SUPERVISOR_ONLY)) throw new Error('Self-check failed: routing not stored.');
    console.log(`  ✓ approved as ${id}`);
  }
  if (!APPLY) console.log('\nDry run only — re-run with --apply.');
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('electricalProjectBookSupervisorOnly failed:', err);
  process.exit(1);
});
