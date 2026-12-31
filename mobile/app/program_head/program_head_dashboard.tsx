// app/program_head/dashboard.tsx
// Dashboard for ראש תוכנית תואר שני (Master's Program Head).
// Scope: one faculty / program. Shows students in their program,
// pending faculty-level approvals, template management, supervisor load.

import SupervisorsOverviewSection from '@/components/SupervisorsOverviewSection';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, Alert, RefreshControl,
  TextInput, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { auth } from '../../src/firebase/firebase';
import { apiClient } from '@/src/api/apiClient';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { TopBar, getFacultyColor } from '../../components/shared';
import { t, tx } from '../../components/i18n';
import { ProgramHeadDashboardStyles } from '../../constants/styles';
import { ap } from '../../constants/theme';
import { ExceptionalActionQueue } from '@/components/ExceptionalActionQueue';
import { PendingSignoffsWidget } from '@/components/PendingSignoffsWidget';
import { TrackChangeControl } from '@/components/TrackChangeControl';
import NumberDetailsModal from '@/components/NumberDetailsModal';
import { programCardRows, type ProgramCard } from '@/utils/programCardRows';
import DataTable, { Cell } from '@/components/ui/DataTable';
import ManagedStaffSection, { type ManagedStaffRecord } from '@/components/ManagedStaffSection';
import { DELEGATE_MANAGEABLE_ROLES } from '@/firebase/roles';
import ChatbotFab from '@/components/ChatbotFab';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import {
  STUDENTS_TAB_FIELD_GUIDE, STUDENTS_TAB_GUIDE_KEY,
  APPROVALS_TAB_FIELD_GUIDE, APPROVALS_TAB_GUIDE_KEY,
  SUPERVISORS_TAB_FIELD_GUIDE, SUPERVISORS_TAB_GUIDE_KEY,
  STAFF_TAB_FIELD_GUIDE, STAFF_TAB_GUIDE_KEY,
} from '@/constants/programHeadFieldGuide';
import { useDashboardTab } from '@/hooks/useDashboardParams';
import { useScreenLang } from '@/hooks/useScreenLang';

// ─── Types ────────────────────────────────────────────────────────────────────

interface StudentRow {
  uid:              string;
  projectId:        string;
  studentName:      string;
  titleHe?:         string;
  titleEn?:         string;
  trackType:        'thesis' | 'masters_project';
  supervisorName:   string;
  currentMilestone: string;
  currentMilestoneHe?: string;
  primaryStatus:    string;
  subStatus:        string;
  daysInStage:      number;
  daysInProject?:   number | null;
  deadline:         string | null;
  isOverdue:        boolean;
  facultyId:        string;
}

interface PendingApproval {
  id:          string;
  type:        string;
  studentName: string;
  description: string;
  submittedAt: string;
}

interface SupervisorLoad {
  supervisorName:  string;
  supervisorEmail: string;
  activeStudents:  number;
}

interface DashboardData {
  headName:         string;
  facultyId:        string;
  students:         StudentRow[];
  pendingApprovals: PendingApproval[];
  supervisorLoads:  SupervisorLoad[];
  stats: {
    totalStudents:  number;
    activeStudents: number;
    overdueCount:   number;
    pendingCount:   number;
  };
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ProgramHeadDashboard() {
  const router              = useRouter();
  const [lang, setLang]     = useScreenLang();
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData]             = useState<DashboardData | null>(null);
  // Lets a notification's "Go to dashboard" deep-link land on a specific tab
  // (?tab=...) instead of always opening on Students — same convention the
  // web dashboard already supports.
  // No "My Projects" tab — supervisor content stays in the supervisor
  // portal; a program_head who also supervises switches roles to reach it.
  type ProgramHeadTab = 'students' | 'approvals' | 'supervisors' | 'staff';
  const PROGRAM_HEAD_TABS: ProgramHeadTab[] = ['students', 'approvals', 'supervisors', 'staff'];
  const [activeTab, setActiveTab] = useDashboardTab(PROGRAM_HEAD_TABS, 'students');
  // The number card whose list is open.
  const [openCard, setOpenCard] = useState<ProgramCard | null>(null);
  // Own-faculty staff this role can now manage directly (see
  // server/src/config/permissionScopes.ts's DELEGATE_ADMIN_ROLES) — a
  // separate endpoint from the read-only dashboard data above, since
  // program_head never had a user-listing endpoint of any kind before this.
  const [staff, setStaff] = useState<ManagedStaffRecord[]>([]);

  // Filters
  const [searchText, setSearchText]         = useState('');
  const [filterOverdue, setFilterOverdue]   = useState(false);
  const [filterTrack, setFilterTrack]       = useState<'all' | 'thesis' | 'masters_project'>('all');

  // Approvals tab — same approve/reject pattern as grad_school_head's own
  // dashboard. Server-side, program_head is now allowed onto the same
  // first-tier examiner-recommendation/template-proposal approval endpoints
  // coordinator/faculty_admin already use — this dashboard's own
  // pendingApprovals only ever contains 'examiners' and 'template' items
  // (programHeadController.ts), so those are the only two types handled.
  // Examiner rejection needs no reason (same endpoint web/coordinator use
  // with none); template rejection does (rejectTemplateProposal 400s
  // without one).
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [templateRejectTargetId, setTemplateRejectTargetId] = useState<string | null>(null);
  const [templateRejectReason, setTemplateRejectReason] = useState('');

  const uid = auth.currentUser?.uid;

  // ── Fetch ──────────────────────────────────────────────────────────────────
  // `silent`: a background live refresh — a transient network blip shouldn't
  // pop an alert over whatever the user is doing.
  const fetchData = useCallback(async (silent = false) => {
    try {
      const res = await apiClient.get(`/api/program-head/${uid}/dashboard`);
      setData(res.data);
    } catch (e: any) {
      if (!silent) Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [uid, lang]);

  const fetchStaff = useCallback(async () => {
    try {
      const res = await apiClient.get('/api/admin/staff');
      setStaff(res.data.staff ?? []);
    } catch (e) {
      // Non-fatal — the Staff tab just shows an empty list if this fails.
    }
  }, []);

  useEffect(() => {
    fetchData(); fetchStaff();
  }, [fetchData, fetchStaff]);
  const onRefresh = () => { setRefreshing(true); fetchData(); fetchStaff(); };
  useLiveRefresh(() => fetchData(true));

  // See server/src/controllers/coordinatorController.ts's
  // approveExaminerRecommendation/rejectExaminerRecommendation.
  const handleApproveExaminers = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.post(`/api/coordinator/examiner-recommendations/${item.id}/approve`);
      await fetchData();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'אישור רשימת הבוחנים נכשל' : 'Failed to approve the examiner list'),
      );
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectExaminers = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.post(`/api/coordinator/examiner-recommendations/${item.id}/reject`);
      await fetchData();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'דחיית רשימת הבוחנים נכשלה' : 'Failed to reject the examiner list'),
      );
    } finally {
      setApprovingId(null);
    }
  };

  // See server/src/controllers/facultyTemplateController.ts's
  // approveTemplateProposal/rejectTemplateProposal.
  const handleApproveTemplate = async (item: PendingApproval) => {
    setApprovingId(item.id);
    try {
      await apiClient.post(`/api/faculty-templates/proposals/${item.id}/approve`);
      await fetchData();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'אישור התבנית נכשל' : 'Failed to approve the template'),
      );
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectTemplate = async (item: PendingApproval) => {
    if (!templateRejectReason.trim()) return;
    setApprovingId(item.id);
    try {
      await apiClient.post(`/api/faculty-templates/proposals/${item.id}/reject`, { reason: templateRejectReason.trim() });
      setTemplateRejectTargetId(null);
      setTemplateRejectReason('');
      await fetchData();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'דחיית התבנית נכשלה' : 'Failed to reject the template'),
      );
    } finally {
      setApprovingId(null);
    }
  };

  // ── Filter students ────────────────────────────────────────────────────────
  const filteredStudents = (data?.students ?? []).filter(s => {
    const q = searchText.toLowerCase();
    const matchesSearch =
      !q ||
      s.studentName.toLowerCase().includes(q) ||
      s.supervisorName.toLowerCase().includes(q) ||
      s.currentMilestone.toLowerCase().includes(q) ||
      (s.currentMilestoneHe ?? '').toLowerCase().includes(q);
    const matchesOverdue = !filterOverdue || s.isOverdue;
    const matchesTrack   = filterTrack === 'all' || s.trackType === filterTrack;
    return matchesSearch && matchesOverdue && matchesTrack;
  });

  if (loading) {
    return (
      <View style={s.centered}>
        <ActivityIndicator size="large" color="#0EA5E9" />
      </View>
    );
  }

  const fc = getFacultyColor(data?.facultyId ?? 'default');

  return (
    <SafeAreaView style={s.root}>
      <TopBar
        name={data?.headName ?? ''}
        role="program_head"
        lang={lang}
        isRtl={lang === 'he'}
        onToggleLang={() => setLang(l => l === 'he' ? 'en' : 'he')}
        isHome
        tabBadges={{ approvals: data?.pendingApprovals.length ?? 0 }}
      />

      {/* Stats strip */}
      <View style={s.statsStrip}>
        {[
          { label: lang === 'he' ? 'סה"כ' : 'Total',     value: data?.stats.totalStudents  ?? 0, color: '#0EA5E9', card: 'total' as const },
          { label: lang === 'he' ? 'פעילים' : 'Active',   value: data?.stats.activeStudents ?? 0, color: '#10B981', card: 'active' as const },
          { label: lang === 'he' ? 'באיחור' : 'Overdue',  value: data?.stats.overdueCount   ?? 0, color: '#EF4444', card: 'overdue' as const },
          { label: lang === 'he' ? 'ממתינים' : 'Pending', value: data?.stats.pendingCount   ?? 0, color: '#F59E0B', card: 'approvals' as const },
        ].map(st => (
          <Pressable key={st.label} style={s.statCard} onPress={() => (st.card === 'approvals' ? setActiveTab('approvals') : setOpenCard(st.card))} accessibilityRole="button" accessibilityLabel={`${st.label}: ${st.value}`}>
            <Text style={[s.statValue, { color: st.color }]}>{st.value}</Text>
            <Text style={s.statLabel}>{st.label}</Text>
          </Pressable>
        ))}
      </View>
      {openCard && (
        <NumberDetailsModal
          title={openCard === 'total' ? (lang === 'he' ? 'סה"כ' : 'Total') : openCard === 'active' ? (lang === 'he' ? 'פעילים' : 'Active') : (lang === 'he' ? 'באיחור' : 'Overdue')}
          rows={programCardRows(data?.students ?? [], openCard, lang)}
          extraLabel={lang === 'he' ? 'תאריך יעד' : 'Due date'}
          lang={lang}
          onOpenStudent={(id) => { setOpenCard(null); router.push({ pathname: '/administrative_coordinator/students/[studentId]', params: { studentId: id, lang } } as any); }}
          onClose={() => setOpenCard(null)}
        />
      )}

      <ScrollView
        contentContainerStyle={s.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >

        {/* ── STUDENTS TAB ── */}
        {activeTab === 'students' && (
          <>
            <FieldGuideOverlay guideKey={STUDENTS_TAB_GUIDE_KEY} steps={STUDENTS_TAB_FIELD_GUIDE} />
            {/* Search + filters */}
            <TextInput accessibilityLabel={tx('searchPlaceholder', lang)}
              style={s.searchInput}
              value={searchText}
              onChangeText={setSearchText}
              placeholder={tx('searchPlaceholder', lang)}
              placeholderTextColor="#9CA3AF"
              textAlign={lang === 'he' ? 'right' : 'left'}
            />
            <View style={s.filterRow}>
              {/* Track filter */}
              {(['all', 'thesis', 'masters_project'] as const).map(track => (
                <Pressable
                  key={track}
                  style={[s.filterChip, filterTrack === track && { backgroundColor: fc.primary }]}
                  onPress={() => setFilterTrack(track)}
                  accessibilityRole="button"
                >
                  <Text style={[s.filterChipText, filterTrack === track && { color: '#fff' }]}>
                    {track === 'all'
                      ? tx('all', lang)
                      : track === 'thesis'
                        ? tx('trackThesis', lang)
                        : tx('trackMastersProject', lang)}
                  </Text>
                </Pressable>
              ))}
              {/* Overdue toggle */}
              <Pressable
                style={[s.filterChip, filterOverdue && { backgroundColor: '#EF4444' }]}
                onPress={() => setFilterOverdue(v => !v)}
                accessibilityRole="button"
              >
                <Text style={[s.filterChipText, filterOverdue && { color: '#fff' }]}>
                  ⚠️ {lang === 'he' ? 'באיחור' : 'Overdue'}
                </Text>
              </Pressable>
            </View>

            {filteredStudents.length === 0 ? (
              <EmptyState emoji="🎓" text={lang === 'he' ? 'אין סטודנטים להצגה' : 'No students to show'} />
            ) : (
              <DataTable<StudentRow>
                isRtl={lang === 'he'}
                rows={filteredStudents}
                keyOf={st => `${st.projectId}-${st.uid}`}
                // Anywhere on the row opens the student's personal page.
                onRowPress={st =>
                  router.push({ pathname: '/administrative_coordinator/students/[studentId]', params: { studentId: st.uid, lang } } as any)
                }
                columns={[
                  { key: 'name', title: lang === 'he' ? 'שם הסטודנט' : 'Student name', width: 130, render: st => <Cell isRtl={lang === 'he'} bold>{st.studentName}</Cell> },
                  { key: 'status', title: lang === 'he' ? 'מצב' : 'Status', width: 90, render: st => (
                    st.isOverdue
                      ? <Text style={{ fontSize: 12, fontWeight: '700', color: '#DC2626', textAlign: lang === 'he' ? 'right' : 'left' }}>⚠️ {tx('overdue', lang)}</Text>
                      : <Cell isRtl={lang === 'he'} muted>{lang === 'he' ? 'בזמן' : 'On time'}</Cell>
                  ) },
                  { key: 'stage', title: lang === 'he' ? 'שלב נוכחי' : 'Current stage', width: 140, render: st => <Cell isRtl={lang === 'he'}>{(lang === 'he' && st.currentMilestoneHe) || st.currentMilestone || '—'}</Cell> },
                  { key: 'days', title: lang === 'he' ? 'ימים בשלב' : 'Days in stage', width: 80, render: st => <Cell isRtl={lang === 'he'}>{st.daysInStage}</Cell> },
                  { key: 'daysThesis', title: lang === 'he' ? 'ימים בתזה' : 'Days in thesis', width: 80, render: st => <Cell isRtl={lang === 'he'}>{st.daysInProject ?? '—'}</Cell> },
                  { key: 'deadline', title: tx('deadline', lang), width: 100, render: st => <Cell isRtl={lang === 'he'}>{st.deadline ? new Date(st.deadline).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB') : '—'}</Cell> },
                  { key: 'supervisor', title: lang === 'he' ? 'מנחה' : 'Supervisor', width: 130, render: st => <Cell isRtl={lang === 'he'}>{st.supervisorName}</Cell> },
                  { key: 'track', title: lang === 'he' ? 'מסלול' : 'Track', width: 100, render: st => <Cell isRtl={lang === 'he'}>{st.trackType === 'thesis' ? tx('trackThesis', lang) : tx('trackMastersProject', lang)}</Cell> },
                  { key: 'actions', title: lang === 'he' ? 'פעולות' : 'Actions', width: 130, render: st => <TrackChangeControl projectId={st.projectId} lang={lang} /> },
                ]}
              />
            )}
          </>
        )}

        {/* ── APPROVALS TAB ── */}
        {activeTab === 'approvals' && (
          <>
            <FieldGuideOverlay guideKey={APPROVALS_TAB_GUIDE_KEY} steps={APPROVALS_TAB_FIELD_GUIDE} />
            <PendingSignoffsWidget lang={lang} showEmptyState />
            <ExceptionalActionQueue lang={lang} />
            {(data?.pendingApprovals.length ?? 0) === 0 ? (
              <EmptyState emoji="✅" text={lang === 'he' ? 'אין פריטים ממתינים' : 'Nothing pending'} />
            ) : (
              data!.pendingApprovals.map(item => (
                <View key={item.id} style={[s.card, { borderLeftColor: '#F59E0B' }]}>
                  <Text style={s.cardTitle}>{item.studentName}</Text>
                  <Text style={[s.cardSub, { fontWeight: '600', color: '#92400E' }]}>
                    {item.type === 'examiners'
                      ? (lang === 'he' ? 'אישור בוחנים' : 'Examiner Approval')
                      : item.type === 'template'
                        ? (lang === 'he' ? 'אישור תבנית פקולטית' : 'Faculty Template')
                        : item.type}
                  </Text>
                  <Text style={s.cardSub}>{item.description}</Text>
                  <Text style={s.cardDate}>{item.submittedAt}</Text>
                  {item.type === 'examiners' ? (
                    <View style={s.actionRow}>
                      <Pressable
                        style={s.btnReturn}
                        onPress={() => handleRejectExaminers(item)}
                        disabled={approvingId === item.id}
                        accessibilityRole="button"
                      >
                        <Text style={s.btnReturnText}>{lang === 'he' ? 'דחה' : 'Reject'}</Text>
                      </Pressable>
                      <Pressable
                        style={[s.btnApprove, approvingId === item.id && { opacity: 0.6 }]}
                        onPress={() => handleApproveExaminers(item)}
                        disabled={approvingId === item.id}
                        accessibilityRole="button"
                      >
                        <Text style={s.btnApproveText}>
                          {approvingId === item.id ? (lang === 'he' ? 'מאשר...' : 'Approving...') : `✅ ${lang === 'he' ? 'אשר' : 'Approve'}`}
                        </Text>
                      </Pressable>
                    </View>
                  ) : item.type === 'template' ? (
                    templateRejectTargetId === item.id ? (
                      <View style={{ marginTop: 10 }}>
                        <TextInput accessibilityLabel={lang === 'he' ? 'סיבת הדחייה (חובה)' : 'Rejection reason (required)'}
                          value={templateRejectReason}
                          onChangeText={setTemplateRejectReason}
                          placeholder={lang === 'he' ? 'סיבת הדחייה (חובה)' : 'Rejection reason (required)'}
                          multiline
                          style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 8, minHeight: 50, fontSize: 13, textAlignVertical: 'top' }}
                        />
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                          <Pressable
                            style={[s.btnReturn, { flex: 1, backgroundColor: templateRejectReason.trim() ? '#EF4444' : '#FCA5A5' }]}
                            onPress={() => handleRejectTemplate(item)}
                            disabled={!templateRejectReason.trim() || approvingId === item.id}
                            accessibilityRole="button"
                          >
                            <Text style={[s.btnReturnText, { color: '#fff' }]}>
                              {lang === 'he' ? 'שלח דחייה' : 'Submit rejection'}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[s.btnReturn, { flex: 1 }]}
                            onPress={() => { setTemplateRejectTargetId(null); setTemplateRejectReason(''); }}
                            accessibilityRole="button"
                          >
                            <Text style={s.btnReturnText}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <View style={s.actionRow}>
                        <Pressable
                          style={s.btnReturn}
                          onPress={() => setTemplateRejectTargetId(item.id)}
                          disabled={approvingId === item.id}
                          accessibilityRole="button"
                        >
                          <Text style={s.btnReturnText}>{lang === 'he' ? 'דחה' : 'Reject'}</Text>
                        </Pressable>
                        <Pressable
                          style={[s.btnApprove, approvingId === item.id && { opacity: 0.6 }]}
                          onPress={() => handleApproveTemplate(item)}
                          disabled={approvingId === item.id}
                          accessibilityRole="button"
                        >
                          <Text style={s.btnApproveText}>
                            {approvingId === item.id ? (lang === 'he' ? 'מאשר...' : 'Approving...') : `✅ ${lang === 'he' ? 'אשר' : 'Approve'}`}
                          </Text>
                        </Pressable>
                      </View>
                    )
                  ) : null}
                </View>
              ))
            )}
          </>
        )}

        {/* ── SUPERVISORS TAB ── */}
        {activeTab === 'supervisors' && (
          <>
            <FieldGuideOverlay guideKey={SUPERVISORS_TAB_GUIDE_KEY} steps={SUPERVISORS_TAB_FIELD_GUIDE} />
            <SupervisorsOverviewSection lang={lang} isRtl={lang === 'he'} />
          </>
        )}

        {/* ── STAFF TAB ── */}
        {activeTab === 'staff' && (
          <>
            <FieldGuideOverlay guideKey={STAFF_TAB_GUIDE_KEY} steps={STAFF_TAB_FIELD_GUIDE} />
            <ManagedStaffSection
              staff={staff}
              onRefresh={fetchStaff}
              scope={{ selectableRoles: DELEGATE_MANAGEABLE_ROLES, lockedFacultyId: data?.facultyId }}
              lang={lang}
              isRtl={lang === 'he'}
            />
          </>
        )}

        <View style={{ height: 60 }} />
      </ScrollView>

      <ChatbotFab lang={lang} corner="bottom-left" />
    </SafeAreaView>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────
function EmptyState({ emoji, text }: { emoji: string; text: string }) {
  return (
    <View style={s.empty}>
      <Text style={s.emptyEmoji}>{emoji}</Text>
      <Text style={s.emptyText}>{text}</Text>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = ProgramHeadDashboardStyles;