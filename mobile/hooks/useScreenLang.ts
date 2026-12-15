// hooks/useScreenLang.ts
// The language a screen opens in: the one the menu or tab row passed along
// (?lang=, components/shared.tsx's TopBar), else the user's saved language.
// Screens each keep their own language, so without this, moving between the
// tabs of one group could flip an English user back to Hebrew.
import { useState, type Dispatch, type SetStateAction } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import type { Lang } from '@/components/i18n';

export function useScreenLang(): [Lang, Dispatch<SetStateAction<Lang>>] {
  const { language } = useActiveRole();
  const { lang: param } = useLocalSearchParams<{ lang?: string }>();
  const passed: Lang | null = param === 'en' || param === 'he' ? param : null;
  const [lang, setLang] = useState<Lang>(passed ?? language);
  // A screen left open underneath is returned to with a new ?lang=.
  const [applied, setApplied] = useState(passed);
  if (passed && passed !== applied) { setApplied(passed); setLang(passed); }
  return [lang, setLang];
}
