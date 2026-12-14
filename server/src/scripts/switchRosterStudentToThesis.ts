// One-off (2026-12-14): a roster row imported as "project" that is really a
// thesis, whose student hasn't signed up and has done nothing yet — rebuild
// the project as a thesis through the roster import path (same placeholder
// title, thesis milestones, paused due dates).
// Usage (from server/): npx tsx src/scripts/switchRosterStudentToThesis.ts <rosterEntryId> [--apply]
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { deriveProcessType, getActiveMilestonesFor } from '../services/workflowTemplates.js';
import { placeholderProjectTitles } from '../services/placeholderTitle.js';
import { syncPreCreatedProjects } from '../services/importedStudentPlacement.js';
import { logAuditEvent } from '../services/auditLog.js';
const del = admin.firestore.FieldValue.delete();
const APPLY = process.argv.includes('--apply');
const rowId = process.argv[2] ?? '';
const rowRef = db.collection('approvedStudents').doc(rowId);
const row = (await rowRef.get()).data();
if (!row?.inProgress) throw new Error('no in-progress roster row');
if (row.inProgress.projectType === 'thesis') { console.log('already thesis'); process.exit(0); }
if (row.used) throw new Error('student already signed up — use the track-change flow instead');
const uid: string = row.placeholderUid;
const user = (await db.collection('users').doc(uid).get()).data();
if (!user?.isPlaceholder) throw new Error('placeholder record missing');
const projectId: string | undefined = row.placedProjectId ?? row.preCreatedProjectId;
const project = projectId ? (await db.collection('projects').doc(projectId).get()) : null;
const enrolled: string[] = project?.data()?.enrolledStudentIds ?? [];
if (project?.exists && enrolled.some((id) => id !== uid)) throw new Error('someone else is enrolled');
const ms = projectId ? await db.collection('milestones').where('projectId', '==', projectId).get() : null;
const worked = ms?.docs.filter((m) => { const d = m.data(); return d.status !== 'pending' || (d.fileUrls ?? []).length || d.submittedAt; }) ?? [];
if (worked.length) throw new Error(`${worked.length} milestone(s) already have activity`);
const processType = deriveProcessType(row.degreeType, 'thesis');
const thesisCount = (await getActiveMilestonesFor(row.facultyId, processType, row.major ?? null)).milestones.length;
const titles = row.inProgress.titleDefaulted ? placeholderProjectTitles('thesis', row.fullName) : null;
console.log(`${row.fullName}: project ${projectId} (${project?.data()?.titleHe}), ${ms?.size ?? 0} milestones → thesis (${processType}, ${thesisCount} milestones), title ${titles?.titleHe ?? row.inProgress.titleHe}`);
if (!APPLY) { console.log('dry run — add --apply'); process.exit(0); }
if (ms) { const b = db.batch(); ms.docs.forEach((m) => b.delete(m.ref)); await b.commit(); }
if (project?.exists) await project.ref.delete();
await db.collection('users').doc(uid).update({
  hasActiveProject: false, activeProjectId: del, activeProjectIds: del, supervisorId: del, track: 'thesis',
});
await rowRef.update({
  'inProgress.projectType': 'thesis',
  'inProgress.milestoneCountAtImport': thesisCount,
  ...(titles ? { 'inProgress.titleHe': titles.titleHe, 'inProgress.titleEn': titles.titleEn } : {}),
  placedProjectId: del, placedAt: del, preCreatedProjectId: del,
});
const result = await syncPreCreatedProjects([rowId]);
const after = (await rowRef.get()).data()!;
await logAuditEvent({
  userId: 'system', userRole: 'system_admin' as any, action: 'imported_student_placed', entityType: 'project',
  entityId: String(after.placedProjectId ?? ''), oldValue: { projectId: projectId ?? null, projectType: 'project' },
  newValue: { projectId: after.placedProjectId, projectType: 'thesis', rosterEntryId: rowId },
  explanation: 'Roster row corrected from project to thesis before the student signed up; project rebuilt as a thesis.',
});
console.log(JSON.stringify(result), 'new project', after.placedProjectId);
process.exit(0);
