// lib/menuCatalogue.ts
// Every menu option per platform and role, joined with the click counts —
// behind the Menu Usage page (app/admin/menu-usage). Web options are read
// straight from the sidebars; mobile ones from mobileMenuCatalogue.json, which
// mobile/scripts/exportMenuCatalogue.mjs writes.

import { getChromeForRole } from '@/lib/roleChrome';
import { getHomeRoute, type AppRole } from '@/lib/roles';
import { leavesOf } from '@/lib/navGroups';
import type { MenuPlatform } from '@/lib/menuUsage';
import mobileCatalogue from '@/lib/mobileMenuCatalogue.json';

type Label = { he: string; en: string };

export const MENU_ROLES: AppRole[] = [
  'student', 'supervisor', 'secondary_supervisor', 'internal_examiner', 'coordinator',
  'administrative_secretary', 'program_head', 'division_head', 'school_head',
  'grad_school_head', 'dean', 'faculty_admin', 'system_admin',
];

interface Screen { key: string; label: Label; conditional?: boolean; isHome?: boolean }
interface MenuItem { key: string; icon: string; label: Label; screens: Screen[] }

function webMenu(role: AppRole): MenuItem[] {
  const chrome = getChromeForRole(role, [role]);
  if (!chrome) return [];
  const [homePath, homeQuery] = getHomeRoute(role).split('?');
  const homeParams = new URLSearchParams(homeQuery);
  return [...chrome.sections, ...(chrome.quickActions ? [chrome.quickActions] : [])].flatMap((s) => s.items).map((item) => ({
    key: item.key,
    icon: item.icon,
    label: item.label,
    screens: leavesOf(item).map((leaf) => ({
      key: leaf.key,
      label: leaf.label,
      conditional: !!leaf.visible,
      isHome: !leaf.isAction && leaf.isActive(homePath!, homeParams),
    })),
  }));
}

export interface MenuRow extends Screen {
  clicks: number;
  /** No clicks, and nothing explains that away. */
  unused: boolean;
}

export interface MenuGroup {
  key: string;
  icon: string;
  label: Label;
  isGroup: boolean;
  /** Clicks on the group's own name, which open its first screen. */
  menuClicks: number;
  total: number;
  rows: MenuRow[];
}

export const roleTotal = (counts: Record<string, number> | undefined) =>
  Object.values(counts ?? {}).reduce((a, b) => a + b, 0);

export function rankMenu(platform: MenuPlatform, role: AppRole, counts: Record<string, number>, leastFirst: boolean): MenuGroup[] {
  const menu = platform === 'web' ? webMenu(role) : ((mobileCatalogue as Record<string, MenuItem[]>)[role] ?? []);
  const left = new Map(Object.entries(counts));
  const take = (key: string) => {
    const n = left.get(key) ?? 0;
    left.delete(key);
    return n;
  };
  const dir = leastFirst ? 1 : -1;

  const groups = menu.map((item): MenuGroup => {
    const isGroup = item.screens.length > 1;
    const rows = item.screens
      .map((s): MenuRow => {
        const clicks = take(s.key);
        return { ...s, clicks, unused: clicks === 0 && !s.isHome && !s.conditional };
      })
      .sort((a, b) => dir * (a.clicks - b.clicks));
    const menuClicks = isGroup ? take(item.key) : 0;
    return { key: item.key, icon: item.icon, label: item.label, isGroup, rows, menuClicks, total: menuClicks + rows.reduce((n, r) => n + r.clicks, 0) };
  }).sort((a, b) => dir * (a.total - b.total));

  // Counted under a key the menu no longer has (removed or renamed since).
  if (left.size > 0) {
    const rows = [...left].map(([key, clicks]): MenuRow => ({ key, label: { he: key, en: key }, clicks, unused: false }))
      .sort((a, b) => dir * (a.clicks - b.clicks));
    groups.push({
      key: 'removed', icon: '🗂️', label: { he: 'כבר לא בתפריט', en: 'No longer in the menu' },
      isGroup: true, menuClicks: 0, total: rows.reduce((n, r) => n + r.clicks, 0), rows,
    });
  }
  return groups;
}
