// lib/navGroups.ts
// Grouped menu items: one sidebar entry that stands for several related
// screens, shown as a row of tabs inside the page
// (components/dashboard/GroupTabs.tsx). A group never owns a screen — each
// tab keeps its own address, so notification links, bookmarks and Ctrl+K
// keep working — it only decides what the menu shows.
//
// Every consumer (sidebar, tab row, onboarding tour, command palette) goes
// through these helpers so they can't disagree about what is visible.

import type { SidebarNavItem, SidebarSection } from '@/components/dashboard/SidebarShell';

type NavGroupInput = Pick<SidebarNavItem, 'key' | 'icon' | 'label' | 'description'> & { tabs: SidebarNavItem[] };

const isScreen = (item: SidebarNavItem) => !item.isAction;

/** Builds a menu item out of several screens. `tabs` is in display order —
 *  the first one the user can see is what the menu item opens. */
export function navGroup({ tabs, ...rest }: NavGroupInput): SidebarNavItem {
  return {
    ...rest,
    tabs,
    href: (tabs.find(isScreen) ?? tabs[0]!).href,
    isActive: (pathname, sp) => tabs.some((tab) => isScreen(tab) && tab.isActive(pathname, sp)),
    badgeTargetScreens: [...new Set(tabs.flatMap((tab) => tab.badgeTargetScreens ?? []))],
  };
}

/** The menu a specific user sees: hidden items dropped, and a group left
 *  with a single screen shown as that plain screen (no one-tab tab row). */
export function resolveSections(sections: SidebarSection[], isVisible: (item: SidebarNavItem) => boolean): SidebarSection[] {
  const resolve = (item: SidebarNavItem): SidebarNavItem[] => {
    if (!isVisible(item)) return [];
    if (!item.tabs) return [item];
    const tabs = item.tabs.filter(isVisible);
    if (!tabs.some(isScreen)) return [];
    if (tabs.length === 1) return tabs;
    const { key, icon, label, description } = item;
    return [navGroup({ key, icon, label, description, tabs })];
  };
  return sections
    .map((section) => ({ ...section, items: section.items.flatMap(resolve) }))
    .filter((section) => section.items.length > 0);
}

/** The individual screens/actions behind a menu item (itself if ungrouped). */
export const leavesOf = (item: SidebarNavItem): SidebarNavItem[] => item.tabs ?? [item];

/** The screen currently open, if it belongs to this menu. */
export function findActiveLeaf(items: SidebarNavItem[], pathname: string, sp: URLSearchParams): SidebarNavItem | undefined {
  return items.flatMap(leavesOf).find((leaf) => isScreen(leaf) && leaf.isActive(pathname, sp));
}

/** The group the current page belongs to, if any. */
export function findActiveGroup(sections: SidebarSection[], pathname: string, sp: URLSearchParams): SidebarNavItem | undefined {
  return sections.flatMap((s) => s.items).find((item) => !!item.tabs && item.isActive(pathname, sp));
}
