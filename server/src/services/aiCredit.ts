// src/services/aiCredit.ts
//
// Tells system admins when the Anthropic account behind every AI feature has
// run out of prepaid credit. anthropicClient.ts reports each call here: the
// first "credit too low" answer marks the credit as out and alerts every
// system_admin once (bell, push, email); the next call that works clears it.
// The admin screens show a banner with the top-up link in between
// (GET /api/admin/ai-credit), and "check now" makes one tiny call to clear it.

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from '../config/firebase.js';
import { notifyUser } from './notify.js';

/** The link Anthropic's own error message gives for buying credit. */
export const AI_CREDIT_URL = 'https://platform.claude.com/buy_credits';

const STATUS_DOC = 'systemMeta/aiCredit';

export async function noteAiCreditOut(): Promise<void> {
  const ref = db.doc(STATUS_DOC);
  const isNew = await db.runTransaction(async (tx) => {
    const wasOut = (await tx.get(ref)).data()?.out === true;
    tx.set(ref, {
      out: true,
      lastFailedAt: FieldValue.serverTimestamp(),
      ...(wasOut ? {} : { since: FieldValue.serverTimestamp() }),
    }, { merge: true });
    return !wasOut;
  });
  if (isNew) await alertSystemAdmins();
}

export async function noteAiWorked(): Promise<void> {
  const ref = db.doc(STATUS_DOC);
  if ((await ref.get()).data()?.out !== true) return;
  await ref.set({ out: false, restoredAt: FieldValue.serverTimestamp() }, { merge: true });
}

export async function getAiCreditStatus(): Promise<{ out: boolean; sinceMs: number | null; url: string }> {
  const d = (await db.doc(STATUS_DOC).get()).data();
  const out = d?.out === true;
  return { out, sinceMs: out && d?.since instanceof Timestamp ? d.since.toMillis() : null, url: AI_CREDIT_URL };
}

async function alertSystemAdmins(): Promise<void> {
  const [byRole, byRoles] = await Promise.all([
    db.collection('users').where('role', '==', 'system_admin').get(),
    db.collection('users').where('roles', 'array-contains', 'system_admin').get(),
  ]);
  const ids = new Set([...byRole.docs, ...byRoles.docs].filter((d) => d.data().isActive !== false).map((d) => d.id));
  await Promise.all([...ids].map((recipientId) => notifyUser({
    recipientId,
    type: 'ai_credit_empty',
    titleHe: '💳 נגמר הקרדיט של ה-AI',
    titleEn: '💳 AI credit has run out',
    bodyHe: `המלצות ה-AI למנחים, עוזר ה-AI וניתוח התקלות אינם פועלים עד להוספת קרדיט. שאר המערכת פועלת כרגיל. להוספת קרדיט: ${AI_CREDIT_URL}`,
    bodyEn: `AI suggestions for supervisors, the AI assistant and error analysis are off until credit is added. The rest of the system works as usual. Add credit: ${AI_CREDIT_URL}`,
    taskKind: 'system_error',
    taskRoleCandidates: ['system_admin'],
    channels: { inApp: true, email: true, push: true, sms: false, whatsapp: false },
    emailData: { creditUrl: AI_CREDIT_URL },
  }).catch((err) => console.error(`AI credit alert failed for ${recipientId}:`, err))));
}
