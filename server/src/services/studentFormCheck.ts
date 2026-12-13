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

import { safePdfParse } from './documentLimits.js';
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
      const parsed = await safePdfParse(f.buffer);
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
  if (spec.mode === 'example') return null;
  if (spec.mode === 'cover_page') return checkCoverPageSubmission(spec, files);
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

// ── Thesis book with a required cover page (mode 'cover_page') ─────────────
// The submission is the whole book, not the example: its FIRST PAGE must
// carry most of the example's fixed labels (requiredMarkers), none of the
// example's placeholder details (forbiddenText) may be left on it, and the
// book must go on past the cover (minAddedWords words after the first page).

/** How much of a Word file's text counts as "the first page" — Word text
 *  carries no page breaks, and the example cover is ~620 characters. */
const WORD_FIRST_PAGE_CHARS = 1500;

type CoverVerdict = 'ok' | 'placeholders' | 'cover_only' | 'no_cover' | 'unreadable';

async function readPdfPages(buffer: Buffer): Promise<{ firstPage: string; rest: string; pages: number } | null> {
  try {
    const firstOnly = await safePdfParse(buffer, { max: 1 });
    const all = await safePdfParse(buffer);
    const firstPage = String(firstOnly.text ?? '');
    const allText = String(all.text ?? '');
    // pdf-parse's page 1 text is the start of its full text.
    const rest = allText.slice(firstPage.length);
    return { firstPage, rest, pages: Number(all.numpages) || 0 };
  } catch (err) {
    console.warn('studentFormCheck: could not read PDF', err);
    return null;
  }
}

function placeholdersLeft(text: string, forbidden: string[]): string[] {
  const n = ` ${normalizeFormText(text)} `;
  return forbidden.filter((p) => {
    if (/^X{3,}$/i.test(p)) return /X{3,}/.test(text); // placeholder run like "XXXXX"
    const np = normalizeFormText(p);
    return np && n.includes(` ${np} `);
  });
}

async function checkCoverOne(f: UploadedFile, spec: StudentFormTemplateSpec): Promise<{ verdict: CoverVerdict; left?: string[] }> {
  let firstPage: string;
  let restWords: number;
  let pages: number | null = null;
  if (isPdf(f)) {
    const read = await readPdfPages(f.buffer);
    if (!read || normalizeFormText(read.firstPage + read.rest).length < 20) return { verdict: 'unreadable' };
    const reversed = read.firstPage.split('\n').map((line) => [...line].reverse().join('')).join('\n');
    firstPage = `${read.firstPage}\n${reversed}`; // Hebrew may be stored reversed; English isn't
    restWords = words(read.rest).length;
    pages = read.pages;
  } else if (isWord(f)) {
    const raw = await readText(f);
    if (raw === null || normalizeFormText(raw).length < 20) return { verdict: 'unreadable' };
    firstPage = raw.slice(0, WORD_FIRST_PAGE_CHARS);
    restWords = words(raw.slice(WORD_FIRST_PAGE_CHARS)).length;
  } else {
    return { verdict: 'unreadable' };
  }
  const needed = Math.max(1, Math.ceil(spec.requiredMarkers.length * MARKER_SHARE));
  if (markersFound(firstPage, spec.requiredMarkers) < needed) return { verdict: 'no_cover' };
  if ((pages !== null && pages < 2) || restWords < spec.minAddedWords) return { verdict: 'cover_only' };
  const left = placeholdersLeft(firstPage, spec.forbiddenText ?? []);
  if (left.length > 0) return { verdict: 'placeholders', left };
  return { verdict: 'ok' };
}

async function checkCoverPageSubmission(spec: StudentFormTemplateSpec, files: UploadedFile[]): Promise<FormCheckRefusal | null> {
  if (files.length === 0) {
    return { messageHe: 'יש לצרף את ספר התזה המלא.', messageEn: 'Attach the full thesis book.' };
  }
  const results: Array<{ verdict: CoverVerdict; left?: string[] }> = [];
  for (const f of files) {
    const r = await checkCoverOne(f, spec);
    if (r.verdict === 'ok') return null;
    results.push(r);
  }
  const placeholders = results.find((r) => r.verdict === 'placeholders');
  if (placeholders) {
    const list = (placeholders.left ?? []).join(', ');
    return {
      messageHe: `בדף הפתיחה של ספר התזה נשארו פרטי הדוגמה (${list}). יש להחליף אותם בפרטים שלך ולהגיש שוב.`,
      messageEn: `The thesis book's cover page still has the example's details (${list}). Replace them with your own and submit again.`,
    };
  }
  if (results.some((r) => r.verdict === 'cover_only')) {
    return {
      messageHe: 'הקובץ שהועלה מכיל רק את דף הפתיחה. יש להגיש את ספר התזה המלא, שהעמוד הראשון שלו הוא דף הפתיחה לפי הדוגמה.',
      messageEn: 'The uploaded file is only the cover page. Submit the full thesis book, with the cover page as its first page.',
    };
  }
  if (results.some((r) => r.verdict === 'no_cover')) {
    return {
      messageHe: 'העמוד הראשון של ספר התזה חייב להיות דף פתיחה לפי הדוגמה שבתיאור אבן הדרך. יש להוסיף את דף הפתיחה כעמוד הראשון ולהגיש שוב.',
      messageEn: "The thesis book's first page must be a cover page that follows the example in the milestone's description. Add it as the first page and submit again.",
    };
  }
  return {
    messageHe: 'לא ניתן לקרוא את תוכן הקובץ (למשל PDF סרוק). יש להגיש את ספר התזה כקובץ Word, או כ-PDF שנשמר ישירות מ-Word.',
    messageEn: "The file's text could not be read (e.g. a scanned PDF). Submit the thesis book as a Word file, or as a PDF saved directly from Word.",
  };
}
