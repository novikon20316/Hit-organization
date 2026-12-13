// src/services/wordText.ts
//
// The one place the server reads Word files (.doc and .docx) as text.
//
// word-extractor (1.0.4) feeds a .docx to its XML parser in 4096-byte chunks
// and decodes each one on its own, so a Hebrew letter (two bytes in UTF-8)
// split between two chunks comes out as "��". The patch below gives
// each parser (one per XML part) its own StringDecoder, which holds an
// incomplete letter back until the rest of it arrives. Old .doc files go
// through a different extractor and aren't affected.

import { readFile } from 'fs/promises';
import { StringDecoder } from 'string_decoder';
// @ts-ignore — word-extractor ships no type definitions.
import WordExtractor from 'word-extractor';
// @ts-ignore — same.
import OpenOfficeExtractor from 'word-extractor/lib/open-office-extractor.js';
import { assertSafeDocx } from './documentLimits.js';

const createXmlParser = OpenOfficeExtractor.prototype.createXmlParser;
OpenOfficeExtractor.prototype.createXmlParser = function (this: unknown) {
  const parser = createXmlParser.call(this);
  const write = parser.write.bind(parser);
  const decoder = new StringDecoder('utf8');
  // Anything but a Buffer passes through as is — the parser closes itself
  // with write(null).
  parser.write = (chunk: unknown) => write(Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk);
  return parser;
};

/** The main text of a Word file, given its content or its path. */
export async function extractWordText(source: Buffer | string): Promise<string> {
  // Read paths into memory too, so every file gets the zip-bomb check.
  const buffer = typeof source === 'string' ? await readFile(source) : source;
  assertSafeDocx(buffer);
  const doc = await new WordExtractor().extract(buffer);
  return String(doc.getBody() ?? '');
}
