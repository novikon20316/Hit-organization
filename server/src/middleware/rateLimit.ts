import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request } from 'express';
import type { AuthenticatedRequest } from './auth.js';
import { L } from '../utils/localize.js';
import { FirestoreRateLimitStore } from './firestoreRateLimitStore.js';
import { BatchedFirestoreRateLimitStore } from './batchedRateLimitStore.js';

// Every limiter here is shared across all Cloud Run instances: the
// security-sensitive ones count each hit in Firestore (FirestoreRateLimitStore);
// the high-volume apiLimiter and errorReportLimiter count in memory and sync
// to Firestore in the background (BatchedFirestoreRateLimitStore).
//
// Store errors (L3): limiters that stand between an attacker and a guessable
// secret (2FA codes, login security, examiner/final-report links, the
// integration key, signup name/ID guessing) FAIL CLOSED — a Firestore blip
// returns an error instead of silently lifting the limit. Limiters that only
// cap volume or cost (apiLimiter, error reports, messaging, assistant,
// uploads) still fail open, so a blip can't take the whole API down.

// Runs after verifyToken where available, so authenticated brute-force attempts
// (e.g. a stolen token trying every TOTP code) are throttled per-account rather
// than just per-IP, which a NAT/proxy would otherwise let multiple attackers share.
function keyByUserOrIp(req: Request): string {
  const uid = (req as AuthenticatedRequest).user?.uid;
  return uid ?? ipKeyGenerator(req.ip ?? '');
}

// Baseline guard against generic abuse/scraping across the whole API.
// MEDIUM FIX: this is mounted at app.use('/api', apiLimiter) — BEFORE any
// route's verifyToken runs — so req.user is never populated yet here;
// keyByUserOrIp would always fall through to IP-only keying anyway, so
// there's no way to key this one by account without restructuring the
// whole middleware order. Instead, raised the ceiling: a single open chat
// tab alone polls every 3s (~20 req/min, see chatController.ts's
// getChatMessages) — 300/15min was the entire budget for ONE such tab. On
// a shared/NAT'd IP (plausible on campus Wi-Fi, where many students share
// one public IP), that meant one active user's normal polling could get
// unrelated users behind the same IP 429'd. 1000/15min stays a real
// backstop against blatant scraping/abuse while comfortably absorbing
// legitimate concurrent shared-IP polling at this system's scale.
export const apiLimiter = rateLimit({
  // Shared across Cloud Run instances, synced in the background at most
  // every 10s per key, so it adds no latency (BatchedFirestoreRateLimitStore).
  store: new BatchedFirestoreRateLimitStore('api'),
  passOnStoreError: true,
  windowMs: 15 * 60 * 1000,
  limit: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
  // A restore sends one request per uploaded file (thousands). Those routes
  // only work for a system_admin with an open, 2FA-confirmed restore
  // (recoveryController.ts openRestore), so the IP budget isn't needed there.
  skip: (req) => req.path.startsWith('/admin/recovery/restore/'),
});

// TOTP validate + recovery request/verify — guessable 6-digit codes.
// Mount AFTER verifyToken so keyByUserOrIp can key on the account being targeted.
export const totpLimiter = rateLimit({
  store: new FirestoreRateLimitStore('totp'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: { error: 'Too many attempts. Please wait before trying again.' },
});

// Examiner-access links are unauthenticated by design (external examiners have
// no Firebase account) — grant codes and access tokens are the only secret,
// so this is the one place a plain per-IP limiter is the last line of defense.
export const examinerAccessLimiter = rateLimit({
  store: new FirestoreRateLimitStore('examinerAccess'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

// Public view-only final report links (see services/finalReport.ts) — a
// student re-opening/printing their report is a handful of requests; this
// only needs to make token guessing pointless on top of the 256-bit token.
export const finalReportLimiter = rateLimit({
  store: new FirestoreRateLimitStore('finalReport'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

// External read-only integration endpoint (see routes/integrations.ts) — gated
// only by a static shared secret, not Firebase Auth, so if that secret ever
// leaks the blanket apiLimiter's 1000/15min would let an attacker enumerate
// thousands of Israeli ID numbers (which have a checksum, so a much smaller
// effective space than 10^9) and pull back grades/PII for each match. A
// single legitimate integration partner has no reason to need more than a
// few dozen lookups per window.
export const integrationLimiter = rateLimit({
  store: new FirestoreRateLimitStore('integration'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

// Login-security endpoints are unauthenticated by necessity — a failed login
// has no token to key on, and the confirm/deny link is only ever clicked by
// someone who isn't signed in. Also protects the report endpoint's live call
// out to Google's Identity Toolkit from being hammered.
// One counter per route (L3): these used to share a single 'loginSecurity'
// counter, so e.g. failed-login reports from a campus NAT IP could block a
// student's signup eligibility check, and one route's traffic hid another's.
function loginSecurityRouteLimiter(prefix: string, limit = 10) {
  return rateLimit({
    store: new FirestoreRateLimitStore(prefix),
    passOnStoreError: false, // fail closed — see top of file
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again later.' },
  });
}
export const biometricLoginLimiter = loginSecurityRouteLimiter('biometricLogin');
export const biometricDeviceExhaustedLimiter = loginSecurityRouteLimiter('biometricDeviceExhausted');
export const failedLoginReportLimiter = loginSecurityRouteLimiter('failedLoginReport');
export const loginIncidentLimiter = loginSecurityRouteLimiter('loginIncident');
export const eligibilityCheckLimiter = loginSecurityRouteLimiter('eligibilityCheck');

// Client crash/timeout/network-failure reports (see services/errorReports.ts)
// are unauthenticated by necessity — a crash can happen before login, or
// when the token itself is what's broken. Aggregation server-side already
// collapses repeat identical errors into one admin alert, so this limit is
// purely an abuse/cost backstop, not the anti-spam mechanism — generous
// enough that one device hitting a real crash loop doesn't lose reports.
export const errorReportLimiter = rateLimit({
  store: new BatchedFirestoreRateLimitStore('errorReport'),
  passOnStoreError: true,
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: { error: 'Too many requests. Please try again later.' },
});

// MEDIUM FIX (M7, AUDIT_FULL_2026_10_13.md): one POST
// /api/project-coordinator/students/message can reach up to 500 students
// over in-app + email + push + SMS + WhatsApp — every send costs real
// Twilio/Brevo credit. Without a per-account limit, a compromised
// administrative_secretary account could loop it to drain credit and spam
// a whole faculty. 10 sends/hour per account is well above real usage (a
// few announcements a day). Mount AFTER verifyToken so it keys per account.
// Note: the counter is in-memory per Cloud Run instance, so it's a ceiling
// per instance, not a strict global one — still caps a runaway loop.
export const studentsMessageLimiter = rateLimit({
  store: new FirestoreRateLimitStore('studentsMessage'),
  passOnStoreError: true,
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: (req: Request) => ({
    message: L(
      req,
      'You have sent too many messages in the last hour. Please try again later.',
      'שלחת יותר מדי הודעות בשעה האחרונה. נסה/י שוב מאוחר יותר.',
    ),
  }),
});

// POST /api/users/sync — student signup. Since the roster name check
// (services/studentNameMatch.ts), a refused attempt tells the caller "wrong
// name for this ID", so unlimited retries would let someone guess a
// stranger's name. Real signups need one or two calls. Mount AFTER
// verifyTokenOnly.
//
// L4: keyed per uid, this was bypassed by signing up again with another
// Gmail alias (a.b@gmail.com, ab+1@gmail.com … all one inbox, new uid each).
// Now two counters: one per NORMALISED email (aliases collapse to one key)
// and one per IP. syncData also caps failed roster matches per ID number.
export function normalizeEmailForLimit(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at < 0) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = (local.split('+')[0] ?? '').replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}
const signupSyncMessage = (req: Request) => ({
  error: L(req, 'Too many registration attempts. Please try again in an hour.', 'יותר מדי ניסיונות הרשמה. יש לנסות שוב בעוד שעה.'),
});
export const signupSyncEmailLimiter = rateLimit({
  store: new FirestoreRateLimitStore('signupSyncEmail'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const email = (req as AuthenticatedRequest).user?.email;
    return email ? `email:${normalizeEmailForLimit(email)}` : keyByUserOrIp(req);
  },
  message: signupSyncMessage,
});
// Looser than the email counter: a campus NAT IP may carry many real signups
// at the start of a semester.
export const signupSyncIpLimiter = rateLimit({
  store: new FirestoreRateLimitStore('signupSyncIp'),
  passOnStoreError: false, // fail closed — see top of file
  windowMs: 60 * 60 * 1000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? ''),
  message: signupSyncMessage,
});

// POST /api/assistant/ask — every question is a paid Claude API call, so a
// per-account cap keeps a runaway client or a compromised account from
// running up the bill. 30/hour is far above real help-chat use. Mount AFTER
// verifyToken so it keys per account.
export const assistantLimiter = rateLimit({
  store: new FirestoreRateLimitStore('assistant'),
  passOnStoreError: true,
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: (req: Request) => ({
    message: L(req, 'Too many questions in the last hour. Please try again later.', 'יותר מדי שאלות בשעה האחרונה. נסו שוב מאוחר יותר.'),
  }),
});

// POST /api/applications/:id/ai-suggestion — paid Claude calls on two PDFs.
// Mount AFTER verifyToken so it keys per account.
export const applicationSuggestionLimiter = rateLimit({
  store: new FirestoreRateLimitStore('applicationSuggestion'),
  passOnStoreError: true,
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: (req: Request) => ({
    message: L(req, 'Too many AI checks in the last hour. Please try again later.', 'יותר מדי בדיקות AI בשעה האחרונה. נסו שוב מאוחר יותר.'),
  }),
});

// Menu-click counter (controllers/menuUsageController.ts) — far above real
// clicking, so one account can't flood a day's counts. In-memory + background
// sync like apiLimiter: no Firestore write per click just for the limit.
export const menuUsageLimiter = rateLimit({
  store: new BatchedFirestoreRateLimitStore('menuUsage'),
  passOnStoreError: true,
  windowMs: 60 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUserOrIp,
  message: { error: 'Too many requests. Please try again later.' },
});

// Per-account caps on the upload endpoints that aren't tied to a specific
// project/milestone (application CV/transcript, chat images, new-project
// files) — each upload costs Cloudinary storage. Separate instance per
// route so heavy chat-image use doesn't block a student's application.
// Mount AFTER verifyToken so they key per account.
function uploadLimiter(prefix: string, limitPerHour: number) {
  return rateLimit({
    store: new FirestoreRateLimitStore(prefix),
    passOnStoreError: true,
    windowMs: 60 * 60 * 1000,
    limit: limitPerHour,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: keyByUserOrIp,
    message: (req: Request) => ({
      message: L(req, 'Too many uploads in the last hour. Please try again later.', 'יותר מדי העלאות בשעה האחרונה. יש לנסות שוב מאוחר יותר.'),
    }),
  });
}
export const applicationUploadLimiter = uploadLimiter('applicationUpload', 20);
export const ideaUploadLimiter = uploadLimiter('ideaUpload', 20);
export const chatImageUploadLimiter = uploadLimiter('chatImageUpload', 30);
export const chatFileUploadLimiter = uploadLimiter('chatFileUpload', 20);
export const projectFileUploadLimiter = uploadLimiter('projectFileUpload', 30);
