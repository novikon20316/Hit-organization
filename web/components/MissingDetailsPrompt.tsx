'use client';

// components/MissingDetailsPrompt.tsx
// Mounted once in app/layout.tsx. For a signed-in user it checks which of
// their own details are missing (GET /api/users/me/profile-fields) and, when
// any they can fill themself are missing, shows a small card: "Your profile
// is missing: phone, gender — Complete now / Later". "Later" hides it for
// this browser session. It also owns the My details modal, which the
// sidebar/header "My details" buttons open via openMyDetails().

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { MyDetailsModal } from '@/components/MyDetailsModal';
import { profileFieldLabel, isSelfEditableField, type ProfileField, type SelfEditableField } from '@/lib/profileFields';

const OPEN_EVENT = 'hit:open-my-details';
const MISSING_EVENT = 'hit:my-details-missing';
const DISMISS_KEY = 'missingDetailsPromptDismissed';
// TEMPORARY: the "missing details" card and the red count on "My details" are
// off until users can actually fill everything (no SMS verification yet).
// The My details modal still opens from the sidebar/header. Flip to true to restore.
const SHOW_MISSING_DETAILS_NOTICE = false;

/** Opens the My details modal from anywhere (sidebar, header). */
export function openMyDetails() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Number of self-fillable missing details — for a dot on a "My details" button. */
export function useMyMissingDetailsCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const onMissing = (e: Event) => setCount((e as CustomEvent<number>).detail ?? 0);
    window.addEventListener(MISSING_EVENT, onMissing);
    // Ask for the current value in case the prompt already loaded.
    window.dispatchEvent(new Event(`${MISSING_EVENT}:request`));
    return () => window.removeEventListener(MISSING_EVENT, onMissing);
  }, []);
  return count;
}

// Pages where a signed-in user is mid-flow (sign-in, 2FA, forced password
// change, signup completion) or that aren't part of the app proper.
const HIDDEN_PREFIXES = ['/login', '/signup', '/complete-profile', '/setup-2fa', '/verify-2fa', '/change-password', '/forgot-password', '/verify-email', '/maintenance', '/privacy-policy', '/account-deletion-pending', '/exam-sign', '/examiner-access', '/defense-access'];

export function MissingDetailsPrompt() {
  const { firebaseUser, userData } = useAuth();
  const { lang } = useLanguage();
  const he = lang === 'he';
  const pathname = usePathname() ?? '';
  // Keyed by uid so a sign-out / different user never shows stale fields.
  const [loaded, setLoaded] = useState<{ uid: string; missing: ProfileField[]; editable: SelfEditableField[] } | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => typeof window !== 'undefined' && sessionStorage.getItem(DISMISS_KEY) === '1');

  const uid = firebaseUser?.uid;
  const signedIn = !!uid && !!userData;

  useEffect(() => {
    if (!signedIn || !uid) return;
    let cancelled = false;
    apiClient
      .getMyProfileFields()
      .then((res) => {
        if (!cancelled) setLoaded({ uid, missing: res.missing, editable: res.editable });
      })
      .catch(() => {
        // Non-fatal: no prompt.
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, uid]);

  // Only what the user can actually fill counts toward the prompt.
  const current = signedIn && loaded?.uid === uid ? loaded : null;
  const fillable = (current?.missing ?? []).filter((f) => isSelfEditableField(f) && current!.editable.includes(f));

  const broadcast = useCallback(() => {
    window.dispatchEvent(new CustomEvent(MISSING_EVENT, { detail: SHOW_MISSING_DETAILS_NOTICE ? fillable.length : 0 }));
  }, [fillable.length]);

  useEffect(() => {
    broadcast();
    const onRequest = () => broadcast();
    window.addEventListener(`${MISSING_EVENT}:request`, onRequest);
    return () => window.removeEventListener(`${MISSING_EVENT}:request`, onRequest);
  }, [broadcast]);

  useEffect(() => {
    const onOpen = () => setModalOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  const hiddenHere = HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`)) || pathname === '/';
  const showCard = SHOW_MISSING_DETAILS_NOTICE && signedIn && !hiddenHere && !dismissed && !modalOpen && fillable.length > 0 && !userData?.mustChangePassword;

  const dismiss = () => {
    setDismissed(true);
    sessionStorage.setItem(DISMISS_KEY, '1');
  };

  return (
    <>
      {showCard && (
        // z-[35]: above the pages' fixed bottom bars (z-30), below every
        // dialog/drawer backdrop (z-40 and up) so it never covers a modal.
        <div
          role="region"
          aria-label={he ? 'השלמת פרטים' : 'Complete your details'}
          dir={he ? 'rtl' : 'ltr'}
          className="fixed bottom-4 start-4 z-[35] w-[calc(100%-2rem)] max-w-sm rounded-[var(--radius)] border border-line bg-surface p-4 shadow-lg"
        >
          <p className="text-sm font-semibold text-ink">{he ? 'חסרים פרטים בפרופיל שלך' : 'Your profile is missing details'}</p>
          <p className="mt-1 text-xs text-muted">{fillable.map((f) => profileFieldLabel(f, lang)).join(', ')}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => setModalOpen(true)} className="rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-ink hover:bg-primary-hover">
              {he ? 'השלמה עכשיו' : 'Complete now'}
            </button>
            <button type="button" onClick={dismiss} className="rounded-full border border-line px-3 py-1 text-xs font-medium text-muted hover:text-ink">
              {he ? 'מאוחר יותר' : 'Later'}
            </button>
          </div>
        </div>
      )}
      {modalOpen && signedIn && (
        <MyDetailsModal
          onClose={() => setModalOpen(false)}
          onSaved={(res) => uid && setLoaded({ uid, missing: res.missing, editable: res.editable })}
        />
      )}
    </>
  );
}

/** "My details" button for the sidebar / header, with a dot when something is missing. */
export function MyDetailsButton({ className, variant = 'row' }: { className?: string; variant?: 'row' | 'icon' }) {
  const { lang } = useLanguage();
  const he = lang === 'he';
  const count = useMyMissingDetailsCount();
  const label = he ? 'הפרטים שלי' : 'My details';
  const dot = count > 0 && (
    <span
      aria-label={he ? `${count} פרטים חסרים` : `${count} missing details`}
      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white"
    >
      {count}
    </span>
  );
  if (variant === 'icon') {
    return (
      <button type="button" onClick={openMyDetails} title={label} aria-label={label} className={`relative flex h-9 items-center gap-1 rounded-full border border-line px-2.5 text-sm text-ink hover:border-primary ${className ?? ''}`}>
        <span aria-hidden>👤</span>
        {dot}
      </button>
    );
  }
  return (
    <button type="button" onClick={openMyDetails} className={className}>
      <span className="text-base leading-none">👤</span>
      {label}
      {dot}
    </button>
  );
}
