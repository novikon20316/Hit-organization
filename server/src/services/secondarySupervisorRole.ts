// services/secondarySupervisorRole.ts
// The secondary_supervisor role is not handed to every supervisor. The system
// adds it to a staff member's roles the moment they are named secondary
// supervisor on a project, and takes it away again once they are secondary
// supervisor on no project. That way the "secondary supervisor" view only
// appears for people who actually have something to see there.
//
// Call syncSecondarySupervisorRole(uid) after any write that sets or clears
// a project's secondarySupervisorId (project creation, reassignment, roster
// import, pending-supervisor link) — for the new person and the one replaced.
//
// Rules:
//  - Only the `roles` array is touched; the primary `role` field never is.
//    Someone whose primary role IS secondary_supervisor keeps it.
//  - The role is only removed from people who also hold `supervisor`, so no
//    one loses their way into the app.

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { logAuditEvent } from './auditLog.js';

const ROLE = 'secondary_supervisor';

/** Projects that still count: not archived or erased. */
function counts(p: FirebaseFirestore.DocumentData): boolean {
  return !p.isArchived && p.status !== 'archived' && p.status !== 'erased';
}

export async function syncSecondarySupervisorRole(uid: string | null | undefined): Promise<'added' | 'removed' | 'unchanged'> {
  if (!uid) return 'unchanged';
  try {
    const userRef = db.collection('users').doc(uid);
    const [userSnap, projectsSnap] = await Promise.all([
      userRef.get(),
      db.collection('projects').where('secondarySupervisorId', '==', uid).get(),
    ]);
    if (!userSnap.exists) return 'unchanged';
    const user = userSnap.data()!;
    const primaryRole: string | undefined = user.role;
    const roles: string[] = Array.isArray(user.roles) ? user.roles : primaryRole ? [primaryRole] : [];
    const isSecondarySomewhere = projectsSnap.docs.some((d) => counts(d.data()));
    const hasInArray = roles.includes(ROLE);

    let next: string[] | null = null;
    if (isSecondarySomewhere && !hasInArray && primaryRole !== ROLE) {
      next = [...new Set([...(primaryRole ? [primaryRole] : []), ...roles, ROLE])];
    } else if (!isSecondarySomewhere && hasInArray && primaryRole !== ROLE
      && (primaryRole === 'supervisor' || roles.includes('supervisor'))) {
      next = roles.filter((r) => r !== ROLE);
    }
    if (!next) return 'unchanged';

    await userRef.update({ roles: next, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    const change = next.includes(ROLE) ? 'added' : 'removed';
    await logAuditEvent({
      userId: 'system',
      userRole: 'system',
      action: 'role_changed',
      entityType: 'user',
      entityId: uid,
      oldValue: { roles },
      newValue: { roles: next },
      explanation: change === 'added'
        ? 'Secondary supervisor role added automatically: named secondary supervisor on a project.'
        : 'Secondary supervisor role removed automatically: no longer secondary supervisor on any project.',
      userDisplayName: 'System',
    } as Parameters<typeof logAuditEvent>[0]);
    return change;
  } catch (err) {
    console.error('syncSecondarySupervisorRole failed for', uid, err);
    return 'unchanged';
  }
}
