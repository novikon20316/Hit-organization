// src/routes/users.ts

import { Router, Response } from 'express';
import { verifyToken, verifyTokenOnly  } from '../middleware/auth.js';
import { eligibilityCheckLimiter, signupSyncEmailLimiter, signupSyncIpLimiter } from '../middleware/rateLimit.js';
import {
  logout,
  logLogin,
  updatePushToken,
  getUserProfile,
  syncData,
  getFullFirestore,
  changePassword,
  requestAccountDeletion,
  cancelAccountDeletion,
  verifyStudentEligibility,
  completeOnboardingTour,
  markFieldGuideSeen,
  setMyGender,
  uploadUserPhoto,
  getUserPhotoUrl,
  photoUploadMiddleware,
  getMyConfirmDetails,
  confirmMyDetails,
} from '../controllers/userController.js'
import { verifyFileSignatures } from '../services/fileSignature.js';
console.log("🔥 Loading user routes...");
import { getMyProfileFields, updateMyProfileFields, requestMyPhoneCode, verifyMyPhoneCode } from '../controllers/profileFieldsController.js';
import { getMyEmails, requestMyEmailCode, verifyMyEmailCode, removeMyEmail, setMyNotificationEmail } from '../controllers/userEmailsController.js';
import { totpLimiter } from '../middleware/rateLimit.js';
import { getMyNotificationPrefs, updateMyNotificationPrefs } from '../controllers/notificationPrefsController.js';
import { getMyCommentTemplates, updateMyCommentTemplates } from '../controllers/commentTemplatesController.js';

const router = Router();

// ─── GET /api/users/me ────────────────────────────────────────────────────────
// Returns the full Firestore user document for the authenticated user.
router.get('/me', verifyToken, getFullFirestore);
// The caller's own notification settings (services/notificationPrefs.ts).
router.get('/me/notification-prefs', verifyToken, getMyNotificationPrefs);
router.put('/me/notification-prefs', verifyToken, updateMyNotificationPrefs);
// The caller's own grading-comment snippets (controllers/commentTemplatesController.ts).
router.get('/me/comment-templates', verifyToken, getMyCommentTemplates);
router.put('/me/comment-templates', verifyToken, updateMyCommentTemplates);
router.post('/sync', verifyTokenOnly, signupSyncIpLimiter, signupSyncEmailLimiter, syncData);
// PUBLIC — called before the Firebase Auth account is created (see signup.tsx).
// Rate-limited like the other unauthenticated-by-necessity endpoints.
router.post('/verify-eligibility', eligibilityCheckLimiter, verifyStudentEligibility);
router.get('/profile', verifyToken, getUserProfile)
router.post('/update-push-token', verifyToken, updatePushToken)
router.post('/logout', verifyToken, logout)
router.post('/log-login', verifyToken, logLogin)
router.post('/change-password', verifyToken, changePassword)
router.post('/delete-account/request', verifyToken, requestAccountDeletion)
router.post('/delete-account/cancel', verifyToken, cancelAccountDeletion)
router.post('/complete-onboarding-tour', verifyToken, completeOnboardingTour)
router.post('/mark-field-guide-seen', verifyToken, markFieldGuideSeen)
router.post('/me/gender', verifyToken, setMyGender)
// The caller's own missing details (name, phone, gender) — uid from the token only.
router.get('/me/profile-fields', verifyToken, getMyProfileFields)
// First sign-in of a record made before the person signed up (services/placeholderUsers.ts).
router.get('/me/confirm-details', verifyToken, getMyConfirmDetails)
router.post('/me/confirm-details', verifyToken, confirmMyDetails)
router.put('/me/profile-fields', verifyToken, updateMyProfileFields)
// The user's own phone is saved only after the SMS code is confirmed.
router.post('/me/phone/request-code', verifyToken, totpLimiter, requestMyPhoneCode)
router.post('/me/phone/verify', verifyToken, totpLimiter, verifyMyPhoneCode)
// The caller's extra emails + notification email (services/userEmails.ts).
// Adding one needs a code emailed to that address; rate-limited like 2FA.
router.get('/me/emails', verifyToken, getMyEmails)
router.post('/me/emails/request-code', verifyToken, totpLimiter, requestMyEmailCode)
router.post('/me/emails/verify', verifyToken, totpLimiter, verifyMyEmailCode)
router.post('/me/emails/remove', verifyToken, removeMyEmail)
router.put('/me/notification-email', verifyToken, setMyNotificationEmail)
router.post('/photo', verifyToken, photoUploadMiddleware, verifyFileSignatures, uploadUserPhoto)
router.get('/:uid/photo-url', verifyToken, getUserPhotoUrl)


export default router;