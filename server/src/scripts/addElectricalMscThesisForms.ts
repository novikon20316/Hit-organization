// src/scripts/addElectricalMscThesisForms.ts
//
// Electrical M.Sc. THESIS only (facultyId electrical, major
// electrical_engineering, processType msc_thesis — not msc_project, not
// B.Sc.): attaches two blank Word forms to two milestones as
// `studentFormTemplate` (see workflowTemplates.ts):
//   "הצעת מחקר"        ← טופס הצעת מחקר.docx
//   "דוח התקדמות התזה" ← טופס דוח התקדמות תזה.docx
// Students see the instructions + a download link on the milestone, and the
// server only accepts a submission holding that form, filled in (see
// studentFormCheck.ts).
//
// What it does:
//   1. Reads the CURRENT approved template (not the seed script) and finds
//      both milestones by name. Stops if either is missing, doesn't ask for
//      a file, or uses an online student form.
//   2. Reads each form's text locally, picks its headings and self-checks:
//      the blank form must be refused as "blank".
//   3. Runs the new milestones through validateMilestones (the editor's
//      save path) to prove the field survives a later editor save.
//   4. --apply: uploads both forms to Cloudinary, proposes + approves a new
//      template version (from_now_on), re-pins in-progress Electrical M.Sc.
//      thesis projects that were on the replaced version, and copies the
//      form onto their matching milestones that are still with the student
//      ('pending'/'rejected'). Others are listed, not touched.
//
// SAFE BY DEFAULT: dry run unless you pass --apply.
//
// Usage (from server/):
//   npx tsx src/scripts/addElectricalMscThesisForms.ts          # dry run
//   npx tsx src/scripts/addElectricalMscThesisForms.ts --apply  # writes

import 'dotenv/config'; // for CLOUDINARY_* (config/firebase.ts doesn't load .env)
import fs from 'fs';
import admin from 'firebase-admin';
import { v2 as cloudinary } from 'cloudinary';
import { db } from '../config/firebase.js';
import {
  approveWorkflowTemplate,
  findApprovedTemplateId,
  proposeWorkflowTemplate,
  type StudentFormTemplateSpec,
  type WorkflowMilestoneSpec,
} from '../services/workflowTemplates.js';
import { validateMilestones } from '../controllers/workflowTemplateController.js';
import { extractWordText } from '../services/wordText.js';
import { checkStudentFormSubmission, markersFound, normalizeFormText } from '../services/studentFormCheck.js';

const APPLY = process.argv.includes('--apply');
const SEED_ACTOR = 'system-seed-script:addElectricalMscThesisForms';
const FACULTY_ID = 'electrical';
const MAJOR = 'electrical_engineering';
const PROCESS_TYPE = 'msc_thesis';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface FormDef {
  milestoneNameHe: string;
  localPath: string;
  fileName: string;
  publicId: string;
  instructionsHe: string;
  instructionsEn: string;
  markers: string[];
  minAddedWords: number;
}

const FORMS: FormDef[] = [
  {
    milestoneNameHe: 'הצעת מחקר',
    localPath: 'C:\\Users\\dorno\\Downloads\\טופס הצעת מחקר.docx',
    fileName: 'טופס הצעת מחקר.docx',
    publicId: 'electrical-msc-thesis-research-proposal-form.docx',
    instructionsHe: 'יש להוריד את טופס הצעת המחקר, למלא את כל סעיפי הטופס ולהגיש אותו מלא באבן דרך זו. ההגשה תתקבל רק אם צורף הטופס הזה לאחר מילויו.',
    instructionsEn: 'Download the research proposal form, fill in all its sections and submit it, filled in, on this milestone. The submission is accepted only with this form, filled in.',
    markers: [
      'הצעה לפרויקט גמר מחקרי',
      'פרטי הסטודנט',
      'פרטי המנחה',
      'כותרת עבודת המחקר',
      'רקע ורציונל למחקר',
      'מטרת המחקר',
      'תכנית עבודת המחקר',
      'רשימה ביבליוגרפית',
      'תוצרי המחקר',
      'פעילויות ואבני דרך בביצוע המחקר',
      'הציוד הנדרש לביצוע מחקר',
      'סיכונים ודרכי התמודדות',
    ],
    minAddedWords: 40,
  },
  {
    milestoneNameHe: 'דוח התקדמות התזה',
    localPath: 'C:\\Users\\dorno\\Downloads\\טופס דוח התקדמות תזה.docx',
    fileName: 'טופס דוח התקדמות תזה.docx',
    publicId: 'electrical-msc-thesis-progress-report-form.docx',
    instructionsHe: 'יש להוריד את טופס דו"ח ההתקדמות, למלא את פרטי הסטודנט/ית ואת שלבי העבודה ולהגיש אותו מלא באבן דרך זו. ההגשה תתקבל רק אם צורף הטופס הזה לאחר מילויו.',
    instructionsEn: 'Download the progress report form, fill in your details and work stages and submit it, filled in, on this milestone. The submission is accepted only with this form, filled in.',
    markers: [
      'טופס דוח התקדמות בעבודת המחקר',
      'שנת התחלה ללימודים',
      'נושא המחקר',
      'שם מנחה ראשי',
      'דיווח הסטודנט',
      'שלבי העבודה',
      'פירוט המשימות העתידיות',
      'חוות דעת המנחה',
      'אישור ראש התכנית ללימודי מוסמכים',
    ],
    minAddedWords: 15,
  },
];

/** Names compared without quote marks/spacing (דו"ח = דוח). */
const sameName = (a: string, b: string) => normalizeFormText(a) === normalizeFormText(b);

async function main() {
  console.log(APPLY ? 'APPLYING — uploads + writes.' : 'DRY RUN — pass --apply to upload and write.');
  const current = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
  if (!current) throw new Error(`No approved ${FACULTY_ID}/${PROCESS_TYPE}/major=${MAJOR} template.`);
  console.log(`\nCurrent approved template ${current.id}:`);
  for (const m of [...current.milestones].sort((a, b) => a.order - b.order)) {
    console.log(`  ${m.order}. "${m.nameHe}" type=${m.type} submit=${m.submissionRequirement ?? '(unset)'} files=${(m.allowedFileTypes ?? []).join(',') || '(any)'}${m.studentFormTemplate ? ' [has form]' : ''}`);
  }

  // ── 1+2. Find milestones, read forms, self-check ─────────────────────────
  const specs = new Map<string, StudentFormTemplateSpec>(); // by milestone type
  for (const f of FORMS) {
    const ms = current.milestones.filter((m) => sameName(m.nameHe, f.milestoneNameHe));
    if (ms.length !== 1) throw new Error(`Expected exactly one milestone named "${f.milestoneNameHe}", found ${ms.length}. Check the names above.`);
    const m = ms[0]!;
    if (m.submissionRequirement !== 'file' && m.submissionRequirement !== 'both') {
      throw new Error(`"${m.nameHe}" doesn't ask for a file (submissionRequirement=${m.submissionRequirement}). Set it to file/both in the editor first.`);
    }
    if (m.studentFormFields?.length) throw new Error(`"${m.nameHe}" uses an online student form — the Word form would never be checked.`);
    if (m.allowedFileTypes?.length && !m.allowedFileTypes.includes('word')) {
      console.warn(`  ⚠ "${m.nameHe}" doesn't allow Word files (${m.allowedFileTypes.join(',')}) — students can only send a PDF of the form.`);
    }

    if (!fs.existsSync(f.localPath)) throw new Error(`File not found: ${f.localPath}`);
    const buffer = fs.readFileSync(f.localPath);
    const skeletonText = await extractWordText(buffer);
    if (skeletonText.includes('\uFFFD')) throw new Error(`Garbled text read from ${f.fileName}.`);
    const missing = f.markers.filter((mk) => markersFound(skeletonText, [mk]) === 0);
    if (missing.length) throw new Error(`${f.fileName}: headings not found in the form itself: ${missing.join(' | ')}`);

    const spec: StudentFormTemplateSpec = {
      fileUrl: `https://placeholder.invalid/${f.publicId}`, // real URL after upload
      fileName: f.fileName,
      instructionsHe: f.instructionsHe,
      instructionsEn: f.instructionsEn,
      requiredMarkers: f.markers,
      skeletonText,
      minAddedWords: f.minAddedWords,
    };
    const blankVerdict = await checkStudentFormSubmission(spec, [{ buffer, mimetype: DOCX_MIME, originalname: f.fileName }]);
    if (!blankVerdict?.messageHe.includes('ללא מילוי')) throw new Error(`${f.fileName}: self-check failed — the blank form was not refused as blank (${blankVerdict?.messageHe ?? 'accepted'}).`);
    console.log(`\n"${m.nameHe}" (type ${m.type}) ← ${f.fileName}: ${f.markers.length} headings (needs ${Math.ceil(f.markers.length * 0.75)}), +${f.minAddedWords} words to count as filled; blank form refused ✓`);
    specs.set(m.type, spec);
  }

  // ── 4a. Upload ───────────────────────────────────────────────────────────
  if (APPLY) {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME!,
      api_key: process.env.CLOUDINARY_API_KEY!,
      api_secret: process.env.CLOUDINARY_API_SECRET!,
    });
    for (const f of FORMS) {
      const type = current.milestones.find((m) => sameName(m.nameHe, f.milestoneNameHe))!.type;
      const result = await cloudinary.uploader.upload(f.localPath, {
        resource_type: 'raw',
        folder: 'milestone-forms',
        public_id: f.publicId,
        overwrite: true,
        invalidate: true,
      });
      specs.get(type)!.fileUrl = result.secure_url;
      console.log(`Uploaded ${f.fileName} → ${result.secure_url}`);
    }
  }

  // ── 3. Editor round-trip ─────────────────────────────────────────────────
  const milestones: WorkflowMilestoneSpec[] = current.milestones.map((m) => {
    const spec = specs.get(m.type);
    return spec ? { ...m, studentFormTemplate: spec } : m;
  });
  const why = { he: '', en: '' };
  const roundTrip = validateMilestones(JSON.parse(JSON.stringify(milestones)), why);
  if (!roundTrip) throw new Error(`The template would not pass the editor's save check: ${why.en}`);
  for (const type of specs.keys()) {
    const after = roundTrip.find((m) => m.type === type)?.studentFormTemplate;
    if (!after || after.fileUrl !== specs.get(type)!.fileUrl || after.skeletonText !== specs.get(type)!.skeletonText) {
      throw new Error(`studentFormTemplate on ${type} does not survive validateMilestones.`);
    }
  }
  console.log('\nEditor round-trip (validateMilestones): both forms survive ✓');

  // ── 4b. New template version ─────────────────────────────────────────────
  let templateId = current.id;
  if (APPLY) {
    const { id } = await proposeWorkflowTemplate({
      facultyId: FACULTY_ID,
      processType: PROCESS_TYPE,
      major: MAJOR,
      milestones,
      createdBy: SEED_ACTOR,
      note: 'Research proposal + thesis progress report: students download the Word form, fill it in and submit it; the server only accepts that form, filled in.',
      applyMode: 'from_now_on',
      ...(current.defaultRouting ? { defaultRouting: current.defaultRouting } : {}),
      ...(current.finalReportSignatureRoles ? { finalReportSignatureRoles: current.finalReportSignatureRoles } : {}),
      ...(current.examinerSignoffRole ? { examinerSignoffRole: current.examinerSignoffRole } : {}),
      ...(current.finalGradeSignoffRole ? { finalGradeSignoffRole: current.finalGradeSignoffRole } : {}),
      ...(current.firstStepMode ? { firstStepMode: current.firstStepMode } : {}),
      ...(current.supervisorSelectionRequiresApproval != null ? { supervisorSelectionRequiresApproval: current.supervisorSelectionRequiresApproval } : {}),
    });
    await approveWorkflowTemplate(id, SEED_ACTOR);
    const resolved = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
    if (resolved?.id !== id) throw new Error(`Self-check failed: resolved to ${resolved?.id ?? 'null'}, expected ${id}.`);
    templateId = id;
    console.log(`✓ new template version approved: ${id}`);
  }

  // ── 4c. In-progress projects ─────────────────────────────────────────────
  const projects = await db.collection('projects').where('facultyId', '==', FACULTY_ID).get();
  let projectCount = 0;
  for (const projectDoc of projects.docs) {
    const p = projectDoc.data();
    if (p.status !== 'in_progress' || p.degreeType !== 'masters' || p.projectType !== 'thesis' || p.isArchived) continue;
    if (p.major && p.major !== MAJOR) continue;
    projectCount++;
    console.log(`\nproject ${projectDoc.id} "${p.titleHe ?? p.titleEn ?? ''}"`);
    const batch = db.batch();
    let writes = 0;
    const msSnap = await db.collection('milestones').where('projectId', '==', projectDoc.id).get();
    for (const mDoc of msSnap.docs) {
      const d = mDoc.data();
      const spec = specs.get(d.type);
      if (!spec) continue;
      if (d.status !== 'pending' && d.status !== 'rejected') {
        console.log(`  "${d.nameHe}": status ${d.status} — already submitted, left as is`);
        continue;
      }
      console.log(`  "${d.nameHe}" [${d.status}]: + form ${spec.fileName}`);
      batch.update(mDoc.ref, { studentFormTemplate: spec, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      writes++;
    }
    const refs: Array<{ degreeType: string; projectType: string; templateId: string }> = p.workflowTemplateRefs ?? [];
    const pinnedToCurrent = refs.some((r) => r.degreeType === p.degreeType && r.projectType === p.projectType && r.templateId === current.id);
    if (pinnedToCurrent) {
      const newRefs = refs.map((r) => (r.degreeType === p.degreeType && r.projectType === p.projectType ? { ...r, templateId } : r));
      batch.update(projectDoc.ref, { workflowTemplateRefs: newRefs, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      console.log(`  template ref → new version`);
    } else {
      console.log(`  template ref: ${refs.find((r) => r.projectType === p.projectType)?.templateId ?? '(none)'} — not the replaced version, left as is`);
    }
    if (APPLY) {
      await batch.commit();
      console.log(`  ✓ applied (${writes} milestone(s))`);
    }
  }
  console.log(`\n${projectCount} in-progress Electrical M.Sc. thesis project(s).`);
  if (!APPLY) console.log('\nDry run only — re-run with --apply to upload and write.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n✗', err instanceof Error ? err.message : err);
    process.exit(1);
  });
