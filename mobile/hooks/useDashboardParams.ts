// hooks/useDashboardParams.ts
// A dashboard's open section and pop-ups follow its address (?tab=, ?modal=),
// because the controls that switch them — the ☰ menu and the tab row under
// the top bar — live outside the dashboard (components/shared.tsx's TopBar).
import { useCallback, useEffect, useRef } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

/** The open section, and a setter. An unknown or missing ?tab= is `fallback`. */
export function useDashboardTab<T extends string>(tabs: readonly T[], fallback: T): [T, (tab: T) => void] {
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const active = tabs.includes(tab as T) ? (tab as T) : fallback;
  const setTab = useCallback((next: T) => router.setParams({ tab: next }), [router]);
  return [active, setTab];
}

/** Runs the handler named by ?modal= once `ready`, then clears it so the
 *  same pop-up can be opened again. */
export function useDashboardModal(handlers: Record<string, () => void>, ready = true) {
  const router = useRouter();
  const { modal } = useLocalSearchParams<{ modal?: string }>();
  const latest = useRef(handlers);
  useEffect(() => { latest.current = handlers; });
  useEffect(() => {
    if (!modal || !ready) return;
    router.setParams({ modal: undefined });
    latest.current[modal]?.();
  }, [modal, ready, router]);
}
