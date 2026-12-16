// lib/menuUsage.ts
// Counts clicks on menu options (sidebar, in-page tabs, Ctrl+K) for
// system_admin's Menu Usage page. Sends only the role and the option's key —
// the server adds one to a daily counter and keeps nothing about the user
// (server/src/services/menuUsage.ts).

import { apiClient } from '@/lib/apiClient';
import type { AppRole } from '@/lib/roles';

export function recordMenuClick(role: AppRole | undefined, key: string): void {
  if (!role) return;
  apiClient.post('/api/menu-usage', { platform: 'web', role, key }).catch(() => {});
}

export type MenuPlatform = 'web' | 'mobile';

/** GET /api/admin/menu-usage */
export interface MenuUsageResponse {
  days: number;
  fromDay: string;
  platforms: Record<MenuPlatform, {
    firstDay: string | null;
    roles: Record<string, Record<string, number>>;
  }>;
}
