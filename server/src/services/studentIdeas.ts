// src/services/studentIdeas.ts
//
// Side effect of a student being seated in any project (see
// projectEnrollment.ts): every idea of theirs still waiting for a decision
// (controllers/ideaController.ts) is closed so no supervisor accepts it
// later. An idea being accepted right now is in 'processing', not 'pending',
// so it is untouched here.

import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { notifyUser } from './notify.js';

export async function closeOpenIdeasForStudent(studentId: string): Promise<void> {
  try {
    const snap = await db.collection('ideas').where('studentId', '==', studentId).get();
    const now = new Date().toISOString();
    await Promise.all(snap.docs.filter((d) => d.data().status === 'pending').map(async (d) => {
      const data = d.data();
      await d.ref.update({
        status: 'closed',
        autoClosedReason: 'accepted_elsewhere',
        updatedAt: now,
        history: admin.firestore.FieldValue.arrayUnion({ action: 'closed', byId: 'system', byName: '', at: now }),
      });
      if (data.currentReviewerId) {
        await notifyUser({
          recipientId: data.currentReviewerId,
          type: 'general',
          titleHe: '🔒 רעיון של סטודנט/ית נסגר',
          titleEn: '🔒 Student idea closed',
          bodyHe: `${data.studentName ?? ''} התחיל/ה פרויקט אחר, והרעיון שחיכה להחלטתך נסגר.`,
          bodyEn: `${data.studentName ?? ''} started another project, so the idea waiting for your decision was closed.`,
          emailData: { message: `${data.studentName ?? ''} started another project, so the idea waiting for your decision was closed.` },
        }).catch(() => undefined);
      }
    }));
  } catch (error) {
    console.error(`closeOpenIdeasForStudent failed for ${studentId}:`, error);
  }
}
