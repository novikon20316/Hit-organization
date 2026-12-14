// src/services/fileSignature.ts
//
// Multer's own fileFilter only ever sees the client-DECLARED Content-Type
// header for a multipart field, before any of the file's actual bytes have
// been read — trivially spoofable by a raw HTTP client (declare image/png,
// upload an HTML/SVG payload). This checks the uploaded buffer's real
// leading bytes against a known signature for the mimetype multer already
// accepted. Must run AFTER multer has populated req.file(s).buffer, not
// inside fileFilter itself (the buffer doesn't exist yet at that point) —
// see verifyFileSignatures below, mounted as its own middleware right after
// uploadMiddleware/handleUploadError in each route that accepts a file.

import type { Request, Response, NextFunction } from 'express';
import { L } from '../utils/localize.js';

interface Signature {
  bytes: number[];
  offset?: number;
}

// Covers exactly the fixed, small set of mimetypes this app's three upload
// endpoints accept (see MILESTONE_FILE_TYPES in workflowTemplates.ts,
// applicationController.ts's PDF-only filter, and chatController.ts's
// ALLOWED_CHAT_IMAGE_MIME_TYPES). A mimetype with no entry here is allowed
// through unchecked rather than blocked — fail open for anything this list
// hasn't been taught yet, rather than breaking a legitimate upload.
const SIGNATURES: Record<string, Signature[]> = {
  'application/pdf': [{ bytes: [0x25, 0x50, 0x44, 0x46] }], // %PDF
  'image/png': [{ bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }],
  'image/jpeg': [{ bytes: [0xff, 0xd8, 0xff] }],
  'image/gif': [{ bytes: [0x47, 0x49, 0x46, 0x38] }], // GIF8[7a|9a]
  'image/webp': [{ bytes: [0x52, 0x49, 0x46, 0x46] }, { bytes: [0x57, 0x45, 0x42, 0x50], offset: 8 }], // RIFF....WEBP
  // .docx/.pptx/.zip are all ZIP containers — same signature for all three.
  'application/zip': [{ bytes: [0x50, 0x4b, 0x03, 0x04] }, { bytes: [0x50, 0x4b, 0x05, 0x06] }],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [{ bytes: [0x50, 0x4b, 0x03, 0x04] }],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': [{ bytes: [0x50, 0x4b, 0x03, 0x04] }],
  // Legacy .doc/.ppt — both OLE2/CFBF containers, same signature.
  'application/msword': [{ bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] }],
  'application/vnd.ms-powerpoint': [{ bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] }],
  // Info-files (infoFilesController.ts) also accept Excel — same ZIP / OLE2
  // containers as Word/PowerPoint above.
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [{ bytes: [0x50, 0x4b, 0x03, 0x04] }],
  'application/vnd.ms-excel': [{ bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] }],
};

// L7 (2026-12-13 audit): the one extension each accepted mimetype is stored
// under on Cloudinary. The stored format used to be whatever followed the
// last '.' in the client's file name — so a PDF-signed upload named
// `x.html` / `x.svg` was delivered from Cloudinary as HTML/SVG. Only a
// mimetype whose bytes were already checked against SIGNATURES above gets an
// extension at all; anything else is stored with none.
const EXTENSION_FOR_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/msword': 'doc',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.ms-excel': 'xls',
};

/** The extension to store an upload under, derived ONLY from its
 *  server-checked type (declared mimetype + matching leading bytes) — never
 *  from the client's file name. undefined = store with no extension. */
export function storedExtensionFor(file: { buffer: Buffer; mimetype: string }): string | undefined {
  const ext = EXTENSION_FOR_MIME[file.mimetype];
  if (!ext || !SIGNATURES[file.mimetype]) return undefined;
  return matchesFileSignature(file.buffer, file.mimetype) ? ext : undefined;
}

// Declared types that are markup a browser would render/execute if Cloudinary
// served them back — refused outright, whatever a route's own allow-list says.
const MARKUP_MIME_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml',
]);

/** True when the file's content starts like HTML/SVG/XML (after an optional
 *  UTF-8/UTF-16 BOM and whitespace). Catches a markup payload sent under a
 *  mimetype SIGNATURES has no entry for (those fail open above). */
export function looksLikeMarkup(buffer: Buffer): boolean {
  let head = buffer.subarray(0, 1024);
  if (head[0] === 0xff && head[1] === 0xfe) head = Buffer.from(head.subarray(2).toString('utf16le'), 'utf8');
  else if (head[0] === 0xfe && head[1] === 0xff) head = Buffer.from(Buffer.from(head.subarray(2)).swap16().toString('utf16le'), 'utf8');
  else if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) head = head.subarray(3);
  const text = head.toString('latin1').trimStart();
  return text.startsWith('<');
}

function matchesOneSignature(buffer: Buffer, sig: Signature): boolean {
  const offset = sig.offset ?? 0;
  if (buffer.length < offset + sig.bytes.length) return false;
  return sig.bytes.every((b, i) => buffer[offset + i] === b);
}

export function matchesFileSignature(buffer: Buffer, mimetype: string): boolean {
  const sigs = SIGNATURES[mimetype];
  if (!sigs) return true;
  return sigs.some((sig) => matchesOneSignature(buffer, sig));
}

/** Express middleware — rejects with 400 if any uploaded file's real bytes
 *  don't match the signature for the mimetype multer accepted it under.
 *  Handles both `.array(...)` (req.files) and `.single(...)` (req.file). */
export function verifyFileSignatures(req: Request, res: Response, next: NextFunction) {
  const files: Express.Multer.File[] =
    (req.files as Express.Multer.File[] | undefined) ??
    (req.file ? [req.file] : []);

  for (const file of files) {
    if (MARKUP_MIME_TYPES.has(file.mimetype) || looksLikeMarkup(file.buffer) || !matchesFileSignature(file.buffer, file.mimetype)) {
      return res.status(400).json({
        message: L(req, `File content doesn't match its declared type: ${file.originalname}`, `תוכן הקובץ אינו תואם לסוג המוצהר: ${file.originalname}`),
        messageHe: `תוכן הקובץ אינו תואם לסוג המוצהר: ${file.originalname}`,
        messageEn: `File content doesn't match its declared type: ${file.originalname}`,
      });
    }
  }
  next();
}

/** Wraps a multer middleware so verifyFileSignatures always runs right after
 *  it — for routes whose route file this module can't touch, or that simply
 *  forgot the separate middleware (examiner onboarding and info-files did).
 *  A multer error still goes to next(err), so the route's own upload-error
 *  handler mounted after it keeps working unchanged. */
export function withFileSignatureCheck(multerMiddleware: (req: Request, res: Response, next: (err?: unknown) => void) => void) {
  return (req: Request, res: Response, next: NextFunction) => {
    multerMiddleware(req, res, (err?: unknown) => {
      if (err) return next(err);
      verifyFileSignatures(req, res, next);
    });
  };
}
