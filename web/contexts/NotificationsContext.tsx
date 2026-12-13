'use client';

// contexts/NotificationsContext.tsx
// unreadCount is now a live Firestore listener (see EFFECT below) instead of
// a 30s REST poll — a new notification (grading, approval, defense date,
// a message) now updates the bell instantly rather than up to 30s late.
// unreadChats stays on the REST/poll path — chats/unread-counts aren't
// covered by this pass (see plan: "a live chat feed is a separate, larger
// feature").

import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { collection, query, where, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from './AuthContext';
import { apiClient } from '@/lib/apiClient';
import { notifMatchesRole, badgeMatchesRole } from '@/lib/notificationScreens';
import { thesisExamTasks, type ThesisExamTask } from '@/lib/thesisExamTasks';

interface NotificationsContextValue {
  unreadCount: number;
  unreadChats: number;
  /** Unread in-app notification count bucketed by targetScreen (see
   *  server/src/services/notificationTargets.ts) — how per-tab sidebar
   *  badges (SidebarShell.tsx) know how many "new" items each tab has. */
  /** Tab badge counts for the role currently being viewed — see badgeMatchesRole. */
  unreadByTargetScreen: Record<string, number>;
  /** Badge count across `targetScreens` for any of the user's roles — the
   *  "Switch Role" items ask about a role other than the active one. */
  badgeCountFor: (targetScreens: string[], role: string | undefined) => number;
  /** Live — true as soon as the signed-in user has at least one open
   *  (unresolved) relayTasks doc assigned to them, false the moment the
   *  last one is resolved. Drives whether the "Decisions to Relay" sidebar
   *  item is shown at all (see navSections.ts's relay_tasks item's `visible`
   *  gate), not just a badge count — this is a "do you have anything to do
   *  here" gate, independent of the notification's own read/unread state. */
  hasOpenRelayTasks: boolean;
  /** Live — true as soon as the signed-in user is in any committee's
   *  memberIds (chairman included — always added there too, see
   *  committeeController.ts). Drives whether the "Committees" sidebar item
   *  is shown at all (see navSections.ts's committees item's `visible`
   *  gate) for every role except system_admin, who manages committees
   *  faculty-wide regardless of their own membership. */
  isOnAnyCommittee: boolean;
  /** Live — true while the signed-in user is substituted onto an open
   *  milestone's committee in place of a conflicted member (see server's
   *  substituteCommitteeMember). Gates the supervisor-only Committees tab
   *  and Quick Tasks entry (see lib/roles.ts's isSupervisorWithoutHigherRole). */
  isCommitteeSubstitute: boolean;
  /** True while the signed-in user takes part in any CS thesis exam (see
   *  server's services/thesisExam.ts) — gates the "Thesis Exam" sidebar
   *  link. Refetched whenever a new notification lands. */
  hasThesisExams: boolean;
  /** Thesis exam steps waiting on the signed-in user right now (see
   *  lib/thesisExamTasks.ts) - drives the dashboard alert strip. */
  thesisExamTasks: ThesisExamTask[];
  /** Bumps every time a NEW notification lands for the signed-in user
   *  (never on the initial load). Screens watch it through
   *  hooks/useLiveRefresh.ts to refetch their own data the moment something
   *  happens to them — a supervisor's rejection, a new submission, a
   *  committee decision — instead of waiting for a manual page refresh. */
  liveEventTick: number;
  /** The newest notification that arrived live while signed in (never the
   *  initial backlog) — what components/LiveEventToast.tsx pops on screen
   *  so a new submission/decision is visible the moment it happens, on
   *  whatever page the user is on. Chat messages excluded (they have their
   *  own unread counter). Cleared via dismissLiveEvent. */
  liveEvent: LiveEvent | null;
  dismissLiveEvent: () => void;
  /** Bulk-marks read every unread notification whose targetScreen is one
   *  of `targetScreens` — called once when the user opens a tab that has
   *  a badge, so it clears immediately. */
  /** Marks the tab's notifications read — only those sent for `role`
   *  (defaults to the active role), so a shared screen doesn't clear
   *  another role's badge. */
  markTabSeen: (targetScreens: string[], role?: string) => Promise<void>;
  refresh: () => Promise<void>;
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
  relatedProjectId: string | null;
  relatedMilestoneId: string | null;
}

/** One tab-badge contributor: the screen it lives on and the role it was
 *  sent for (null on older notifications that predate targetRole). */
interface BadgeEntry {
  screen: string;
  role: string | null;
}

const NotificationsContext = createContext<NotificationsContextValue>({
  unreadCount: 0,
  unreadChats: 0,
  unreadByTargetScreen: {},
  badgeCountFor: () => 0,
  hasOpenRelayTasks: false,
  isOnAnyCommittee: false,
  isCommitteeSubstitute: false,
  hasThesisExams: false,
  thesisExamTasks: [],
  liveEventTick: 0,
  liveEvent: null,
  dismissLiveEvent: () => {},
  markTabSeen: async () => {},
  refresh: async () => {},
});

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { firebaseUser, activeRole } = useAuth();
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadChats, setUnreadChats] = useState(0);
  const [badgeEntries, setBadgeEntries] = useState<BadgeEntry[]>([]);
  const [hasOpenRelayTasks, setHasOpenRelayTasks] = useState(false);
  const [isOnFormalCommittee, setIsOnFormalCommittee] = useState(false);
  const [isCommitteeSubstitute, setIsCommitteeSubstitute] = useState(false);
  const [hasThesisExams, setHasThesisExams] = useState(false);
  const [examTasks, setExamTasks] = useState<ThesisExamTask[]>([]);
  const isOnAnyCommittee = isOnFormalCommittee || isCommitteeSubstitute;
  const [liveEventTick, setLiveEventTick] = useState(0);
  const [liveEvent, setLiveEvent] = useState<LiveEvent | null>(null);
  const dismissLiveEvent = useCallback(() => setLiveEvent(null), []);
  const unsubSubstitutions = useRef<Unsubscribe | null>(null);
  const unsubUnread = useRef<Unsubscribe | null>(null);
  const unsubPendingTasks = useRef<Unsubscribe | null>(null);
  // Per-tab badges = unread notifications ∪ still-open tasks (read or not —
  // see server/src/services/pendingTasks.ts), each doc counted once. Kept
  // as id → targetScreen maps from the two listeners below and merged here.
  const unreadScreens = useRef<Map<string, BadgeEntry>>(new Map());
  const pendingTaskScreens = useRef<Map<string, BadgeEntry>>(new Map());
  const recomputeTabBadges = useCallback(() => {
    setBadgeEntries([...new Map([...unreadScreens.current, ...pendingTaskScreens.current]).values()]);
  }, []);
  const badgeCountFor = useCallback(
    (targetScreens: string[], role: string | undefined) =>
      badgeEntries.filter((e) => targetScreens.includes(e.screen) && badgeMatchesRole(e.screen, e.role, role)).length,
    [badgeEntries]
  );
  const unreadByTargetScreen = useMemo(() => {
    const byScreen: Record<string, number> = {};
    for (const e of badgeEntries) {
      if (badgeMatchesRole(e.screen, e.role, activeRole)) byScreen[e.screen] = (byScreen[e.screen] ?? 0) + 1;
    }
    return byScreen;
  }, [badgeEntries, activeRole]);
  const unsubRelayTasks = useRef<Unsubscribe | null>(null);
  const unsubCommittees = useRef<Unsubscribe | null>(null);

  const cancel = (ref: React.MutableRefObject<Unsubscribe | null>) => {
    if (ref.current) {
      ref.current();
      ref.current = null;
    }
  };

  // Chats only — notifications now come from the live listener below.
  const refresh = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      const chatsRes = await apiClient.getChatDashboard();
      setUnreadChats((chatsRes.chats ?? []).filter((c) => Number(c.unreadCount ?? 0) > 0).length);
    } catch {}
  }, [firebaseUser]);

  useEffect(() => {
    if (!firebaseUser) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- polling on sign-in; refresh's setState calls happen after its awaited network calls resolve, not synchronously in this effect
    refresh();
    const interval = setInterval(refresh, 30_000);
    return () => clearInterval(interval);
  }, [firebaseUser, refresh]);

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
    if (firebaseUser) return;
    retryAttemptsRef.current = 0;
    if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
  }, [firebaseUser]);

  // Live unread-notification count — same idiom as hooks/useStudentData.ts's
  // milestones listener (ref + cancel + permission-denied swallowed).
  useEffect(() => {
    cancel(unsubUnread);
    if (!firebaseUser) return;

    const q = query(
      collection(db, 'notifications'),
      where('recipientId', '==', firebaseUser.uid),
      where('isRead', '==', false)
    );
    let initialSnapshot = true;
    unsubUnread.current = onSnapshot(
      q,
      (snapshot) => {
        // The first snapshot is just the existing backlog — only later
        // 'added' changes are genuinely new events worth a refetch.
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
              relatedProjectId: d.relatedProjectId ?? null,
              relatedMilestoneId: d.relatedMilestoneId ?? null,
            });
          }
        }
        initialSnapshot = false;
        // The bell count reflects "unread notifications for the role I'm
        // currently viewing the app as" — a multi-role user switched into
        // supervisor shouldn't see their grad_school_head queue's count
        // here. Per-tab badges below stay unfiltered: each sidebar item's
        // own badgeTargetScreens already only names that role's own
        // screens (or, for the "Switch Role" section, the OTHER role being
        // offered), so they're inherently scoped without needing this.
        const roleFiltered = snapshot.docs.filter((doc) => notifMatchesRole(doc.data().targetScreen, activeRole, doc.data().targetRole));
        setUnreadCount(roleFiltered.length);
        const screens = new Map<string, BadgeEntry>();
        for (const doc of snapshot.docs) {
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
    return () => cancel(unsubUnread);
  }, [firebaseUser, activeRole, recomputeTabBadges, listenerRetry, retryDeniedListener]);

  // Still-open tasks keep their tab's badge lit even after the tab was
  // opened (which only marks them read) — until the work is actually done
  // and the server flips pendingTask off (server/src/services/pendingTasks.ts).
  // Asks the server to re-check them once on sign-in, so nothing finished
  // elsewhere lingers.
  useEffect(() => {
    cancel(unsubPendingTasks);
    if (!firebaseUser) return;
    apiClient.reconcileTasks().catch(() => {});
    const q = query(
      collection(db, 'notifications'),
      where('recipientId', '==', firebaseUser.uid),
      where('pendingTask', '==', true)
    );
    unsubPendingTasks.current = onSnapshot(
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
    return () => cancel(unsubPendingTasks);
  }, [firebaseUser, recomputeTabBadges, listenerRetry, retryDeniedListener]);

  // Live "do I currently owe a relay" flag — checked in the background from
  // the moment the user is signed in, independent of role (a committee
  // chairman can route a decision to any staff role, so this isn't scoped
  // to activeRole the way the bell count above is). Only needs an
  // existence check, not the ordered/paginated list page.tsx fetches via
  // the server — see firestore.rules' relayTasks match for why the client
  // is allowed to read this directly.
  useEffect(() => {
    cancel(unsubRelayTasks);
    if (!firebaseUser) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets the gate on sign-out, mirrors the listener teardown right above
      setHasOpenRelayTasks(false);
      return;
    }

    const q = query(
      collection(db, 'relayTasks'),
      where('recipientId', '==', firebaseUser.uid),
      where('resolvedAt', '==', null)
    );
    unsubRelayTasks.current = onSnapshot(
      q,
      (snapshot) => setHasOpenRelayTasks(!snapshot.empty),
      (err: any) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
    return () => cancel(unsubRelayTasks);
  }, [firebaseUser, listenerRetry, retryDeniedListener]);

  // Live "am I on any committee" flag — same idea as hasOpenRelayTasks
  // above, just for app/committees/page.tsx: that page is already empty of
  // anything useful for a user who's on no committee and has no pending
  // review, so the sidebar link should simply not exist for them either.
  useEffect(() => {
    cancel(unsubCommittees);
    if (!firebaseUser) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets the gate on sign-out, mirrors the listener teardown right above
      setIsOnFormalCommittee(false);
      return;
    }

    const q = query(collection(db, 'committees'), where('memberIds', 'array-contains', firebaseUser.uid));
    unsubCommittees.current = onSnapshot(
      q,
      (snapshot) => setIsOnFormalCommittee(!snapshot.empty),
      (err: any) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
    return () => cancel(unsubCommittees);
  }, [firebaseUser, listenerRetry, retryDeniedListener]);

  // A staff member substituted onto one milestone's committee in place of a
  // conflicted supervisor (see server's substituteCommitteeMember) isn't in
  // any committee's memberIds, but still needs the Committees link while
  // that review is open.
  useEffect(() => {
    cancel(unsubSubstitutions);
    if (!firebaseUser) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets the gate on sign-out, mirrors the listener teardown right above
      setIsCommitteeSubstitute(false);
      return;
    }

    const q = query(collection(db, 'milestones'), where('committeeSubstituteIds', 'array-contains', firebaseUser.uid));
    unsubSubstitutions.current = onSnapshot(
      q,
      (snapshot) => setIsCommitteeSubstitute(snapshot.docs.some((d) => !!d.data().currentCommitteeId)),
      (err: { code?: string }) => {
        if (err?.code === 'permission-denied') { retryDeniedListener(); return; } // before 2FA, or during sign-out
      }
    );
    return () => cancel(unsubSubstitutions);
  }, [firebaseUser, listenerRetry, retryDeniedListener]);

  // "Do I take part in any thesis exam" — an API read (the exam state is
  // server-only), refreshed when the user signs in and whenever a new
  // notification lands (every exam step notifies the people it concerns).
  useEffect(() => {
    if (!firebaseUser) return;
    let cancelled = false;
    apiClient.getMyThesisExams()
      .then((res) => { if (!cancelled) { setHasThesisExams(res.exams.length > 0); setExamTasks(thesisExamTasks(res.exams)); } })
      .catch(() => { /* leave the link as it was */ });
    return () => { cancelled = true; };
  }, [firebaseUser, liveEventTick]);

  const markTabSeen = useCallback(async (targetScreens: string[], role?: string) => {
    try {
      await apiClient.markNotificationsRead(targetScreens, role ?? activeRole);
    } catch {
      // Fire-and-forget from SidebarShell's badge-clearing effect — a
      // failure here must never block navigation/rendering.
    }
  }, [activeRole]);

  // Rather than resetting unreadCount/unreadChats to 0 with a setState call
  // when firebaseUser goes away (a synchronous reset-on-dependency-change,
  // which is the pattern React's own effect rules flag), derive the exposed
  // value directly: signed out always reads as zero, no extra render needed.
  const value = {
    unreadCount: firebaseUser ? unreadCount : 0,
    unreadChats: firebaseUser ? unreadChats : 0,
    unreadByTargetScreen: firebaseUser ? unreadByTargetScreen : {},
    badgeCountFor,
    hasOpenRelayTasks: firebaseUser ? hasOpenRelayTasks : false,
    isOnAnyCommittee: firebaseUser ? isOnAnyCommittee : false,
    isCommitteeSubstitute: firebaseUser ? isCommitteeSubstitute : false,
    hasThesisExams: firebaseUser ? hasThesisExams : false,
    thesisExamTasks: firebaseUser ? examTasks : [],
    liveEventTick,
    liveEvent: firebaseUser ? liveEvent : null,
    dismissLiveEvent,
    markTabSeen,
    refresh,
  };

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export const useNotifications = () => useContext(NotificationsContext);
