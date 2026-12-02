// src/scripts/backfillLoginCounts.ts
//
// One-off (2026-12-02): the system admin Users panel filters by login count
// and last login. logLogin (userController.ts) now keeps `loginCount` on the
// user doc with an atomic increment, but accounts that signed in before that
// change have no count. This fills it from the audit log: every successful
// sign-in through either client already wrote an `auditLog` entry with
// action 'login' (same handler), so counting those per user gives the real
// number — minus anything removed by an audit-log purge, so it's a floor.
//
// Run it AFTER the new logLogin is deployed: every login since then also has
// its audit entry, so the audit count covers the increments too, and
// max(current loginCount, audit count) is never too high or too low.
// Re-running is safe.
//
// Also fills a missing lastLoginAt from the latest audit 'login' entry, or
// failing that from Firebase Auth's own lastSignInTime, and makes sure an
// account that has a last login never shows a count of 0.
//
// SAFE BY DEFAULT: dry run unless you pass --apply.
//
// Usage (from server/):
//   npx tsx src/scripts/backfillLoginCounts.ts          # dry run
//   npx tsx src/scripts/backfillLoginCounts.ts --apply  # writes

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';

const APPLY = process.argv.includes('--apply');

// ── 1. Audit 'login' events per user ─────────────────────────────────────
const auditCount = new Map<string, number>();
const auditLatest = new Map<string, Date>();
const auditSnap = await db.collection('auditLog').where('action', '==', 'login').get();
for (const d of auditSnap.docs) {
  const e = d.data();
  const uid = e.userId as string | undefined;
  if (!uid) continue;
  auditCount.set(uid, (auditCount.get(uid) ?? 0) + 1);
  const ts: Date | null = e.timestamp?.toDate?.() ?? null;
  if (ts && (!auditLatest.has(uid) || ts > auditLatest.get(uid)!)) auditLatest.set(uid, ts);
}
console.log(`${auditSnap.size} audit 'login' event(s) across ${auditCount.size} user(s).`);

// ── 2. Firebase Auth lastSignInTime (fallback for lastLoginAt) ──────────
const authLastSignIn = new Map<string, Date>();
let pageToken: string | undefined;
do {
  const page = await admin.auth().listUsers(1000, pageToken);
  for (const u of page.users) {
    if (u.metadata.lastSignInTime) authLastSignIn.set(u.uid, new Date(u.metadata.lastSignInTime));
  }
  pageToken = page.pageToken;
} while (pageToken);

// ── 3. Compute updates ───────────────────────────────────────────────────
const usersSnap = await db.collection('users').get();
const updates: { ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown>; line: string }[] = [];
const dist = { never: 0, '1': 0, '2-5': 0, '6-20': 0, '21+': 0 };

for (const doc of usersSnap.docs) {
  const u = doc.data();
  const current = typeof u.loginCount === 'number' ? u.loginCount : 0;
  let lastLoginAt: string | null = typeof u.lastLoginAt === 'string' ? u.lastLoginAt : null;
  const data: Record<string, unknown> = {};

  if (!lastLoginAt) {
    const fallback = auditLatest.get(doc.id) ?? authLastSignIn.get(doc.id) ?? null;
    if (fallback) {
      lastLoginAt = fallback.toISOString();
      data.lastLoginAt = lastLoginAt;
    }
  }

  let count = Math.max(current, auditCount.get(doc.id) ?? 0);
  if (count === 0 && lastLoginAt) count = 1;
  if (count !== current || typeof u.loginCount !== 'number') data.loginCount = count;

  const bucket = count === 0 ? 'never' : count === 1 ? '1' : count <= 5 ? '2-5' : count <= 20 ? '6-20' : '21+';
  dist[bucket as keyof typeof dist]++;

  if (Object.keys(data).length) {
    updates.push({
      ref: doc.ref,
      data,
      line: `${doc.id} ${u.email ?? ''}: loginCount ${u.loginCount ?? '∅'} → ${count}${data.lastLoginAt ? `, lastLoginAt ∅ → ${data.lastLoginAt}` : ''}`,
    });
  }
}

console.log(`${usersSnap.size} user doc(s). Login-count distribution after backfill:`, dist);
console.log(`${updates.length} user doc(s) to update:`);
for (const u of updates.slice(0, 40)) console.log('  ', u.line);
if (updates.length > 40) console.log(`   … and ${updates.length - 40} more`);

if (!APPLY) {
  console.log('\nDry run — nothing written. Re-run with --apply.');
  process.exit(0);
}
for (let i = 0; i < updates.length; i += 400) {
  const batch = db.batch();
  for (const u of updates.slice(i, i + 400)) batch.update(u.ref, u.data);
  await batch.commit();
}
console.log(`\nWrote ${updates.length} update(s).`);
process.exit(0);
