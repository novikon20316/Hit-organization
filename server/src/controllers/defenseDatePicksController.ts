// src/controllers/defenseDatePicksController.ts
//
// The supervisor's side of the coordinator-picks defense mode (see
// services/defenseScheduling.ts — Electrical M.Sc. project "סמינר, מצגת
// הפרויקט וההגנה"): the examiners and the project's supervisor each pick
// COORDINATOR_PICK_COUNT dates, then the administrative coordinator decides.
// Examiners submit through the existing examiner endpoints; this is the
// supervisor's equivalent.
//
// GET  /api/supervisor/defense-date-picks
// POST /api/supervisor/milestones/:milestoneId/defense-dates   { candidateDates: string[] }

import { Response } from 'express';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import {
  COORDINATOR_PICK_COUNT,
  DEFENSE_DATE_COORDINATOR,
  submitCandidateDatesAndResolve,
  supervisorPickKey,
} from '../services/defenseScheduling.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';

dayjs.extend(utc);
dayjs.extend(timezone);
const TZ = 'Asia/Jerusalem';

function isoDay(value: any): string | null {
  const d = value?.toDate?.();
  return d ? dayjs(d).tz(TZ).format('YYYY-MM-DD') : null;
}

export const getSupervisorDefenseDatePicks = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  try {
    const snap = await db.collection('milestones')
      .where('supervisorId', '==', uid)
      .where('status', 'in', ['awaiting_defense_date', DEFENSE_DATE_COORDINATOR])
      .get();
    const docs = snap.docs.filter((d) => d.data().dateMatching?.mode === 'coordinator_picks');

    const items = await Promise.all(docs.map(async (doc) => {
      const m = doc.data();
      const dm = m.dateMatching;
      const key = supervisorPickKey(uid);
      const round = dm.rounds?.[dm.currentRound];
      const mine = dm.submissions?.[key];
      const submitted = !!mine && mine.roundIndex === dm.currentRound;
      const [projectSnap, ...studentSnaps] = await Promise.all([
        db.collection('projects').doc(m.projectId).get(),
        ...(m.studentIds ?? []).map((sid: string) => db.collection('users').doc(sid).get()),
      ]);
      const project = projectSnap.data() ?? {};
      return {
        milestoneId: doc.id,
        projectId: m.projectId,
        projectTitleHe: project.titleHe ?? '',
        projectTitleEn: project.titleEn ?? '',
        milestoneNameHe: m.nameHe ?? '',
        milestoneNameEn: m.nameEn ?? '',
        studentNames: studentSnaps.map((s) => s.data()?.displayName).filter(Boolean),
        examinerNames: (m.defensePanel ?? []).map((p: any) => p.displayName),
        status: m.status,
        inCurrentRound: !!round?.panel?.includes(key),
        requiredDates: dm.requiredDates ?? COORDINATOR_PICK_COUNT,
        windowStart: isoDay(dm.windowStart),
        windowEnd: isoDay(dm.windowEnd),
        myDates: submitted ? (mine.candidateDates ?? []) : null,
      };
    }));

    return res.status(200).json({ items: items.filter((i) => i.inCurrentRound) });
  } catch (error) {
    console.error('getSupervisorDefenseDatePicks error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load defense date requests.', 'טעינת בקשות מועדי ההגנה נכשלה.') });
  }
};

export const submitSupervisorDefenseDates = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  const { milestoneId } = req.params;
  const candidateDates = req.body?.candidateDates;
  if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!isValidDocId(milestoneId)) return res.status(400).json({ message: L(req, 'Invalid milestone id.', 'מזהה אבן הדרך לא תקין.') });
  if (!Array.isArray(candidateDates) || !candidateDates.every((d) => typeof d === 'string')) {
    return res.status(400).json({ message: L(req, 'candidateDates must be a list of dates.', 'יש לשלוח רשימת תאריכים.') });
  }
  if (candidateDates.length !== COORDINATOR_PICK_COUNT || new Set(candidateDates).size !== COORDINATOR_PICK_COUNT) {
    return res.status(400).json({
      message: L(req, `Pick exactly ${COORDINATOR_PICK_COUNT} different dates.`, `יש לבחור בדיוק ${COORDINATOR_PICK_COUNT} תאריכים שונים.`),
    });
  }

  const milestoneSnap = await db.collection('milestones').doc(milestoneId as string).get();
  const milestone = milestoneSnap.data();
  if (!milestone) return res.status(404).json({ message: L(req, 'Milestone not found.', 'אבן הדרך לא נמצאה.') });
  if (milestone.supervisorId !== uid) {
    return res.status(403).json({ message: L(req, 'Only the project supervisor picks these dates.', 'רק המנחה של הפרויקט בוחר/ת תאריכים אלה.') });
  }
  if (milestone.dateMatching?.mode !== 'coordinator_picks') {
    return res.status(409).json({ message: L(req, 'This defense does not ask the supervisor for dates.', 'בהגנה זו המנחה אינו/ה נדרש/ת לבחור תאריכים.') });
  }
  if (milestone.status !== 'awaiting_defense_date') {
    return res.status(409).json({ message: L(req, 'Date picking for this defense is closed.', 'בחירת התאריכים להגנה זו נסגרה.') });
  }

  try {
    const result = await submitCandidateDatesAndResolve(milestoneId as string, supervisorPickKey(uid), candidateDates);
    await logAuditEvent({
      userId: uid,
      userRole: req.user?.role ?? 'supervisor',
      action: 'examiner_dates_submitted',
      entityType: 'milestone',
      entityId: milestoneId as string,
      newValue: { candidateDates, as: 'supervisor' },
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('submitSupervisorDefenseDates error:', error);
    return res.status(400).json({ message: clientMessage(error, L(req, 'Failed to submit the dates.', 'שליחת התאריכים נכשלה.')) });
  }
};
