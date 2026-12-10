// src/scripts/addElectricalMscThesisBookCoverExample.ts
//
// Electrical M.Sc. THESIS only (facultyId electrical, major
// electrical_engineering, processType msc_thesis — not msc_project, not
// B.Sc.): attaches the example cover page "דוגמא לדף פתיחה לספר התזה.docx"
// to the "ספר תזה" milestone as a studentFormTemplate in 'cover_page' mode —
// students see the instructions and a download link, and the server checks
// the submitted thesis book (see studentFormCheck.ts): its first page has
// most of the example's fixed labels, none of the example's placeholder
// details, and the book goes on past the cover.
//
// Same flow as addElectricalMscThesisForms.ts: reads the CURRENT approved
// template, proves the field survives validateMilestones (the editor's save
// check), and with --apply uploads the file, proposes + approves a new
// version (from_now_on), re-pins in-progress projects that were on the
// replaced version, and copies the example onto their "ספר תזה" milestones
// that are still with the student ('pending'/'rejected').
//
// SAFE BY DEFAULT: dry run unless you pass --apply.
//
// Usage (from server/):
//   npx tsx src/scripts/addElectricalMscThesisBookCoverExample.ts          # dry run
//   npx tsx src/scripts/addElectricalMscThesisBookCoverExample.ts --apply  # writes
//   add --file <path> to read the example from another place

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
import { checkStudentFormSubmission, markersFound, normalizeFormText } from '../services/studentFormCheck.js';
import { extractWordText } from '../services/wordText.js';

const APPLY = process.argv.includes('--apply');
const SEED_ACTOR = 'system-seed-script:addElectricalMscThesisBookCoverExample';
const FACULTY_ID = 'electrical';
const MAJOR = 'electrical_engineering';
const PROCESS_TYPE = 'msc_thesis';

const MILESTONE_NAME_HE = 'ספר תזה';
// --file <path> reads the example from somewhere else (the file is still
// published under FILE_NAME).
const FILE_ARG = process.argv.indexOf('--file');
const LOCAL_PATH = FILE_ARG > 0 && process.argv[FILE_ARG + 1]
  ? process.argv[FILE_ARG + 1]!
  : 'C:\\Users\\dorno\\Downloads\\דוגמא לדף פתיחה לספר התזה.docx';
const FILE_NAME = 'דוגמא לדף פתיחה לספר התזה.docx';
const PUBLIC_ID = 'electrical-msc-thesis-book-cover-page-example.docx';

const EXAMPLE: StudentFormTemplateSpec = {
  mode: 'cover_page',
  fileUrl: `https://placeholder.invalid/${PUBLIC_ID}`, // real URL after upload
  fileName: FILE_NAME,
  instructionsHe: 'יש להגיש באבן דרך זו את ספר התזה המלא. העמוד הראשון של הספר חייב להיות דף פתיחה לפי הדוגמה המצורפת (יש להחליף את הפרטים בדוגמה בפרטים שלך). הדוגמה היא העמוד הראשון בלבד — ספר התזה עצמו הוא העבודה המלאה, בת עמודים רבים.',
  instructionsEn: 'Submit the full thesis book on this milestone. Its first page must be a cover page that follows the attached example (replace the example details with your own). The example is the first page only — the thesis book itself is the full, multi-page work.',
  requiredMarkers: [
    'מכון טכנולוגי חולון',
    'הפקולטה להנדסת חשמל ואלקטרוניקה',
    'התזה מוגשת כחלק מדרישות התואר השני',
    'התזה מוגשת בהנחייתו של',
    'תאריך הגשה',
    'Holon Institute of Technology',
    'Faculty of Electric and Electronics Engineering',
    'A thesis submitted toward the degree of',
    'The thesis was carried out under the supervision of',
    'Submission date',
  ],
  forbiddenText: ['ישראל ישראלי', 'Israel Israeli', 'XXX'],
  skeletonText: '',
  // Words after the first page — a real book has thousands.
  minAddedWords: 150,
};

const sameName = (a: string, b: string) => normalizeFormText(a) === normalizeFormText(b);

async function main() {
  console.log(APPLY ? 'APPLYING — uploads + writes.' : 'DRY RUN — pass --apply to upload and write.');
  const current = await findApprovedTemplateId(FACULTY_ID, PROCESS_TYPE, MAJOR);
  if (!current) throw new Error(`No approved ${FACULTY_ID}/${PROCESS_TYPE}/major=${MAJOR} template.`);
  console.log(`\nCurrent approved template ${current.id}:`);
  for (const m of [...current.milestones].sort((a, b) => a.order - b.order)) {
    console.log(`  ${m.order}. "${m.nameHe}" type=${m.type} submit=${m.submissionRequirement ?? '(unset)'} files=${(m.allowedFileTypes ?? []).join(',') || '(any)'}${m.studentFormTemplate ? ` [${m.studentFormTemplate.mode ?? 'filled_form'}: ${m.studentFormTemplate.fileName}]` : ''}`);
  }

  const ms = current.milestones.filter((m) => sameName(m.nameHe, MILESTONE_NAME_HE));
  if (ms.length !== 1) throw new Error(`Expected exactly one milestone named "${MILESTONE_NAME_HE}", found ${ms.length}. Check the names above.`);
  const target = ms[0]!;
  if (target.submissionRequirement !== 'file' && target.submissionRequirement !== 'both') {
    throw new Error(`"${target.nameHe}" doesn't ask for a file (submissionRequirement=${target.submissionRequirement}).`);
  }
  if (target.studentFormTemplate && target.studentFormTemplate.mode !== 'cover_page') {
    throw new Error(`"${target.nameHe}" already has a fill-in form (${target.studentFormTemplate.fileName}) — not replacing it.`);
  }
  if (!fs.existsSync(LOCAL_PATH)) throw new Error(`File not found: ${LOCAL_PATH} (pass --file <path> to read it from elsewhere)`);
  console.log(`Example file: ${LOCAL_PATH}`);
  // Self-check: every label is on the example itself, and the example alone
  // (one page, placeholders still in) is refused.
  const buffer = fs.readFileSync(LOCAL_PATH);
  const exampleText = await extractWordText(buffer);
  if (exampleText.includes('\uFFFD')) throw new Error('Garbled text read from the example.');
  const missing = EXAMPLE.requiredMarkers.filter((mk) => markersFound(exampleText, [mk]) === 0);
  if (missing.length) throw new Error(`Labels not found on the example itself: ${missing.join(' | ')}`);
  const refusal = await checkStudentFormSubmission(EXAMPLE, [{ buffer, mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', originalname: FILE_NAME }]);
  if (!refusal) throw new Error('Self-check failed: the example cover page alone was accepted as a thesis book.');
  console.log(`\n"${target.nameHe}" (type ${target.type}) ← ${FILE_NAME}: ${EXAMPLE.requiredMarkers.length} labels (needs ${Math.ceil(EXAMPLE.requiredMarkers.length * 0.75)}) on page 1, ${EXAMPLE.minAddedWords}+ words after it; example alone refused ✓`);

  if (APPLY) {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME!,
      api_key: process.env.CLOUDINARY_API_KEY!,
      api_secret: process.env.CLOUDINARY_API_SECRET!,
    });
    const result = await cloudinary.uploader.upload(LOCAL_PATH, {
      resource_type: 'raw',
      folder: 'milestone-forms',
      public_id: PUBLIC_ID,
      overwrite: true,
      invalidate: true,
    });
    EXAMPLE.fileUrl = result.secure_url;
    console.log(`Uploaded → ${result.secure_url}`);
  }

  // Editor round-trip — every milestone, so the two earlier forms are
  // re-checked too.
  const milestones: WorkflowMilestoneSpec[] = current.milestones.map((m) => (m.type === target.type ? { ...m, studentFormTemplate: EXAMPLE } : m));
  const why = { he: '', en: '' };
  const roundTrip = validateMilestones(JSON.parse(JSON.stringify(milestones)), why);
  if (!roundTrip) throw new Error(`The template would not pass the editor's save check: ${why.en}`);
  for (const m of milestones) {
    if (!m.studentFormTemplate) continue;
    const after = roundTrip.find((r) => r.type === m.type)?.studentFormTemplate;
    if (!after || after.fileUrl !== m.studentFormTemplate.fileUrl || (after.mode ?? 'filled_form') !== (m.studentFormTemplate.mode ?? 'filled_form')
      || after.requiredMarkers.length !== m.studentFormTemplate.requiredMarkers.length
      || (after.forbiddenText ?? []).length !== (m.studentFormTemplate.forbiddenText ?? []).length) {
      throw new Error(`studentFormTemplate on "${m.nameHe}" does not survive validateMilestones.`);
    }
  }
  console.log('Editor round-trip (validateMilestones): all forms survive ✓');

  let templateId = current.id;
  if (APPLY) {
    const { id } = await proposeWorkflowTemplate({
      facultyId: FACULTY_ID,
      processType: PROCESS_TYPE,
      major: MAJOR,
      milestones,
      createdBy: SEED_ACTOR,
      note: 'Thesis book: example cover page to download; the first page of the submitted book must follow it (checked on submit).',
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
      if (d.type !== target.type) continue;
      if (d.status !== 'pending' && d.status !== 'rejected') {
        console.log(`  "${d.nameHe}": status ${d.status} — already submitted, left as is`);
        continue;
      }
      console.log(`  "${d.nameHe}" [${d.status}]: + example ${FILE_NAME}`);
      batch.update(mDoc.ref, { studentFormTemplate: EXAMPLE, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      writes++;
    }
    const refs: Array<{ degreeType: string; projectType: string; templateId: string }> = p.workflowTemplateRefs ?? [];
    const match = (r: { degreeType: string; projectType: string }) => r.degreeType === p.degreeType && r.projectType === p.projectType;
    if (refs.some((r) => match(r) && r.templateId === current.id)) {
      batch.update(projectDoc.ref, { workflowTemplateRefs: refs.map((r) => (match(r) ? { ...r, templateId } : r)), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      console.log('  template ref → new version');
    } else {
      console.log(`  template ref: ${refs.find(match)?.templateId ?? '(none)'} — not the replaced version, left as is`);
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
