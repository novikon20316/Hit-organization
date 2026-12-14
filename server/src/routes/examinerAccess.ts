// src/routes/examinerAccess.ts
//
// PUBLIC router — deliberately NOT gated by verifyToken. External examiners
// have no Firebase Auth account; identity is derived server-side from the
// token/grant code itself (see examinerAccessController.ts).
import { Router } from 'express';
import {
  getDefenseDateStatus,
  submitExternalDefenseDates,
  getDefenseAccessStatus,
  requestOtp,
  verifyOtp,
  recordTokenAccess,
  acceptToken,
  declineToken,
  submitTokenOpinion,
  submitExternalExaminerEvaluation,
  getExternalOpinionForm,
  parseExternalOpinionUpload,
  submitExternalOpinionForm,
} from '../controllers/examinerAccessController.js';
import { uploadMiddleware, handleUploadError } from '../controllers/milestoneController.js';
import { verifyFileSignatures } from '../services/fileSignature.js';
import {
  getOnboardingStatus,
  submitExaminerIdentity,
  submitExaminerBankDetails,
  submitExaminerTaxDocument,
  submitExaminerEvaluationDocument,
  onboardingUploadMiddleware,
  handleOnboardingUploadError,
} from '../controllers/examinerOnboardingController.js';
import { examinerAccessLimiter } from '../middleware/rateLimit.js';
import { externalDraft } from '../controllers/formDraftController.js';
import { getExternalThesisExam, submitExternalAvailability, getExternalExamForm, submitExternalExamForm, signExternalExamForm, getExamSignPage, signExamByLink } from '../controllers/thesisExamController.js';

const router = Router();

router.use(examinerAccessLimiter);

// CS thesis exam — the emailed "please sign the exam form" link. Registered
// first so '/exam-sign/...' is never read as '/:token/...'.
router.get('/exam-sign/:signToken', getExamSignPage);
router.post('/exam-sign/:signToken', signExamByLink);

router.post('/:token/request-otp', requestOtp);
router.post('/:token/verify-otp', verifyOtp);
// Token status + accessLog writes (L13) — the clients used to write these
// straight to Firestore; the server now enforces the status steps.
router.post('/:token/access-log', recordTokenAccess);
router.post('/:token/accept', acceptToken);
router.post('/:token/decline', declineToken);
router.post('/:token/submit-opinion', submitTokenOpinion);
router.get('/defense/:grantCode', getDefenseAccessStatus);
router.get('/:token/defense-dates', getDefenseDateStatus);
router.post('/:token/defense-dates', submitExternalDefenseDates);
router.post('/:token/examiner-evaluation', submitExternalExaminerEvaluation);
// Examiner opinion form (thesis) — see services/examinerOpinion.ts.
router.get('/:token/opinion-form', getExternalOpinionForm);
router.post('/:token/opinion-form/parse', uploadMiddleware, handleUploadError, verifyFileSignatures, parseExternalOpinionUpload);
router.post('/:token/opinion-form', uploadMiddleware, handleUploadError, verifyFileSignatures, submitExternalOpinionForm);
// Unsent form drafts, private to this token — see services/formDrafts.ts.
router.get('/:token/drafts/:formKey', externalDraft.get);
router.put('/:token/drafts/:formKey', externalDraft.put);
router.delete('/:token/drafts/:formKey', externalDraft.delete);

// CS thesis exam (services/thesisExam.ts): date picking + the exam form.
router.get('/:token/thesis-exam', getExternalThesisExam);
router.post('/:token/thesis-exam/availability', submitExternalAvailability);
router.get('/:token/thesis-exam/form', getExternalExamForm);
router.post('/:token/thesis-exam/form', submitExternalExamForm);
router.post('/:token/thesis-exam/sign', signExternalExamForm);

// One-time (per examiner identity) onboarding — see examinerOnboardingController.ts.
router.get('/:token/onboarding-status', getOnboardingStatus);
router.post('/:token/onboarding/identity', submitExaminerIdentity);
router.post('/:token/onboarding/bank-details', submitExaminerBankDetails);
router.post('/:token/onboarding/tax-document', onboardingUploadMiddleware, handleOnboardingUploadError, submitExaminerTaxDocument);
router.post('/:token/onboarding/evaluation-document', onboardingUploadMiddleware, handleOnboardingUploadError, submitExaminerEvaluationDocument);

export default router;
