import { ThesisSupervisorError } from '../services/thesisSupervision.js';
import admin from 'firebase-admin'
import { AuthenticatedRequest, hasAnyRole } from '../middleware/auth.js'
import { Response, RequestHandler } from 'express'
import multer from 'multer'
import { v2 as cloudinary } from 'cloudinary'
import { suggestForApplication, sumCredits, type GradesheetCourse } from '../services/applicationSuggestionModel.js'
import { normalizePrerequisites, normalizeCompletedCourses, normalizeMinAverageGrade, normalizeMinCreditPoints } from '../services/prerequisites.js'
import { notifyUser } from '../services/notify.js'
import { enrollStudentInProject } from '../services/projectEnrollment.js'
import { resolveEffectiveTrack } from '../config/studentTrack.js'
import { createMeetingEvent, isCalendarConnected } from '../services/googleCalendarService.js'
import { deleteUnusedApplicationFiles } from '../services/applicationFiles.js';
import { L } from '../utils/localize.js';
import { clientMessage } from '../utils/clientError.js';
import { authenticatedPathOf, isAuthenticatedCloudinaryUrl, signedUrlForStoredFile, unsignedStoredUrl } from '../services/protectedFiles.js';

const db = admin.firestore();

// ─── Multer setup for application document uploads (transcript/CV) ─────────
// PDF-only — applyApplication below requires transcriptUrl/cvUrl to end in
// .pdf (isPdfUrl), and applicationSuggestionModel can only read PDFs, so
// there's no reason to accept anything else here. Same
// memoryStorage+fileFilter+size-limit shape as milestoneController.ts's
// uploadMiddleware.
class UnsupportedFileTypeError extends Error {
  code = 'UNSUPPORTED_FILE_TYPE';
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      cb(new UnsupportedFileTypeError('Only PDF files are accepted.'));
      return;
    }
    cb(null, true);
  },
});
export const uploadDocumentMiddleware: RequestHandler = upload.single('file') as unknown as RequestHandler;

export const handleUploadDocumentError: import('express').ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof UnsupportedFileTypeError) {
    return res.status(400).json({ message: clientMessage(err, L(_req, 'The request could not be completed.', 'לא ניתן היה להשלים את הבקשה.')) });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ message: L(_req, 'File too large — the limit is 10MB.', 'הקובץ גדול מהמותר — הגבלת הגודל היא 10MB.') });
  }
  return next(err);
};

// ─── POST /api/applications/upload-document ─────────────────────────────────
// Authenticated replacement for the old direct-to-Cloudinary client upload
// (unsigned `student_uploads` preset, callable by anyone who extracted the
// preset name from the client bundle — see
// AUDIT_CODE_QUALITY_BUTTONS_CLOUDINARY_2026_09_24.md finding #1). Uploads to
// the same Cloudinary destination/shape (raw, .pdf) the old client-side path
// used, so the rest of the apply flow (isPdfUrl, applicationSuggestionModel)
// is unaffected — only who's allowed to trigger an upload changed.
export const uploadApplicationDocument = async (req: AuthenticatedRequest, res: Response) => {
  // Only students apply (CV / transcript). Checked before the Cloudinary
  // upload so no other account can use this endpoint as free file storage.
  if (!hasAnyRole(req.user, ['student'])) {
    return res.status(403).json({ message: L(req, 'Only students can upload application documents.', 'רק סטודנטים יכולים להעלות מסמכי מועמדות.') });
  }
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return res.status(400).json({ message: L(req, 'No file uploaded.', 'לא הועלה קובץ.') });

  try {
    const base64 = file.buffer.toString('base64');
    const dataUri = `data:${file.mimetype};base64,${base64}`;
    // L8: CVs/transcripts are `authenticated` (a plain URL 401s), under a
    // per-student folder so applyApplication can check a submitted URL is
    // the caller's own upload. The returned secure_url is only an
    // identifier — viewers get a signed link from getApplicationDocumentUrl.
    const result = await cloudinary.uploader.upload(dataUri, {
      resource_type: 'raw',
      type: 'authenticated',
      folder: `applications/${req.user!.uid}`,
      format: 'pdf',
    });
    return res.status(200).json({ url: unsignedStoredUrl(result.secure_url) });
  } catch (uploadError) {
    // Same reasoning as milestoneController.ts's submitMilestone: a
    // misconfigured/rotated Cloudinary credential shouldn't reach the
    // student as a raw SDK error.
    console.error('uploadApplicationDocument error:', uploadError);
    return res.status(502).json({ message: L(req, 'File upload failed. Please try again in a few minutes.', 'העלאת הקובץ נכשלה. נסה/י שוב בעוד מספר דקות.') });
  }
};

// Auto-populates a student's completedCourses from whatever courses/grades
// applicationSuggestionModel actually read off their uploaded transcript —
// the first real signal this system ever has for a student's grades,
// instead of relying solely on a system_admin's manual entry
// (adminController.ts; students can no longer self-report this themselves).
// Upserts by subject: a freshly-read grade overwrites whatever was there
// before (from an earlier, possibly less complete, transcript).
// Also writes accumulatedCredits (see applicationSuggestionModel.ts's
// sumCredits) in the SAME transaction as the completedCourses
// merge below — both are derived from the one transcript this application
// upload just supplied, so there's no reason to risk them landing under
// separate, potentially-interleaved writes. Unlike completedCourses (which
// upserts per-subject, keeping older courses a newer transcript doesn't
// mention), accumulatedCredits is a straight overwrite each time: it's a
// single running total for "credits so far", and a fresh transcript
// supersedes whatever total the previous one implied entirely, not just the
// courses it happens to repeat. A transcript with no credits column at all
// (sumCredits returns null) leaves accumulatedCredits
// untouched rather than blanking out a total a staff member may have entered
// manually.
async function mergeExtractedGradesIntoCompletedCourses(
  studentId: string,
  gradesheetCourses: GradesheetCourse[]
) {
  // Only completed courses: a failed one must not count as "taken" when the
  // browse list checks prerequisites.
  const extractedCourses = gradesheetCourses.filter((c) => c.status === 'passed');
  if (extractedCourses.length === 0) return;
  const studentRef = db.collection('users').doc(studentId);
  const accumulatedCredits = sumCredits(extractedCourses);

  // A plain get()-then-update() here raced against a system_admin's manual
  // edit landing in between: whichever write committed last silently
  // replaced the whole array, discarding the other's grade for any subject
  // it didn't itself touch. A transaction closes that window — Firestore
  // detects if the document changed since this read and automatically
  // retries with a fresh one, so this merge always builds on the latest
  // data no matter what else wrote to the doc in the meantime.
  await db.runTransaction(async (tx) => {
    const studentSnap = await tx.get(studentRef);
    if (!studentSnap.exists) return;

    const existing = normalizeCompletedCourses(studentSnap.data()?.completedCourses);
    const merged = new Map(existing.map((c) => [c.subject, c]));
    for (const g of extractedCourses) merged.set(g.subject, g.grade !== null ? { subject: g.subject, grade: g.grade } : { subject: g.subject });

    tx.update(studentRef, {
      completedCourses: [...merged.values()],
      ...(accumulatedCredits !== null ? { accumulatedCredits } : {}),
    });
  });
}

// ─── GET /api/applications/last-uploaded-files ───────────────────────────────
// The transcript/CV URLs from the student's most recent application (any
// status, not just pending) — lets the apply modal default to "reuse last
// file" so a repeat applicant can just click submit instead of re-uploading
// the same PDFs every time. A plain equality-only query (no orderBy) so it
// doesn't need a composite Firestore index; a student's application count is
// small enough to sort in memory.
const isPdfUrl = (url: unknown): url is string => typeof url === 'string' && url.toLowerCase().endsWith('.pdf');

export const getLastUploadedFiles = async (req: AuthenticatedRequest, res: Response) => {
  const studentId = req.user?.uid;
  if (!studentId) return res.status(401).json({ message: L(req, 'Unauthorized', 'אין הרשאה.') });
  try {
    const snap = await db.collection('applications').where('studentId', '==', studentId).get();
    if (snap.empty) return res.status(200).json({ transcriptUrl: '', cvUrl: '' });

    const byRecency = snap.docs
      .map((d) => d.data())
      .sort((a, b) => new Date(b.submittedAt ?? 0).getTime() - new Date(a.submittedAt ?? 0).getTime());

    // Applications submitted before PDF-only enforcement existed can carry a
    // non-PDF transcriptUrl/cvUrl (e.g. a .png or .docx) — offering one of
    // those back as "reuse this file" would silently resubmit a file the AI
    // screening step can't read. Each field independently falls back to the
    // most recent application that actually has a PDF there, rather than
    // "the most recent application, whatever it has."
    const transcriptUrl = byRecency.find((a) => isPdfUrl(a.transcriptUrl))?.transcriptUrl ?? '';
    const cvUrl = byRecency.find((a) => isPdfUrl(a.cvUrl))?.cvUrl ?? '';

    // transcriptUrl/cvUrl are what gets resubmitted; the *ViewUrl pair is
    // what the "view file" link opens (L8 — an authenticated stored URL
    // 401s on its own; a legacy public one comes back unchanged).
    return res.status(200).json({
      transcriptUrl,
      cvUrl,
      transcriptViewUrl: transcriptUrl ? signedUrlForStoredFile(transcriptUrl) : '',
      cvViewUrl: cvUrl ? signedUrlForStoredFile(cvUrl) : '',
    });
  } catch (error) {
    console.error('getLastUploadedFiles error:', error);
    return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
  }
};

export const pendingApplication = async(req:AuthenticatedRequest,res:Response) =>{
    const studentId = req.user?.uid;
    if(!studentId){
        return res.status(500).json({
            message: L(req, "didnt figure who the uid is for", "לא ניתן לזהות את המשתמש.")
        })
    }
    try{
        const studentDoc = await db.collection('users').doc(studentId).get();

        // 2. Correctly check if the document exists in Firestore
        if (!studentDoc.exists) {
            return res.status(404).json({ message: L(req, "User document not found.", "מסמך המשתמש לא נמצא.") });
        }
        
        // 3. Extract the data and the degree field
        const studentData = studentDoc.data();
        
        // Using 'degreeType' based on what your frontend expects, with a safe fallback
        const degree = studentData?.degreeType || 'bachelors'; 

        // 4. Query your applications collection for this student's pending applications
        // — 'awaiting_student_confirmation' included so an approved-but-not-yet-
        // started application still shows up here for the student to decide on
        // (see confirmApplicationStart below).
        const applicationsSnapshot = await db.collection('applications')
            .where('studentId', '==', studentId)
            .where('status', 'in', ['applied', 'meeting_requested', 'meeting_proposed', 'meeting_confirmed', 'awaiting_student_confirmation'])
            .get();

        // 5. Format the documents into a clean array
        // — without the AI suggestion, which is written for the supervisor.
        const pendingApps = applicationsSnapshot.docs.map(doc => {
            const { aiSuggestion: _aiSuggestion, aiReview: _aiReview, aiScreening: _aiScreening, ...application } = doc.data();
            return { id: doc.id, ...application };
        });

        // 6. Return exactly what the frontend is looking for: { applications: [...] }
        return res.status(200).json({ 
            applications: pendingApps,
            degree: degree // Included just in case you need it for debugging!
        });
    
    }catch(error){
        console.error('Failed to return the data for pendingApplication:', error);
        res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
    }
}

export const applyApplication = async(req:AuthenticatedRequest,res:Response) =>{
    const { projectId, transcriptUrl, cvUrl, notes, selectedProjectType } = req.body;
    const studentId = req.user?.uid;

    if (!studentId) {
        return res.status(401).json({ success: false, message: L(req, 'Unauthorized', 'אין הרשאה.') });
    }
    if (!projectId || typeof projectId !== 'string') {
        return res.status(400).json({ success: false, message: L(req, 'projectId is required', 'יש לציין מזהה פרויקט.') });
    }
    // Client-side pickers already restrict to .pdf, but that's only ever a
    // UI convenience — this endpoint is reachable directly with any URL, so
    // it's the actual enforcement boundary. Without this, a non-PDF file
    // (whether from a bypassed picker or the last-uploaded-files reuse path)
    // gets stored and only surfaces later as an unreadable file during AI
    // screening.
    if (!isPdfUrl(transcriptUrl) || !isPdfUrl(cvUrl)) {
        return res.status(400).json({ success: false, message: L(req, 'Transcript and CV must be PDF files.', 'הגיליון הרשמי וקורות החיים חייבים להיות בקובצי PDF.') });
    }
    // L8: a protected (authenticated) file must be this student's own upload
    // — otherwise a student who got hold of another student's stored URL
    // could attach it and have the supervisor's signed link opened for it.
    for (const url of [transcriptUrl, cvUrl]) {
        if (isAuthenticatedCloudinaryUrl(url) && !(authenticatedPathOf(url) ?? '').startsWith(`applications/${studentId}/`)) {
            return res.status(400).json({ success: false, message: L(req, 'Please upload the file again.', 'יש להעלות את הקובץ מחדש.') });
        }
    }
    try {
        // ✅ Fetch student + project in parallel (was only fetching project before)
        const [projectSnap, studentSnap] = await Promise.all([
        db.collection('projects').doc(projectId).get(),
        db.collection('users').doc(studentId).get(),
        ]);

        if (!projectSnap.exists) {
        return res.status(404).json({ success: false, message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });
        }

        const projectData = projectSnap.data() ?? {};
        const studentData = studentSnap.data() ?? {};

        // A project restricted to a specific major (set by a supervisor whose
        // own assignedMajors narrows them to it — see supervisorController.ts's
        // createSupervisorProject) rejects applicants from other majors. This
        // is the real access-control boundary for the feature — the browse
        // query/UI filter is just a convenience; a student could otherwise
        // reach this endpoint directly with any projectId. No major on the
        // project means open to every major, unchanged from today.
        if (projectData.major && studentData.major !== projectData.major) {
        return res.status(403).json({ success: false, message: L(req, 'This project is not open to your major.', 'פרויקט זה אינו פתוח לתחום הלימודים שלך.') });
        }

        // The query/UI filter a student browses through already narrows by
        // status/degree/type, but — same reasoning as the major check above
        // — this endpoint is the real access-control boundary, reachable
        // directly with any projectId. `?? [scalar]` keeps this correct
        // against pre-migration projects that only ever had the single
        // scalar degreeType/projectType field, no arrays yet.
        if (projectData.isArchived || (projectData.status && projectData.status !== 'active')) {
        return res.status(400).json({ success: false, message: L(req, 'This project is no longer accepting applications.', 'פרויקט זה אינו מקבל בקשות הצטרפות יותר.') });
        }

        const capacity = projectData.maxStudents ?? projectData.NumberOfStudents ?? 1;
        const enrolledCount = (projectData.enrolledStudentIds ?? []).length;
        if (enrolledCount >= capacity) {
        return res.status(400).json({ success: false, message: L(req, 'This project has already reached its student capacity.', 'פרויקט זה הגיע למספר הסטודנטים המרבי שלו.') });
        }

        const projectDegreeTypes: string[] = projectData.degreeTypes ?? (projectData.degreeType ? [projectData.degreeType] : []);
        const projectProjectTypes: string[] = projectData.projectTypes ?? (projectData.projectType ? [projectData.projectType] : []);

        if (projectDegreeTypes.length > 0 && !projectDegreeTypes.includes(studentData.degreeType)) {
        return res.status(403).json({ success: false, message: L(req, 'This project is not open to your degree type.', 'פרויקט זה אינו פתוח לתואר שלך.') });
        }

        // A student's thesis/project track is fixed (see config/studentTrack.ts)
        // — this is the real access-control boundary, reachable directly with
        // any projectId, same reasoning as the major/degree checks above.
        const effectiveTrack = resolveEffectiveTrack(studentData);
        if (projectProjectTypes.length > 0 && !projectProjectTypes.includes(effectiveTrack)) {
        return res.status(403).json({ success: false, message: L(req, 'This project is not open to your track.', 'פרויקט זה אינו פתוח למסלול שלך.') });
        }

        // Only a project open to more than one track actually requires the
        // student to pick — otherwise there's nothing ambiguous to choose.
        // A student's own track is fixed, so any explicit selection must
        // match it (the check above already guarantees effectiveTrack is one
        // of projectProjectTypes when this project offers more than one).
        if (projectProjectTypes.length > 1) {
        if (!selectedProjectType) {
            return res.status(400).json({ success: false, message: L(req, 'This project offers more than one track — please choose one when applying.', 'פרויקט זה מציע יותר ממסלול אחד — יש לבחור מסלול בעת ההגשה.') });
        }
        if (!projectProjectTypes.includes(selectedProjectType)) {
            return res.status(400).json({ success: false, message: L(req, 'Invalid track selection for this project.', 'בחירת המסלול אינה תקינה עבור פרויקט זה.') });
        }
        if (selectedProjectType !== effectiveTrack) {
            return res.status(403).json({ success: false, message: L(req, 'You are not eligible to apply under this track.', 'אינך זכאי/ת להגיש בקשה במסלול זה.') });
        }
        }

        // ✅ Duplicate application check
        const existing = await db.collection('applications')
        .where('studentId', '==', studentId)
        .where('projectId', '==', projectId)
        .get();

        if (!existing.empty) {
        return res.status(409).json({ success: false, message: L(req, 'You already applied to this project.', 'כבר הגשת בקשה לפרויקט זה.') });
        }

        const newApplicationRef = db.collection('applications').doc();
        await newApplicationRef.set({
        coverNote:      notes          ?? '',
        cvUrl:          cvUrl          ?? '',
        transcriptUrl:  transcriptUrl  ?? '',
        projectId,
        studentId,
        supervisorId:   projectData.supervisorId ?? null,
        facultyId:      projectData.facultyId    ?? null,

        // ✅ Denormalized fields — these are what was missing
        studentName:    studentData.displayName ?? studentData.displayNameHe ?? '',
        studentEmail:   studentData.email       ?? '',
        degreeType:     studentData.degreeType  ?? '',
        // The track this application was submitted under — the student's
        // explicit choice when the project offered more than one, else the
        // project's own single/primary projectType so the field is always
        // populated for enrollStudentInProject to resolve milestones from.
        selectedProjectType: selectedProjectType ?? projectData.projectType ?? null,
        projectTitleHe: projectData.titleHe     ?? '',
        projectTitleEn: projectData.titleEn     ?? '',

        status:         'applied',
        submittedAt:    new Date().toISOString(),
        reviewedAt:     null,
        supervisorNote: null,
        meetingDate:    null,
        });

        // Best-effort — a notification failure must never block or fail the
        // student's application submission.
        if (projectData.supervisorId) {
            try {
                const studentName = studentData.displayName ?? studentData.displayNameHe ?? '';
                await notifyUser({
                    recipientId: projectData.supervisorId,
                    type: 'application_received',
                    titleHe: '📥 התקבלה בקשה חדשה',
                    titleEn: '📥 New Application Received',
                    bodyHe: `${studentName} הגיש/ה בקשה להצטרף לפרויקט "${projectData.titleHe ?? ''}".`,
                    bodyEn: `${studentName} applied to join your project "${projectData.titleEn ?? ''}".`,
                    relatedProjectId: projectId,
                    emailData: {
                        studentName,
                        projectTitle: { he: projectData.titleHe ?? '', en: projectData.titleEn ?? '' },
                    },
                    taskKind: 'applications',
                    // recipientId is the project's supervisor specifically —
                    // a multi-role recipient (e.g. also coordinator) must not
                    // have this resolved against their primary `role` field
                    // instead (see notify.ts's NotifyParams doc comment).
                    taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
                });
            } catch (notifyError) {
                console.error(`application_received notification failed for supervisor ${projectData.supervisorId}:`, notifyError);
            }
        }

        // The AI suggestion for the supervisor (applicationSuggestionModel.ts)
        // runs in the background: the application is already saved, so the
        // student never waits for it and it can't fail their submission. If
        // it doesn't finish, the supervisor can run it from the application
        // card (refreshApplicationSuggestion below). The courses it read also
        // fill in the student's own completedCourses/accumulatedCredits.
        suggestForApplication(suggestionInput({ transcriptUrl, cvUrl, degreeType: studentData.degreeType }, projectData))
            .then(async ({ suggestion, courses }) => {
                await newApplicationRef.update({ aiSuggestion: suggestion });
                await mergeExtractedGradesIntoCompletedCourses(studentId, courses);
            })
            .catch((suggestionError) => {
                console.error(`AI suggestion failed for application ${newApplicationRef.id}:`, suggestionError);
            });

        return res.status(201).json({ success: true, message: 'Application submitted successfully.' });
    } catch (error) {
        console.error('applyApplication error:', error);
        return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
    }
};

function suggestionInput(
    application: { transcriptUrl?: string; cvUrl?: string; degreeType?: string },
    projectData: admin.firestore.DocumentData,
): Parameters<typeof suggestForApplication>[0] {
    return {
        transcriptUrl: application.transcriptUrl ?? '',
        cvUrl: application.cvUrl ?? '',
        studentDegree: application.degreeType ?? '',
        requirements: {
            // normalizePrerequisites also accepts the legacy plain string[]
            // shape, for any project created before minGrade shipped.
            prerequisites: normalizePrerequisites(projectData.prerequisites),
            requiredSkills: (Array.isArray(projectData.requiredSkills) ? projectData.requiredSkills : [])
                .filter((s: unknown): s is string => typeof s === 'string')
                .map((s: string) => s.trim())
                .filter(Boolean),
            minAverageGrade: normalizeMinAverageGrade(projectData.minAverageGrade),
            minCreditPoints: normalizeMinCreditPoints(projectData.minCreditPoints),
        },
        projectTitle: projectData.titleEn || projectData.titleHe || '',
    };
}

// ─── POST /api/applications/:id/ai-suggestion ────────────────────────────────
// Runs the AI suggestion again, on the project's CURRENT requirements — for an
// application that has none (submitted before this existed, or the AI was
// down), or after the supervisor changed the requirements. Same people as the
// decision itself: the project's supervisors, plus system_admin.
export const refreshApplicationSuggestion = async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ message: L(req, 'Unauthorized', 'אין הרשאה.') });
    const { id } = req.params;
    if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
    try {
        const applicationRef = db.collection('applications').doc(id);
        const application = (await applicationRef.get()).data();
        if (!application) return res.status(404).json({ message: L(req, 'Application not found.', 'הבקשה לא נמצאה.') });
        const projectData = application.projectId
            ? (await db.collection('projects').doc(application.projectId).get()).data()
            : undefined;
        const allowed = application.supervisorId === uid
            || projectData?.secondarySupervisorId === uid
            || hasAnyRole(req.user, ['system_admin']);
        if (!allowed) return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
        if (!projectData) return res.status(404).json({ message: L(req, 'Project not found.', 'הפרויקט לא נמצא.') });

        const { suggestion } = await suggestForApplication(suggestionInput(application, projectData));
        await applicationRef.update({ aiSuggestion: suggestion });
        return res.status(200).json({ aiSuggestion: suggestion });
    } catch (error) {
        console.error('refreshApplicationSuggestion error:', error);
        return res.status(500).json({ message: L(req, 'The AI suggestion failed. Please try again.', 'הפקת המלצת ה-AI נכשלה. יש לנסות שוב.') });
    }
};

export const withdrawApplication = async(req:AuthenticatedRequest,res:Response) =>{
    const {id} = req.params
    const student = req.user?.uid;
    if(!student){
        return res.status(404).json({
            success:false,
            message: L(req, "User is not aauthorized to do that", "המשתמש אינו מורשה לבצע פעולה זו.")
        })
    }
    if(!id || typeof id !== 'string'){
        return res.status(500).json({
            success:false,
            message: L(req, "Id is not good", "המזהה שסופק אינו תקין.")
        })
    }
    try{
        const applyRef = db.collection('applications').doc(id);
        const applySnap = await applyRef.get();

        if (!applySnap.exists) {
            return res.status(404).json({ message: L(req, 'Target application record not found.', 'רשומת הבקשה המבוקשת לא נמצאה.') });
        }

        const applicationData = applySnap.data();

        // 🔒 Security Check: Ensure the student attempting the deletion is the one who created it!
        if (applicationData?.studentId !== student) {
            return res.status(403).json({
                success: false,
                message: L(req, "Forbidden: You are not authorized to withdraw another student's application.", "אין הרשאה: אינך יכול/ה למשוך בקשה של סטודנט אחר.")
            });
        }
        await applyRef.delete();
        await deleteUnusedApplicationFiles(applicationData, student);

        return res.status(200).json({ 
            success: true, 
            message: 'withdrawel is done successfully.' 
        });
    }catch(error){
        console.error('Failed to withdraw student from application:', error);
        res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
    }
}

// ─── GET /api/applications/:id/document-url?kind=cv|transcript ───────────────
// L8: the only way a viewer gets an openable link to a protected CV or
// transcript. Same audience as firestore.rules' applications read rule: the
// applicant, the project's supervisor, a cross-faculty user, or a manager /
// grad-school head of the application's faculty. A legacy public URL is
// returned unchanged, so old applications keep opening the same way.
const CROSS_FACULTY_ROLES_ALL = ['grad_school_head', 'internal_examiner'];
const FACULTY_MANAGER_ROLES = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head'];

export const getApplicationDocumentUrl = async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user?.uid;
    if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized', 'אין הרשאה.') });
    const { id } = req.params;
    const kind = req.query.kind;
    if (!id || typeof id !== 'string' || (kind !== 'cv' && kind !== 'transcript')) {
        return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
    }
    try {
        const snap = await db.collection('applications').doc(id).get();
        const data = snap.data();
        const url = data?.[kind === 'cv' ? 'cvUrl' : 'transcriptUrl'];
        if (!data || typeof url !== 'string' || !url) {
            return res.status(404).json({ message: L(req, 'File not found.', 'הקובץ לא נמצא.') });
        }

        let allowed = data.studentId === uid || (!!data.supervisorId && data.supervisorId === uid);
        if (!allowed) {
            // Mirrors the rules' isCrossFaculty / isFacultyManager+sameFaculty,
            // which read the user doc (coordinatorScopeFacultyIds isn't on req.user).
            const userSnap = await db.collection('users').doc(uid).get();
            const u = userSnap.data() ?? {};
            const role = u.role as string | undefined;
            const facultyId = u.facultyId as string | undefined;
            const scopeIds: string[] = Array.isArray(u.coordinatorScopeFacultyIds) ? u.coordinatorScopeFacultyIds : [];
            const appFaculty = (data.facultyId as string | undefined) ?? '';
            const active = u.isActive !== false;
            const crossFaculty = role === 'system_admin' || (!!role && CROSS_FACULTY_ROLES_ALL.includes(role) && facultyId === 'all');
            const sameFaculty = facultyId === appFaculty || facultyId === 'all' || scopeIds.includes(appFaculty) || scopeIds.includes('all');
            allowed = active && (crossFaculty || (!!role && FACULTY_MANAGER_ROLES.includes(role) && sameFaculty));
        }
        if (!allowed) return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });

        return res.status(200).json({ url: signedUrlForStoredFile(url) });
    } catch (error) {
        console.error('getApplicationDocumentUrl error:', error);
        return res.status(500).json({ message: L(req, 'Failed to open the file.', 'פתיחת הקובץ נכשלה.') });
    }
};

// ─── POST /api/applications/:id/confirm-start ────────────────────────────────
// A supervisor's approval no longer starts the project on its own (see
// supervisorController.ts's handleApplicationDecision) — it puts the
// application into 'awaiting_student_confirmation' and leaves the actual
// start up to the student, since they may hold several approvals/pending
// applications at once. 'yes' does the real enrollment (and, via
// enrollStudentInProject, auto-closes every other pending application —
// same as the old immediate-enroll-on-approval behavior, just deferred to
// here); 'no' just closes this one application and lets every other one the
// student has stand untouched.
export const confirmApplicationStart = async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const { decision } = req.body;
    const studentId = req.user?.uid;

    if (!studentId) return res.status(401).json({ success: false, message: L(req, 'Unauthorized', 'אין הרשאה.') });
    if (decision !== 'yes' && decision !== 'no') {
        return res.status(400).json({ success: false, message: L(req, "decision must be 'yes' or 'no'.", "יש לבחור החלטה של 'כן' או 'לא'.") });
    }
    if (!id || typeof id !== 'string') {
        return res.status(400).json({ success: false, message: L(req, 'A valid application id is required.', 'יש לציין מזהה בקשה תקין.') });
    }

    try {
        const applicationRef = db.collection('applications').doc(id);
        const appSnap = await applicationRef.get();

        if (!appSnap.exists) return res.status(404).json({ success: false, message: L(req, 'Application not found.', 'הבקשה לא נמצאה.') });

        const appData = appSnap.data() ?? {};

        // 🔒 Security check: only the applicant themself can decide this.
        if (appData.studentId !== studentId) {
            return res.status(403).json({
                success: false,
                message: L(req, "Forbidden: you are not authorized to decide on another student's application.", "אין הרשאה: אינך יכול/ה להכריע בבקשה של סטודנט אחר."),
            });
        }

        if (appData.status !== 'awaiting_student_confirmation') {
            return res.status(409).json({ success: false, message: L(req, 'This application is not awaiting your confirmation.', 'בקשה זו אינה מחכה לאישורך.') });
        }

        const { projectId, supervisorId, facultyId, projectTitleHe, projectTitleEn, studentName, degreeType, selectedProjectType } = appData;
        const track = degreeType && selectedProjectType ? { degreeType, projectType: selectedProjectType } : undefined;

        if (decision === 'yes') {
            try {
                // Same canonical enrollment write the supervisor-approval path used
                // to call directly — auto-closes every other pending application.
                await enrollStudentInProject(projectId, studentId, supervisorId, facultyId ?? '', track);
            } catch (enrollError: any) {
                if (enrollError?.message === 'Student already has an active project.') {
                    return res.status(409).json({ success: false, message: L(req, 'You already have an active project.', 'יש לך כבר פרויקט פעיל.') });
                }
                if (enrollError?.message === 'This project has already reached its student capacity.') {
                    return res.status(409).json({ success: false, message: enrollError.message });
                }
                if (enrollError instanceof ThesisSupervisorError) {
                    return res.status(enrollError.status).json({ success: false, message: L(req, enrollError.en, enrollError.he) });
                }
                throw enrollError;
            }

            await applicationRef.update({ status: 'approved', confirmedAt: new Date().toISOString() });
        } else {
            await applicationRef.update({ status: 'declined_by_student', reviewedAt: new Date().toISOString() });

            if (supervisorId) {
                await notifyUser({
                    recipientId:      supervisorId,
                    type:             'application_declined_by_student',
                    titleHe:          '😕 הסטודנט/ית החליט/ה שלא להתחיל בפרויקט',
                    titleEn:          '😕 Student decided not to start the project',
                    bodyHe:           `${studentName ?? ''} בחר/ה שלא להתחיל את "${projectTitleHe ?? ''}" לאחר שהבקשה אושרה.`,
                    bodyEn:           `${studentName ?? ''} decided not to start "${projectTitleEn ?? ''}" after their application was approved.`,
                    relatedProjectId: projectId ?? null,
                    emailData: {
                        studentName: studentName ?? '',
                        projectTitle: { he: projectTitleHe ?? '', en: projectTitleEn ?? '' },
                    },
                    taskKind: 'applications',
                    // See the identical comment on the application_received
                    // notification above — recipientId is the supervisor
                    // specifically, not necessarily their primary role.
                    taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
                }).catch((notifyError) => {
                    console.error(`application_declined_by_student notification failed for supervisor ${supervisorId}:`, notifyError);
                });
            }
        }

        return res.status(200).json({ success: true });
    } catch (error) {
        console.error('confirmApplicationStart error:', error);
        return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
    }
};

// ─── POST /api/applications/:id/confirm-meeting ──────────────────────────────
// The student's half of the meeting-scheduling flow — see
// supervisorController.ts's proposeMeeting for the supervisor's half. Picking
// one of the proposed slots locks it in, best-effort creates the event on the
// supervisor's Google Calendar (with the student as an attendee — Google
// emails them the invite itself, no student-side OAuth needed), and notifies
// both sides. The application's status/approval flow is untouched by this —
// see the 'meeting_confirmed' entry in handleApplicationDecision's status
// guard — the supervisor still separately approves or rejects afterward.
export const confirmMeetingSlot = async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const { selectedSlot } = req.body;
    const studentId = req.user?.uid;

    if (!studentId) return res.status(401).json({ success: false, message: L(req, 'Unauthorized', 'אין הרשאה.') });
    if (!id || typeof id !== 'string') {
        return res.status(400).json({ success: false, message: L(req, 'A valid application id is required.', 'יש לציין מזהה בקשה תקין.') });
    }
    if (!selectedSlot || typeof selectedSlot !== 'string') {
        return res.status(400).json({ success: false, message: L(req, 'selectedSlot is required.', 'יש לבחור מועד.') });
    }

    try {
        const applicationRef = db.collection('applications').doc(id);
        const appSnap = await applicationRef.get();
        if (!appSnap.exists) return res.status(404).json({ success: false, message: L(req, 'Application not found.', 'הבקשה לא נמצאה.') });

        const appData = appSnap.data()!;
        if (appData.studentId !== studentId) {
            return res.status(403).json({
                success: false,
                message: L(req, "Forbidden: you are not authorized to decide on another student's application.", "אין הרשאה: אינך יכול/ה להכריע בבקשה של סטודנט אחר."),
            });
        }
        if (appData.status !== 'meeting_proposed') {
            return res.status(409).json({ success: false, message: L(req, 'This application has no pending meeting proposal.', 'לבקשה זו אין הצעת פגישה בהמתנה.') });
        }
        const meetingSlots: string[] = appData.meetingSlots ?? [];
        if (!meetingSlots.includes(selectedSlot)) {
            return res.status(400).json({ success: false, message: L(req, 'That time was not one of the proposed slots.', 'המועד שנבחר אינו אחד מהמועדים שהוצעו.') });
        }

        const { projectId, supervisorId, projectTitleHe, projectTitleEn, studentName, studentEmail } = appData;

        // Transaction, not a plain get()-then-update(): a double-click (or
        // the student picking two different proposed slots from two tabs)
        // could otherwise both pass the `status !== 'meeting_proposed'`
        // check above before either writes, and both go on to create a
        // Calendar event / send notifications below — last write wins on
        // which slot actually sticks, with a duplicate event/notification
        // either way.
        try {
            await db.runTransaction(async (transaction) => {
                const freshSnap = await transaction.get(applicationRef);
                if (freshSnap.data()?.status !== 'meeting_proposed') throw new Error('ALREADY_DECIDED');
                transaction.update(applicationRef, {
                    status: 'meeting_confirmed',
                    meetingDate: selectedSlot,
                    meetingConfirmedAt: new Date().toISOString(),
                    meetingReminderSent: false,
                });
            });
        } catch (err: any) {
            if (err?.message === 'ALREADY_DECIDED') {
                return res.status(409).json({ success: false, message: L(req, 'This application has no pending meeting proposal.', 'לבקשה זו אין הצעת פגישה בהמתנה.') });
            }
            throw err;
        }

        // Calendar sync is additive, not load-bearing — the meeting is
        // already confirmed above regardless of whether this succeeds (no
        // Calendar configured, supervisor never connected it, a revoked
        // grant, a transient API error — all just skip silently, matching
        // notifyUser's own "never let a channel failure block the flow"
        // contract elsewhere in this codebase).
        let calendarLink: string | null = null;
        if (supervisorId && studentEmail && await isCalendarConnected(supervisorId).catch(() => false)) {
            try {
                const event = await createMeetingEvent({
                    supervisorId,
                    studentEmail,
                    titleHe: `פגישה עם ${studentName ?? ''} — ${projectTitleHe ?? ''}`,
                    titleEn: `Meeting with ${studentName ?? ''} — ${projectTitleEn ?? ''}`,
                    startTime: new Date(selectedSlot),
                });
                calendarLink = event.htmlLink;
                await applicationRef.update({ meetingCalendarEventId: event.eventId });
            } catch (calendarError) {
                console.error(`confirmMeetingSlot: Google Calendar sync failed for supervisor ${supervisorId}:`, calendarError);
            }
        }

        const meetingTimeHe = new Date(selectedSlot).toLocaleString('he-IL', { dateStyle: 'full', timeStyle: 'short' });
        const meetingTimeEn = new Date(selectedSlot).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' });

        await notifyUser({
            recipientId: studentId,
            type: 'meeting_confirmed',
            titleHe: 'נקבעה פגישה ✅',
            titleEn: 'Meeting Confirmed ✅',
            bodyHe: `נקבעה פגישה עם המנחה בנוגע לפרויקט "${projectTitleHe ?? ''}", בתאריך ${meetingTimeHe}.`,
            bodyEn: `A meeting with your supervisor was confirmed for "${projectTitleEn ?? ''}", on ${meetingTimeEn}.`,
            relatedProjectId: projectId ?? null,
            emailData: {
                projectTitle: { he: projectTitleHe ?? '', en: projectTitleEn ?? '' },
                meetingTime: { he: meetingTimeHe, en: meetingTimeEn },
                ...(calendarLink ? { calendarLink } : {}),
            },
        }).catch((err) => console.error(`meeting_confirmed notify failed for student ${studentId}:`, err));

        if (supervisorId) {
            await notifyUser({
                recipientId: supervisorId,
                type: 'meeting_confirmed',
                titleHe: 'הסטודנט/ית אישר/ה מועד לפגישה ✅',
                titleEn: 'Student Confirmed a Meeting Time ✅',
                bodyHe: `${studentName ?? ''} בחר/ה מועד לפגישה בנוגע ל-"${projectTitleHe ?? ''}": ${meetingTimeHe}.`,
                bodyEn: `${studentName ?? ''} picked a meeting time for "${projectTitleEn ?? ''}": ${meetingTimeEn}.`,
                relatedProjectId: projectId ?? null,
                emailData: {
                    projectTitle: { he: projectTitleHe ?? '', en: projectTitleEn ?? '' },
                    meetingTime: { he: meetingTimeHe, en: meetingTimeEn },
                    ...(calendarLink ? { calendarLink } : {}),
                },
                taskKind: 'applications',
                // See the identical comment on the application_received
                // notification above — recipientId is the supervisor
                // specifically, not necessarily their primary role.
                taskRoleCandidates: ['supervisor', 'secondary_supervisor'],
            }).catch((err) => console.error(`meeting_confirmed notify failed for supervisor ${supervisorId}:`, err));
        }

        return res.status(200).json({ success: true, meetingDate: selectedSlot, calendarLink });
    } catch (error) {
        console.error('confirmMeetingSlot error:', error);
        return res.status(500).json({ message: L(req, 'Internal server error', 'שגיאת שרת פנימית.') });
    }
};