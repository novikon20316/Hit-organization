import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import * as Notifications from 'expo-notifications';
import { collection, query, where, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { apiClient } from '../api/apiClient';
import { auth, db } from '../firebase/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { notifMatchesRole, badgeMatchesRole } from '../../firebase/notificationScreens';
import { useActiveRole } from '../../contexts/ActiveRoleContext';
import { thesisExamTasks as buildThesisExamTasks, type ThesisExamTask } from '../../utils/thesisExamTasks';

/** One tab-badge contributor: the screen it lives on and the role it was
 *  sent for (null on older notifications that predate targetRole). */
interface BadgeEntry {
  screen: string;
  role: string | null;
}

// Best-effort — the native app-icon badge (like WhatsApp's unread count) isn't
// available on every platform/build (e.g. Android launchers vary, Expo Go
// doesn't reliably reflect it), so a failure here must never break the
// in-app unread counts this same call is derived from.
function setNativeBadge(count: number) {
  Notifications.setBadgeCountAsync(count).catch(() => {});
}

interface NotificationsContextValue {
  unreadCount: number;
  unreadChats: number;
  /** Unread in-app notification count bucketed by targetScreen (see
   *  server/src/services/notificationTargets.ts) — how per-tab badges
   *  know how many "new" items each tab has. */
  unreadByTargetScreen: Record<string, number>;
  /** Bulk-marks read every unread notification whose targetScreen is one
   *  of `targetScreens` — call once when the user opens a tab that has a
   *  badge, so it clears immediately. */
  /** Marks the tab's notifications read — only those sent for the active
   *  role, so a shared screen doesn't clear another role's badge. */
  markTabSeen: (targetScreens: string[]) => Promise<void>;
  refresh: () => Promise<void>;
  /** Bumps every time a NEW notification lands (never on the initial
   *  load) — screens watch it via hooks/useLiveRefresh.ts to reload their
   *  data the moment something happens to them (a supervisor's rejection,
   *  a new submission, a conflict-of-interest hold), no manual refresh. */
  liveEventTick: number;
  /** The newest notification that arrived live while signed in (never the
   *  initial backlog) — what components/LiveEventToast.tsx pops on screen
   *  so a new submission/decision is visible the moment it happens, on
   *  whatever screen the user is on. Chat messages excluded (they have
   *  their own unread counter). Mirrors web's NotificationsContext. */
  liveEvent: LiveEvent | null;
  dismissLiveEvent: () => void;
  /** Live — true while the signed-in user is substituted onto an open
   *  milestone's committee (see server's substituteCommitteeMember). Gates
   *  the supervisor-only Committees menu entry (TopBar). Mirrors web's
   *  NotificationsContext.isCommitteeSubstitute. */
  isCommitteeSubstitute: boolean;
  /** True while the signed-in user takes part in any CS thesis exam (see
   *  server's services/thesisExam.ts) — gates the TopBar's "Thesis Exam"
   *  entry. Refetched whenever a new notification lands. Mirrors web. */
  hasThesisExams: boolean;
  /** Thesis exam steps waiting on the signed-in user right now (see
   *  utils/thesisExamTasks.ts) - drives the TopBar alert strip. Mirrors web. */
  thesisExamTasks: ThesisExamTask[];
}

export interface LiveEvent {
  id: string;
  type: string;
  titleHe: string;
  titleEn: string;
  bodyHe: string;
  bodyEn: string;
  targetScreen: string | null;
  targetRole: string | null;
}

const NotificationsContext = createContext<NotificationsContextValue>({
  unreadCount: 0,
  unreadChats: 0,
  unreadByTargetScreen: {},
  markTabSeen: async () => {},
  refresh: async () => {},
  liveEventTick: 0,
  liveEvent: null,
  dismissLiveEvent: () => {},
  isCommitteeSubstitute: false,
  hasThesisExams: false,
  thesisExamTasks: [],
});

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { activeRole } = useActiveRole();
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadChats, setUnreadChats] = useState(0);
  const [badgeEntries, setBadgeEntries] = useState<BadgeEntry[]>([]);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  // Total unread MESSAGES (not conversation count) — kept separately from
  // unreadChats (conversations with >=1 unread) purely to feed the native
  // badge total below, same split the old single refresh() had.
  const unreadMessagesRef = useRef(0);
  const unsubUnread = useRef<Unsubscribe | null>(null);
  // Per-tab badges = unread notifications ∪ still-open tasks (read or not —
  // see server/src/services/pendingTasks.ts), each doc counted once. Same
  // merge as web's NotificationsContext.
  const unreadScreens = useRef<Map<string, BadgeEntry>>(new Map());
  const pendingTaskScreens = useRef<Map<string, BadgeEntry>>(new Map());
  const recomputeTabBadges = useCallback(() => {
    setBadgeEntries([...new Map([...unreadScreens.current, ...pendingTaskScreens.current]).values()]);
  }, []);
  // Only the active role's notifications light its tabs — supervisor and
  // secondary_supervisor share screens, see badgeMatchesRole.
  const unreadByTargetScreen = useMemo(() => {
    const byScreen: Record<string, number> = {};
    for (const e of badgeEntries) {
      if (badgeMatchesRole(e.screen, e.role, activeRole)) byScreen[e.screen] = (byScreen[e.screen] ?? 0) + 1;
    }
    return byScreen;
  }, [badgeEntries, activeRole]);
  const [liveEventTick, setLiveEventTick] = useState(0);
  const [liveEvent, setLiveEvent] = useState<LiveEvent | null>(null);
  const dismissLiveEvent = useCallback(() => setLiveEvent(null), []);
  const [isCommitteeSubstitute, setIsCommitteeSubstitute] = useState(false);
  const [hasThesisExams, setHasThesisExams] = useState(false);
  const [thesisExamTasks, setThesisExamTasks] = useState<ThesisExamTask[]>([]);

   // Track auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setIsLoggedIn(!!user);
      if (!user) {
        setLiveEvent(null);
        setUnreadCount(0);   // ← clear on logout
        setUnreadChats(0);
        setNativeBadge(0);
      }
    });
    return unsub;
  }, []);

  // Chats only now — notification alerts come from the live listener below.
  const refresh = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    try {
      const chatsRes = await apiClient.get('/api/chats/dashboard');
      const chats = chatsRes.data.chats ?? [];
      const unreadMessages = chats.reduce((sum: number, c: any) => sum + (c.unreadCount > 0 ? c.unreadCount : 0), 0);
      unreadMessagesRef.current = unreadMessages;
      setUnreadChats(chats.filter((c: any) => c.unreadCount > 0).length);
      setNativeBadge(unreadCount + unreadMessages);
    } catch {}
  }, [unreadCount]);

  // ← Only poll (chats) when logged in
  useEffect(() => {
    if (!isLoggedIn) return;
    refresh();
    const interval = setInterval(refresh, 30_000);
    return () => clearInterval(interval);
  }, [isLoggedIn, refresh]);

  // A listener started at sign-in is refused until the session passes 2FA
  // (firestore.rules twoFactorOk), and a refused onSnapshot never recovers
  // by itself — so retry every 10s, for up to 5 minutes. Also covers the
  // brief window during sign-out, where the effects below then bail out.
  const [listenerRetry, setListenerRetry] = useState(0);
  const retryAttemptsRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDeniedListener = useCallback(() => {
    if (retryTimerRef.current || retryAttemptsRef.current >= 30) return;
    retryAttemptsRef.current += 1;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      setListenerRetry((n) => n + 1);
    }, 10_000);
  }, []);
  useEffect(() => {
    if (isLoggedIn) return;
    retryAttemptsRef.current = 0;
    if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
  }, [isLoggedIn]);

  // Live unread-alert count — same idiom as web's NotificationsContext.tsx /
  // hooks/useStudentData.ts's listeners (ref + cancel + permission-denied
  // swallowed). Excludes type 'new_message' client-side (those are counted
  // via each chat's own unreadCount instead, above) rather than in the
  // query itself, to avoid needing a composite index for a third filter.
  useEffect(() => {
    if (unsubUnread.current) { unsubUnread.current(); unsubUnread.current = null; }
    const uid = auth.currentUser?.uid;
    if (!isLoggedIn || !uid) return;

    const q = query(collection(db, 'notifications'), where('recipientId', '==', uid), where('isRead', '==', false));
    let initialSnapshot = true;
    unsubUnread.current = onSnapshot(
      q,
      (snapshot) => {
        // The first snapshot is the existing backlog — only later 'added'
        // changes are genuinely new events worth a refetch.
        if (!initialSnapshot) {
          const added = snapshot.docChanges().filter((c) => c.type === 'added');
          if (added.length) setLiveEventTick((n) => n + 1);
          const newest = added.map((c) => c.doc).filter((d) => d.data().type !== 'new_message').pop();
          if (newest) {
            const d = newest.data();
            setLiveEvent({
              id: newest.id,
              type: d.type ?? '',
              titleHe: d.titleHe ?? '',
              titleEn: d.titleEn ?? '',
              bodyHe: d.bodyHe ?? '',
              bodyEn: d.bodyEn ?? '',
              targetScreen: d.targetScreen ?? null,
              targetRole: d.targetRole ?? null,
            });
          }
        }
        initialSnapshot = false;
        const alertDocs = snapshot.docs.filter((d) => d.data().type !== 'new_message');
        // The bell/badge count reflects "unread notifications for the role
        // I'm currently viewing the app as" — a multi-role user switched
        // into supervisor shouldn't see their grad_school_head queue's
        // count here. unreadByTargetScreen below stays unfiltered: each
        // tab's own badge already only cares about that role's own screens,
        // so it's inherently scoped without needing this.
        const roleFiltered = alertDocs.filter((d) => notifMatchesRole(d.data().targetScreen, activeRole, d.data().targetRole));
        setUnreadCount(roleFiltered.length);
        setNativeBadge(roleFiltered.length + unreadMessagesRef.current);
        const screens = new Map<string, BadgeEntry>();
        for (const doc of alertDocs) {
          const { targetScreen, targetRole } = doc.data();
          if (typeof targetScreen === 'string') screens.set(doc.id, { screen: targetScreen, role: typeof targetRole === 'string' ? targetRole : null });
        }
        unreadScreens.current = screens;
        recomputeTabBadges();
      },
      (err: any) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
    return () => {
      if (unsubUnread.current) { unsubUnread.current(); unsubUnread.current = null; }
    };
  }, [isLoggedIn, activeRole, recomputeTabBadges, listenerRetry, retryDeniedListener]);

  // Still-open tasks keep their tab's badge lit even after the tab was
  // opened (which only marks them read) — until the work is actually done
  // and the server flips pendingTask off (server/src/services/pendingTasks.ts).
  // Asks the server to re-check them once on sign-in.
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!isLoggedIn || !uid) {
      pendingTaskScreens.current = new Map();
      return;
    }
    apiClient.reconcileTasks().catch(() => {});
    const q = query(collection(db, 'notifications'), where('recipientId', '==', uid), where('pendingTask', '==', true));
    return onSnapshot(
      q,
      (snapshot) => {
        const screens = new Map<string, BadgeEntry>();
        for (const doc of snapshot.docs) {
          const { targetScreen, targetRole } = doc.data();
          if (typeof targetScreen === 'string') screens.set(doc.id, { screen: targetScreen, role: typeof targetRole === 'string' ? targetRole : null });
        }
        pendingTaskScreens.current = screens;
        recomputeTabBadges();
      },
      (err: any) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
  }, [isLoggedIn, recomputeTabBadges, listenerRetry, retryDeniedListener]);

  // Substituted onto an open committee review in place of a conflicted
  // member — same query as web's NotificationsContext.
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!isLoggedIn || !uid) { setIsCommitteeSubstitute(false); return; }
    const q = query(collection(db, 'milestones'), where('committeeSubstituteIds', 'array-contains', uid));
    return onSnapshot(
      q,
      (snapshot) => setIsCommitteeSubstitute(snapshot.docs.some((d) => !!d.data().currentCommitteeId)),
      (err: any) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
  }, [isLoggedIn, listenerRetry, retryDeniedListener]);

  // "Do I take part in any thesis exam" — an API read (the exam state is
  // server-only), on sign-in and whenever a new notification lands.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resets the gate on sign-out
    if (!isLoggedIn) { setHasThesisExams(false); setThesisExamTasks([]); return; }
    let cancelled = false;
    apiClient.getMyThesisExams()
      .then((res) => { if (!cancelled) { setHasThesisExams(res.exams.length > 0); setThesisExamTasks(buildThesisExamTasks(res.exams)); } })
      .catch(() => { /* leave the entry as it was */ });
    return () => { cancelled = true; };
  }, [isLoggedIn, liveEventTick]);

  const markTabSeen = useCallback(async (targetScreens: string[]) => {
    try {
      await apiClient.markNotificationsRead(targetScreens, activeRole);
    } catch {
      // Fire-and-forget from the header menu's badge-clearing onPress — a
      // failure here must never block navigation.
    }
  }, [activeRole]);

  // Memoized for the same reason as ActiveRoleContext's provider value —
  // this wraps the whole app, so an unmemoized object literal re-renders
  // every consumer (e.g. one only reading markTabSeen) on every unread-count
  // tick from the live listener above.
  const value = useMemo<NotificationsContextValue>(() => ({
    unreadCount, unreadChats, unreadByTargetScreen, markTabSeen, refresh, liveEventTick, liveEvent, dismissLiveEvent, isCommitteeSubstitute, hasThesisExams, thesisExamTasks,
  }), [unreadCount, unreadChats, unreadByTargetScreen, markTabSeen, refresh, liveEventTick, liveEvent, dismissLiveEvent, isCommitteeSubstitute, hasThesisExams, thesisExamTasks]);

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  );
}

export const useNotifications = () => useContext(NotificationsContext);