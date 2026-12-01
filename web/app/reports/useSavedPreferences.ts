'use client';

// app/reports/useSavedPreferences.ts
// Saves the Reports screen's choices shortly after the last change, so typing
// in a filter isn't a request per keystroke. A pending save is sent at once on
// flush() and when the screen closes. A failed save is silent: the report
// still works, only the next visit's starting point is older.

import { useCallback, useEffect, useRef } from 'react';
import { apiClient } from '@/lib/apiClient';
import type { ReportPreferences } from './types';

const SAVE_DELAY_MS = 800;

export function useSavedPreferences(role: string) {
  const pending = useRef<ReportPreferences | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One save at a time, so an older one can't finish last and win.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const prefs = pending.current;
    pending.current = null;
    if (prefs) queue.current = queue.current.then(() => apiClient.saveReportPreferences(role, prefs)).catch(() => {});
  }, [role]);

  const save = useCallback((prefs: ReportPreferences) => {
    pending.current = prefs;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  }, [flush]);

  useEffect(() => flush, [flush]);

  return { save, flush };
}
