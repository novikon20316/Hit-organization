// One-off (2026-12-14): every user that exists today registered or was
// created before roster placeholders (services/placeholderUsers.ts) existed —
// mark them isValidated: true. Users that already have the field are left alone.
// Usage (from server/): npx tsx src/scripts/backfillIsValidated.ts [--apply]
import { db } from '../config/firebase.js';
const APPLY = process.argv.includes('--apply');
const snap = await db.collection('users').get();
const todo = snap.docs.filter((d) => d.data().isValidated === undefined);
console.log(`users: ${snap.size}, without isValidated: ${todo.length}`);
if (APPLY) {
  for (let i = 0; i < todo.length; i += 400) {
    const batch = db.batch();
    todo.slice(i, i + 400).forEach((d) => batch.update(d.ref, { isValidated: true }));
    await batch.commit();
  }
  console.log(`set isValidated: true on ${todo.length} users`);
} else console.log('dry run — add --apply');
process.exit(0);
