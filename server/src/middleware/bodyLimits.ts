// src/middleware/bodyLimits.ts
//
// JSON body size limits (L12). The app-wide parser used to accept 10 MB
// bodies on every route, before auth — anyone could make the server buffer
// and parse 10 MB per request on any public endpoint. The default is now
// 100 kB, which covers every normal form/save (drafts are capped at 50 kB,
// help-assistant history at 16k chars).
//
// The few routes that legitimately send big JSON are skipped by the default
// parser and parse with largeJson(...) in their own route file, mounted AFTER
// verifyToken so the big buffer is only ever read for a signed-in caller:
//   - /api/admin/recovery/*  restore batches (web/lib/recovery: up to ~3 MB)
//   - POST /api/reports/:type/export  the on-screen rows (up to 10,000)
//   - /api/workflow-templates, /api/faculty-templates  whole template edits
// A route added here must also add largeJson in its route file, or its body
// will be empty.

import express from 'express';
import type { IncomingMessage } from 'http';

const LARGE_JSON_ROUTES: RegExp[] = [
  /^\/api\/admin\/recovery\//,
  /^\/api\/reports\/[^/]+\/export\/?$/,
  /^\/api\/workflow-templates(\/|$)/,
  /^\/api\/faculty-templates(\/|$)/,
];

function isLargeJsonRoute(req: IncomingMessage): boolean {
  const path = ((req as { originalUrl?: string }).originalUrl ?? req.url ?? '').split('?')[0] ?? '';
  return LARGE_JSON_ROUTES.some((re) => re.test(path));
}

function isJson(req: IncomingMessage): boolean {
  return /^application\/json\b/i.test(String(req.headers['content-type'] ?? ''));
}

/** App-wide parser: 100 kB, and leaves LARGE_JSON_ROUTES unparsed. */
export const defaultJsonParser = express.json({
  limit: '100kb',
  type: (req) => isJson(req) && !isLargeJsonRoute(req),
});

/** Per-route parser for LARGE_JSON_ROUTES — mount after verifyToken. */
export function largeJson(limit: '1mb' | '10mb') {
  return express.json({ limit });
}
