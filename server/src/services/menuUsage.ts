// src/services/menuUsage.ts
//
// Anonymous menu-usage counters for system_admin's Menu Usage page (web
// app/admin/menu-usage): how many times each menu option was clicked, per
// platform (web / mobile) and role, so unused options can be found and
// removed.
//
// Only a number is stored: menuUsageStats/{YYYY-MM-DD} (Israel time) holds
// { web: { <role>: { <menu key>: count } }, mobile: {…} }. Never who clicked,
// nor anything that could lead back to them — don't add a uid, name, faculty
// or exact time here. The role is checked against the caller's account and
// then the caller is forgotten.
//
// Server-only collection: Firestore rules have no match for it, so clients
// can't read or write it directly.

import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../config/firebase.js';

dayjs.extend(utc);
dayjs.extend(timezone);
const TZ = 'Asia/Jerusalem';

const COLLECTION = 'menuUsageStats';

export const MENU_PLATFORMS = ['web', 'mobile'] as const;
export type MenuPlatform = typeof MENU_PLATFORMS[number];

export const MENU_USAGE_PERIODS = [7, 30, 90] as const;

/** Menu keys as the two clients name them (web navSections.ts / navConfig.ts,
 *  mobile components/roleMenu.ts). Starts with a letter, so it can never be a
 *  reserved Firestore field name. */
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const isMenuKey = (v: unknown): v is string => typeof v === 'string' && KEY_PATTERN.test(v);
export const isMenuPlatform = (v: unknown): v is MenuPlatform => (MENU_PLATFORMS as readonly unknown[]).includes(v);

export async function recordMenuClick(platform: MenuPlatform, role: string, key: string): Promise<void> {
  const day = dayjs().tz(TZ).format('YYYY-MM-DD');
  await db.collection(COLLECTION).doc(day).set(
    { day, [platform]: { [role]: { [key]: FieldValue.increment(1) } } },
    { merge: true },
  );
}

type RoleCounts = Record<string, Record<string, number>>;

export interface MenuUsagePlatform {
  /** First day in the period with any click recorded; null if none. Lets the
   *  page say when it has less data than the period asked for. */
  firstDay: string | null;
  roles: RoleCounts;
}

export interface MenuUsageReport {
  days: number;
  fromDay: string;
  platforms: Record<MenuPlatform, MenuUsagePlatform>;
}

/** Adds up daily docs (any order). Exported for the test. */
export function sumMenuUsage(docs: Record<string, unknown>[]): Record<MenuPlatform, MenuUsagePlatform> {
  const out: Record<MenuPlatform, MenuUsagePlatform> = {
    web: { firstDay: null, roles: {} },
    mobile: { firstDay: null, roles: {} },
  };
  for (const doc of docs) {
    for (const platform of MENU_PLATFORMS) {
      const byRole = doc[platform] as RoleCounts | undefined;
      if (!byRole) continue;
      const target = out[platform];
      const day = String(doc.day);
      if (!target.firstDay || day < target.firstDay) target.firstDay = day;
      for (const [role, counts] of Object.entries(byRole)) {
        const roleTotals = (target.roles[role] ??= {});
        for (const [key, n] of Object.entries(counts)) roleTotals[key] = (roleTotals[key] ?? 0) + n;
      }
    }
  }
  return out;
}

export async function getMenuUsage(days: number): Promise<MenuUsageReport> {
  const fromDay = dayjs().tz(TZ).subtract(days - 1, 'day').format('YYYY-MM-DD');
  const snap = await db.collection(COLLECTION).where('day', '>=', fromDay).get();
  return { days, fromDay, platforms: sumMenuUsage(snap.docs.map((d) => d.data())) };
}
