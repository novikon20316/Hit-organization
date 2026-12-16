'use client';

// lib/unsavedChanges.tsx
// "You have unsaved changes" for pages that edit in place.
//
//   useUnsavedChanges(dirty)  — a form reports whether it holds unsaved edits.
//   <UnsavedChangesGuard />   — rendered once on the page: while any form is
//       dirty, leaving (a link, the sidebar, the browser's Back, closing the
//       tab) asks first. Yes drops the edits and goes on to the chosen
//       screen; No stays, edits intact.
//   confirmLeave(action)      — for buttons that navigate from code
//       (router.push, log out): runs the action, after the same question
//       when there are unsaved edits. Without a guard on the page it just runs.
//   useConfirmSave()          — the "save the changes?" step before saving.

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useLanguage } from '@/contexts/LanguageContext';

const dirtyForms = new Set<string>();
const listeners = new Set<() => void>();
let askToLeave: ((action: () => void) => void) | null = null;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
const isDirty = () => dirtyForms.size > 0;

export function useUnsavedChanges(dirty: boolean) {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    dirtyForms.add(id);
    listeners.forEach((fn) => fn());
    return () => {
      dirtyForms.delete(id);
      listeners.forEach((fn) => fn());
    };
  }, [dirty, id]);
}

export function confirmLeave(action: () => void) {
  if (isDirty() && askToLeave) askToLeave(action);
  else action();
}

export function UnsavedChangesGuard() {
  const { lang } = useLanguage();
  const dirty = useSyncExternalStore(subscribe, isDirty, () => false);
  const [pending, setPending] = useState<{ leave: () => void } | null>(null);
  // Set once the user agreed to leave, so the navigation itself isn't asked about.
  const leaving = useRef(false);
  // While dirty, a copy of this page's history entry sits on top: Back lands
  // on the same page first, where we can still ask. `guarded` is its URL.
  const guarded = useRef<string | null>(null);

  useEffect(() => {
    askToLeave = (action) => setPending({ leave: action });
    return () => { askToLeave = null; };
  }, []);

  useEffect(() => {
    if (!dirty) return;
    if (!guarded.current) {
      window.history.pushState(window.history.state, '', window.location.href);
      guarded.current = window.location.href;
    }
    const onClick = (e: MouseEvent) => {
      if (leaving.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest('a') : null;
      if (!link?.href || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const url = new URL(link.href);
      if (!/^https?:$/.test(url.protocol) || url.href.split('#')[0] === window.location.href.split('#')[0]) return;
      e.preventDefault();
      e.stopPropagation();
      // Clicking it again runs everything the link does (e.g. a role switch).
      setPending({ leave: () => link.click() });
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    // On window, ahead of React's own click handling.
    window.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [dirty]);

  useEffect(() => {
    const onPop = () => {
      if (leaving.current || !guarded.current || guarded.current !== window.location.href) return;
      guarded.current = null;
      // Nothing to lose any more (saved): this Back was the extra entry's.
      if (!isDirty()) {
        window.history.back();
        return;
      }
      window.history.pushState(window.history.state, '', window.location.href);
      guarded.current = window.location.href;
      setPending({ leave: () => window.history.go(-2) });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return (
    <ConfirmDialog
      open={!!pending}
      title={lang === 'he' ? 'יש שינויים שלא נשמרו' : 'You have unsaved changes'}
      message={lang === 'he' ? 'למחוק את השינויים שביצעת?' : 'Are you sure you want to delete the changes you made?'}
      confirmLabel={lang === 'he' ? 'כן' : 'Yes'}
      cancelLabel={lang === 'he' ? 'לא' : 'No'}
      destructive
      onConfirm={() => {
        const leave = pending?.leave;
        setPending(null);
        leaving.current = true;
        leave?.();
        // Still on this page later (e.g. only an in-page tab changed): guard again.
        setTimeout(() => { leaving.current = false; }, 1500);
      }}
      onCancel={() => setPending(null)}
    />
  );
}

/** [ask, dialog]: `ask(save)` shows "save the changes?"; Yes runs `save`,
 *  No closes and saves nothing (the edits stay on screen). */
export function useConfirmSave(): [(save: () => void, details?: string) => void, ReactNode] {
  const { lang } = useLanguage();
  const [pending, setPending] = useState<{ save: () => void; details?: string } | null>(null);
  const ask = useCallback((save: () => void, details?: string) => setPending({ save, details }), []);
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      title={lang === 'he' ? 'שמירת שינויים' : 'Save changes'}
      message={`${lang === 'he' ? 'האם לשמור את השינויים?' : 'Are you sure you want to save the changes?'}${pending?.details ? ` (${pending.details})` : ''}`}
      confirmLabel={lang === 'he' ? 'כן' : 'Yes'}
      cancelLabel={lang === 'he' ? 'לא' : 'No'}
      onConfirm={() => {
        const save = pending?.save;
        setPending(null);
        save?.();
      }}
      onCancel={() => setPending(null)}
    />
  );
  return [ask, dialog];
}
