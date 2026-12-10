// src/services/studentFormCheck.ts
//
// A milestone with studentFormTemplate (see workflowTemplates.ts) must be
// submitted as THAT form, filled in. The check reads the text of each
// uploaded Word/PDF file and accepts the submission when at least one file:
//   1. contains most of the form's fixed headings (MARKER_SHARE of
//      requiredMarkers) — so a different document is refused, and
//   2. has at least minAddedWords words beyond the blank form's own text —
//      so the blank form submitted unchanged is refused.
// Other files (a Gantt chart, an appendix) may sit alongside it.

import pdfParse from 'pdf-parse';
import { extractWordText } from './wordText.js';
import type { StudentFormTemplateSpec } from './workflowTemplates.js';

/** Share of the form's headings a submission must contain — some slack for
 *  a heading the student retyped or a stray edit. */
const MARKER_SHARE = 0.75;

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
}

export interface FormCheckRefusal {
  messageHe: string;
  messageEn: string;
}

/** Letters and digits only, Hebrew quote marks dropped (דו"ח = דוח), spaces
 *  collapsed — so formatting, underscores and blank lines don't matter. */
export function normalizeFormText(text: string): string {
  return text
    .replace(/[׳״"'`׳״]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

function words(text: string): string[] {
  const n = normalizeFormText(text);
  return n ? n.split(' ') : [];
}

/** Words in `text` beyond those already in the blank form (multiset
 *  difference, so repeating a form word counts too). */
export function countAddedWords(text: string, skeletonText: string): number {
  const remaining = new Map<string, number>();
  for (const w of words(skeletonText)) remaining.set(w, (remaining.get(w) ?? 0) + 1);
  let added = 0;
  for (const w of words(text)) {
    const left = remaining.get(w) ?? 0;
    if (left > 0) remaining.set(w, left - 1);
    else added++;
  }
  return added;
}

export function markersFound(text: string, markers: string[]): number {
  const n = ` ${normalizeFormText(text)} `;
  return markers.filter((m) => {
    const nm = normalizeFormText(m);
    return nm && n.includes(` ${nm} `);
  }).length;
}

function isWord(f: UploadedFile): boolean {
  return /\.(docx?|DOCX?)$/.test(f.originalname) || f.mimetype === 'application/msword' || f.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
}
function isPdf(f: UploadedFile): boolean {
  return /\.pdf$/i.test(f.originalname) || f.mimetype === 'application/pdf';
}

/** PDFs often store Hebrew in visual (reversed) order — each line is
 *  reversed. Returns whichever reading finds more of the form's headings. */
function bestPdfReading(text: string, markers: string[]): string {
  const reversed = text.split('\n').map((line) => [...line].reverse().join('')).join('\n');
  return markersFound(reversed, markers) > markersFound(text, markers) ? reversed : text;
}

async function readText(f: UploadedFile): Promise<string | null> {
  try {
    if (isWord(f)) return await extractWordText(f.buffer);
    if (isPdf(f)) {
      const parsed = await pdfParse(f.buffer);
      return String(parsed.text ?? '');
    }
  } catch (err) {
    console.warn('studentFormCheck: could not read', f.originalname, err);
  }
  return null;
}

type FileVerdict = 'ok' | 'blank' | 'other' | 'unreadable';

async function checkOne(f: UploadedFile, spec: StudentFormTemplateSpec): Promise<FileVerdict> {
  const raw = await readText(f);
  if (raw === null || normalizeFormText(raw).length < 20) return 'unreadable';
  const text = isPdf(f) ? bestPdfReading(raw, spec.requiredMarkers) : raw;
  const needed = Math.max(1, Math.ceil(spec.requiredMarkers.length * MARKER_SHARE));
  if (markersFound(text, spec.requiredMarkers) < needed) return 'other';
  const added = countAddedWords(text, spec.skeletonText);
  return added >= spec.minAddedWords ? 'ok' : 'blank';
}

/** null when the submission holds the filled form; otherwise the reason. */
export async function checkStudentFormSubmission(
  spec: StudentFormTemplateSpec,
  files: UploadedFile[],
): Promise<FormCheckRefusal | null> {
  const formName = spec.fileName.replace(/\.[^.]+$/, '');
  if (files.length === 0) {
    return {
      messageHe: `יש לצרף את "${formName}" לאחר מילויו.`,
      messageEn: `Attach the filled-in "${formName}".`,
    };
  }
  const verdicts: FileVerdict[] = [];
  for (const f of files) {
    const v = await checkOne(f, spec);
    if (v === 'ok') return null;
    verdicts.push(v);
  }
  if (verdicts.includes('blank')) {
    return {
      messageHe: `הקובץ שהועלה הוא "${formName}" ללא מילוי. יש למלא את כל סעיפי הטופס ולהגיש אותו שוב.`,
      messageEn: `The uploaded file is the blank "${formName}". Fill in the form's sections and submit it again.`,
    };
  }
  if (verdicts.every((v) => v === 'unreadable')) {
    return {
      messageHe: `לא ניתן לקרוא את תוכן הקובץ (למשל PDF סרוק). יש להגיש את "${formName}" כקובץ Word, או כ-PDF שנשמר ישירות מ-Word.`,
      messageEn: `The file's text could not be read (e.g. a scanned PDF). Submit "${formName}" as a Word file, or as a PDF saved directly from Word.`,
    };
  }
  return {
    messageHe: `הקובץ שהועלה אינו "${formName}". יש להוריד את הטופס מתיאור אבן הדרך, למלא אותו ולהגיש אותו כאן.`,
    messageEn: `The uploaded file is not "${formName}". Download the form from the milestone's description, fill it in and submit it here.`,
  };
}
