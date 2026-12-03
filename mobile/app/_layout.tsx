// app/_layout.tsx
import { Stack, useRouter, usePathname } from "expo-router";
import { rememberScreen } from "../utils/lastScreen";
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useCallback, useEffect, useState, useRef } from "react";
import { View, Text, Image, ActivityIndicator, Platform, I18nManager, AppState } from 'react-native';
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../src/firebase/firebase";
import { apiClient, setCurrentPathname, stripRouteGroups } from "../src/api/apiClient";
import { useSafeKeepAwake } from '@/hooks/useSafeKeepAwake';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import { registerForPushNotificationsAsync } from '@/components/pushNotifications';
import { NotificationsProvider } from '../src/context/NotificationsContext';
import { useMaintenanceCheck } from '@/hooks/useMaintenanceCheck';
import { ForceUpdateGate } from '@/components/ForceUpdateGate';
import { getHomeRoute, getUserRoles, resolveActiveRole } from '@/firebase/roles'; // ← single source of truth
import { ActiveRoleProvider, useActiveRole } from '@/contexts/ActiveRoleContext';
import { OnboardingTourProvider } from '@/contexts/OnboardingTourContext';
import { FieldGuideProvider } from '@/contexts/FieldGuideContext';
import { OnboardingTourOverlay } from '@/components/onboarding/OnboardingTourOverlay';
import { LiveEventToast } from '@/components/LiveEventToast';
import { OfflineBanner } from '@/components/OfflineBanner';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { isBiometricEnabled } from '@/src/auth/biometricStorage';
import { isSessionUnlocked } from '@/src/auth/biometricAuth';

// ─── Lock native layout direction to LTR ──────────────────────────────────────
// This app implements its own RTL presentation everywhere (isRtl && styles.
// rowReverse / textRight, etc. throughout components) instead of relying on
// RN's automatic Yoga-level mirroring. Left on its OS-locale default, a
// Hebrew-language device flips I18nManager.isRTL to true and Yoga starts
// auto-mirroring every flex container on top of the app's manual RTL classes
// — two independent RTL systems fighting each other, which is a known source
// of inconsistent flex sizing (e.g. fixed-width elements resolving to
// different widths on the same screen). Force LTR at the native layer so only
// the app's own RTL logic applies.
if (I18nManager.isRTL) {
  I18nManager.allowRTL(false);
  I18nManager.forceRTL(false);
}

// ─── Push notification runtime setup ───────────────────────────────────────────
// expo-notifications/expo-device crash Expo Go on SDK 53 when imported at
// module load time — components/pushNotifications.ts documents this and
// lazy-imports both instead of a static top-level import. This file used to
// have its own parallel, unguarded `import * as Notifications`/`Device` and a
// duplicate registerPushToken() that bypassed that protection entirely (and
// was the one actually wired up below). Lazy-load the same way here instead.
const isExpoGo = Constants.appOwnership === 'expo';
let notificationsModulePromise: Promise<typeof import('expo-notifications') | null> | null = null;
function getNotifications() {
  if (isExpoGo) return Promise.resolve(null);
  if (!notificationsModulePromise) notificationsModulePromise = import('expo-notifications');
  return notificationsModulePromise;
}

if (!isExpoGo) {
  getNotifications().then((Notifications) => {
    if (!Notifications) return;
    if (Platform.OS === 'android') {
      Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#2E86FF',
        sound: 'default',
      });
    }
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert:  true,
        shouldPlaySound:  true,
        shouldSetBadge:   true,
        shouldShowBanner: true,
        shouldShowList:   true,
      }),
    });
  });
}

// ─── Push token registration ──────────────────────────────────────────────────
const registerPushToken = async () => {
  try {
    const token = await registerForPushNotificationsAsync();
    if (!token) return;
    await apiClient.post('/api/users/update-push-token', { token });
  } catch {}
};

// ─── Routes that do NOT require authentication ────────────────────────────────
// Add every route that must be reachable without a Firebase Auth session.
// ⚠️  examiner-access MUST be here — external examiners arrive via a link
//     and have no Firebase account.
const authRoutes = new Set<string>([
  '/',
  '/index',
  '/login',
  '/signup',
  '/resetPass',
  '/verify2fa',
  '/setup2fa',
  '/(auth)/login',
  '/(auth)/signup',
  '/(auth)/resetPass',
  '/(auth)/verify2fa',
  '/(auth)/setup2fa',
  '/changePassword',
  '/(auth)/changePassword',
  '/student/chooseTrack',   // ← same reasoning as changePassword above: lets the
                            //   fallback below redirect a student home once
                            //   trackLocked flips true, instead of stranding
                            //   them here after the decision no longer applies
  '/completeProfile',       // ← Google sign-in, no Firestore doc yet (see login.tsx)
  '/(auth)/completeProfile',
  '/examiner-access',       // ← external examiner token link (no Auth required)
  '/login-security',        // ← failed-login confirm/deny link (account is disabled at this point)
  '/maintenance',           // ← accessible before role is known
  '/privacy-policy',        // ← linked from signup, must be reachable pre-login
]);

// Reachable without auth (so it stays in authRoutes above, for the
// unauthenticated-redirect-to-login check), but NOT an auth-flow step — a
// logged-in user can legitimately navigate here deliberately (e.g. from a
// menu link) and must not be yanked away from it. Every post-auth gate below
// that uses authRoutes.has(...) to decide "this route is fair game to
// redirect away from" needs to also exclude this set, or a logged-in user
// visiting it gets bounced to verify2fa/login/home mid-read. Confirmed live:
// the biometric gate below redirected a logged-in user straight back to the
// login screen just for opening this page, since nothing distinguished it
// from an actual auth-flow route.
const publicInfoRoutes = new Set<string>(['/privacy-policy']);

// ─── Root layout ──────────────────────────────────────────────────────────────
export default function RootLayout() {
  // Outermost: an install below the server's minimum build sees only the
  // "update required" screen (components/ForceUpdateGate.tsx).
  return (
    <ForceUpdateGate>
      <ActiveRoleProvider>
        <OnboardingTourProvider>
          <FieldGuideProvider>
            <RootLayoutInner />
          </FieldGuideProvider>
        </OnboardingTourProvider>
      </ActiveRoleProvider>
    </ForceUpdateGate>
  );
}

function RootLayoutInner() {
  const router   = useRouter();
  const pathname = usePathname();
  const { sync } = useActiveRole();
  useSafeKeepAwake();

  const [loading, setLoading] = useState(true);
  type RouterTarget = Parameters<typeof router.replace>[0];
  const [pendingRedirect, setPendingRedirect] = useState<RouterTarget | null>(null);

  useEffect(() => { rememberScreen(pathname); }, [pathname]);

  const checkMaintenance        = useMaintenanceCheck();
  const pathnameRef             = useRef(pathname);
  const scheduleRedirectRef     = useRef<((target: RouterTarget) => void) | null>(null);
  // SECURITY FIX: was `useRef(false)` — a plain "have we registered this
  // session" flag that outlives sign-out/sign-in within the same JS process.
  // On a shared/kiosk device, User A signs in (token registered), signs out,
  // and User B signs in without force-quitting the app: this flag was still
  // `true`, so B's login never re-registered the token — B silently got zero
  // push notifications for the rest of that app session. Now tracks WHICH
  // uid the token is registered for, so a different uid re-registers.
  const pushTokenRegisteredForUid = useRef<string | null>(null);
  const initialAuthCheckedRef   = useRef(false);
  // Firebase's onAuthStateChanged can fire more than once in quick
  // succession (observed live: signing out of the biometric unlock screen's
  // "use password instead" fallback, immediately followed by a fresh
  // sign-in, produced a visible flicker between the login and biometric-
  // unlock screens). Each firing does real async work (fetching
  // /api/users/me, checking biometric, maintenance, etc.) off a snapshot of
  // the route taken at its own start — nothing stopped an OLDER, slower
  // firing from resolving after a newer one and overwriting its (correct)
  // redirect decision with a stale one. Incremented at the start of every
  // firing; a firing whose captured value no longer matches by the time it's
  // ready to redirect was superseded by a newer one and abandons silently
  // instead of acting on stale data.
  const authCheckSeqRef = useRef(0);
  // Last /api/users/me response seen by the auth-state effect below — read
  // by the navigation re-check effect further down so it doesn't need its
  // own network round-trip on every route change.
  const lastUserDataRef         = useRef<{
    mustChangePassword?: boolean;
    role?: string;
    trackPolicy?: string | null;
    trackLocked?: boolean;
    thesisEligibility?: { eligible?: boolean } | null;
    hasActiveProject?: boolean;
    twoFactorSetupRequired?: boolean;
  } | null>(null);

  useEffect(() => { pathnameRef.current = pathname; setCurrentPathname(pathname); }, [pathname]);

  // ── Redirect state machine ─────────────────────────────────────────────────
  // CRITICAL FIX: confirmed live — used to only clear pendingRedirect once
  // `pathname` caught up to match it, never right after actually acting on
  // it. Several screens (login.tsx's completeLoginFlow after a successful
  // biometric/password login, verify2fa.tsx, setup2fa.tsx) navigate directly
  // via their own router.replace()/push(), bypassing this state machine
  // entirely — if a redirect was scheduled here (e.g. the biometric gate
  // sending the user to /login) and one of those direct navigations fired
  // before this effect's next run caught up, pendingRedirect was left
  // pointing at the now-stale target forever. Every subsequent pathname
  // change (including the user successfully reaching home, or clicking ANY
  // other link) kept re-triggering this effect, which kept seeing that
  // leftover target and force-navigating back to it — every single
  // navigation in the app dragged back to /login in a permanent loop until
  // the app restarted. Clearing immediately after acting, instead of
  // waiting for confirmation, means a redirect here is fire-and-forget: it
  // never outlives being superseded by a navigation from anywhere else.
  // usePathname() drops route groups ('/verify2fa'), while redirect targets
  // are written with them ('/(auth)/verify2fa') — compare with groups
  // stripped, or a redirect to the screen the user is already on re-replaces
  // it (remount: the 2FA screen lost the typed code right after login).
  const samePath = (target: RouterTarget, path: string) =>
    typeof target === 'string' && stripRouteGroups(target) === stripRouteGroups(path);

  useEffect(() => {
    if (!pendingRedirect) return;
    if (samePath(pendingRedirect, pathname)) { setPendingRedirect(null); return; }
    router.replace(pendingRedirect);
    setPendingRedirect(null);
  }, [pathname, pendingRedirect, router]);

  const scheduleRedirect = useCallback((target: RouterTarget) => {
    if (samePath(target, pathname)) return;
    if (pendingRedirect === target) return;
    setPendingRedirect(target);
  }, [pathname, pendingRedirect]);

  useEffect(() => { scheduleRedirectRef.current = scheduleRedirect; }, [scheduleRedirect]);

  // ── Auth state → role-based routing ───────────────────────────────────────
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      const currentPathname = pathnameRef.current;
      const redirect        = scheduleRedirectRef.current!;
      const mySeq            = ++authCheckSeqRef.current;

      // ── Force the login screen on every app launch ─────────────────────────
      // Firebase persists the auth session across restarts, so a returning
      // user would otherwise skip the login screen entirely and land
      // straight on /verify2fa (or their dashboard). Sign out once per app
      // lifetime so 2FA/home routing only ever happens as the result of an
      // explicit login submitted from the login screen — UNLESS this device
      // has biometric login enabled for this exact account, which exists
      // specifically to let a returning user skip re-entering credentials.
      // Signing out here unconditionally silently discarded that persisted
      // session before the biometric gate further down ever got a chance to
      // run, so biometric could never actually fire on a cold start — only
      // right after setup, confirmed live. Biometric still enforces the same
      // "prove it's you" bar, just via Face ID/fingerprint instead of a
      // retyped password, so skipping the sign-out here isn't a weaker gate.
      if (!initialAuthCheckedRef.current) {
        initialAuthCheckedRef.current = true;
        if (user) {
          const biometricOnForThisUser = await isBiometricEnabled(user.uid).catch(() => false);
          if (!biometricOnForThisUser) {
            await auth.signOut();
            return; // onAuthStateChanged fires again below with user === null
          }
        }
      }

      // ── Unauthenticated ────────────────────────────────────────────────────
      if (!user) {
        // Let the examiner-access screen handle itself (public route)
        if (!authRoutes.has(currentPathname)) {
          redirect('/(auth)/login');
        }
        setLoading(false);
        return;
      }

      try {
        // ── Fetch user record from backend ─────────────────────────────────
        let userData = null;
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            const response = await apiClient.get('/api/users/me');
            userData = response.data;
            break;
          } catch (err: any) {
            if (err?.response?.status === 404 && attempt < 5) {
              await new Promise(resolve => setTimeout(resolve, 1000));
            } else {
              throw err;
            }
          }
        }

        // A newer firing of this same listener has already started (and may
        // have already redirected somewhere) by the time this slow fetch
        // came back — every redirect decision below is based on a snapshot
        // of the route/user that's now potentially stale, so abandon rather
        // than risk overwriting a newer, correct decision with an old one.
        if (authCheckSeqRef.current !== mySeq) { setLoading(false); return; }

        if (!userData) {
          // Expected while a freshly-created account is still sitting on
          // signup's email-verification step — the Firestore profile isn't
          // written until verification completes (see signup.tsx). Same for
          // a freshly-Google-authenticated user still filling out
          // completeProfile.tsx (no Firestore doc until that form submits —
          // see login.tsx). Let whichever screen keep driving its own flow
          // instead of yanking the user to login mid-way.
          const onSignup =
            currentPathname === '/signup' || currentPathname === '/(auth)/signup' ||
            currentPathname === '/completeProfile' || currentPathname === '/(auth)/completeProfile';
          if (onSignup) { setLoading(false); return; }
          redirect('/(auth)/login');
          setLoading(false);
          return;
        }

        const role = userData.role as string;
        lastUserDataRef.current = userData;

        // Multi-role users (e.g. a system_admin who's also a supervisor)
        // always see their highest-ranked role's dashboard — resolve that now
        // so every routing decision below (and the tab bar/TopBar, via
        // context) reflects it, not just the primary role.
        const roles = getUserRoles(userData);
        const activeRole = resolveActiveRole(userData) ?? role;
        sync(user.uid, roles, userData.facultyId ?? '', userData.language, userData.hasSeenOnboardingTour, userData.seenFieldGuides);

        // ── Forced password change (accounts created via Excel import) ──────
        // Takes priority over everything below, including the 2FA gate.
        const latestPathnameForPwGate = pathnameRef.current;
        const alreadyChangingPassword =
          latestPathnameForPwGate === '/changePassword' ||
          latestPathnameForPwGate === '/(auth)/changePassword';

        if (userData.mustChangePassword && !alreadyChangingPassword) {
          redirect('/(auth)/changePassword' as any);
          setLoading(false);
          return;
        }

        // ── Push token (once per signed-in uid) ──────────────────────────────
        if (pushTokenRegisteredForUid.current !== user.uid) {
          pushTokenRegisteredForUid.current = user.uid;
          registerPushToken(); // fire-and-forget — don't block routing
        }

        // ── 2FA gate ────────────────────────────────────────────────────────
        // Reads totp_enabled off the /api/users/me response already fetched
        // above (server-mediated, Admin SDK) instead of a second direct
        // client Firestore read — that second read was racing Firestore's
        // internal auth-credentials listener right after a fresh sign-in
        // (worse with the custom secureStorage persistence), intermittently
        // failing with "Missing or insufficient permissions" before the
        // token was fully attached. userData.totp_enabled is the same field,
        // just already in hand.
        if (!auth.currentUser) { setLoading(false); return; }

        const totpEnabled = userData?.totp_enabled ?? false;

        const latestPathname   = pathnameRef.current;
        const alreadyVerifying = latestPathname === '/verify2fa' || latestPathname === '/(auth)/verify2fa';
        const alreadyOnSetup   = latestPathname === '/setup2fa'  || latestPathname === '/(auth)/setup2fa';

        // SECURITY: this handler must NEVER navigate the user away from
        // verify2fa/setup2fa. That is exclusively verify2fa.tsx's (and the
        // recovery modal's) own job, driven by an actual successful
        // /api/auth/2fa/validate or /verify call — never by re-reading
        // Firestore here. A prior version of this guard tried to use
        // `totp_last_verified` (whether verification happened "today") to
        // decide it was safe to fall through to the redirect-home branch
        // below — but that flag is calendar-day-scoped and set by ANY past
        // successful verification, not just the current login. Once it was
        // set once in a day, every subsequent fresh login satisfied it and
        // skipped 2FA entirely. There is no Firestore-derived signal that
        // safely distinguishes "verified just now, in this exact flow" from
        // "verified at some earlier point today" — so this handler simply
        // never acts on these two routes at all, full stop.
        if (alreadyVerifying || alreadyOnSetup) {
          setLoading(false);
          return;
        }

        if (totpEnabled && authRoutes.has(latestPathname) && !publicInfoRoutes.has(latestPathname)) {
          redirect('/(auth)/verify2fa' as any);
          setLoading(false);
          return;
        }

        // ── Mandatory 2FA setup (enforcement deadline passed) ────────────────
        // Server-computed (services/twoFactorEnforcement.ts, via GET
        // /api/users/me's twoFactorSetupRequired field) so the client never
        // has to independently fetch/compare the global deadline — it can
        // only be true when totpEnabled is false, so this never fights the
        // totpEnabled branch above. Unconditional (not gated by
        // authRoutes.has(latestPathname)) like the password-change/track
        // gates, since this is a security requirement, not a UX nicety.
        if (userData.twoFactorSetupRequired && !alreadyOnSetup) {
          redirect('/(auth)/setup2fa' as any);
          setLoading(false);
          return;
        }

        // ── Mandatory thesis-vs-project decision ─────────────────────────────
        // A computer_science masters student whose grade average qualified
        // them for the thesis track (see server's config/studentTrack.ts,
        // coordinator_gated policy) must decide before doing anything else —
        // unconditional redirect like the password-change gate above (placed
        // after the 2FA gate so it never fights verify2fa/setup2fa), so it
        // can't be dodged by navigating away and reappears on every reopen
        // until trackLocked flips true.
        const alreadyChoosingTrack = latestPathname === '/student/chooseTrack';
        const pendingTrackChoice =
          role === 'student' &&
          userData.trackPolicy === 'coordinator_gated' &&
          userData.thesisEligibility?.eligible === true &&
          !userData.trackLocked &&
          !userData.hasActiveProject;

        if (pendingTrackChoice && !alreadyChoosingTrack) {
          redirect('/student/chooseTrack' as any);
          setLoading(false);
          return;
        }

        // ── Biometric unlock gate ────────────────────────────────────────────
        // Lowest-priority of all the gates above — only reached once a forced
        // password change, 2FA, and the track decision have all already
        // cleared. Device-local (SecureStore), not server data, so checked
        // directly here rather than threaded through userData like the gates
        // above. isSessionUnlocked() is what stops this from re-firing right
        // after a fresh interactive login/OAuth sign-in (login.tsx marks the
        // session unlocked the moment it succeeds) or after a successful
        // biometric unlock — it should only actually trigger once, on a cold
        // start restoring an already-persisted session, same "about to leave
        // an auth route" scoping as the redirect-home branch right below.
        //
        // Redirects to the actual login screen, not a dedicated unlock
        // route — login.tsx's own mount effect is what actually triggers the
        // native Face ID/fingerprint prompt, with the real login form
        // visible underneath/behind it the whole time, same screen either
        // way. A no-op when already there (the common case, since login is
        // this app's default initial route).
        if (authRoutes.has(latestPathname) && !publicInfoRoutes.has(latestPathname) && !isSessionUnlocked()) {
          const biometricOn = await isBiometricEnabled(user.uid).catch(() => false);
          if (authCheckSeqRef.current !== mySeq) { setLoading(false); return; }
          if (biometricOn) {
            redirect('/(auth)/login' as any);
            setLoading(false);
            return;
          }
        }

        // ── Only redirect if the user is currently on an auth/public route ──
        // This prevents overwriting deep-links (e.g. a coordinator navigating
        // to a student's process file directly).
        if (authRoutes.has(latestPathname) && !publicInfoRoutes.has(latestPathname)) {
          const maintenance = await checkMaintenance(role);
          if (authCheckSeqRef.current !== mySeq) { setLoading(false); return; }

          if (maintenance.blocked) {
            redirect({
              pathname: '/maintenance',
              params: { title: maintenance.title, endsAt: maintenance.endsAt ?? '' },
            } as any);
          } else {
            // getHomeRoute() from roles.ts covers ALL roles including new
            // ones — routed by activeRole so a multi-role user always lands
            // on their highest-ranked role's dashboard.
            redirect(getHomeRoute(activeRole as any) as any);
          }
        }

        setLoading(false);

      } catch (err: any) {

        // Only a genuine auth rejection (401/403 — the token was actually
        // refused) means the session itself is invalid, so only THAT case
        // signs the user out and sends them back to login. A bare network
        // error (no response at all, e.g. AxiosError "Network Error") just
        // means this one /api/users/me check failed to reach the server —
        // it says nothing about whether the user's credentials or session
        // are still good. This fetch is a redundant background re-check that
        // races other flows already establishing the session correctly
        // (e.g. login.tsx's own successful direct Firestore read + its own
        // router.replace to the user's dashboard) — signing the user out and
        // yanking them back to login here would tear down a login that had
        // already succeeded, over a transient blip on this one call.
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
          await auth.signOut();
          scheduleRedirectRef.current?.('/(auth)/login');
        } else {
        }
        setLoading(false);
      }
    });

    return unsub;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Re-check the forced-password-change gate on every navigation ──────────
  // The effect above only runs on sign-in/sign-out (onAuthStateChanged), not
  // on navigation — so on its own it can't stop a user from reaching a
  // protected screen by navigating away from /changePassword (e.g. the
  // Android hardware back button) before actually submitting a new password.
  // This re-validates against the last-fetched userData on every pathname
  // change instead. The server independently rejects API calls in this state
  // regardless (see server/src/middleware/auth.ts) — this is
  // belt-and-suspenders so the screen itself doesn't even render.
  useEffect(() => {
    if (!auth.currentUser) return;
    if (!lastUserDataRef.current?.mustChangePassword) return;
    const onChangePasswordScreen = pathname === '/changePassword' || pathname === '/(auth)/changePassword';
    if (!onChangePasswordScreen) {
      router.replace('/(auth)/changePassword' as any);
    }
  }, [pathname, router]);

  // ── Re-check the mandatory 2FA setup gate on every navigation ──────────────
  // Same belt-and-suspenders reasoning as the password-change re-check above
  // — stops in-app navigation (or the Android hardware back button) from
  // escaping /setup2fa once the enforcement deadline has passed for this
  // user. The server independently rejects every other API call in this
  // state too (see server/src/middleware/auth.ts) — this just stops the
  // screen itself from rendering.
  useEffect(() => {
    if (!auth.currentUser) return;
    if (!lastUserDataRef.current?.twoFactorSetupRequired) return;
    const onSetupScreen = pathname === '/setup2fa' || pathname === '/(auth)/setup2fa';
    if (!onSetupScreen) {
      router.replace('/(auth)/setup2fa' as any);
    }
  }, [pathname, router]);

  // ── Re-check the mandatory thesis-vs-project decision on every navigation ──
  // Same belt-and-suspenders reasoning as the password-change re-check above
  // — stops the Android hardware back button (or any other in-app nav) from
  // escaping /student/chooseTrack before a decision is actually made.
  useEffect(() => {
    if (!auth.currentUser) return;
    const last = lastUserDataRef.current;
    const pendingTrackChoice =
      last?.role === 'student' &&
      last?.trackPolicy === 'coordinator_gated' &&
      last?.thesisEligibility?.eligible === true &&
      !last?.trackLocked &&
      !last?.hasActiveProject;
    if (!pendingTrackChoice) return;
    if (pathname !== '/student/chooseTrack') {
      router.replace('/student/chooseTrack' as any);
    }
  }, [pathname, router]);

  // ── Presence heartbeat ──────────────────────────────────────────────────────
  // Feeds the system_admin-only "Live Transportation" live-user-count page
  // (server/src/controllers/presenceController.ts) — no UI on mobile itself,
  // this just keeps this session's presence doc fresh while foregrounded, the
  // same AppState-gated pattern as useSafeKeepAwake.
  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const sendHeartbeat = () => {
      if (!auth.currentUser) return;
      apiClient.post('/api/presence/heartbeat', { platform: 'mobile' }).catch(() => {});
    };

    const startHeartbeat = () => {
      if (intervalId) return;
      sendHeartbeat();
      intervalId = setInterval(sendHeartbeat, 25_000);
    };
    const stopHeartbeat = () => {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    if (AppState.currentState === 'active') startHeartbeat();

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') startHeartbeat();
      else stopHeartbeat();
    });

    return () => {
      subscription.remove();
      stopHeartbeat();
    };
  }, []);

  // ── Notification listeners ─────────────────────────────────────────────────
  useEffect(() => {
    let notifListener: { remove: () => void } | undefined;
    let responseListener: { remove: () => void } | undefined;
    let cancelled = false;

    getNotifications().then((Notifications) => {
      if (!Notifications || cancelled) return;

      notifListener = Notifications.addNotificationReceivedListener(() => {});

      responseListener = Notifications.addNotificationResponseReceivedListener(response => {
        const data = response.notification.request.content.data as Record<string, string>;
        setTimeout(() => {
          if (data?.chatId) {
            router.push({
              pathname: '/message/[chatId]',
              params: {
                chatId:    data.chatId,
                otherName: data.otherName ?? '',
                otherRole: data.otherRole ?? '',
              },
            });
          }
        }, 500);
      });
    });

    return () => {
      cancelled = true;
      notifListener?.remove();
      responseListener?.remove();
    };
  }, [router]);

  // ── Loading splash ─────────────────────────────────────────────────────────
  // Kept up (with the app's own logo, not just a bare spinner) for the whole
  // auth-state → role-fetch → redirect sequence below, so the router only
  // ever lands the user on a screen once their role is actually known —
  // never a flash of the wrong screen while that's still in flight.
  if (loading) {
    return (
      <SafeAreaProvider>
        <StatusBar style="auto" />
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#F0F4FF' }}>
          <Image
            source={require('../assets/hit-logo.png')}
            style={{ width: 96, height: 96, marginBottom: 20 }}
            resizeMode="contain"
          />
          <ActivityIndicator size="large" color="#2E86FF" />
          <Text style={{ marginTop: 16, fontSize: 16, color: '#2E86FF', fontWeight: '600' }}>
            Signing in...
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <NotificationsProvider>
          <StatusBar style="auto" />
          <Stack screenOptions={{ headerShown: false }} />
          <OnboardingTourOverlay />
          <LiveEventToast />
          <OfflineBanner />
        </NotificationsProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}