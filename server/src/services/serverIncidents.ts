// src/services/serverIncidents.ts
//
// The server-side half of a client-reported failure. When web/mobile report
// "HTTP 500 from /api/x" or "timed out on /api/x", the actual cause — the
// exception and the line it came from, or how long the handler really ran —
// only exists here, in this process. This records it, per endpoint, so the
// System Health detail window can show the failing line of server code next
// to the client's report (see errorReports.ts getErrorReportDetail).
//
// How:
//   - serverIncidentMiddleware runs every request inside an AsyncLocalStorage
//     context.
//   - console.error is wrapped: nearly every controller already does
//     `catch (err) { console.error('… error:', err); return res.status(500) }`,
//     so the first Error logged during a request is that request's cause.
//     No controller had to change.
//   - On response finish/close we keep the request ONLY if it failed (5xx),
//     ran slow, or the client gave up waiting — successful requests cost
//     nothing beyond the timer.
//
// Storage: serverIncidents/{hash(pathKey)} with the last few samples. Writes
// are fire-and-forget and never throw into the request.
//
// Refused/failed request log (every 4xx/5xx): one structured JSON line on
// stdout, which Cloud Logging stores as jsonPayload with its severity — who
// sent it (uid + roles), the route and handler, what was sent (body and query
// with every confidential value written as ***** — see redactForLog and
// maskUrlForLog; access codes in the URL too), and the exact answer the
// user got (the response's `message`). Before this, a refused request left
// only "📥 Incoming: POST /api/x" behind, so "why did she get that error?"
// could not be answered after the fact. Query:
//   gcloud logging read 'jsonPayload.event="request_refused"' --limit=50

import crypto from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response, NextFunction } from 'express';
import admin from 'firebase-admin';
import { db } from '../config/firebase.js';

const SLOW_MS = 15_000;
const MAX_SAMPLES = 10;
const MAX_STACK = 6000;

interface RequestCtx {
  method: string;
  path: string;
  startedAt: number;
  captured: { message: string; stack: string | null } | null;
  /** The `message` (or `error`) of the JSON the server answered with. */
  responseMessage: string | null;
}

// ── Redaction for the refused-request log ───────────────────────────────────
// Keys whose values never go to the log: credentials and one-time codes,
// payment/bank details, government IDs, phone numbers.
const SECRET_KEY = /pass(word)?|token|secret|otp|pin$|code$|^code|verification|totp|2fa|apikey|api_key|authorization|cookie|card|cvv|iban|bank|accountnumber|routing|swift|ssn|nationalid|idnumber|teudat|passport|phone|mobile|whatsapp/i;
// Routes whose bodies are private writing, not form fields: chat messages,
// help-assistant questions, feedback text, recovery uploads.
const BODY_SKIPPED_ROUTES = ['/api/chats', '/api/assistant', '/api/feedback', '/api/admin/recovery'];
const MAX_LOG_STRING = 300;
const MAX_LOG_JSON = 4000;
/** What every confidential value is written as. */
export const MASK = '*****';
// Routes whose next path segment is an access code (external examiner
// links, final report, login-security incident links) — masked even when the request never reached a route
// (rate-limited, 404), so req.params can't name it. The integration lookup's
// segment is a student's national ID number, not a code, but is just as
// private in a log line (L11).
const TOKEN_PATH_PREFIXES = ['/api/examiner-access/', '/api/final-report/', '/api/auth/login-security/', '/api/admin/login-security/', '/api/integrations/student-progress/'];
// Confidential by shape, whatever the field is called: auth tokens (JWT /
// Bearer), and 9+ digits once spaces/dashes are dropped (ID, phone, card and
// account numbers — a date like 2026-12-07 is only 8, so it stays readable).
function isSecretValue(v: string): boolean {
  return /^Bearer\s|^eyJ[\w-]+\.[\w-]+\./.test(v) || /\d{9,}/.test(v.replace(/[\s-]/g, ''));
}

/** The URL with every access code / secret replaced by *****: the segment
 *  after a TOKEN_PATH_PREFIXES entry, any route param named like a secret,
 *  and secret-named query values. */
export function maskUrlForLog(url: string, params?: Record<string, unknown>): string {
  const [rawPath, rawQuery] = url.split('?', 2) as [string, string | undefined];
  let path = rawPath;
  for (const prefix of TOKEN_PATH_PREFIXES) {
    if (path.startsWith(prefix)) path = prefix + path.slice(prefix.length).replace(/^[^/]+/, MASK);
  }
  for (const [k, v] of Object.entries(params ?? {})) {
    if (typeof v !== 'string' || !v || !SECRET_KEY.test(k)) continue;
    for (const form of new Set([v, encodeURIComponent(v)])) path = path.split(`/${form}`).join(`/${MASK}`);
  }
  if (!rawQuery) return path;
  const query = rawQuery
    .split('&')
    .map((pair) => {
      const [k = '', v] = pair.split('=', 2);
      let key = k;
      try { key = decodeURIComponent(k); } catch { /* keep raw */ }
      return v !== undefined && (SECRET_KEY.test(key) || isSecretValue(decodeSafe(v))) ? `${k}=${MASK}` : pair;
    })
    .join('&');
  return `${path}?${query}`;
}

function decodeSafe(v: string): string {
  try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; }
}

export function redactForLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (isSecretValue(value)) return MASK;
    if (value.startsWith('data:') || value.length > 2000) return `[${value.length} chars omitted]`;
    return value.length > MAX_LOG_STRING ? `${value.slice(0, MAX_LOG_STRING)}… [${value.length} chars]` : value;
  }
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) >= 100_000_000) return MASK; // 9+ digit ID/phone sent as a number
  if (typeof value !== 'object') return value;
  if (depth >= 4) return '[nested]';
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((v) => redactForLog(v, depth + 1));
    return value.length > 20 ? [...items, `… +${value.length - 20} more`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) ? MASK : redactForLog(v, depth + 1);
  }
  return out;
}

function compactJson(value: unknown): unknown {
  try {
    const text = JSON.stringify(value);
    if (text === undefined || text === '{}' || text === '[]') return undefined;
    return text.length > MAX_LOG_JSON ? `${text.slice(0, MAX_LOG_JSON)}… [${text.length} chars]` : value;
  } catch {
    return '[unserializable]';
  }
}

function logRefusedRequest(req: Request, ctx: RequestCtx, status: number, durationMs: number, routePattern: string | null, handlerName: string | null): void {
  const user = (req as unknown as { user?: { uid?: string; role?: string; roles?: string[]; facultyId?: string } }).user;
  const skipBody = BODY_SKIPPED_ROUTES.some((r) => ctx.path.startsWith(r));
  const reason = ctx.responseMessage ?? ctx.captured?.message ?? null;
  const params = (req as unknown as { params?: Record<string, unknown> }).params;
  const path = maskUrlForLog(ctx.path, params).split('?')[0];
  const entry = {
    severity: status >= 500 ? 'ERROR' : 'WARNING',
    event: 'request_refused',
    message: `⛔ ${status} ${ctx.method} ${path} — ${reason ?? '(no message)'}${user?.uid ? ` [user ${user.uid} as ${user.role ?? '?'}]` : ' [not signed in]'}`,
    httpStatus: status,
    method: ctx.method,
    path,
    route: routePattern,
    handler: handlerName,
    reason,
    exception: status >= 500 ? ctx.captured?.message ?? null : null,
    uid: user?.uid ?? null,
    role: user?.role ?? null,
    roles: user?.roles ?? null,
    facultyId: user?.facultyId ?? null,
    params: compactJson(redactForLog(params)),
    query: compactJson(redactForLog(req.query)),
    body: skipBody ? MASK : compactJson(redactForLog(req.body)),
    durationMs,
    revision: process.env.K_REVISION ?? null,
  };
  try {
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  } catch {
    // never let diagnostics break a request
  }
}

const als = new AsyncLocalStorage<RequestCtx>();

/** Same id-stripping on both sides (server path here, client-reported route
 *  in errorReports.ts) so /api/chats/AbC123…/messages from two different
 *  chats lands on one key. */
export function pathKeyFor(rawPath: string): string {
  const p = (rawPath.split('?')[0] ?? rawPath).replace(/\/+$/, '') || '/';
  return p
    .split('/')
    .map((seg) =>
      /\d/.test(seg) || (seg.length >= 16 && /^[A-Za-z0-9]+$/.test(seg) && /[A-Z]/.test(seg)) || seg.includes('@')
        ? ':id'
        : seg
    )
    .join('/');
}

export function incidentDocId(pathKey: string): string {
  return crypto.createHash('sha256').update(pathKey).digest('hex').slice(0, 24);
}

let consoleHooked = false;
function hookConsoleError(): void {
  if (consoleHooked) return;
  consoleHooked = true;
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    original(...args);
    try {
      const ctx = als.getStore();
      if (!ctx || ctx.captured) return;
      const err = args.find((a): a is Error => a instanceof Error);
      if (!err) return;
      const label = typeof args[0] === 'string' ? `${args[0]} ` : '';
      ctx.captured = {
        message: `${label}${err.message}`.slice(0, 1000),
        stack: err.stack ? err.stack.slice(0, MAX_STACK) : null,
      };
    } catch {
      // never let diagnostics break logging
    }
  };
}

/** Lets the global Express error handler hand over an error it caught —
 *  covers handlers that throw without logging first. */
export function captureRequestError(err: unknown): void {
  const ctx = als.getStore();
  if (!ctx || ctx.captured || !(err instanceof Error)) return;
  ctx.captured = { message: err.message.slice(0, 1000), stack: err.stack ? err.stack.slice(0, MAX_STACK) : null };
}

export function serverIncidentMiddleware(req: Request, res: Response, next: NextFunction): void {
  hookConsoleError();
  const ctx: RequestCtx = { method: req.method, path: req.originalUrl, startedAt: Date.now(), captured: null, responseMessage: null };
  // Keep the answer's message so a refused request's log says exactly what
  // the user was told.
  const originalJson = res.json.bind(res);
  res.json = (body?: unknown) => {
    if (res.statusCode >= 400 && body && typeof body === 'object') {
      const b = body as { message?: unknown; error?: unknown };
      const m = typeof b.message === 'string' ? b.message : typeof b.error === 'string' ? b.error : null;
      if (m) ctx.responseMessage = m.slice(0, 1000);
    }
    return originalJson(body);
  };
  let done = false;
  const finish = (aborted: boolean) => {
    if (done) return;
    done = true;
    const durationMs = Date.now() - ctx.startedAt;
    const status = res.statusCode;
    const routeAny = (req as unknown as { route?: { path?: string; stack?: Array<{ name?: string }> } }).route;
    const handlers = routeAny?.stack ?? [];
    const handlerName = handlers[handlers.length - 1]?.name;
    if (!aborted && status >= 400) {
      logRefusedRequest(
        req, ctx, status, durationMs,
        routeAny?.path ? `${req.baseUrl}${routeAny.path}` : null,
        handlerName && handlerName !== '<anonymous>' ? handlerName : null,
      );
    }
    const failed = status >= 500;
    const slow = durationMs >= SLOW_MS;
    if (!failed && !slow && !aborted) return;
    if (aborted && durationMs < 5_000) return; // a quick navigate-away, not a hang
    recordIncident({
      method: ctx.method,
      path: maskUrlForLog(ctx.path, (req as unknown as { params?: Record<string, unknown> }).params),
      routePattern: routeAny?.path ? `${req.baseUrl}${routeAny.path}` : null,
      handlerName: handlerName && handlerName !== '<anonymous>' ? handlerName : null,
      kind: failed ? 'error' : aborted ? 'client_gave_up' : 'slow',
      status: aborted ? null : status,
      durationMs,
      message: ctx.captured?.message ?? null,
      stack: ctx.captured?.stack ?? null,
    });
  };
  res.on('finish', () => finish(false));
  res.on('close', () => finish(!res.writableFinished));
  als.run(ctx, () => next());
}

interface IncidentSample {
  method: string;
  path: string;
  routePattern: string | null;
  handlerName: string | null;
  kind: 'error' | 'slow' | 'client_gave_up';
  status: number | null;
  durationMs: number;
  message: string | null;
  stack: string | null;
}

function recordIncident(sample: IncidentSample): void {
  // Run outside the request's ALS context so a failure here can't be
  // mistaken for the request's own error by the console hook.
  als.exit(() => {
    const pathKey = pathKeyFor(sample.path);
    const ref = db.collection('serverIncidents').doc(incidentDocId(pathKey));
    const entry = { ...sample, at: admin.firestore.Timestamp.now(), revision: process.env.K_REVISION ?? null };
    void db
      .runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? (snap.data() as FirebaseFirestore.DocumentData) : null;
        const samples = [entry, ...(Array.isArray(prev?.samples) ? prev.samples : [])].slice(0, MAX_SAMPLES);
        tx.set(ref, {
          pathKey,
          routePattern: sample.routePattern ?? prev?.routePattern ?? null,
          handlerName: sample.handlerName ?? prev?.handlerName ?? null,
          count: (typeof prev?.count === 'number' ? prev.count : 0) + 1,
          lastAt: admin.firestore.FieldValue.serverTimestamp(),
          samples,
        });
      })
      .catch(() => {
        // best-effort; deliberately not console.error (would just add noise)
      });
  });
}
