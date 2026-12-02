// utils/loginFilters.ts
// System admin Users list: login-count and last-login filters.
// Mirrored verbatim in web/lib/loginFilters.ts — edit both.
//
// Data: user docs carry `loginCount` (atomic increment in the server's
// logLogin, backfilled from audit 'login' events by
// server/src/scripts/backfillLoginCounts.ts) and `lastLoginAt` (ISO string).

export type LoginCountFilter = 'all' | 'never' | 'one' | 'few' | 'many';
export type LastLoginFilter = 'all' | 'day' | 'week' | 'month' | 'older' | 'never';

export const LOGIN_COUNT_FILTERS: LoginCountFilter[] = ['all', 'never', 'one', 'few', 'many'];
export const LAST_LOGIN_FILTERS: LastLoginFilter[] = ['all', 'day', 'week', 'month', 'older', 'never'];

/** i18n keys (components/i18n.ts) for each option. */
export const LOGIN_COUNT_FILTER_KEYS = {
  all: 'adminLoginCountAll',
  never: 'adminLoginCountNever',
  one: 'adminLoginCountOne',
  few: 'adminLoginCountFew',
  many: 'adminLoginCountMany',
} as const;
export const LAST_LOGIN_FILTER_KEYS = {
  all: 'adminLastLoginAll',
  day: 'adminLastLoginDay',
  week: 'adminLastLoginWeek',
  month: 'adminLastLoginMonth',
  older: 'adminLastLoginOlder',
  never: 'adminLastLoginNever',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

interface LoginFields {
  loginCount?: number | null;
  lastLoginAt?: string | null;
}

function lastLoginMs(u: LoginFields): number | null {
  if (!u.lastLoginAt) return null;
  const ms = Date.parse(u.lastLoginAt);
  return Number.isNaN(ms) ? null : ms;
}

/** Logins recorded for the user. An account with a last login but no count
 *  (shouldn't happen after the backfill) counts as 1 rather than "never". */
export function effectiveLoginCount(u: LoginFields): number {
  const n = typeof u.loginCount === 'number' ? u.loginCount : 0;
  return n === 0 && lastLoginMs(u) !== null ? 1 : n;
}

export function matchesLoginCount(u: LoginFields, f: LoginCountFilter): boolean {
  if (f === 'all') return true;
  const n = effectiveLoginCount(u);
  if (f === 'never') return n === 0;
  if (f === 'one') return n === 1;
  if (f === 'few') return n >= 2 && n <= 5;
  return n > 5;
}

/** "day"/"week"/"month" are rolling windows ending now (past 24h / 7 / 30
 *  days) and nest inside each other; "older" is last login over 30 days ago. */
export function matchesLastLogin(u: LoginFields, f: LastLoginFilter, now = Date.now()): boolean {
  if (f === 'all') return true;
  const ms = lastLoginMs(u);
  if (f === 'never') return ms === null;
  if (ms === null) return false;
  const age = now - ms;
  if (f === 'day') return age <= DAY_MS;
  if (f === 'week') return age <= 7 * DAY_MS;
  if (f === 'month') return age <= 30 * DAY_MS;
  return age > 30 * DAY_MS;
}
