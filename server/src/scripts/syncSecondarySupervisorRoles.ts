// scripts/syncSecondarySupervisorRoles.ts
// One-time backfill for services/secondarySupervisorRole.ts: the
// secondary_supervisor role belongs exactly to staff who are secondary
// supervisor on some project. Dry run by default; --apply writes.
//   npx tsx src/scripts/syncSecondarySupervisorRoles.ts [--apply]
import { db } from '../config/firebase.js';
import { syncSecondarySupervisorRole } from '../services/secondarySupervisorRole.js';

const apply = process.argv.includes('--apply');
const ROLE = 'secondary_supervisor';

const [projects, holders] = await Promise.all([
  db.collection('projects').get(),
  db.collection('users').where('roles', 'array-contains', ROLE).get(),
]);
const secondaryOn = new Map<string, number>();
for (const d of projects.docs) {
  const p = d.data();
  if (!p.secondarySupervisorId || p.isArchived || p.status === 'archived' || p.status === 'erased') continue;
  secondaryOn.set(p.secondarySupervisorId, (secondaryOn.get(p.secondarySupervisorId) ?? 0) + 1);
}
const uids = new Set<string>([...secondaryOn.keys(), ...holders.docs.map((d) => d.id)]);
for (const uid of uids) {
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) continue;
  const u = snap.data()!;
  const roles: string[] = Array.isArray(u.roles) ? u.roles : u.role ? [u.role] : [];
  const has = roles.includes(ROLE) || u.role === ROLE;
  const should = (secondaryOn.get(uid) ?? 0) > 0;
  const removable = u.role !== ROLE && (u.role === 'supervisor' || roles.includes('supervisor'));
  let action = 'ok';
  if (should && !has) action = 'ADD';
  else if (!should && has) action = removable ? 'REMOVE' : 'keep (primary role / not a supervisor)';
  if (action === 'ok') continue;
  console.log(`${action.padEnd(8)} ${u.displayName ?? uid}  role=${u.role} roles=[${roles.join(',')}] secondaryOn=${secondaryOn.get(uid) ?? 0}`);
  if (apply && (action === 'ADD' || action === 'REMOVE')) console.log('   ->', await syncSecondarySupervisorRole(uid));
}
console.log(apply ? 'applied' : 'dry run — nothing written');
process.exit(0);
