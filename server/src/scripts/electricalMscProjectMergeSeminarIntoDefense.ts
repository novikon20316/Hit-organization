// src/scripts/electricalMscProjectMergeSeminarIntoDefense.ts
//
// Electrical & Electronics Engineering, M.Sc. final project only (2026-12-06):
// the "סמינר" milestone and the "מצגת הפרויקט וההגנה" defense milestone become
// ONE milestone, "סמינר, מצגת הפרויקט וההגנה". Its approval process:
//   1. שיבוץ בוחנים — the admin coordinator assigns the 2 examiners (unchanged)
//   2. קביעת מועד ההגנה — the 2 examiners and the supervisor each pick 3
//      available dates; the administrative coordinator decides the date and
//      time (coordinatorPicksDefenseDate — see services/defenseScheduling.ts)
//   3. הגשת הציונים — the evaluation form (unchanged)
//   4. אישור רכזת אדמיניסטרטיבית — her final approval closes the project. The
//      faculty coordinator's form signature in between is removed
//      (formSignoffRoles []), so the graded form goes straight to her.
//
// The seminar milestone (0% of the final grade) is dropped; its allowed file
// types are merged into the combined milestone, and later milestones' order
// is closed up. Every other milestone is kept as it is in the live template
// (so this composes with other template scripts — run it after them).
//
// SAFE BY DEFAULT: dry run unless you pass --apply. New enrollments only
// (applyMode 'from_now_on'); run syncElectricalTestProjectsToTemplates.ts
// afterwards for the existing (test) projects. Deploy the API first — the
// flag needs the new server code.
//
// --convert-in-flight: also switches in-progress Electrical M.Sc. project
// defenses that are already past 'pending' but have no date yet
// (examiners_assigned / awaiting_defense_date / date_conflict) to the new
// mode: renamed, flagged, no faculty-coordinator signature, and the date
// round restarted with the supervisor added and every pick cleared (the
// old picks had no 3-date rule). Nobody is notified — tell them yourself.
// Pending defenses are handled by syncElectricalTestProjectsToTemplates.ts.
//
// Usage (from server/):
//   npx tsx src/scripts/electricalMscProjectMergeSeminarIntoDefense.ts           # dry run
//   npx tsx src/scripts/electricalMscProjectMergeSeminarIntoDefense.ts --apply   # writes

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { COORDINATOR_PICK_COUNT, examinerKeyOf, supervisorPickKey, type DefensePanelMember } from '../services/defenseScheduling.js';
import {
  findApprovedTemplateId,
  proposeWorkflowTemplate,
  approveWorkflowTemplate,
  type WorkflowMilestoneSpec,
} from '../services/workflowTemplates.js';

const APPLY = process.argv.includes('--apply');
const CONVERT_IN_FLIGHT = process.argv.includes('--convert-in-flight');
const SEED_ACTOR = 'system-seed-script:electricalMscProjectMergeSeminarIntoDefense';
const FACULTY_ID = 'electrical';
const PROCESS_TYPE = 'msc_project' as const;
const MAJOR = 'electrical_engineering';
const SEMINAR_NAME = 'סמינר';
const MERGED_NAME_HE = 'סמינר, מצגת הפרויקט וההגנה';
const MERGED_NAME_EN = 'Seminar, Project Presentation and Defense';

async function main() {
  const current = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
  if (!current) throw new Error(`No approved ${FACULTY_ID}/${PROCESS_TYPE}/major=${MAJOR} template.`);
  console.log(`Current template: ${current.id}`);

  const defense = current.milestones.find((m) => m.type === 'defense');
  if (!defense) throw new Error('The template has no defense milestone.');
  const seminar = current.milestones.find((m) => m.nameHe?.trim() === SEMINAR_NAME);

  if (!seminar && defense.nameHe === MERGED_NAME_HE && defense.coordinatorPicksDefenseDate) {
    console.log('Template already merged.');
    if (CONVERT_IN_FLIGHT) await convertInFlight(defense);
    return;
  }

  const fileTypes = [...new Set([...(defense.allowedFileTypes ?? []), ...(seminar?.allowedFileTypes ?? [])])];
  const merged: WorkflowMilestoneSpec = {
    ...defense,
    nameHe: MERGED_NAME_HE,
    nameEn: MERGED_NAME_EN,
    ...(fileTypes.length ? { allowedFileTypes: fileTypes } : {}),
    coordinatorPicksDefenseDate: true,
    ...(defense.finalGradeComponents ? { finalGradeComponents: { ...defense.finalGradeComponents, formSignoffRoles: [] } } : {}),
  };

  const kept = current.milestones
    .filter((m) => m !== seminar)
    .map((m) => (m.type === 'defense' ? merged : m))
    .sort((a, b) => a.order - b.order)
    .map((m, i) => ({ ...m, order: i + 1 }));

  console.log('\nMilestones after the change:');
  for (const m of kept) {
    console.log(`  ${m.order}. ${m.nameHe} (${m.type}) — ${m.percentOfFinalGrade ?? 0}%${m.coordinatorPicksDefenseDate ? ' — 3 dates each, admin coordinator decides' : ''}`);
  }
  console.log(`\nRemoved: ${seminar ? `${seminar.nameHe} (${seminar.type}, ${seminar.percentOfFinalGrade ?? 0}%)` : 'nothing (no seminar milestone)'}`);
  console.log(`Form signers before the admin coordinator: ${JSON.stringify(defense.finalGradeComponents?.formSignoffRoles ?? [])} → []`);
  const total = kept.reduce((sum, m) => sum + (m.percentOfFinalGrade ?? 0), 0);
  if (Math.abs(total - 100) > 0.001) throw new Error(`Weights add up to ${total}, not 100.`);

  if (!APPLY) {
    if (CONVERT_IN_FLIGHT) await convertInFlight(merged);
    console.log('\nDry run only — re-run with --apply.');
    return;
  }

  const { id } = await proposeWorkflowTemplate({
    facultyId: FACULTY_ID,
    processType: PROCESS_TYPE,
    major: MAJOR,
    milestones: kept,
    createdBy: SEED_ACTOR,
    note: `"${SEMINAR_NAME}" merged into the defense as "${MERGED_NAME_HE}": examiners + supervisor pick 3 dates, the administrative coordinator decides; no faculty-coordinator form signature.`,
    applyMode: 'from_now_on',
    ...(current.finalReportSignatureRoles ? { finalReportSignatureRoles: current.finalReportSignatureRoles } : {}),
    ...(current.defaultRouting ? { defaultRouting: current.defaultRouting } : {}),
    ...(current.examinerSignoffRole ? { examinerSignoffRole: current.examinerSignoffRole } : {}),
    ...(current.finalGradeSignoffRole ? { finalGradeSignoffRole: current.finalGradeSignoffRole } : {}),
    ...(current.firstStepMode ? { firstStepMode: current.firstStepMode } : {}),
    ...(current.supervisorSelectionRequiresApproval != null ? { supervisorSelectionRequiresApproval: current.supervisorSelectionRequiresApproval } : {}),
  });
  await approveWorkflowTemplate(id, SEED_ACTOR);

  const resolved = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
  if (resolved?.id !== id) throw new Error(`Self-check failed: resolved to ${resolved?.id ?? 'null'}, expected ${id}.`);
  const check = resolved.milestones.find((m) => m.type === 'defense');
  if (!check?.coordinatorPicksDefenseDate || check.nameHe !== MERGED_NAME_HE) throw new Error('Self-check failed: merged milestone not stored.');
  if (resolved.milestones.some((m) => m.nameHe?.trim() === SEMINAR_NAME)) throw new Error('Self-check failed: seminar still present.');
  console.log(`\n✓ approved as ${id}`);
  if (CONVERT_IN_FLIGHT) await convertInFlight(check);
}

async function convertInFlight(spec: WorkflowMilestoneSpec) {
  console.log('\nIn-flight defenses:');
  const projects = await db.collection('projects').where('facultyId', '==', FACULTY_ID).get();
  for (const projectDoc of projects.docs) {
    const project = projectDoc.data();
    if (project.status !== 'in_progress' || project.degreeType !== 'masters' || project.projectType === 'thesis') continue;
    const snap = await db.collection('milestones').where('projectId', '==', projectDoc.id).where('type', '==', 'defense').get();
    for (const doc of snap.docs) {
      const m = doc.data();
      if (m.coordinatorPicksDefenseDate) {
        console.log(`  ${projectDoc.id}/${doc.id}: already converted.`);
        continue;
      }
      if (!['examiners_assigned', 'awaiting_defense_date', 'date_conflict'].includes(m.status)) {
        console.log(`  ${projectDoc.id}/${doc.id}: status ${m.status} — left as is.`);
        continue;
      }
      const panel: DefensePanelMember[] = m.defensePanel ?? [];
      const update: Record<string, unknown> = {
        nameHe: spec.nameHe,
        nameEn: spec.nameEn,
        ...(spec.allowedFileTypes ? { allowedFileTypes: spec.allowedFileTypes } : {}),
        coordinatorPicksDefenseDate: true,
        ...(m.finalGradeComponents ? { 'finalGradeComponents.formSignoffRoles': [] } : {}),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      let note = 'renamed + flagged (no date round open yet)';
      if (m.dateMatching && panel.length > 0) {
        const supId: string | null = m.supervisorId ?? null;
        const participantNames: Record<string, string> = Object.fromEntries(panel.map((p) => [examinerKeyOf(p), p.displayName]));
        if (supId) participantNames[supervisorPickKey(supId)] = (await db.collection('users').doc(supId).get()).data()?.displayName ?? '';
        const keys = [...panel.map(examinerKeyOf), ...(supId ? [supervisorPickKey(supId)] : [])];
        const rounds = [...(m.dateMatching.rounds ?? [])];
        const cur = m.dateMatching.currentRound ?? 0;
        if (rounds[cur]?.outcome === 'pending') rounds[cur] = { ...rounds[cur], outcome: 'superseded' };
        const next = rounds.length;
        rounds.push({ roundIndex: next, panel: keys, startedAt: admin.firestore.Timestamp.now(), outcome: 'pending', matchedDate: null, resolvedBy: null });
        Object.assign(update, {
          status: 'awaiting_defense_date',
          'dateMatching.mode': 'coordinator_picks',
          'dateMatching.requiredDates': COORDINATOR_PICK_COUNT,
          'dateMatching.participantNames': participantNames,
          'dateMatching.currentRound': next,
          'dateMatching.rounds': rounds,
          'dateMatching.submissions': {},
        });
        note = `new 3-date round ${next} for ${keys.length} participants (old picks cleared)`;
      }
      console.log(`  ${projectDoc.id}/${doc.id}: status ${m.status} — ${note}`);
      if (APPLY) {
        await doc.ref.update(update);
        if (update.status) await projectDoc.ref.update({ defenseSchedulingState: 'awaiting_defense_date' });
      }
    }
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('electricalMscProjectMergeSeminarIntoDefense failed:', err);
  process.exit(1);
});
