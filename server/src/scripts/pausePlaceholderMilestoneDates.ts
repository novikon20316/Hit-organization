// One-off (2026-12-14): projects placed with a not-signed-up roster student
// before dueDatePausedUntilSignup existed — pause their milestones' time
// until the student signs up (services/relativeDueDates.ts).
// Usage (from server/): npx tsx src/scripts/pausePlaceholderMilestoneDates.ts [--apply]
import { db } from '../config/firebase.js';
import { redatePausedMilestones } from '../services/relativeDueDates.js';
const APPLY = process.argv.includes('--apply');
const DONE = new Set(['coordinator_approved', 'completed']);
const placeholders = await db.collection('users').where('isPlaceholder', '==', true).where('role', '==', 'student').get();
let projects = 0, milestones = 0;
for (const u of placeholders.docs) {
  const ps = await db.collection('projects').where('enrolledStudentIds', 'array-contains', u.id).get();
  for (const p of ps.docs) {
    const ms = await db.collection('milestones').where('projectId', '==', p.id).get();
    const toPause = ms.docs.filter((m) => !DONE.has(m.data().status) && Number(m.data().relativeDueDays) > 0 && !m.data().dueDatePausedUntilSignup);
    if (!toPause.length) continue;
    projects++; milestones += toPause.length;
    if (!APPLY) continue;
    const batch = db.batch();
    toPause.forEach((m) => batch.update(m.ref, { dueDatePausedUntilSignup: true }));
    await batch.commit();
    await redatePausedMilestones(p.id);
  }
}
console.log(`${APPLY ? 'paused' : 'would pause'}: ${milestones} milestone(s) in ${projects} project(s)`);
process.exit(0);
