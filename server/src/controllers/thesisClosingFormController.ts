// src/controllers/thesisClosingFormController.ts
//
// "טופס מעקב בסיום תזה" — see services/thesisClosingForm.ts.
//   GET  /api/thesis-closing-forms                — staff list (admin coordinator in scope, system admin)
//   GET  /api/thesis-closing-forms/:projectId     — supervisor (fill/read) or staff (read)
//   POST /api/thesis-closing-forms/:projectId     — supervisor submits + signs (once)
import { Response } from 'express';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { isValidDocId } from '../services/idValidation.js';
import { logAuditEvent } from '../services/auditLog.js';
import { withinCoordinatorScope } from '../services/scopeAuthorization.js';
import {
  THESIS_CLOSING_COLLECTION,
  approvedDefenseOf,
  buildAutoFill,
  isElectricalThesisProject,
  notifyThesisClosingSubmitted,
  signThesisClosingForm,
  signatureValid,
  validateAnswers,
  viewerRoleFor,
} from '../services/thesisClosingForm.js';

function submissionView(doc: FirebaseFirestore.DocumentData, valid: boolean) {
  return {
    autoFill: doc.autoFill,
    answers: doc.answers,
    signature: doc.signature,
    signatureValid: valid,
    submittedAt: doc.submittedAt ?? null,
    submittedByName: doc.signature?.signerName ?? null,
  };
}

/** GET /:projectId */
export const getThesisClosingForm = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const { projectId } = req.params;
  if (!isValidDocId(projectId)) return res.status(400).json({ message: L(req, 'Invalid project.', 'מזהה הפרויקט אינו תקין.') });
  res.set('Cache-Control', 'no-store');
  try {
    const project = (await db.collection('projects').doc(projectId).get()).data();
    if (!project) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    const viewer = viewerRoleFor(req.user, project);
    if (!viewer) return res.status(403).json({ message: L(req, 'You do not have access to this form.', 'אין לך גישה לטופס זה.') });
    if (!isElectricalThesisProject(project)) {
      return res.status(404).json({ code: 'NOT_APPLICABLE', message: L(req, 'This form applies only to Electrical Engineering M.Sc. theses.', 'הטופס רלוונטי רק לתזה בתואר שני בהנדסת חשמל.') });
    }

    const existing = (await db.collection(THESIS_CLOSING_COLLECTION).doc(projectId).get()).data();
    const base = {
      projectId,
      viewer,
      projectTitle: project.titleHe || project.titleEn || '',
    };
    if (existing) {
      return res.status(200).json({ ...base, status: 'submitted', canSubmit: false, ...submissionView(existing, await signatureValid(existing)) });
    }

    const defense = await approvedDefenseOf(projectId);
    if (!defense) {
      return res.status(200).json({ ...base, status: 'not_available', canSubmit: false });
    }
    const autoFill = await buildAutoFill(project, defense.id, defense.data);
    return res.status(200).json({ ...base, status: 'open', canSubmit: viewer === 'supervisor', autoFill });
  } catch (error) {
    console.error('getThesisClosingForm error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the form.', 'טעינת הטופס נכשלה.') });
  }
};

/** POST /:projectId — body: the supervisor's answers (see validateAnswers). */
export const submitThesisClosingForm = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const uid = req.user.uid;
  const { projectId } = req.params;
  if (!isValidDocId(projectId)) return res.status(400).json({ message: L(req, 'Invalid project.', 'מזהה הפרויקט אינו תקין.') });
  try {
    const project = (await db.collection('projects').doc(projectId).get()).data();
    if (!project) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
    if (viewerRoleFor(req.user, project) !== 'supervisor') {
      return res.status(403).json({ message: L(req, "Only the thesis's supervisor can fill in this form.", 'רק מנחה התזה יכול/ה למלא טופס זה.') });
    }
    if (!isElectricalThesisProject(project)) {
      return res.status(404).json({ code: 'NOT_APPLICABLE', message: L(req, 'This form applies only to Electrical Engineering M.Sc. theses.', 'הטופס רלוונטי רק לתזה בתואר שני בהנדסת חשמל.') });
    }
    const defense = await approvedDefenseOf(projectId);
    if (!defense) {
      return res.status(409).json({ code: 'NOT_APPROVED', message: L(req, "The thesis's final grade hasn't been finally approved yet.", 'הציון הסופי של התזה טרם אושר סופית.') });
    }

    const validated = validateAnswers(req.body);
    if (!validated.ok) return res.status(400).json({ message: L(req, validated.en, validated.he) });

    const autoFill = await buildAutoFill(project, defense.id, defense.data);
    const signature = await signThesisClosingForm({
      defenseId: defense.id, signerUid: uid, facultyId: project.facultyId ?? 'electrical', autoFill, answers: validated.answers,
    });

    const ref = db.collection(THESIS_CLOSING_COLLECTION).doc(projectId);
    try {
      // create() fails if the doc exists — one signed submission per thesis.
      await ref.create({
        projectId,
        defenseMilestoneId: defense.id,
        facultyId: project.facultyId ?? '',
        major: project.major ?? null,
        studentIds: project.enrolledStudentIds ?? [],
        supervisorIds: [project.supervisorId, project.secondarySupervisorId].filter(Boolean),
        submittedBy: uid,
        autoFill,
        answers: validated.answers,
        signature,
        submittedAt: signature.signedAt,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (err: any) {
      if (err?.code === 6 || /already exists/i.test(String(err?.message))) {
        return res.status(409).json({ code: 'ALREADY_SUBMITTED', message: L(req, 'This form was already submitted and signed.', 'הטופס כבר הוגש ונחתם.') });
      }
      throw err;
    }

    await logAuditEvent({
      userId: uid,
      userRole: req.user.role,
      action: 'thesis_closing_form_submitted',
      entityType: 'project',
      entityId: projectId,
      newValue: { signatureCode: signature.code },
      userDisplayName: req.user.displayName,
    });
    void notifyThesisClosingSubmitted(projectId, project, signature.signerName, autoFill.studentNames);

    return res.status(200).json({ success: true, signature });
  } catch (error) {
    console.error('submitThesisClosingForm error:', error);
    return res.status(500).json({ message: L(req, 'Failed to submit the form.', 'הגשת הטופס נכשלה.') });
  }
};

/** GET / — submitted forms the caller may read (staff only). */
export const listThesisClosingForms = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  if (!hasAnyRole(req.user, ['administrative_secretary', 'system_admin'])) {
    return res.status(403).json({ message: L(req, 'Forbidden.', 'הפעולה אסורה.') });
  }
  res.set('Cache-Control', 'no-store');
  try {
    const user = req.user;
    const snap = await db.collection(THESIS_CLOSING_COLLECTION).get();
    const forms = snap.docs
      .map((d) => d.data())
      .filter((f) => withinCoordinatorScope(user, {
        facultyId: f.facultyId ?? '',
        ...(f.major ? { major: f.major } : {}),
        degreeLevel: 'masters',
        processType: 'thesis',
      }))
      .map((f) => ({
        projectId: f.projectId,
        studentNames: f.autoFill?.studentNames ?? [],
        supervisorNames: f.autoFill?.supervisorNames ?? [],
        thesisTitle: f.autoFill?.thesisTitle ?? '',
        finalGrade: f.autoFill?.finalGrade ?? null,
        submittedAt: f.submittedAt ?? null,
        submittedByName: f.signature?.signerName ?? null,
      }))
      .sort((a, b) => String(b.submittedAt ?? '').localeCompare(String(a.submittedAt ?? '')));
    return res.status(200).json({ forms });
  } catch (error) {
    console.error('listThesisClosingForms error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load the forms.', 'טעינת הטפסים נכשלה.') });
  }
};
