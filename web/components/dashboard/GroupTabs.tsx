'use client';

// components/dashboard/GroupTabs.tsx
// The row of tabs under the page header for a grouped menu item (see
// lib/navGroups.ts) — one tab per screen in the group the current page
// belongs to, plus buttons for the group's pop-up actions. Rendered by
// DashboardShell on every page; shows nothing on a page outside any group.
//
// Plain links, not an ARIA tablist: each tab is its own address, so this is
// navigation and aria-current is the right signal.

import { Suspense, useContext, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNotifications } from '@/contexts/NotificationsContext';
import { VisibleNavContext } from '@/components/dashboard/SidebarShell';
import { recordMenuClick } from '@/lib/menuUsage';
import { findActiveGroup, findActiveLeaf } from '@/lib/navGroups';

function GroupTabsRow({ accent }: { accent: string }) {
  const sections = useContext(VisibleNavContext);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { lang } = useLanguage();
  const { activeRole } = useAuth();
  const { badgeCountFor } = useNotifications();
  const activeRef = useRef<HTMLAnchorElement>(null);

  const group = sections ? findActiveGroup(sections, pathname, searchParams) : undefined;
  const activeKey = group ? findActiveLeaf([group], pathname, searchParams)?.key : undefined;

  // On a phone the row scrolls sideways — bring the open tab into view.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeKey]);

  if (!group?.tabs) return null;

  return (
    <nav aria-label={group.label[lang]} className="border-b border-line bg-surface">
      <ul className="mx-auto flex max-w-6xl items-center gap-1 overflow-x-auto px-4 sm:px-6">
        {group.tabs.map((tab) => {
          const href = typeof tab.href === 'function' ? tab.href(searchParams) : tab.href;
          if (tab.isAction) {
            return (
              <li key={tab.key} className="shrink-0 py-1.5 ps-1">
                <Link
                  href={href}
                  scroll={false}
                  onClick={() => recordMenuClick(activeRole, tab.key)}
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-ink transition-colors hover:border-primary hover:text-primary"
                >
                  <span aria-hidden="true">{tab.icon}</span>
                  {tab.label[lang]}
                </Link>
              </li>
            );
          }
          const active = tab.key === activeKey;
          const badge = badgeCountFor(tab.badgeTargetScreens ?? [], tab.badgeRole ?? activeRole);
          return (
            <li key={tab.key} className="shrink-0">
              <Link
                ref={active ? activeRef : undefined}
                href={href}
                aria-current={active ? 'page' : undefined}
                onClick={() => { if (!active) recordMenuClick(activeRole, tab.key); }}
                style={active ? { borderColor: accent } : undefined}
                className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${
                  active ? 'font-semibold text-ink' : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                <span aria-hidden="true">{tab.icon}</span>
                {tab.label[lang]}
                {badge > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">
                    {badge > 9 ? '9+' : badge}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function GroupTabs({ accent }: { accent: string }) {
  // useSearchParams needs a Suspense boundary when a page is prerendered.
  return (
    <Suspense fallback={null}>
      <GroupTabsRow accent={accent} />
    </Suspense>
  );
}
