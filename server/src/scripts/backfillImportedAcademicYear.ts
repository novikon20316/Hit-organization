// src/scripts/backfillImportedAcademicYear.ts
//
// Roster-imported projects created before academicYear was written from the
// file's StartDate: fills it from projectStartDate. Never overwrites one
// that is already set, and changes no other field.
//
// Usage (from server/):
//   npx tsx src/scripts/backfillImportedAcademicYear.ts            (dry run)
//   npx tsx src/scripts/backfillImportedAcademicYear.ts --apply

import { db } from '../config/firebase.js';
import { academicYearOf } from '../services/hebrewYear.js';

const apply = process.argv.includes('--apply');
const snap = await db.collection('projects').where('importedFromRoster', '==', true).get();
let changed = 0;
for (const doc of snap.docs) {
  const p = doc.data();
  const start: Date | undefined = p.projectStartDate?.toDate?.();
  if (!start || p.academicYear) {
    console.log(`skip ${doc.id} (${start ? `already ${p.academicYear}` : 'no start date'})`);
    continue;
  }
  const academicYear = academicYearOf(start);
  console.log(`${doc.id} | ${p.facultyId} | ${p.titleHe} | ${start.toISOString().slice(0, 10)} → ${academicYear}`);
  if (apply) await doc.ref.update({ academicYear });
  changed++;
}
console.log(`${apply ? 'Updated' : 'Would update'} ${changed} of ${snap.size} imported projects.`);
process.exit(0);
