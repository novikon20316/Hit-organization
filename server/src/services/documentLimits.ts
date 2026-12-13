// src/services/documentLimits.ts
//
// Guards run before the server parses an uploaded/downloaded Word or PDF
// file. A crafted .docx (a ZIP) can declare gigabytes of XML behind a few
// KB of upload, and a crafted PDF can keep pdf-parse busy for minutes —
// either one can take down a Cloud Run instance for everyone on it.
//
// .docx: we read the ZIP central directory ourselves (no decompression) and
// refuse the file if the declared sizes are too big. word-extractor unzips
// with yauzl, which errors on an entry whose real size differs from what the
// central directory declares, so a file can't lie its way past this check.
// Old binary .doc files aren't ZIPs and pass through untouched.

import pdfParse from 'pdf-parse';

const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_DOCX_COMPRESSION_RATIO = 100;
// Tiny parts can have silly ratios legitimately (a run of spaces); a bomb
// needs size, so the ratio only counts for parts bigger than this.
const RATIO_MIN_UNCOMPRESSED_BYTES = 1024 * 1024;

const MAX_PDF_BYTES = 25 * 1024 * 1024;
const PDF_PARSE_TIMEOUT_MS = 30_000;

export class UnsafeDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeDocumentError';
  }
}

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const EOCD_MIN = 22;

/** Throws UnsafeDocumentError if `buffer` is a ZIP whose central directory
 *  declares more than 50 MB uncompressed in total, or a part compressed more
 *  than 100x. Non-ZIP buffers (e.g. legacy .doc) are left alone. */
export function assertSafeDocx(buffer: Buffer): void {
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) return;

  // End-of-central-directory sits in the last 22 bytes + up to a 64 KB comment.
  let eocd = -1;
  const stop = Math.max(0, buffer.length - EOCD_MIN - 0xffff);
  for (let i = buffer.length - EOCD_MIN; i >= stop; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new UnsafeDocumentError('Not a readable ZIP (no central directory).');

  const entries = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  // ZIP64 markers — no real Word file needs them, and our reader doesn't
  // follow them, so refuse rather than skip the check.
  if (entries === 0xffff || cdOffset === 0xffffffff) {
    throw new UnsafeDocumentError('ZIP64 documents are not supported.');
  }

  let total = 0;
  let pos = cdOffset;
  for (let n = 0; n < entries; n++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CDH_SIG) {
      throw new UnsafeDocumentError('Corrupt ZIP central directory.');
    }
    const compressed = buffer.readUInt32LE(pos + 20);
    const uncompressed = buffer.readUInt32LE(pos + 24);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
      throw new UnsafeDocumentError('ZIP64 documents are not supported.');
    }
    total += uncompressed;
    if (total > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new UnsafeDocumentError('Document expands to more than 50 MB.');
    }
    if (uncompressed > RATIO_MIN_UNCOMPRESSED_BYTES && uncompressed / Math.max(compressed, 1) > MAX_DOCX_COMPRESSION_RATIO) {
      throw new UnsafeDocumentError('Document part is compressed suspiciously far.');
    }
    pos += 46 + buffer.readUInt16LE(pos + 28) + buffer.readUInt16LE(pos + 30) + buffer.readUInt16LE(pos + 32);
  }
}

/** pdf-parse with a 25 MB input cap and a 30 s timeout. pdf.js yields
 *  between pages, so the timeout frees the request even though it can't
 *  stop a single pathological page mid-parse. */
export async function safePdfParse(
  buffer: Buffer,
  options?: Parameters<typeof pdfParse>[1]
): ReturnType<typeof pdfParse> {
  if (buffer.length > MAX_PDF_BYTES) throw new UnsafeDocumentError('PDF is larger than 25 MB.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pdfParse(buffer, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UnsafeDocumentError('PDF took too long to read.')), PDF_PARSE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
