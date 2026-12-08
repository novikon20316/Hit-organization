// src/scripts/createRosterProjects.ts
//
// One-off catch-up for rosters uploaded BEFORE roster uploads created
// projects and placed registered students: for every in-progress row it
// creates the project/thesis of a student who hasn't signed up yet, and puts
// an already-registered student into their project — exactly what an upload
// does now (importedStudentPlacement.ts syncPreCreatedProjects). Rows whose
// supervisor has no account yet are left for that account's creation.
// A registered student whose row was skipped at upload (no in-progress data
// saved) needs the Excel uploaded again — this only sees what was saved.
//
// Usage (from server/):
//   npx tsx src/scripts/createRosterProjects.ts            # dry run: lists what would be created
//   npx tsx src/scripts/createRosterProjects.ts --apply    # creates them (+ one notification per supervisor)
//   add --faculty=sciences to limit it to one faculty
//
// Safe to run again: a row that already has its project is not touched again
// (an existing still-waiting project is only refreshed from the row).
import 'dotenv/config';
import { db } from '../config/firebase.js';
import { syncPreCreatedProjects } from '../services/importedStudentPlacement.js';

async function main() {
  const apply = process.argv.includes('--apply');
  const faculty = process.argv.find((a) => a.startsWith('--faculty='))?.split('=')[1]?.toLowerCase();

  let q: FirebaseFirestore.Query = db.collection('approvedStudents');
  if (faculty) q = q.where('facultyId', '==', faculty);
  const snap = await q.get();
  const registered = snap.docs.filter((d) => !!d.data().inProgress && d.data().used && !d.data().placedProjectId);
  const rows = snap.docs.filter((d) => !!d.data().inProgress && !d.data().used);

  console.log(`Registered in-progress students not in their project yet: ${registered.length}`);
  for (const d of registered) {
    const x = d.data();
    const sup = x.inProgress.supervisorId ? x.inProgress.supervisorEmail : `${x.inProgress.supervisorEmail} (no account yet — placed when it exists)`;
    console.log(`   → ${x.fullName} — "${x.inProgress.titleHe}" — ${sup}`);
  }

  const toCreate = rows.filter((d) => !d.data().preCreatedProjectId);
  const ready = toCreate.filter((d) => !!d.data().inProgress.supervisorId);
  const waiting = toCreate.filter((d) => !d.data().inProgress.supervisorId);
  console.log(`In-progress students not signed up yet: ${rows.length}${faculty ? ` (faculty ${faculty})` : ''}`);
  console.log(`  already have their project: ${rows.length - toCreate.length}`);
  console.log(`  project to create now (supervisor has an account): ${ready.length}`);
  console.log(`  waiting for the supervisor's account (created when it exists): ${waiting.length}`);
  for (const d of ready) {
    const x = d.data();
    console.log(`   + ${x.fullName} — "${x.inProgress.titleHe}"${x.inProgress.titleDefaulted ? ' (temporary name)' : ''} — ${x.inProgress.supervisorEmail}`);
  }
  const waitingEmails = [...new Set(waiting.map((d) => d.data().inProgress.supervisorEmail))];
  if (waitingEmails.length) console.log(`  supervisors without an account: ${waitingEmails.join(', ')}`);

  if (!apply) {
    console.log('\nDry run — nothing was written. Add --apply to create them.');
    return;
  }
  // All of them: a supervisor whose account appeared since upload is picked up too.
  const { created, failed, studentsPlaced } = await syncPreCreatedProjects([...registered, ...toCreate].map((d) => d.id));
  console.log(`\nPlaced ${studentsPlaced} registered student(s) in their project; created ${created} project(s)/thesis(es) for students not signed up yet${failed ? `; ${failed} failed (see errors above)` : ''}.`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err?.message ?? err); process.exit(1); });
