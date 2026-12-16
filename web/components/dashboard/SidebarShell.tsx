'use client';

// components/dashboard/SidebarShell.tsx
// The one reusable, permanent sidebar-nav + content-wrapper shared by every
// role's /<role>/layout.tsx. Started as app/admin/AdminSidebarNav.tsx
// (system_admin's Stitch-derived sidebar) — generalized so every other
// role can reuse it too, each with their own migrated DashboardShell
// `actions` content and their own color theme.
//
// Fixed width and position at all times — the only thing that moves it is
// <html dir> (RTL for Hebrew, LTR for English, see LanguageContext), which
// flexbox uses to place it on the trailing/leading side automatically.
//
// Two theme modes:
//  - 'tokens' (system_admin only): keeps using the existing hand-tuned
//    --admin-* Tailwind classes, pixel-matched to the approved Stitch
//    mockup — untouched by this refactor.
//  - 'accent' (every other role): every role has exactly one existing
//    accent hex (lib/facultyColors.ts's getRoleAccent) and no full color
//    system, so the sidebar's dark background/active/text tones are
//    derived from that single hex at render time (lib/colorTones.ts) —
//    gives each role a visually distinct sidebar with no new design assets
//    per role, and correctly differs for supervisor vs. secondary_supervisor
//    (same route, different accent) since it reads the signed-in user's
//    own activeRole rather than taking a hardcoded prop.

import { Suspense, createContext, useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNotifications } from '@/contexts/NotificationsContext';
import { getRoleAccent } from '@/lib/facultyColors';
import { deriveSidebarTones } from '@/lib/colorTones';
import { confirmLeave } from '@/lib/unsavedChanges';
import { rememberScreen } from '@/lib/lastScreen';
import { recordMenuClick } from '@/lib/menuUsage';
import { findActiveLeaf, resolveSections } from '@/lib/navGroups';
import { NotificationBell } from '@/components/NotificationBell';
import { MyDetailsButton } from '@/components/MissingDetailsPrompt';
import { OnboardingTour } from '@/components/onboarding/OnboardingTour';

export interface SidebarNavItem {
  key: string;
  icon: string;
  /** A function is used when the destination needs to reflect the current
   *  URL — e.g. a modal-opening quick action that should preserve
   *  whatever `?tab=` is already open, so closing it doesn't bounce the
   *  user back to the default tab. */
  href: string | ((searchParams: URLSearchParams) => string);
  label: { he: string; en: string };
  isActive: (pathname: string, searchParams: URLSearchParams) => boolean;
  /** Shown as a tour step's body text when the first-login onboarding tour
   *  (components/onboarding/OnboardingTour.tsx) walks through this role's
   *  tabs — see SidebarShell's own render below. Items without this are
   *  simply skipped by the tour, not a hard requirement for every item. */
  description?: { he: string; en: string };
  /** targetScreen key(s) (see server/src/services/notificationTargets.ts)
   *  whose unread notification count feeds this item's badge — e.g. the
   *  student's "grades" item declares ['student_grades']. Omit for tabs
   *  with no notification concept (they simply show no badge). Opening
   *  this item (isActive) bulk-marks those as read, clearing the badge. */
  badgeTargetScreens?: string[];
  /** Whose notifications the badge counts — defaults to the active role.
   *  Set on the "Switch Role" items, which show another role's count. */
  badgeRole?: string;
  /** Optional extra gate beyond "this role sees this sidebar at all" — e.g.
   *  a tab scoped to a narrower population than the role itself (see
   *  lib/permissions.ts's withinCoordinatorScope), or one gated on a live
   *  flag rather than static profile data (e.g. relay_tasks's `visible`,
   *  gated on NotificationsContext's hasOpenRelayTasks). Takes the
   *  signed-in user's AuthContext userData plus a few live, cheap-to-check
   *  flags from NotificationsContext; returning false hides the item from
   *  the sidebar (the destination page must independently guard itself too
   *  — hiding the link is not an access control). Omit for items every
   *  holder of this role's chrome should see. */
  visible?: (userData: ReturnType<typeof useAuth>['userData'], live: { hasOpenRelayTasks: boolean; isOnAnyCommittee: boolean; isCommitteeSubstitute: boolean; hasThesisExams: boolean }) => boolean;
  /** Fired on click, before the `href` navigation runs — used by the
   *  role-switcher section (see lib/roleChrome.ts) to call setActiveRole so
   *  the destination role's chrome is what actually renders once the
   *  navigation lands. Omit for plain nav items. */
  onSelect?: () => void;
  /** Small text pill next to the label — used by the role-switcher section
   *  to flag which listed role is the user's own main/highest-ranked one
   *  (the one setActiveRole(mainRole) returns them to). Omit for plain nav
   *  items, which have no need for it. */
  badge?: { he: string; en: string };
  /** Makes this a group: one menu entry standing for these screens, which
   *  components/dashboard/GroupTabs.tsx shows as tabs inside the page. Build
   *  groups with lib/navGroups.ts's navGroup(), which derives href, isActive
   *  and the badge total from the tabs. */
  tabs?: SidebarNavItem[];
  /** Inside a group only: a button that opens a pop-up (an `href` with
   *  `?modal=`) rather than a screen of its own. */
  isAction?: boolean;
}

export interface SidebarSection {
  title: { he: string; en: string };
  items: SidebarNavItem[];
}

export type SidebarTheme = { mode: 'tokens'; tokenPrefix: 'admin' } | { mode: 'accent' };

interface SidebarShellProps {
  brand: { name: string; subtitle: { he: string; en: string } };
  sections: SidebarSection[];
  quickActions?: SidebarSection;
  theme: SidebarTheme;
  children: ReactNode;
}

/** The menu as this user sees it (hidden items already dropped) — read by
 *  GroupTabs, which sits inside the page. Null outside any sidebar. */
export const VisibleNavContext = createContext<SidebarSection[] | null>(null);

type ThemeClasses = Record<'nav' | 'brand' | 'subtitle' | 'avatar' | 'sectionLabel' | 'itemActive' | 'itemInactive' | 'divider', string>;

// Isolated in its own component (rather than called directly in
// SidebarShell) because useSearchParams() forces whatever calls it into a
// Suspense boundary during prerendering (Next.js requirement) — this way
// every page under every role's layout gets that boundary for free instead
// of each page having to wrap itself.
function SidebarNavSections({
  sections,
  quickActions,
  cls,
  lang,
  onNavigate,
}: {
  sections: SidebarSection[];
  quickActions?: SidebarSection;
  cls: ThemeClasses;
  lang: 'he' | 'en';
  /** Closes the phone drawer (a no-op at md+, where the sidebar is always
   *  open) — covers taps on the already-open page too, which never change
   *  the pathname SidebarShell also closes on. */
  onNavigate: () => void;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const resolveHref = (href: SidebarNavItem['href']) => (typeof href === 'function' ? href(searchParams) : href);
  const { badgeCountFor: countBadge, markTabSeen } = useNotifications();
  const { activeRole } = useAuth();

  const badgeCountFor = (item: SidebarNavItem) => countBadge(item.badgeTargetScreens ?? [], item.badgeRole ?? activeRole);

  // Whichever screen is currently open gets its badge cleared (only that
  // screen's, never the rest of its group's — unseen work in a sibling tab
  // must keep showing) — as soon as
  // the count goes from 0 to >0 while already sitting on that tab (a new
  // notification streaming in live) it clears right back to 0 too, same as
  // reading a chat that's already open. Still-open tasks are the exception:
  // marking them read doesn't clear them, so the badge stays until the work
  // is done (server/src/services/pendingTasks.ts).
  const allItems = [...sections.flatMap((s) => s.items), ...(quickActions?.items ?? [])];
  const activeItem = findActiveLeaf(allItems, pathname, searchParams);
  const activeBadgeCount = activeItem ? badgeCountFor(activeItem) : 0;
  const activeBadgeScreensKey = activeItem?.badgeTargetScreens?.join(',') ?? '';
  const searchParamsKey = searchParams.toString();

  useEffect(() => {
    if (activeItem?.badgeTargetScreens?.length && activeBadgeCount > 0) {
      markTabSeen(activeItem.badgeTargetScreens, activeItem.badgeRole ?? activeRole);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on primitives (path/params/badge identity/count), not the sections array itself, since role-specific builders (e.g. buildCoordinatorNavSections) return a new array every render
  }, [pathname, searchParamsKey, activeBadgeScreensKey, activeBadgeCount]);

  useEffect(() => {
    rememberScreen(searchParamsKey ? `${pathname}?${searchParamsKey}` : pathname);
  }, [pathname, searchParamsKey]);

  const renderSection = (section: SidebarSection) => (
    <div key={section.title.en} className="mb-4 px-3">
      <p className={`mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider ${cls.sectionLabel}`}>{section.title[lang]}</p>
      <ul className="flex flex-col gap-1">
        {section.items.map((item) => {
          const active = item.isActive(pathname, searchParams);
          const badgeCount = badgeCountFor(item);
          return (
            <li key={item.key}>
              <Link
                href={resolveHref(item.href)}
                onClick={() => {
                  // "Switch role" entries (onSelect) change state — they aren't
                  // menu options anyone would remove. Re-clicking the screen
                  // already open isn't a use of it either.
                  if (!item.onSelect && resolveHref(item.href) !== (activeItem && resolveHref(activeItem.href))) {
                    recordMenuClick(activeRole, item.key);
                  }
                  item.onSelect?.();
                  onNavigate();
                }}
                data-tour-id={item.key}
                className={`flex items-center gap-3 rounded-admin px-3 py-2 text-sm transition-colors ${
                  active ? `border-e-4 font-bold ${cls.itemActive}` : cls.itemInactive
                }`}
              >
                <span className="text-base leading-none">{item.icon}</span>
                <span className="flex-1">{item.label[lang]}</span>
                {item.badge && (
                  <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${cls.itemInactive}`}>
                    {item.badge[lang]}
                  </span>
                )}
                {badgeCount > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">
                    {badgeCount > 9 ? '9+' : badgeCount}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <>
      {sections.map((section) => renderSection(section))}
      {quickActions && renderSection(quickActions)}
    </>
  );
}

// Below Tailwind's md breakpoint (48rem).
const PHONE_QUERY = '(max-width: 47.99rem)';
function subscribePhoneQuery(onChange: () => void) {
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

export function SidebarShell({ brand, sections, quickActions, theme, children }: SidebarShellProps) {
  const router = useRouter();
  const { lang, t, toggleLang } = useLanguage();
  const { userData, activeRole, logout } = useAuth();
  const { hasOpenRelayTasks, isOnAnyCommittee, isCommitteeSubstitute, hasThesisExams } = useNotifications();
  const pathname = usePathname();
  // Decided in JS, not by md: classes alone — a desktop browser was showing
  // the phone top bar and ✕ beside the permanent sidebar. On computers the
  // phone pieces are now not rendered at all, so the desktop markup is
  // exactly the pre-drawer one. Server render assumes desktop.
  const isPhone = useSyncExternalStore(subscribePhoneQuery, () => window.matchMedia(PHONE_QUERY).matches, () => false);
  // Phones only (below md): the sidebar is a drawer behind the top bar's ☰
  // button. At md+ it stays permanently open, as before — a fixed 256px
  // column left a phone only ~120px for the page itself.
  // Holds the pathname it was opened on, so navigating anywhere closes it.
  const [drawerOpenOn, setDrawerOpenOn] = useState<string | null>(null);
  const drawerOpen = isPhone && drawerOpenOn === pathname;
  const setDrawerOpen = (open: boolean) => setDrawerOpenOn(open ? pathname : null);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawerOpenOn(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const handleLogout = async () => {
    await logout();
    router.replace('/login');
  };

  const tones = theme.mode === 'accent' ? deriveSidebarTones(getRoleAccent(activeRole)) : null;
  const accentStyle: CSSProperties | undefined = tones
    ? ({
        '--sb-bg': tones.bg,
        '--sb-container': tones.container,
        '--sb-fg-muted': tones.fgMuted,
        '--sb-fg-active': tones.fgActive,
        '--sb-accent': tones.accentBright,
      } as CSSProperties)
    : undefined;

  const cls =
    theme.mode === 'tokens'
      ? {
          nav: 'bg-admin-tertiary border-admin-outline-variant',
          brand: 'text-admin-primary-fixed',
          subtitle: 'text-admin-tertiary-fixed-dim',
          avatar: 'bg-admin-tertiary-container text-admin-on-tertiary-container',
          sectionLabel: 'text-admin-tertiary-fixed-dim/70',
          itemActive: 'border-admin-primary-fixed bg-admin-tertiary-container text-admin-primary-fixed',
          itemInactive: 'text-admin-tertiary-fixed-dim hover:bg-admin-tertiary-container/60 hover:text-admin-on-tertiary-container',
          divider: 'border-admin-tertiary-fixed-dim/20',
        }
      : {
          nav: 'bg-[var(--sb-bg)] border-[var(--sb-fg-muted)]/20',
          brand: 'text-[var(--sb-fg-active)]',
          subtitle: 'text-[var(--sb-fg-muted)]',
          avatar: 'bg-[var(--sb-container)] text-[var(--sb-fg-active)]',
          sectionLabel: 'text-[var(--sb-fg-muted)]/70',
          itemActive: 'border-[var(--sb-accent)] bg-[var(--sb-container)] text-[var(--sb-fg-active)]',
          itemInactive: 'text-[var(--sb-fg-muted)] hover:bg-[var(--sb-container)]/60 hover:text-[var(--sb-fg-active)]',
          divider: 'border-[var(--sb-fg-muted)]/20',
        };

  const initial = (userData?.displayName || '?').charAt(0).toUpperCase();

  // Items with a `visible` gate (e.g. a tab scoped narrower than the role
  // itself) are dropped once, here — the menu, its badges, the in-page tabs
  // and the onboarding tour all read the result, so none can show a screen
  // the others hide.
  const isItemVisible = (item: SidebarNavItem) => !item.visible || item.visible(userData, { hasOpenRelayTasks, isOnAnyCommittee, isCommitteeSubstitute, hasThesisExams });
  const visibleSections = resolveSections(sections, isItemVisible);
  const visibleQuickActions = quickActions ? resolveSections([quickActions], isItemVisible)[0] : undefined;

  return (
    <div className={`flex min-h-screen bg-paper ${isPhone ? 'flex-col' : ''}`}>
      {/* Phone-only top bar — the one way to reach the drawer. */}
      {isPhone && (
      <div
        style={accentStyle}
        className={`sticky top-0 z-30 flex items-center gap-3 border-b px-3 py-2 ${cls.nav}`}
      >
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label={lang === 'he' ? 'פתיחת תפריט' : 'Open menu'}
          aria-expanded={drawerOpen}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-admin text-xl ${cls.itemInactive}`}
        >
          ☰
        </button>
        <h2 className={`min-w-0 flex-1 truncate text-base font-bold ${cls.brand}`}>{brand.name}</h2>
        <NotificationBell className={cls.itemInactive} />
      </div>
      )}

      {drawerOpen && (
        <div aria-hidden="true" onClick={() => setDrawerOpen(false)} className="fixed inset-0 z-40 bg-black/40" />
      )}

      {/* Permanently open on computers; a drawer on phones. */}
      <nav
        aria-label={lang === 'he' ? 'ניווט' : 'Navigation'}
        style={accentStyle}
        className={`${
          !isPhone ? 'flex lg:sticky lg:top-0 lg:h-screen' : drawerOpen ? 'fixed inset-y-0 start-0 z-50 flex max-w-[85vw]' : 'hidden'
        } w-64 shrink-0 flex-col gap-1 overflow-y-auto border-s py-6 ${cls.nav}`}
      >
        <div className="mb-8 flex items-center gap-3 px-4">
          <div
            title={brand.name}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${cls.avatar}`}
          >
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className={`truncate text-lg font-bold ${cls.brand}`}>{brand.name}</h2>
            <p className={`truncate text-xs ${cls.subtitle}`}>{brand.subtitle[lang]}</p>
          </div>
          <NotificationBell className={cls.itemInactive} />
          {isPhone && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label={lang === 'he' ? 'סגירת תפריט' : 'Close menu'}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-admin text-lg ${cls.itemInactive}`}
            >
              ✕
            </button>
          )}
        </div>

        <Suspense fallback={null}>
          <SidebarNavSections sections={visibleSections} quickActions={visibleQuickActions} cls={cls} lang={lang} onNavigate={() => setDrawerOpen(false)} />
        </Suspense>

        {/* Pinned to the very bottom via mt-auto, set apart from the nav
         *  links above by its own border — language + sign-out are account-
         *  level actions, not destinations, so they don't belong mixed in
         *  with the rest of the menu. */}
        <div className={`mt-auto border-t px-3 pt-3 ${cls.divider}`}>
          <MyDetailsButton className={`flex w-full items-center gap-3 rounded-admin px-3 py-2 text-sm transition-colors ${cls.itemInactive}`} />
          <button
            type="button"
            onClick={toggleLang}
            className={`flex w-full items-center gap-3 rounded-admin px-3 py-2 text-sm transition-colors ${cls.itemInactive}`}
          >
            <span className="text-base leading-none">🌐</span>
            {lang === 'he' ? t('english') : t('hebrew')}
          </button>
          <button
            type="button"
            onClick={() => confirmLeave(handleLogout)}
            className={`flex w-full items-center gap-3 rounded-admin px-3 py-2 text-sm transition-colors ${cls.itemInactive} hover:!text-danger`}
          >
            <span className="text-base leading-none">🚪</span>
            {lang === 'he' ? 'יציאה' : 'Sign Out'}
          </button>
        </div>
      </nav>

      <div className="min-w-0 flex-1">
        <VisibleNavContext.Provider value={visibleSections}>{children}</VisibleNavContext.Provider>
      </div>

      {/* system_admin uses theme.mode 'tokens' exclusively — every other
       *  role uses 'accent', which doubles as "not system_admin" here
       *  without a separate role check. */}
      {theme.mode === 'accent' && userData && !userData.hasSeenOnboardingTour && (
        <OnboardingTour sections={visibleSections} quickActions={visibleQuickActions} />
      )}
    </div>
  );
}
