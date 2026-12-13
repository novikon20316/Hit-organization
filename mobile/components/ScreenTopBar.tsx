// components/ScreenTopBar.tsx
// The shared TopBar (back, ☰ menu, language) for a screen reached from the
// menu that has no dashboard of its own to pass in the user's name and role.
// Reads the active role from context and the name from the profile, so a
// screen only has to hand over its language state. Without it a screen had
// just a hand-made Back link, and the ☰ menu vanished there.
import React, { useEffect, useState } from 'react';
import { TopBar } from '@/components/shared';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import { apiClient } from '@/src/api/apiClient';
import type { Lang } from '@/components/i18n';

export function ScreenTopBar({ lang, onToggleLang }: { lang: Lang; onToggleLang: () => void }) {
  const { activeRole } = useActiveRole();
  const [name, setName] = useState('');
  useEffect(() => {
    apiClient.get('/api/users/profile').then((res) => setName(res.data?.displayName || '')).catch(() => {});
  }, []);
  return (
    <TopBar
      name={name}
      role={(activeRole ?? 'supervisor') as any}
      lang={lang}
      isRtl={lang === 'he'}
      onToggleLang={onToggleLang}
    />
  );
}
