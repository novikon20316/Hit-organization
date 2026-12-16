// utils/menuUsage.ts
// Counts clicks on menu options (☰ menu and the tab rows) for system_admin's
// Menu Usage page on the web. Sends only the role and the option's key — the
// server adds one to a daily counter and keeps nothing about the user
// (server/src/services/menuUsage.ts).
import { apiClient } from '../src/api/apiClient';

/** `menuRole` is the role whose menu is on screen (TopBar's `role`). */
export function recordMenuClick(menuRole: string, activeRole: string | undefined, key: string): void {
  // Screens shared by two roles draw one role's bar; count it for the role
  // the user is really in.
  const role = menuRole === 'examiner' ? 'internal_examiner'
    : menuRole === 'supervisor' && activeRole === 'secondary_supervisor' ? activeRole
    : menuRole;
  apiClient.post('/api/menu-usage', { platform: 'mobile', role, key }).catch(() => {});
}
