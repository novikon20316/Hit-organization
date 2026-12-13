import { Router, Response } from 'express';
import {
  getNotificationInboxSummary,
  getUserNotificationFeed,
  markAllNotificationsAsRead,
  markNotificationsReadForScreens,
  markNotificationRead,
  getNotificationBadgeCount,
  reconcileMyTasks,
} from '../controllers/notificationController.js'
import { verifyToken } from '../middleware/auth.js';

const router = Router();

router.patch('/:notificationId/read', verifyToken, markNotificationRead)
// Dashboard polling counts
router.get('/inbox', verifyToken, getNotificationInboxSummary);
router.get('/badge-count', verifyToken, getNotificationBadgeCount)
router.get('/feed', verifyToken, getUserNotificationFeed);

// POST /trigger (send any title/body/link to any user) was removed — no
// client called it, and it let any staff account phish any user.

// 💡 The missing link! Maps the route to your batch controller function
router.post('/mark-all-read', verifyToken, markAllNotificationsAsRead);
router.post('/mark-read', verifyToken, markNotificationsReadForScreens);
router.post('/reconcile-tasks', verifyToken, reconcileMyTasks);

export default router;