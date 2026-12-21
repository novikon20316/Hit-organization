import express from 'express';
import {
  setup2FA, verify2FA, login2FA, twoFactorSessionStatus,
  requestTotpRecoveryCode, verifyTotpRecoveryCode,
  requestBiometricSetupCode, verifyBiometricSetupCode, reportBiometricExhaustedAttempt,
  registerBiometricDevice, unregisterBiometricDevice, biometricLoginHandler, reportBiometricDeviceExhausted,
} from '../controllers/authController.js';
import { verifyToken } from '../middleware/auth.js';
import { totpLimiter, biometricLoginLimiter, biometricDeviceExhaustedLimiter } from '../middleware/rateLimit.js';

const router = express.Router();

router.get('/2fa/session-status', verifyToken, twoFactorSessionStatus);
router.post('/2fa/setup', verifyToken, totpLimiter, setup2FA);
router.post('/2fa/verify', verifyToken, totpLimiter, verify2FA);
router.post('/2fa/validate', verifyToken, totpLimiter, login2FA); // called during login step 2
router.post('/2fa/recovery/request', verifyToken, totpLimiter, requestTotpRecoveryCode); // lost-authenticator: step 1, email a code
router.post('/2fa/recovery/verify',  verifyToken, totpLimiter, verifyTotpRecoveryCode);  // lost-authenticator: step 2, issue new QR

// Biometric (Face ID / fingerprint) login setup — same guessable-6-digit-
// code throttling as the 2FA codes above.
router.post('/biometric/request-code', verifyToken, totpLimiter, requestBiometricSetupCode);
router.post('/biometric/verify-code',  verifyToken, totpLimiter, verifyBiometricSetupCode);
router.post('/biometric/report-exhausted', verifyToken, totpLimiter, reportBiometricExhaustedAttempt);

// Device-registered biometric login (services/biometricDevices.ts). register/
// unregister need a signed-in session; login and report-device-exhausted are
// the sign-in itself, so they take the device's own secret instead of a token
// and each have their own unauthenticated, fail-closed rate limit.
router.post('/biometric/register',   verifyToken, totpLimiter, registerBiometricDevice);
router.post('/biometric/unregister', verifyToken, unregisterBiometricDevice);
router.post('/biometric/login',      biometricLoginLimiter, biometricLoginHandler);
router.post('/biometric/report-device-exhausted', biometricDeviceExhaustedLimiter, reportBiometricDeviceExhausted);

export default router;