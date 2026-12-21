'use client';

// contexts/AuthContext.tsx
// Web counterpart to what mobile's app/_layout.tsx does inline: listen for
// Firebase auth state, then live-subscribe to the matching Firestore user
// doc so role/profile changes (e.g. an admin flips isActive) reflect
// immediately without a manual refresh.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { usePathname, useRouter } from 'next/navigation';
import { auth, db } from '@/lib/firebase';
import { apiClient } from '@/lib/apiClient';
import { getUserRoles, resolveActiveRole, isValidRole, type AppRole, type UserDoc } from '@/lib/roles';
import { resolveTrackPolicy } from '@/lib/studentTrack';
import { useIdleTimer } from '@/hooks/useIdleTimer';
import { SessionExpiredModal } from '@/components/SessionExpiredModal';

// Same staleness bug as server/src/controllers/userController.ts's
// withRecomputedEligibility: trackPolicy was previously written once at
// signup (or by the one-off backfillStudentTracks.ts migration) and never
// recomputed, so a student account created before that migration ran has no
// trackPolicy field at all — silently skipping useRequireRole's mandatory
// choose-track redirect below as if their program had no thesis-eligibility
// gate. This context reads the Firestore doc directly (not through the API,
// so the server-side fix alone doesn't cover it) — recompute live from the
// current degreeType/major on every snapshot instead of trusting the stored
// field.
function withRecomputedTrackPolicy(data: UserDoc): UserDoc {
  if (data.role !== 'student') return data;
  return { ...data, trackPolicy: resolveTrackPolicy(data.degreeType ?? null, data.major ?? null) };
}

// After this long with no mouse/keyboard/touch activity, we assume the
// Firebase ID token is stale enough that API calls will start failing in
// confusing ways (the "site just stops responding" symptom this guards
// against) — so we proactively force a re-login instead.
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

interface AuthContextValue {
  firebaseUser: User | null;
  userData: UserDoc | null;
  /** True until we've resolved BOTH the Firebase auth state and (if signed
   *  in) the first Firestore snapshot. Render a loading state until this
   *  flips false to avoid a flash of the wrong screen. */
  loading: boolean;
  logout: () => Promise<void>;
  /** Lets a page register a callback to run right before the actual
   *  sign-out (Firebase signOut) — e.g. calling a backend logout endpoint
   *  or unsubscribing live Firestore listeners first. Sign-out itself now
   *  lives in the sidebar (SidebarShell), outside any individual page, so
   *  this is how a page-specific cleanup step still runs: register on
   *  mount, pass `null` on unmount. Failures here don't block sign-out. */
  registerBeforeSignOut: (fn: (() => void | Promise<void>) | null) => void;
  /** All distinct roles the signed-in user holds (primary `role` + `roles[]`,
   *  deduped) — see lib/roles.ts's getUserRoles. */
  roles: AppRole[];
  /** Which role's dashboard/chrome this user currently sees — their
   *  highest-ranked role (see lib/roles.ts's resolveActiveRole) unless
   *  they've manually switched via setActiveRole, in which case it's
   *  whichever role they last picked (persisted in localStorage, reset if
   *  that role is no longer held). */
  activeRole: AppRole | undefined;
  /** This user's actual highest-ranked role, regardless of any manual
   *  switch — the role setActiveRole(mainRole) returns them to. */
  mainRole: AppRole | undefined;
  /** Manually switch which of the user's own roles' chrome/dashboard is
   *  shown. Must be one of `roles`; persists across reloads until changed
   *  again or the role is revoked. */
  setActiveRole: (role: AppRole) => void;
  /** Optimistically flips hasSeenOnboardingTour locally the moment the tour
   *  is finished/dismissed (OnboardingTour.tsx), so it can't reappear on a
   *  SidebarShell remount (e.g. navigating to another page right after
   *  finishing it) before the live Firestore listener below catches up with
   *  the server write. Mirrors mobile's ActiveRoleContext. */
  markOnboardingTourSeen: () => void;
  /** Same reasoning as markOnboardingTourSeen above, but per-guideKey — see
   *  components/guidance/FieldGuideOverlay.tsx. */
  markFieldGuideSeen: (guideKey: string) => void;
  /** 2FA is on and this sign-in session hasn't entered its code yet —
   *  useRequireRole keeps it on /verify-2fa. */
  twoFactorPending: boolean;
  /** Called by the code screens right after the server accepted a code. */
  markTwoFactorVerified: () => void;
}

const ACTIVE_ROLE_STORAGE_PREFIX = 'activeRole:';

const AuthContext = createContext<AuthContextValue | null>(null);

// Plain presence flag read by proxy.ts (Next's Proxy runs before this
// component ever mounts, so it can't ask AuthContext directly) — never the
// actual Firebase ID token. See proxy.ts for why that split matters.
//
// MUST be named `__session`: Firebase Hosting strips every other cookie
// when rewriting to Cloud Run, so `session_active` never reached proxy.ts
// and login bounced back to /login with no error. See
// https://firebase.google.com/docs/hosting/manage-cache#using_cookies
const SESSION_COOKIE = '__session';
const LEGACY_SESSION_COOKIE = 'session_active';
// A sign-in lasts until the browser is closed (2026-12-21: a system admin's
// and the grad school head's computers opened straight into the dashboard
// days after their last login). The cookie has no max-age, so the browser
// drops it on close; Firebase itself still remembers the user (local
// persistence, so new tabs stay signed in), and the first auth callback
// below signs that remembered user out when the cookie is gone. Value '2'
// marks this browser-session cookie — the old 30-day '1' cookies don't
// count, so every existing remembered login has to sign in once more.
const SESSION_COOKIE_VALUE = '2';

// Screens a signed-in-but-not-yet-finished login sits on: no inactivity
// popup there (it told people mid-2FA that they'd been logged out).
const AUTH_FLOW_PATHS = ['/login', '/signup', '/verify-2fa', '/setup-2fa', '/change-password', '/reset-password', '/complete-profile'];

function hasSessionCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie.split(';').some((c) => c.trim() === `${SESSION_COOKIE}=${SESSION_COOKIE_VALUE}`);
}

// Exported so a fresh sign-in can set this cookie itself immediately,
// instead of only ever relying on the onAuthStateChanged listener below —
// that listener runs on its own schedule (gated behind an async
// browserLocalPersistence/IndexedDB write), and a caller's own
// router.replace() to a protected route can fire before it, losing the race
// against proxy.ts's cookie check and bouncing straight back to /login.
export function setSessionCookie() {
  if (typeof document === 'undefined') return;
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${SESSION_COOKIE}=${SESSION_COOKIE_VALUE}; path=/; SameSite=Lax${secure}`;
}

function clearSessionCookie() {
  if (typeof document === 'undefined') return;
  document.cookie = `${SESSION_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
  document.cookie = `${LEGACY_SESSION_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  // Has this sign-in session entered its 2FA code? null = not checked yet.
  // Only meaningful for accounts with 2FA on (see the effect below).
  const [twoFactorVerified, setTwoFactorVerified] = useState<boolean | null>(null);
  const [userData, setUserData] = useState<UserDoc | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [profileResolved, setProfileResolved] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const mainRole = useMemo(() => resolveActiveRole(userData), [userData]);

  // A user-picked override of which role's chrome/dashboard is shown,
  // instead of always mainRole — see setActiveRole below. Loaded per-uid so
  // switching accounts on the same browser doesn't leak one account's choice
  // into another's.
  const [activeRoleOverride, setActiveRoleOverride] = useState<AppRole | null>(null);

  useEffect(() => {
    if (!firebaseUser) { setActiveRoleOverride(null); return; }
    try {
      const stored = localStorage.getItem(ACTIVE_ROLE_STORAGE_PREFIX + firebaseUser.uid);
      setActiveRoleOverride(isValidRole(stored) ? stored : null);
    } catch {
      setActiveRoleOverride(null);
    }
  }, [firebaseUser]);

  // Drop the override the moment it names a role this account no longer
  // holds (e.g. an admin revoked it while the user was switched into it) —
  // falls back to mainRole rather than showing a dead role's chrome.
  useEffect(() => {
    if (!activeRoleOverride || !userData) return;
    if (!getUserRoles(userData).includes(activeRoleOverride)) {
      setActiveRoleOverride(null);
      if (firebaseUser) {
        try { localStorage.removeItem(ACTIVE_ROLE_STORAGE_PREFIX + firebaseUser.uid); } catch { /* ignore */ }
      }
    }
  }, [activeRoleOverride, userData, firebaseUser]);

  const setActiveRole = (role: AppRole) => {
    setActiveRoleOverride(role);
    if (firebaseUser) {
      try { localStorage.setItem(ACTIVE_ROLE_STORAGE_PREFIX + firebaseUser.uid, role); } catch { /* ignore */ }
    }
  };

  const activeRole = activeRoleOverride ?? mainRole;

  useEffect(() => {
    let first = true;
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      // Page load with a remembered Firebase user but no browser-session
      // cookie → the browser was closed since that login. End it; the
      // resulting null callback resolves the state as signed out.
      if (first) {
        first = false;
        if (user && !hasSessionCookie()) {
          signOut(auth).catch(() => {
            setFirebaseUser(null);
            setUserData(null);
            setAuthResolved(true);
            setProfileResolved(true);
          });
          return;
        }
      }
      setFirebaseUser(user);
      setTwoFactorVerified(null);
      setAuthResolved(true);
      if (!user) {
        setUserData(null);
        setProfileResolved(true);
        clearSessionCookie();
      } else {
        // New/changed user — the Firestore subscription below hasn't run
        // yet, so mark the profile as not-yet-loaded. Doing this inside the
        // auth-state callback (not the second effect's body) is what keeps
        // this a "setState from a subscription callback", not a
        // synchronous setState-in-effect.
        setProfileResolved(false);
        setSessionCookie();
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsubscribe = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        setUserData(snap.exists() ? withRecomputedTrackPolicy(snap.data() as UserDoc) : null);
        setProfileResolved(true);
      },
      (err) => {
        setProfileResolved(true);
      }
    );
    return unsubscribe;
  }, [firebaseUser]);

  // A password-only session (2FA on, code not entered yet) must not see any
  // page: the API already refuses it, but pages also read Firestore
  // directly. Ask the server whether THIS session passed the code;
  // useRequireRole sends an unverified one to /verify-2fa. A failed check
  // doesn't lock anyone out — the server stays the real gate.
  const totpEnabled = !!(userData as { totp_enabled?: boolean } | null)?.totp_enabled;
  useEffect(() => {
    if (!firebaseUser || !totpEnabled || twoFactorVerified === true) return;
    let cancelled = false;
    apiClient
      .get<{ verified: boolean }>('/api/auth/2fa/session-status')
      .then((r) => { if (!cancelled) setTwoFactorVerified(r.verified !== false); })
      .catch(() => { if (!cancelled) setTwoFactorVerified(true); });
    return () => { cancelled = true; };
  }, [firebaseUser, totpEnabled, twoFactorVerified]);
  const markTwoFactorVerified = () => setTwoFactorVerified(true);
  const twoFactorPending = !!firebaseUser && totpEnabled && twoFactorVerified === false;
  const twoFactorChecking = !!firebaseUser && totpEnabled && twoFactorVerified === null;

  const markOnboardingTourSeen = () => {
    setUserData((prev) => (prev ? { ...prev, hasSeenOnboardingTour: true } : prev));
  };
  const markFieldGuideSeen = (guideKey: string) => {
    setUserData((prev) => {
      if (!prev) return prev;
      const seen = prev.seenFieldGuides ?? [];
      return seen.includes(guideKey) ? prev : { ...prev, seenFieldGuides: [...seen, guideKey] };
    });
  };

  const beforeSignOutRef = useRef<(() => void | Promise<void>) | null>(null);
  const registerBeforeSignOut = (fn: (() => void | Promise<void>) | null) => {
    beforeSignOutRef.current = fn;
  };

  const logout = async () => {
    try {
      await beforeSignOutRef.current?.();
    } catch {}
    // Cleared eagerly, before the async signOut() below resolves — closes
    // the window where clicking "sign out" and immediately pressing back
    // would still find the cookie present and slip past proxy.ts.
    clearSessionCookie();
    if (firebaseUser) {
      try { localStorage.removeItem(ACTIVE_ROLE_STORAGE_PREFIX + firebaseUser.uid); } catch { /* ignore */ }
    }
    await signOut(auth);
  };

  // Only watch for idle time once a user is actually signed in — no point
  // arming this on /login itself.
  const onAuthFlowPage = AUTH_FLOW_PATHS.some((p) => pathname === p || pathname?.startsWith(`${p}/`));
  useIdleTimer(() => setSessionExpired(true), IDLE_TIMEOUT_MS, !!firebaseUser && !onAuthFlowPage);

  const handleSessionExpiredConfirm = () => {
    // Deliberately not `await logout()` here: signOut() can hang on a
    // network call for a long time if the connection is in exactly the
    // stale state that got us into this idle-timeout flow in the first
    // place — the whole point of this alert is to recover from that, so
    // the redirect can't wait on it. Clear local auth state synchronously
    // instead (so the login page doesn't see a truthy firebaseUser and
    // bounce straight back to the dashboard), navigate, then let the real
    // signOut() finish in the background.
    setSessionExpired(false);
    clearSessionCookie();
    setFirebaseUser(null);
    setUserData(null);
    router.replace('/login');
    signOut(auth).catch(() => {});
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        userData,
        loading: !authResolved || !profileResolved || twoFactorChecking,
        twoFactorPending,
        markTwoFactorVerified,
        logout,
        registerBeforeSignOut,
        roles: getUserRoles(userData),
        activeRole,
        mainRole,
        setActiveRole,
        markOnboardingTourSeen,
        markFieldGuideSeen,
      }}
    >
      {children}
      <SessionExpiredModal open={sessionExpired} onConfirm={handleSessionExpiredConfirm} />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
