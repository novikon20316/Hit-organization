// One-off (2026-12-14): roster rows uploaded before placeholder records
// existed (services/placeholderUsers.ts) — give every student who hasn't
// signed up a record (placed in their project when the row is in-progress),
// and every supervisor email without an account an account. Same code a
// new upload runs (syncPreCreatedProjects).
// Usage (from server/): npx tsx src/scripts/createRosterPlaceholders.ts [--faculty=sciences] [--apply]
import { db } from '../config/firebase.js';
import { syncPreCreatedProjects } from '../services/importedStudentPlacement.js';
const APPLY = process.argv.includes('--apply');
const faculty = process.argv.find((a) => a.startsWith('--faculty='))?.split('=')[1];
let q: FirebaseFirestore.Query = db.collection('approvedStudents');
if (faculty) q = q.where('facultyId', '==', faculty);
const snap = await q.get();
const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as any[];
const unused = rows.filter((r) => !r.used && !r.placeholderUid);
const inProgress = unused.filter((r) => r.inProgress);
const pendingEmails = new Set<string>();
for (const r of rows) {
  if (!r.inProgress || r.placedProjectId) continue;
  if (!r.inProgress.supervisorId && r.inProgress.supervisorEmail) pendingEmails.add(r.inProgress.supervisorEmail.toLowerCase());
  if (!r.inProgress.secondarySupervisorId && r.inProgress.secondarySupervisorEmail) pendingEmails.add(r.inProgress.secondarySupervisorEmail.toLowerCase());
}
console.log(`roster rows${faculty ? ` (${faculty})` : ''}: ${rows.length}; not signed up, no record yet: ${unused.length} (in-progress: ${inProgress.length})`);
console.log(`supervisor emails with no account: ${pendingEmails.size}${pendingEmails.size ? ' — ' + [...pendingEmails].join(', ') : ''}`);
const waiting = rows.filter((r) => r.used && r.placementWaitingForSupervisor && !r.placedProjectId).length;
console.log(`signed-up students waiting for a supervisor account: ${waiting}`);
if (!APPLY) { console.log('dry run — add --apply'); process.exit(0); }
const ids = rows.filter((r) => !r.placedProjectId || !r.used).map((r) => r.id);
const result = await syncPreCreatedProjects(ids);
console.log(JSON.stringify(result, null, 2));
process.exit(0);
