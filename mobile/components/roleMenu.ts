// components/roleMenu.ts
// Each role's navigation entries for TopBar's ☰ menu, in one place.
//
// These used to be passed as `extraMenuItems` from each role's home
// dashboard only, so opening any shared screen (Process Templates, Reports,
// Bulk Permissions, …) shrank the menu to just the account actions — the
// user lost every way to jump elsewhere until they went back. TopBar now
// builds these itself from the role, so the menu is the same on every
// screen. `extraMenuItems` stays for actions that only make sense on one
// screen (e.g. grad_school_head's "Post New Project", which opens a modal
// owned by its dashboard).

import type { Lang } from './i18n';
import type { HeaderMenuItem } from './HeaderMenu';
import { ADMIN_NAVIGATION_ITEMS, ADMIN_DIRECTORY_ITEMS } from '../constants/adminMenu';

type Push = (href: any) => void;

interface Ctx {
  lang: Lang;
  push: Push;
  unreadByTargetScreen: Record<string, number | undefined>;
  markTabSeen: (screens: string[]) => void;
}

const records = (role: string, { lang, push }: Ctx): HeaderMenuItem => ({
  key: 'project-records', icon: '📜', href: `/${role}/records`,
  label: lang === 'he' ? 'רישומי פרויקטים' : 'Project Records',
  onPress: () => push({ pathname: `/${role}/records`, params: { lang } }),
});

const relayTasks = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'relay-tasks', icon: '📨', href: '/relay-tasks',
  label: lang === 'he' ? 'החלטות להעברה' : 'Decisions to Relay',
  onPress: () => push('/relay-tasks'),
});

const stuckMilestones = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'stuck-milestones', icon: '⏳', href: '/stuck-milestones',
  label: lang === 'he' ? 'אבני דרך תקועות' : 'Stuck Milestones',
  onPress: () => push({ pathname: '/stuck-milestones', params: { lang } }),
});

const milestoneTemplates = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'milestone-templates', icon: '🧬', href: '/WorkflowTemplateManager',
  label: lang === 'he' ? 'ניהול תבניות אבני דרך' : 'Manage Milestone Templates',
  onPress: () => push('/WorkflowTemplateManager'),
});

const projectTemplates = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'project-templates', icon: '📋', href: '/Facultytemplatemanager',
  label: lang === 'he' ? 'ניהול תבניות פרויקט' : 'Manage Project Templates',
  onPress: () => push('/Facultytemplatemanager'),
});

const reports = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'reports', icon: '📊', href: '/Reports',
  label: lang === 'he' ? 'דוחות' : 'Reports',
  onPress: () => push('/Reports'),
});

const bulkPermissions = ({ lang, push }: Ctx): HeaderMenuItem => ({
  key: 'bulk-permissions', icon: '🛡️', href: '/BulkPermissionsManager',
  label: lang === 'he' ? 'הרשאות מרוכזות לפי תפקיד' : 'Bulk Permissions by Role',
  onPress: () => push('/BulkPermissionsManager'),
});

function adminItems({ lang, push, unreadByTargetScreen, markTabSeen }: Ctx): HeaderMenuItem[] {
  const badgeFor = (screens?: string[]) =>
    (screens ?? []).reduce((sum, ts) => sum + (unreadByTargetScreen[ts] ?? 0), 0);
  return [
    ...ADMIN_NAVIGATION_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      href: item.href,
      label: item.label[lang],
      badge: badgeFor(item.badgeTargetScreens),
      sectionTitle: i === 0 ? (lang === 'he' ? 'ניווט' : 'Navigation') : undefined,
      onPress: () => {
        if (item.badgeTargetScreens?.length) markTabSeen(item.badgeTargetScreens);
        push(item.href);
      },
    })),
    ...ADMIN_DIRECTORY_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      href: item.href,
      label: item.label[lang],
      sectionTitle: i === 0 ? (lang === 'he' ? 'תוכן וניהול' : 'Directories & Config') : undefined,
      onPress: () => push(item.href),
    })),
  ];
}

/** The navigation entries for `role`'s ☰ menu (empty for a role with none). */
export function roleMenuItems(role: string, ctx: Ctx): HeaderMenuItem[] {
  switch (role) {
    case 'system_admin':
      return adminItems(ctx);
    case 'faculty_admin':
      return [milestoneTemplates(ctx), projectTemplates(ctx), reports(ctx), bulkPermissions(ctx), records('faculty_admin', ctx)];
    case 'grad_school_head':
      return [stuckMilestones(ctx), milestoneTemplates(ctx), reports(ctx), bulkPermissions(ctx), records('grad_school_head', ctx)];
    case 'program_head':
      return [stuckMilestones(ctx), records('program_head', ctx), relayTasks(ctx)];
    case 'school_head':
      return [records('school_head', ctx)];
    case 'dean':
      return [records('dean', ctx)];
    case 'supervisor':
    case 'secondary_supervisor':
      return [records('supervisor', ctx), relayTasks(ctx)];
    case 'coordinator':
      return [relayTasks(ctx)];
    default:
      return [];
  }
}
