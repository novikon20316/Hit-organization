// src/scripts/handOffImportedSeminars.ts
//
// Roster-imported students (importedFromRoster projects) who were placed
// with the seminar milestone as their current one got it as a plain
// 'pending' milestone — so it never reached seminar_awaiting_date and the
// administrative coordinator's seminar calendar never listed them. New
// imports now hand it straight off (projectEnrollment.ts); this fixes the
// ones already placed.
//
// Touches only a seminar milestone that is: on an importedFromRoster
// project, status 'pending' at stage 0, never submitted (no files, no
// submittedAt), and every earlier milestone already done.
//
// Dry run by default. Usage (from server/):
//   npx tsx src/scripts/handOffImportedSeminars.ts            # list
//   npx tsx src/scripts/handOffImportedSeminars.ts --apply    # write + notify

import { db } from '../config/firebase.js';
import { onImportedSeminarWaiting, seminarHandoffFields } from '../services/seminarScheduling.js';

const APPLY = process.argv.includes('--apply');
const DONE = new Set(['coordinator_approved', 'completed', 'approved']);

async function main() {
  const snap = await db.collection('milestones').where('seminarScheduling', '==', true).get();
  const projectCache = new Map<string, FirebaseFirestore.DocumentData | null>();
  let candidates = 0;
  const statusCounts: Record<string, number> = {};

  for (const doc of snap.docs) {
    const m = doc.data();
    statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;
    if (!projectCache.has(m.projectId)) {
      const p = await db.collection('projects').doc(m.projectId).get();
      projectCache.set(m.projectId, p.exists ? p.data()! : null);
    }
    const project = projectCache.get(m.projectId);
    if (!project || project.isArchived || !project.importedFromRoster) continue;
    if (m.status !== 'pending' || (m.currentStageIndex ?? 0) !== 0) continue;
    if ((m.fileUrls ?? []).length > 0 || m.submittedAt) continue;

    const siblings = await db.collection('milestones').where('projectId', '==', m.projectId).get();
    const earlier = siblings.docs.map((d) => d.data()).filter((s) => (s.order ?? 0) < (m.order ?? 0));
    if (earlier.length === 0 || !earlier.every((s) => DONE.has(s.status))) continue;

    candidates++;
    const students = await Promise.all(((m.studentIds ?? []) as string[]).map(async (id) => {
      const u = await db.collection('users').doc(id).get();
      return `${u.data()?.displayName ?? id}${u.data()?.isPlaceholder ? ' (not signed up)' : ''}`;
    }));
    console.log(`${APPLY ? 'HAND OFF' : 'would hand off'}: ${doc.id} "${m.nameHe}" — ${project.titleHe ?? m.projectId} — ${students.join(', ')}`);

    if (APPLY) {
      await doc.ref.update({ ...seminarHandoffFields(m.routing ?? []), importedSeminarHandoff: true });
      await onImportedSeminarWaiting(doc.id, { ...m, status: 'seminar_awaiting_date' })
        .catch((err) => console.error(`  notify failed for ${doc.id}:`, err));
    }
  }

  console.log(`\nseminar milestones by status: ${JSON.stringify(statusCounts)}`);
  console.log(`${candidates} imported seminar milestone(s) ${APPLY ? 'handed off' : 'to hand off (dry run — pass --apply)'}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('handOffImportedSeminars failed:', err);
  process.exit(1);
});
