// app/admin/overview.tsx
// "Admin Mobile Overview" — system_admin's new mobile home screen (see
// firebase/roles.ts's getHomeRoute). A lightweight, glanceable system-health
// dashboard, styled after the same Stitch "Academic Precision" design used
// for the web admin screens (app/globals.css's --admin-* tokens) — the hex
// values below are the same ones, so the two platforms visually match.
//
// The full CRUD console (users/projects/milestones management) that used to
// be the system_admin home is reachable via TopBar's "☰" — opened full-screen
// (TopBar's fullScreenMenu prop) with every nav/directory destination from
// constants/adminMenu.ts, mirroring web's sidebar (web/app/admin/
// navConfig.ts). That used to be a separate "Open Admin Panel" button below
// pushing a dedicated app/admin/menu.tsx screen; folded into the hamburger
// so there's a single, consistent way to reach the rest of the admin console
// from every admin screen (see app/admin/panel.tsx, which sets up the same
// menu items) instead of two different-looking "more options" entry points.
// Individual sections still live at app/admin/panel.tsx?tab=....
//
// Every tile here is backed by real data already used elsewhere in the app,
// not fabricated placeholder metrics:
//  - Active Now / Total Users: same /api/users/profile + /api/admin/
//    dashboard-summary endpoints app/admin/panel.tsx already calls.
//  - Active Now's live count: a direct Firestore listener on the `presence`
//    collection, same 60s "online" window as
//    web/app/admin/live-transportation/page.tsx.
//  - Critical Alerts: a direct Firestore listener on `auditLog`, filtered to
//    `login_failed` entries — same collection/rule web already reads from.
//  - Maintenance Mode toggle: the same real GET /api/system/maintenance-status
//    + POST/DELETE /api/admin/system/maintenance endpoints and the same
//    MaintenanceModal component app/admin/panel.tsx already uses.

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Switch, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { collection, onSnapshot, orderBy, query, limit } from 'firebase/firestore';
import { db } from '@/src/firebase/firebase';
import { apiClient } from '@/src/api/apiClient';
import { TopBar, StatCard } from '@/components/shared';
import { MaintenanceModal } from '@/components/modals';
import { BackgroundHealthCard } from '@/components/BackgroundHealthCard';
import { RecoveryStatusCard } from '@/components/RecoveryStatusCard';
import type { HeaderMenuItem } from '@/components/HeaderMenu';
import type { Lang } from '@/components/i18n';
import { ap } from '@/constants/theme';
import { ADMIN_NAVIGATION_ITEMS, ADMIN_DIRECTORY_ITEMS } from '@/constants/adminMenu';
import { useNotifications } from '@/src/context/NotificationsContext';

// Same "online" definition as web/app/admin/live-transportation/page.tsx —
// comfortably exceeds usePresenceHeartbeat's send interval so a session
// isn't flickered offline between two heartbeats.
const ONLINE_WINDOW_MS = 60_000;

interface FailedLoginAlert {
  id: string;
  displayName: string;
  explanation?: string;
  timestampMs: number | null;
}

interface ErrorReportRow {
  id: string;
  kind: 'client_crash' | 'api_timeout' | 'network_failure';
  platform: 'web' | 'mobile';
  message: string;
  route: string | null;
  count: number;
}

const ERROR_KIND_ICON: Record<ErrorReportRow['kind'], string> = {
  client_crash: '💥',
  api_timeout: '⏱️',
  network_failure: '📡',
};

export default function AdminOverviewScreen() {
  const router = useRouter();
  const [lang, setLang] = useState<Lang>('he');
  const isRtl = lang === 'he';
  const [adminName, setAdminName] = useState('');
  const [loading, setLoading] = useState(true);
  const [totalUsers, setTotalUsers] = useState(0);
  // Students on the uploaded roster vs. how many signed up (GET /api/admin/student-roster/stats).
  const [rosterCounts, setRosterCounts] = useState<{ uploaded: number; registered: number } | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [failedLoginCount, setFailedLoginCount] = useState(0);
  const [alerts, setAlerts] = useState<FailedLoginAlert[]>([]);
  const [errorReports, setErrorReports] = useState<ErrorReportRow[]>([]);
  const [resolvingErrorId, setResolvingErrorId] = useState<string | null>(null);

  // Maintenance mode (mobile platform) — same state shape and endpoints as
  // app/admin/panel.tsx's own maintenance controls, just triggered from here.
  const [maintenanceModal, setMaintenanceModal] = useState(false);
  const [maintenanceTitle, setMaintenanceTitle] = useState('');
  const [warnDays, setWarnDays] = useState(0);
  const [warnHours, setWarnHours] = useState(2);
  const [warnMinutes, setWarnMinutes] = useState(0);
  const [durDays, setDurDays] = useState(0);
  const [durHours, setDurHours] = useState(4);
  const [durMinutes, setDurMinutes] = useState(0);
  const [blockedRoles, setBlockedRoles] = useState<string[]>([]);
  const [broadcastEnabled, setBroadcastEnabled] = useState(true);
  const [maintenanceStatus, setMaintenanceStatus] = useState<{ isActive: boolean; title: string; endsAt: string | null } | null>(null);
  const [deactivatingMaintenance, setDeactivatingMaintenance] = useState(false);
  const [savingMaintenance, setSavingMaintenance] = useState(false);

  // Feeds TopBar's fullScreenMenu — the single "☰" entry point to every
  // admin destination (nav + directories), replacing the old separate
  // "Open Admin Panel" button below. See constants/adminMenu.ts.
  const { unreadByTargetScreen, markTabSeen } = useNotifications();
  const badgeCountFor = (targetScreens?: string[]) =>
    (targetScreens ?? []).reduce((sum, ts) => sum + (unreadByTargetScreen[ts] ?? 0), 0);
  const adminMenuItems: HeaderMenuItem[] = [
    ...ADMIN_NAVIGATION_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      label: item.label[lang],
      badge: badgeCountFor(item.badgeTargetScreens),
      sectionTitle: i === 0 ? (lang === 'he' ? 'ניווט' : 'Navigation') : undefined,
      onPress: () => {
        if (item.badgeTargetScreens?.length) markTabSeen(item.badgeTargetScreens);
        router.push(item.href as any);
      },
    })),
    ...ADMIN_DIRECTORY_ITEMS.map((item, i) => ({
      key: item.key,
      icon: item.icon,
      label: item.label[lang],
      sectionTitle: i === 0 ? (lang === 'he' ? 'תוכן וניהול' : 'Directories & Config') : undefined,
      onPress: () => router.push(item.href as any),
    })),
  ];

  const fetchProfileAndSummary = useCallback(async () => {
    try {
      const [profile, summary] = await Promise.all([
        apiClient.get('/api/users/profile'),
        apiClient.get('/api/admin/dashboard-summary'),
      ]);
      setAdminName(profile.data?.displayName || 'Admin');
      if (profile.data?.language) setLang(profile.data.language);
      setTotalUsers((summary.data?.users ?? []).length);
      apiClient.get('/api/admin/student-roster/stats')
        .then((r) => setRosterCounts({ uploaded: r.data?.uploaded ?? 0, registered: r.data?.registered ?? 0 }))
        .catch(() => {});
    } catch {} finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProfileAndSummary();
  }, [fetchProfileAndSummary]);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'presence'),
      (snap) => {
        const now = Date.now();
        let count = 0;
        snap.forEach((d) => {
          const data = d.data() as Record<string, unknown>;
          const lastSeen = data.lastSeen as { toMillis?: () => number } | undefined;
          const ms = lastSeen?.toMillis ? lastSeen.toMillis() : null;
          if (ms !== null && now - ms < ONLINE_WINDOW_MS) count += 1;
        });
        setOnlineCount(count);
      },
      () => {}
    );
    return unsub;
  }, []);

  useEffect(() => {
    const q = query(collection(db, 'auditLog'), orderBy('timestamp', 'desc'), limit(50));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: FailedLoginAlert[] = [];
        snap.forEach((d) => {
          const data = d.data() as Record<string, unknown>;
          if (data.action !== 'login_failed') return;
          const ts = data.timestamp as { toMillis?: () => number } | undefined;
          rows.push({
            id: d.id,
            displayName: (data.userDisplayName as string) || (data.userId as string) || '—',
            explanation: (data.explanation as string) || undefined,
            timestampMs: ts?.toMillis ? ts.toMillis() : null,
          });
        });
        setFailedLoginCount(rows.length);
        setAlerts(rows.slice(0, 5));
      },
      () => {}
    );
    return unsub;
  }, []);

  useEffect(() => {
    const q = query(collection(db, 'errorReports'), orderBy('lastOccurredAt', 'desc'), limit(30));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: ErrorReportRow[] = [];
        snap.forEach((d) => {
          const data = d.data() as Record<string, unknown>;
          if (data.status !== 'open') return;
          rows.push({
            id: d.id,
            kind: (data.kind as ErrorReportRow['kind']) ?? 'client_crash',
            platform: (data.platform as ErrorReportRow['platform']) ?? 'web',
            message: (data.message as string) ?? '',
            route: (data.route as string) ?? null,
            count: typeof data.count === 'number' ? data.count : 1,
          });
        });
        setErrorReports(rows.slice(0, 8));
      },
      () => {}
    );
    return unsub;
  }, []);

  const resolveErrorReport = async (id: string) => {
    setResolvingErrorId(id);
    try {
      await apiClient.patch(`/api/admin/system/error-reports/${id}/resolve`);
    } catch {
      // Live listener above keeps showing it if this failed — no separate
      // error UI needed for a dismiss action on this widget.
    } finally {
      setResolvingErrorId(null);
    }
  };

  const fetchMaintenanceStatus = useCallback(async () => {
    try {
      const res = await apiClient.get('/api/system/maintenance-status', { params: { platform: 'mobile' } });
      setMaintenanceStatus(res.data);
    } catch (e) {
      setMaintenanceStatus(null);
    }
  }, []);

  useEffect(() => {
    fetchMaintenanceStatus();
  }, [fetchMaintenanceStatus]);

  const saveMaintenance = async () => {
    setSavingMaintenance(true);
    try {
      const warnMs = warnDays * 86_400_000 + warnHours * 3_600_000 + warnMinutes * 60_000;
      const durMs = durDays * 86_400_000 + durHours * 3_600_000 + durMinutes * 60_000;
      await apiClient.post('/api/admin/system/maintenance', {
        platform: 'mobile',
        title: maintenanceTitle.trim() || 'Scheduled Maintenance',
        shutdownAt: Date.now() + warnMs,
        maintenanceDurMs: durMs,
        broadcastEnabled,
      });
      setMaintenanceModal(false);
      await fetchMaintenanceStatus();
    } catch {} finally {
      setSavingMaintenance(false);
    }
  };

  const deactivateMaintenance = async () => {
    setDeactivatingMaintenance(true);
    try {
      await apiClient.delete('/api/admin/system/maintenance', { data: { platform: 'mobile' } });
      await fetchMaintenanceStatus();
    } catch {} finally {
      setDeactivatingMaintenance(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.loadingRoot}>
        <ActivityIndicator size="large" color={ap.primary} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <TopBar
        name={adminName}
        role="system_admin"
        lang={lang}
        isRtl={isRtl}
        showBack={false}
        fullScreenMenu
        extraMenuItems={adminMenuItems}
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
        onMaintenance={() => { setMaintenanceModal(true); fetchMaintenanceStatus(); }}
      />
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.wideTile}>
          <View>
            <Text style={styles.wideTileLabel}>{lang === 'he' ? 'משתמשים מחוברים כעת' : 'Active Now'}</Text>
            <Text style={styles.wideTileValue}>{onlineCount}</Text>
          </View>
          <View style={styles.wideTileIcon}>
            <Text style={{ fontSize: 22 }}>✅</Text>
          </View>
        </View>

        <View style={styles.statsRow}>
          <StatCard emoji="👥" value={totalUsers} label={lang === 'he' ? 'סה"כ משתמשים' : 'Total Users'} color={ap.primary} isRtl={isRtl} />
          <StatCard
            emoji="📋"
            value={rosterCounts?.uploaded ?? 0}
            label={rosterCounts
              ? (lang === 'he' ? `משתמשים שהועלו · ${rosterCounts.registered} התחברו` : `Uploaded users · ${rosterCounts.registered} signed in`)
              : (lang === 'he' ? 'משתמשים שהועלו' : 'Uploaded users')}
            color={ap.primary}
            isRtl={isRtl}
            onPress={() => router.push('/admin/panel?tab=studentRoster' as any)}
          />
          <StatCard
            emoji="🔑"
            value={failedLoginCount}
            label={lang === 'he' ? 'כניסות שנכשלו' : 'Failed Logins'}
            color={failedLoginCount > 0 ? ap.error : ap.secondary}
            isRtl={isRtl}
          />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{lang === 'he' ? 'פעולות מהירות' : 'Quick Toggles'}</Text>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleLabel}>{lang === 'he' ? 'מצב תחזוקה (אפליקציה)' : 'Maintenance Mode (mobile)'}</Text>
              {maintenanceStatus?.isActive && (
                <Text style={styles.toggleSubLabel}>{maintenanceStatus.title}</Text>
              )}
            </View>
            {deactivatingMaintenance ? (
              <ActivityIndicator size="small" color={ap.primary} />
            ) : (
              <Switch
                value={!!maintenanceStatus?.isActive}
                onValueChange={(v) => (v ? setMaintenanceModal(true) : deactivateMaintenance())}
                trackColor={{ false: ap.surfaceVariant, true: ap.primary }}
                thumbColor="#fff"
              />
            )}
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.alertsHeader}>
            <Text style={styles.cardTitle}>{lang === 'he' ? 'התראות קריטיות' : 'Critical Alerts'}</Text>
            {failedLoginCount > 0 && (
              <View style={styles.alertsBadge}>
                <Text style={styles.alertsBadgeText}>{failedLoginCount}</Text>
              </View>
            )}
          </View>
          {alerts.length === 0 ? (
            <Text style={styles.emptyText}>{lang === 'he' ? 'אין התראות כרגע' : 'No alerts right now'}</Text>
          ) : (
            alerts.map((a) => (
              <View key={a.id} style={styles.alertItem}>
                <Text style={{ fontSize: 16 }}>⚠️</Text>
                <View style={{ flex: 1 }}>
                  <View style={styles.alertRow}>
                    <Text style={styles.alertName} numberOfLines={1}>{a.displayName}</Text>
                    <Text style={styles.alertTime}>
                      {a.timestampMs ? new Date(a.timestampMs).toLocaleTimeString(isRtl ? 'he-IL' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : '—'}
                    </Text>
                  </View>
                  <Text style={styles.alertDetail} numberOfLines={1}>
                    {a.explanation || (lang === 'he' ? 'ניסיון התחברות שנכשל' : 'Failed login attempt')}
                  </Text>
                </View>
              </View>
            ))
          )}
        </View>

        <View style={styles.card}>
          <View style={styles.alertsHeader}>
            <Text style={styles.cardTitle}>{lang === 'he' ? 'תקינות המערכת' : 'System Health'}</Text>
            {errorReports.length > 0 && (
              <View style={styles.alertsBadge}>
                <Text style={styles.alertsBadgeText}>{errorReports.length}</Text>
              </View>
            )}
          </View>
          {errorReports.length === 0 ? (
            <Text style={styles.emptyText}>{lang === 'he' ? 'אין תקלות פתוחות כרגע' : 'No open errors right now'}</Text>
          ) : (
            errorReports.map((r) => (
              <View key={r.id} style={styles.alertItem}>
                <Text style={{ fontSize: 16 }}>{ERROR_KIND_ICON[r.kind]}</Text>
                <View style={{ flex: 1 }}>
                  <View style={styles.alertRow}>
                    <Text style={styles.alertName} numberOfLines={1}>
                      {r.platform === 'web' ? 'Web' : 'Mobile'}{r.count > 1 ? ` ×${r.count}` : ''}
                    </Text>
                    <Pressable accessibilityRole="button" onPress={() => resolveErrorReport(r.id)} disabled={resolvingErrorId === r.id}>
                      <Text style={styles.resolveLink}>
                        {resolvingErrorId === r.id ? '…' : lang === 'he' ? 'סמן כטופל' : 'Resolve'}
                      </Text>
                    </Pressable>
                  </View>
                  <Text style={styles.alertDetail} numberOfLines={2}>{r.message}</Text>
                  {r.route && <Text style={styles.alertDetail} numberOfLines={1}>{r.route}</Text>}
                </View>
              </View>
            ))
          )}
        </View>

        <BackgroundHealthCard lang={lang} />

        <RecoveryStatusCard lang={lang} />

      </ScrollView>

      <MaintenanceModal
        visible={maintenanceModal}
        setVisible={setMaintenanceModal}
        lang={lang}
        currentStatus={maintenanceStatus}
        onDeactivate={deactivateMaintenance}
        deactivating={deactivatingMaintenance}
        title={maintenanceTitle}
        setTitle={setMaintenanceTitle}
        warnDays={warnDays}
        setWarnDays={setWarnDays}
        warnHours={warnHours}
        setWarnHours={setWarnHours}
        warnMinutes={warnMinutes}
        setWarnMinutes={setWarnMinutes}
        durDays={durDays}
        setDurDays={setDurDays}
        durHours={durHours}
        setDurHours={setDurHours}
        durMinutes={durMinutes}
        setDurMinutes={setDurMinutes}
        broadcastEnabled={broadcastEnabled}
        setBroadcastEnabled={setBroadcastEnabled}
        blockedRoles={blockedRoles}
        setBlockedRoles={setBlockedRoles}
        onSave={saveMaintenance}
        saving={savingMaintenance}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ap.surface },
  loadingRoot: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: ap.surface },
  scrollContent: { padding: 16, gap: 12 },
  wideTile: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  wideTileLabel: { fontSize: 13, fontWeight: '500', color: ap.onSurfaceVariant, marginBottom: 4 },
  wideTileValue: { fontSize: 28, fontWeight: '700', color: ap.primary },
  wideTileIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: ap.secondaryContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statsRow: { flexDirection: 'row', gap: 12 },
  card: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
    padding: 16,
    gap: 8,
  },
  cardTitle: { fontSize: 13, fontWeight: '600', color: ap.onSurfaceVariant },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  toggleLabel: { fontSize: 14, color: ap.onSurface },
  toggleSubLabel: { fontSize: 12, color: ap.onSurfaceVariant, marginTop: 2 },
  alertsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  alertsBadge: { backgroundColor: ap.errorContainer, borderRadius: 4, paddingHorizontal: 8, paddingVertical: 2 },
  alertsBadgeText: { color: ap.error, fontSize: 11, fontWeight: '700' },
  emptyText: { fontSize: 13, color: ap.onSurfaceVariant },
  alertItem: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: ap.surfaceVariant,
  },
  alertRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  alertName: { fontSize: 13, fontWeight: '600', color: ap.onSurface, flexShrink: 1 },
  alertTime: { fontSize: 11, color: ap.onSurfaceVariant },
  alertDetail: { fontSize: 12, color: ap.onSurfaceVariant, marginTop: 2 },
  resolveLink: { fontSize: 12, fontWeight: '600', color: ap.primary },
});
