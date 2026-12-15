// app/committees.tsx
// Mobile counterpart of web's app/committees/page.tsx (+ its
// CommitteeReviewModal / ChairDecisionModal). Top-level screen like
// relay-tasks.tsx — a committee member can hold any staff role, so it isn't
// nested under one role's folder. Reached from TopBar's "Committees" menu
// entry (coordinator-and-above, or a substituted supervisor — see
// components/roleMenu.ts)
// and from committee notification taps (notifications.tsx's
// TARGET_SCREEN_ROUTE). A system_admin also gets the "All Committees"
// section with New Committee / Edit (EditCommitteeModal below, mirroring
// web's EditCommitteeModal); a chairman can edit their own committee.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ActivityIndicator, Pressable, ScrollView, RefreshControl, Modal, TextInput, Linking, KeyboardAvoidingView, Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import {
  apiClient,
  type CommitteeRecord, type CommitteePendingReview, type ChairDecisionPendingReview,
  type CommitteeReviewDetail, type DecisionRecipientCandidate,
} from '@/src/api/apiClient';
import { auth } from '@/src/firebase/firebase';
import { useActiveRole } from '@/contexts/ActiveRoleContext';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { facultyLabel, type FacultyId, type Lang } from '@/components/i18n';
import { TopBar } from '@/components/shared';
import { majorsForFaculty, degreeLevelsForMajor, DEGREE_LEVELS, type DegreeLevel } from '@/constants/permissions';
import { VALID_FACULTY_IDS } from '@/firebase/roles';
import { useScreenLang } from '@/hooks/useScreenLang';

const C = {
  bg: '#F7F8FA', card: '#fff', line: '#E5E7EB', ink: '#1A1F36', muted: '#6B7280', faint: '#8899BB',
  primary: '#6E5A99', primaryBg: '#EFEBF6', success: '#10B981', successBg: '#ECFDF5', danger: '#EF4444', dangerBg: '#FEF2F2',
};

const RECIPIENT_ROLE_LABEL: Record<DecisionRecipientCandidate['role'], { he: string; en: string }> = {
  supervisor: { he: 'מנחה', en: 'Supervisor' },
  secondary_supervisor: { he: 'מנחה משני', en: 'Secondary Supervisor' },
  coordinator: { he: 'רכז', en: 'Coordinator' },
  administrative_secretary: { he: 'רכזת אדמיניסטרטיבית', en: 'Administrative Coordinator' },
  program_head: { he: 'ראש תוכנית', en: 'Program Head' },
};

const errMsg = (e: any, fallback: string) => e?.response?.data?.message || fallback;

export default function CommitteesScreen() {
  const { roles, activeRole } = useActiveRole();
  const [userName, setUserName] = useState('');
  useEffect(() => {
    apiClient.get('/api/users/profile').then((res) => setUserName(res.data?.displayName || '')).catch(() => {});
  }, []);
  const isSystemAdmin = roles.includes('system_admin');
  const [lang, setLang] = useScreenLang();
  const isRtl = lang === 'he';
  const L = (he: string, en: string) => (lang === 'he' ? he : en);
  const align = { textAlign: isRtl ? 'right' : 'left' } as const;
  const row = isRtl ? 'row-reverse' : 'row';
  const uid = auth.currentUser?.uid;

  const [myCommittees, setMyCommittees] = useState<CommitteeRecord[]>([]);
  const [pendingReviews, setPendingReviews] = useState<CommitteePendingReview[]>([]);
  const [chairDecisions, setChairDecisions] = useState<ChairDecisionPendingReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<ChairDecisionPendingReview | null>(null);
  const [allCommittees, setAllCommittees] = useState<CommitteeRecord[]>([]);
  const [creatingCommittee, setCreatingCommittee] = useState(false);
  const [editingCommittee, setEditingCommittee] = useState<CommitteeRecord | null>(null);

  const load = useCallback(async () => {
    try {
      const [mine, reviews, chair] = await Promise.all([
        apiClient.getMyCommittees(),
        apiClient.getMyPendingCommitteeReviews({ includeVoted: true }),
        apiClient.getMyPendingChairDecisions(),
      ]);
      setMyCommittees(mine.committees);
      setPendingReviews(reviews.reviews);
      setChairDecisions(chair.reviews);
      if (isSystemAdmin) {
        const all = await apiClient.listCommittees();
        setAllCommittees(all.committees);
      }
      setLoadError('');
    } catch (e) {
      setLoadError(errMsg(e, lang === 'he' ? 'הטעינה נכשלה' : 'Failed to load'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [lang, isSystemAdmin]);

  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);

  // ?milestoneId=… (the supervisor dashboard's Quick Tasks committee row)
  // opens that review directly, once, after the list has loaded.
  // ?chairMilestoneId=… (coordinator home's "Committee Chair Decision"
  // Urgent Actions row) opens the chair's decision form instead.
  const { milestoneId: deepLinkMilestoneId, chairMilestoneId: deepLinkChairId } = useLocalSearchParams<{ milestoneId?: string; chairMilestoneId?: string }>();
  const deepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (loading || deepLinkHandledRef.current) return;
    deepLinkHandledRef.current = true;
    const chair = typeof deepLinkChairId === 'string' ? chairDecisions.find((r) => r.milestoneId === deepLinkChairId) : undefined;
    if (chair) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot deep link, waits on the async list load
      setDeciding(chair);
    } else if (typeof deepLinkMilestoneId === 'string' && pendingReviews.some((r) => r.milestoneId === deepLinkMilestoneId && !r.alreadyVoted)) {
      setReviewingId(deepLinkMilestoneId);
    }
  }, [loading, pendingReviews, chairDecisions, deepLinkMilestoneId, deepLinkChairId]);

  // Votes already cast stay visible (separately) until the chair decides —
  // otherwise a member's item just vanishes after voting.
  const awaitingMyAction = pendingReviews.filter((r) => !r.alreadyVoted);
  const votedAwaitingChair = pendingReviews.filter((r) => r.alreadyVoted);

  const committeeLabel = (c: CommitteeRecord) =>
    `${facultyLabel(c.facultyId as FacultyId, lang)} · ${majorsForFaculty(c.facultyId).find((m) => m.slug === c.major)?.label[lang] ?? c.major} · ${
      DEGREE_LEVELS.find((d) => d.key === c.degreeLevel)?.label[lang] ?? c.degreeLevel
    } · ${c.type === 'thesis' ? L('תזה', 'Thesis') : L('פרויקט גמר', 'Final Project')}`;

  const card = { backgroundColor: C.card, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: C.line } as const;
  const sectionTitle = { fontSize: 15, fontWeight: '700' as const, color: C.ink, marginBottom: 8, marginTop: 18, ...align };
  const empty = { fontSize: 13, color: C.faint, ...align };
  const pill = { marginTop: 10, backgroundColor: C.primary, borderRadius: 20, paddingVertical: 8, alignItems: 'center' as const };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
      <TopBar
        name={userName}
        role={activeRole ?? 'supervisor'}
        lang={lang}
        isRtl={isRtl}
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
      />

      <Text style={{ fontSize: 20, fontWeight: '700', color: C.ink, marginHorizontal: 16, marginTop: 8, ...align }}>{L('ועדות', 'Committees')}</Text>
      <Text style={{ fontSize: 13, color: C.muted, marginHorizontal: 16, marginTop: 2, ...align }}>
        {L('ועדות תזה ופרויקט גמר', 'Thesis and final-project review committees')}
      </Text>

      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={C.primary} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingTop: 0 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        >
          {!!loadError && (
            <Text accessibilityRole="alert" style={{ marginTop: 12, backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, ...align }}>{loadError}</Text>
          )}

          {isSystemAdmin && (
            <>
              <View style={{ flexDirection: row, alignItems: 'center', justifyContent: 'space-between', marginTop: 18, marginBottom: 8 }}>
                <Text style={{ fontSize: 15, fontWeight: '700', color: C.ink }}>{L('כל הוועדות (מנהל מערכת)', 'All Committees (system admin)')}</Text>
                <Pressable
                  onPress={() => setCreatingCommittee(true)}
                  accessibilityRole="button"
                  style={{ backgroundColor: C.primary, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7 }}
                >
                  <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>＋ {L('ועדה חדשה', 'New Committee')}</Text>
                </Pressable>
              </View>
              {allCommittees.length === 0 ? (
                <Text style={empty}>{L('אין ועדות עדיין', 'No committees yet')}</Text>
              ) : (
                <View style={{ gap: 10 }}>
                  {allCommittees.map((c) => (
                    <View key={c.id} style={card}>
                      <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: C.ink, flexShrink: 1, ...align }}>{committeeLabel(c)}</Text>
                        <Pressable onPress={() => setEditingCommittee(c)} accessibilityRole="button" hitSlop={8}>
                          <Text style={{ fontSize: 13, fontWeight: '600', color: C.primary }}>✏️ {L('עריכה', 'Edit')}</Text>
                        </Pressable>
                      </View>
                      {(c.members ?? []).length === 0 ? (
                        <Text style={{ fontSize: 12, color: C.muted, marginTop: 4, ...align }}>{L('אין חברים', 'No members')}</Text>
                      ) : (
                        (c.members ?? []).map((m) => (
                          <Text key={m.id} style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>
                            {m.displayName || m.email || m.id}
                            {m.id === c.chairmanId ? L(' (יו"ר)', ' (Chairman)') : ''}
                          </Text>
                        ))
                      )}
                      {!c.chairmanId && <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>{L('אין יו"ר', 'No chairman set')}</Text>}
                    </View>
                  ))}
                </View>
              )}
            </>
          )}

          <Text style={sectionTitle}>{L('בדיקות ממתינות', 'Pending Reviews')}</Text>
          {awaitingMyAction.length === 0 ? (
            <Text style={empty}>{L('✅ אין הגשות הממתינות לבדיקתך', '✅ No submissions awaiting your review')}</Text>
          ) : (
            <View style={{ gap: 10 }}>
              {awaitingMyAction.map((r) => (
                <View key={r.milestoneId} style={card}>
                  <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text style={{ fontSize: 15, fontWeight: '600', color: C.ink, flexShrink: 1, ...align }}>
                      {lang === 'he' ? r.projectTitleHe : r.projectTitleEn}
                    </Text>
                    {r.isChairman && (
                      <Text style={{ fontSize: 11, fontWeight: '700', color: C.primary, backgroundColor: C.primaryBg, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 }}>
                        {L('יו"ר', 'Chair')}
                      </Text>
                    )}
                  </View>
                  <Text style={{ fontSize: 12, color: C.muted, marginTop: 4, ...align }}>
                    {L(`${r.voteCount}/${r.memberCount} הצביעו`, `${r.voteCount}/${r.memberCount} voted`)}
                  </Text>
                  <Pressable style={pill} onPress={() => setReviewingId(r.milestoneId)} accessibilityRole="button">
                    <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>{L('בדיקה', 'Review')}</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          {votedAwaitingChair.length > 0 && (
            <>
              <Text style={sectionTitle}>{L('הצבעת — ממתין להחלטת היו"ר', 'You voted — awaiting the chair')}</Text>
              <View style={{ gap: 10 }}>
                {votedAwaitingChair.map((r) => (
                  <View key={r.milestoneId} style={[card, { backgroundColor: C.bg }]}>
                    <Text style={{ fontSize: 15, fontWeight: '600', color: C.ink, ...align }}>
                      {lang === 'he' ? r.projectTitleHe : r.projectTitleEn}
                    </Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 4, ...align }}>
                      {r.myVote === 'reject' ? L('❌ הצבעת: דחייה', '❌ Your vote: reject') : L('✅ הצבעת: אישור', '✅ Your vote: approve')}
                      {' · '}
                      {L(`${r.voteCount}/${r.memberCount} הצביעו`, `${r.voteCount}/${r.memberCount} voted`)}
                    </Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>
                      ⏳ {L(`ממתין להחלטת היו"ר${r.chairmanName ? `: ${r.chairmanName}` : ''}`, `Waiting for the chair's decision${r.chairmanName ? `: ${r.chairmanName}` : ''}`)}
                    </Text>
                    <Pressable
                      style={[pill, { backgroundColor: C.card, borderWidth: 1, borderColor: C.line }]}
                      onPress={() => setReviewingId(r.milestoneId)}
                      accessibilityRole="button"
                    >
                      <Text style={{ color: C.ink, fontWeight: '600', fontSize: 13 }}>{L('צפייה / שינוי הצבעה', 'View / change vote')}</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            </>
          )}

          {chairDecisions.length > 0 && (
            <>
              <Text style={sectionTitle}>{L('החלטות יו"ר ממתינות', 'Pending chair decisions')}</Text>
              <View style={{ gap: 10 }}>
                {chairDecisions.map((r) => (
                  <View key={r.milestoneId} style={card}>
                    <Text style={{ fontSize: 15, fontWeight: '600', color: C.ink, ...align }}>{lang === 'he' ? r.nameHe : r.nameEn}</Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</Text>
                    {r.studentNames.length > 0 && <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>👤 {r.studentNames.join(', ')}</Text>}
                    <Pressable style={pill} onPress={() => setDeciding(r)} accessibilityRole="button">
                      <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>{L('החלטה', 'Decide')}</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            </>
          )}

          <Text style={sectionTitle}>{L('הוועדות שלי', 'My Committees')}</Text>
          {myCommittees.length === 0 ? (
            <Text style={empty}>{L('אינך חבר/ה באף ועדה', "You're not a member of any committee")}</Text>
          ) : (
            <View style={{ gap: 10 }}>
              {myCommittees.map((c) => (
                <View key={c.id} style={card}>
                  <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <Text style={{ fontSize: 14, fontWeight: '600', color: C.ink, flexShrink: 1, ...align }}>{committeeLabel(c)}</Text>
                    {c.chairmanId === uid && (
                      <Pressable onPress={() => setEditingCommittee(c)} accessibilityRole="button" hitSlop={8}>
                        <Text style={{ fontSize: 13, fontWeight: '600', color: C.primary }}>✏️ {L('עריכה', 'Edit')}</Text>
                      </Pressable>
                    )}
                  </View>
                  <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>
                    {c.chairmanId === uid ? L('את/ה היו"ר', "You're the chairman") : L('חבר/ת ועדה', 'Committee member')}
                    {' · '}
                    {L(`${c.memberIds.length} חברים`, `${c.memberIds.length} members`)}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      )}

      {reviewingId && (
        <ReviewModal milestoneId={reviewingId} uid={uid} lang={lang} onClose={() => setReviewingId(null)} onActed={load} />
      )}
      {deciding && (
        <ChairDecisionModal review={deciding} lang={lang} onClose={() => setDeciding(null)} onActed={load} />
      )}
      {creatingCommittee && (
        <EditCommitteeModal lang={lang} isSystemAdmin={isSystemAdmin} existingCommittees={allCommittees} onClose={() => setCreatingCommittee(false)} onSaved={load} />
      )}
      {editingCommittee && (
        <EditCommitteeModal lang={lang} isSystemAdmin={isSystemAdmin} committee={editingCommittee} onClose={() => setEditingCommittee(null)} onSaved={load} />
      )}
    </SafeAreaView>
  );
}

// ─── Review: member vote, or the chairman's final decision ────────────────
function ReviewModal({ milestoneId, uid, lang, onClose, onActed }: {
  milestoneId: string; uid?: string; lang: Lang; onClose: () => void; onActed: () => void;
}) {
  const isRtl = lang === 'he';
  const L = (he: string, en: string) => (lang === 'he' ? he : en);
  const align = { textAlign: isRtl ? 'right' : 'left' } as const;
  const row = isRtl ? 'row-reverse' : 'row';

  const [detail, setDetail] = useState<CommitteeReviewDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<'approve' | 'reject' | ''>('');
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [recipients, setRecipients] = useState<{ enabled: boolean; candidates: DecisionRecipientCandidate[] } | null>(null);
  const [recipientId, setRecipientId] = useState('student');

  useEffect(() => {
    apiClient.getCommitteeReview(milestoneId)
      .then((res) => {
        setDetail(res);
        const mine = res.votes.find((v) => v.memberId === uid);
        if (mine && !res.isChairman) { setChoice(mine.vote); setComment(mine.comment); }
        if (res.isChairman) {
          apiClient.getCommitteeDecisionRecipients(milestoneId).then(setRecipients).catch(() => setRecipients({ enabled: false, candidates: [] }));
        }
      })
      .catch((e) => setError(errMsg(e, lang === 'he' ? 'הטעינה נכשלה' : 'Failed to load')))
      .finally(() => setLoading(false));
  }, [milestoneId, uid, lang]);

  const voterIds = detail ? detail.committee.memberIds.filter((id) => id !== detail.committee.chairmanId) : [];
  const missingVoterIds = detail ? voterIds.filter((id) => !detail.votes.some((v) => v.memberId === id)) : [];
  const nameOf = (id: string) => detail?.committee.memberNames[id] ?? id;

  const handleSave = async () => {
    if (!detail || !choice) return;
    if (choice === 'reject' && !comment.trim()) {
      setError(L('יש לפרט את סיבת הדחייה', 'A comment explaining the rejection is required'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (detail.isChairman) {
        await apiClient.submitCommitteeDecision(milestoneId, choice, comment.trim(), recipients?.enabled ? recipientId : undefined);
      } else {
        await apiClient.submitCommitteeVote(milestoneId, choice, comment.trim());
      }
      // Saved — close; the refetch drops it from the pending list.
      onActed();
      onClose();
    } catch (e) {
      setError(errMsg(e, detail.isChairman ? L('שמירת ההחלטה נכשלה', 'Failed to save the decision') : L('שמירת ההצבעה נכשלה', 'Failed to save your vote')));
    } finally {
      setSaving(false);
    }
  };

  const optionBtn = (value: 'approve' | 'reject', label: string) => {
    const active = choice === value;
    const ok = value === 'approve';
    return (
      <Pressable
        key={value}
        onPress={() => setChoice(value)}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        style={{
          flex: 1, borderRadius: 10, borderWidth: 1, paddingVertical: 10, alignItems: 'center',
          borderColor: active ? (ok ? C.success : C.danger) : C.line,
          backgroundColor: active ? (ok ? C.successBg : C.dangerBg) : C.card,
        }}
      >
        <Text style={{ fontWeight: '600', color: active ? (ok ? C.success : C.danger) : C.ink }}>{label}</Text>
      </Pressable>
    );
  };

  const disabled = !choice || saving || (!!detail?.isChairman && missingVoterIds.length > 0);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'center', padding: 16 }}>
            <Text style={{ fontSize: 18, fontWeight: '700', color: C.ink }}>{L('בדיקת ועדה', 'Committee Review')}</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={L('סגור', 'Close')} hitSlop={10}>
              <Text style={{ fontSize: 18, color: C.muted }}>✕</Text>
            </Pressable>
          </View>

          {loading ? (
            <ActivityIndicator style={{ marginTop: 24 }} color={C.primary} />
          ) : !detail ? (
            <Text accessibilityRole="alert" style={{ margin: 16, backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, ...align }}>{error}</Text>
          ) : (
            <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 0, gap: 14 }} keyboardShouldPersistTaps="handled">
              <View style={{ backgroundColor: C.card, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 12 }}>
                <Text style={{ fontWeight: '600', color: C.ink, ...align }}>{L('הערת הסטודנט', "Student's note")}</Text>
                <Text style={{ color: C.muted, marginTop: 4, ...align }}>{detail.submissionNote || L('אין הערה', 'No note')}</Text>
                {detail.fileUrls.length > 0 && (
                  <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
                    {detail.fileUrls.map((url, i) => (
                      <Pressable key={url} onPress={() => Linking.openURL(url)} accessibilityRole="link">
                        <Text style={{ color: '#2E86FF', textDecorationLine: 'underline', fontSize: 13 }}>📎 {L(`קובץ ${i + 1}`, `File ${i + 1}`)}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>

              <View>
                <Text style={{ fontWeight: '600', color: C.ink, marginBottom: 6, ...align }}>
                  {L(`דעות חברי הוועדה (${detail.votes.length}/${voterIds.length})`, `Committee opinions (${detail.votes.length}/${voterIds.length})`)}
                </Text>
                <View style={{ gap: 6 }}>
                  {voterIds.map((memberId) => {
                    const v = detail.votes.find((x) => x.memberId === memberId);
                    return (
                      <View key={memberId} style={{ flexDirection: row, justifyContent: 'space-between', gap: 8, backgroundColor: C.card, borderRadius: 8, padding: 10 }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontWeight: '600', color: C.ink, fontSize: 13, ...align }}>{nameOf(memberId)}</Text>
                          {!!v?.comment && <Text style={{ color: C.muted, fontSize: 12, marginTop: 2, ...align }}>{v.comment}</Text>}
                        </View>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: v ? (v.vote === 'approve' ? C.success : C.danger) : C.faint }}>
                          {v ? (v.vote === 'approve' ? L('✓ בעד', '✓ Approve') : L('✗ נגד', '✗ Reject')) : L('טרם הצביע', 'Not yet voted')}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                {!!detail.committee.chairmanId && (
                  <Text style={{ fontSize: 12, color: C.muted, marginTop: 6, ...align }}>
                    {L(`יו"ר: ${nameOf(detail.committee.chairmanId)} — קובע/ת את ההחלטה הסופית`, `Chair: ${nameOf(detail.committee.chairmanId)} — makes the final decision`)}
                  </Text>
                )}
              </View>

              <View style={{ backgroundColor: detail.isChairman ? C.primaryBg : C.card, borderRadius: 12, borderWidth: 1, borderColor: detail.isChairman ? C.primary : C.line, padding: 12 }}>
                <Text style={{ fontWeight: '700', color: detail.isChairman ? C.primary : C.ink, marginBottom: 8, ...align }}>
                  {detail.isChairman ? L('החלטה סופית (יו"ר)', 'Final Decision (Chairman)') : L('ההצבעה שלך', 'Your vote')}
                </Text>
                <View style={{ flexDirection: row, gap: 8 }}>
                  {detail.isChairman
                    ? [optionBtn('approve', L('✓ אישור', '✓ Approve')), optionBtn('reject', L('✗ דחייה', '✗ Reject'))]
                    : [optionBtn('approve', L('✓ בעד', '✓ Approve')), optionBtn('reject', L('✗ נגד', '✗ Reject'))]}
                </View>
                <TextInput accessibilityLabel={detail.isChairman ? L('נימוק ההחלטה (חובה בדחייה)', 'Reasoning (required if rejecting)') : L('הערה (חובה אם מצביעים נגד)', 'Comment (required if voting reject)')}
                  value={comment}
                  onChangeText={setComment}
                  multiline
                  placeholder={detail.isChairman ? L('נימוק ההחלטה (חובה בדחייה)', 'Reasoning (required if rejecting)') : L('הערה (חובה אם מצביעים נגד)', 'Comment (required if voting reject)')}
                  placeholderTextColor={C.faint}
                  style={{ marginTop: 8, minHeight: 64, borderWidth: 1, borderColor: C.line, borderRadius: 10, backgroundColor: '#fff', padding: 10, color: C.ink, textAlignVertical: 'top', ...align }}
                />

                {detail.isChairman && recipients?.enabled && (
                  <View style={{ marginTop: 10 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: C.primary, marginBottom: 6, ...align }}>{L('העברת ההחלטה אל', 'Send the decision back to')}</Text>
                    {[{ id: 'student', label: L('הסטודנט/ית', 'The student') }, ...recipients.candidates.map((c) => ({ id: c.id, label: `${RECIPIENT_ROLE_LABEL[c.role][lang]} — ${c.name}` }))].map((opt) => (
                      <Pressable
                        key={opt.id}
                        onPress={() => setRecipientId(opt.id)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: recipientId === opt.id }}
                        style={{ flexDirection: row, alignItems: 'center', gap: 8, paddingVertical: 6 }}
                      >
                        <Text style={{ fontSize: 16, color: C.primary }}>{recipientId === opt.id ? '◉' : '○'}</Text>
                        <Text style={{ color: C.ink, flexShrink: 1, ...align }}>{opt.label}</Text>
                      </Pressable>
                    ))}
                    {recipientId !== 'student' && (
                      <Text style={{ fontSize: 12, color: C.muted, marginTop: 2, ...align }}>
                        {L('מי שתבחר/י יהיה/תהיה אחראי/ת להעביר את התוצאה לסטודנט/ית בעצמו/ה.', 'Whoever you pick will be responsible for relaying this result to the student themselves.')}
                      </Text>
                    )}
                  </View>
                )}

                {detail.isChairman && missingVoterIds.length > 0 && (
                  <Text style={{ fontSize: 12, color: C.muted, marginTop: 8, ...align }}>
                    {L(`ממתין להצבעת: ${missingVoterIds.map(nameOf).join(', ')}`, `Waiting on a vote from: ${missingVoterIds.map(nameOf).join(', ')}`)}
                  </Text>
                )}

                <Pressable
                  onPress={handleSave}
                  disabled={disabled}
                  accessibilityRole="button"
                  style={{ marginTop: 10, backgroundColor: C.primary, borderRadius: 10, paddingVertical: 11, alignItems: 'center', opacity: disabled ? 0.55 : 1 }}
                >
                  {saving ? <ActivityIndicator color="#fff" size="small" /> : (
                    <Text style={{ color: '#fff', fontWeight: '700' }}>
                      {detail.isChairman ? L('קביעת ההחלטה הסופית', 'Finalize Decision') : L('שמירת ההצבעה', 'Save Vote')}
                    </Text>
                  )}
                </Pressable>
              </View>

              {!!error && (
                <Text accessibilityRole="alert" style={{ backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, ...align }}>{error}</Text>
              )}
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

// ─── Parallel chair decision (continue / not continue) ────────────────────
function ChairDecisionModal({ review, lang, onClose, onActed }: {
  review: ChairDecisionPendingReview; lang: Lang; onClose: () => void; onActed: () => void;
}) {
  const isRtl = lang === 'he';
  const L = (he: string, en: string) => (lang === 'he' ? he : en);
  const align = { textAlign: isRtl ? 'right' : 'left' } as const;
  const row = isRtl ? 'row-reverse' : 'row';
  const [decision, setDecision] = useState<'continue' | 'not_continue' | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    setError('');
    if (!decision) { setError(L('יש לבחור החלטה', 'Choose a decision')); return; }
    if (!reason.trim()) { setError(L('יש לנמק את ההחלטה', 'A reason is required')); return; }
    setSubmitting(true);
    try {
      await apiClient.submitCommitteeChairDecision(review.milestoneId, decision, reason.trim());
      onActed();
      onClose();
    } catch (e) {
      setError(errMsg(e, L('השליחה נכשלה', 'Submission failed')));
    } finally {
      setSubmitting(false);
    }
  };

  const opt = (value: 'continue' | 'not_continue', label: string) => {
    const active = decision === value;
    const ok = value === 'continue';
    return (
      <Pressable
        key={value}
        onPress={() => setDecision(value)}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        style={{
          flex: 1, borderRadius: 10, borderWidth: 1, paddingVertical: 10, alignItems: 'center',
          borderColor: active ? (ok ? C.success : C.danger) : C.line,
          backgroundColor: active ? (ok ? C.successBg : C.dangerBg) : C.card,
        }}
      >
        <Text style={{ fontWeight: '600', color: active ? (ok ? C.success : C.danger) : C.ink }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 16 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ backgroundColor: C.card, borderRadius: 14, padding: 18 }}>
          <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: C.ink }}>{L('החלטת יו"ר ועדה', 'Committee chair decision')}</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={L('סגור', 'Close')} hitSlop={10}>
              <Text style={{ fontSize: 18, color: C.muted }}>✕</Text>
            </Pressable>
          </View>
          <Text style={{ color: C.muted, marginTop: 8, ...align }}>
            {lang === 'he' ? review.nameHe : review.nameEn} — {lang === 'he' ? review.projectTitleHe : review.projectTitleEn}
          </Text>
          {review.studentNames.length > 0 && <Text style={{ color: C.muted, fontSize: 12, marginTop: 2, ...align }}>👤 {review.studentNames.join(', ')}</Text>}
          <View style={{ flexDirection: row, gap: 8, marginTop: 14 }}>
            {opt('continue', L('✅ להמשיך', '✅ Continue'))}
            {opt('not_continue', L('⛔ לא להמשיך', '⛔ Not continue'))}
          </View>
          <Text style={{ fontWeight: '600', color: C.ink, marginTop: 12, marginBottom: 6, ...align }}>{L('נימוק', 'Reason')}</Text>
          <TextInput accessibilityLabel={L('נימוק', 'Reason')}
            value={reason}
            onChangeText={setReason}
            multiline
            style={{ minHeight: 72, borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 10, color: C.ink, textAlignVertical: 'top', ...align }}
          />
          {!!error && <Text accessibilityRole="alert" style={{ marginTop: 10, backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, ...align }}>{error}</Text>}
          <Pressable
            onPress={handleSubmit}
            disabled={submitting}
            accessibilityRole="button"
            style={{ marginTop: 14, backgroundColor: C.primary, borderRadius: 10, paddingVertical: 11, alignItems: 'center', opacity: submitting ? 0.6 : 1 }}
          >
            {submitting ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>{L('שליחה', 'Submit')}</Text>}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ─── Create (system_admin) / edit members+chairman ────────────────────────
// Mirrors web's app/committees/EditCommitteeModal.tsx. Create mode picks
// faculty/major/degree/type (fixed once created — they form the doc id);
// edit mode only changes memberIds/chairmanId.
const FACULTY_OPTIONS = VALID_FACULTY_IDS.filter((id) => id !== 'all');

function EditCommitteeModal({ committee, existingCommittees = [], lang, onClose, onSaved, isSystemAdmin = false }: {
  committee?: CommitteeRecord; existingCommittees?: CommitteeRecord[]; lang: Lang; onClose: () => void; onSaved: () => void;
  /** Non-admins (a committee's chairman) get only staff the save accepts. */
  isSystemAdmin?: boolean;
}) {
  const isRtl = lang === 'he';
  const L = (he: string, en: string) => (lang === 'he' ? he : en);
  const align = { textAlign: isRtl ? 'right' : 'left' } as const;
  const row = isRtl ? 'row-reverse' : 'row';
  const isCreate = !committee;

  const [facultyId, setFacultyId] = useState<string>(committee?.facultyId ?? FACULTY_OPTIONS[0] ?? '');
  const [major, setMajor] = useState(committee?.major ?? '');
  const [degreeLevel, setDegreeLevel] = useState<DegreeLevel>(committee?.degreeLevel ?? 'masters');
  const [type, setType] = useState<'thesis' | 'final_project'>(committee?.type ?? 'thesis');
  const [memberIds, setMemberIds] = useState<string[]>(committee?.memberIds ?? []);
  const [chairmanId, setChairmanId] = useState<string | null>(committee?.chairmanId ?? null);
  const [candidates, setCandidates] = useState<{ id: string; displayName: string; email: string }[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(true);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const majorOptions = majorsForFaculty(facultyId);
  const degreeOptions = degreeLevelsForMajor(facultyId, major);
  const conflicting = isCreate
    ? existingCommittees.find((c) => c.facultyId === facultyId && c.major === major && c.degreeLevel === degreeLevel && c.type === type)
    : undefined;

  // Snap major → degree → type to valid options as the faculty/major change.
  useEffect(() => {
    if (isCreate && majorOptions.length > 0 && !majorOptions.some((m) => m.slug === major)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- snap to a valid option
      setMajor(majorOptions[0]!.slug);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the faculty changes
  }, [facultyId]);
  useEffect(() => {
    if (isCreate && degreeOptions.length > 0 && !degreeOptions.includes(degreeLevel)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- snap to a valid option
      setDegreeLevel(degreeOptions[0]!);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the major changes
  }, [major]);
  useEffect(() => {
    // Bachelor's has no thesis track — always final_project.
    if (isCreate && degreeLevel === 'bachelors' && type !== 'final_project') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- snap to a valid option
      setType('final_project');
    }
  }, [isCreate, degreeLevel, type]);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag for the fetch below
    setLoadingCandidates(true);
    apiClient.listEligibleCommitteeMembers(facultyId || undefined, !isSystemAdmin && committee ? committee.id : undefined)
      .then((res) => { if (!cancelled) setCandidates(res.members); })
      .catch(() => { if (!cancelled) setCandidates([]); })
      .finally(() => { if (!cancelled) setLoadingCandidates(false); });
    return () => { cancelled = true; };
  }, [facultyId, isSystemAdmin, committee]);

  const toggleMember = (id: string) => {
    setMemberIds((prev) => {
      const next = prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id];
      if (!next.includes(chairmanId ?? '')) setChairmanId(next.length ? next[0]! : null);
      return next;
    });
  };

  const handleSave = async () => {
    if (!facultyId || !major) { setError(L('יש לבחור פקולטה ומגמה', 'Faculty and major are required')); return; }
    if (memberIds.length === 0) { setError(L('יש להוסיף לפחות חבר ועדה אחד', 'At least one committee member is required')); return; }
    setSaving(true);
    setError('');
    try {
      if (isCreate) {
        await apiClient.createCommittee({ facultyId, major, degreeLevel, type, chairmanId: chairmanId ?? undefined, memberIds });
      } else {
        await apiClient.updateCommittee(committee!.id, { memberIds, chairmanId });
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(errMsg(e, L('השמירה נכשלה', 'Save failed')));
    } finally {
      setSaving(false);
    }
  };

  const nameOf = (id: string) => {
    const c = candidates.find((x) => x.id === id);
    return c?.displayName || c?.email || committee?.members?.find((m) => m.id === id)?.displayName || id;
  };

  const chip = (key: string, label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={key}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: active }}
      style={{ borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6, borderColor: active ? C.primary : C.line, backgroundColor: active ? C.primaryBg : C.card }}
    >
      <Text style={{ fontSize: 13, fontWeight: active ? '700' : '500', color: active ? C.primary : C.ink }}>{label}</Text>
    </Pressable>
  );
  const fieldLabel = (text: string) => <Text style={{ fontWeight: '600', color: C.ink, marginBottom: 6, ...align }}>{text}</Text>;
  const chips = { flexDirection: row, flexWrap: 'wrap', gap: 6 } as const;

  const q = search.trim().toLowerCase();
  const shown = q ? candidates.filter((c) => c.displayName.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)) : candidates;

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={{ flexDirection: row, justifyContent: 'space-between', alignItems: 'center', padding: 16 }}>
            <Text style={{ fontSize: 18, fontWeight: '700', color: C.ink }}>
              {isCreate ? L('הקמת ועדה', 'Create Committee') : L('עריכת חברי ועדה', 'Edit Committee Members')}
            </Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={L('סגור', 'Close')} hitSlop={10}>
              <Text style={{ fontSize: 18, color: C.muted }}>✕</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 0, gap: 14 }} keyboardShouldPersistTaps="handled">
            {isCreate ? (
              <>
                <View>
                  {fieldLabel(L('פקולטה', 'Faculty'))}
                  <View style={chips}>{FACULTY_OPTIONS.map((f) => chip(f, facultyLabel(f, lang), facultyId === f, () => setFacultyId(f)))}</View>
                </View>
                <View>
                  {fieldLabel(L('מגמה', 'Major'))}
                  <View style={chips}>{majorOptions.map((m) => chip(m.slug, m.label[lang], major === m.slug, () => setMajor(m.slug)))}</View>
                </View>
                <View>
                  {fieldLabel(L('תואר', 'Degree'))}
                  <View style={chips}>
                    {DEGREE_LEVELS.filter((d) => degreeOptions.includes(d.key)).map((d) => chip(d.key, d.label[lang], degreeLevel === d.key, () => setDegreeLevel(d.key)))}
                  </View>
                </View>
                <View>
                  {fieldLabel(L('סוג ועדה', 'Committee Type'))}
                  <View style={chips}>
                    {degreeLevel === 'masters' && chip('thesis', L('תזה', 'Thesis'), type === 'thesis', () => setType('thesis'))}
                    {chip('final_project', L('פרויקט גמר', 'Final Project'), type === 'final_project', () => setType('final_project'))}
                  </View>
                </View>
              </>
            ) : (
              <Text style={{ fontSize: 13, color: C.muted, ...align }}>
                {facultyLabel(committee!.facultyId as FacultyId, lang)} · {majorsForFaculty(committee!.facultyId).find((m) => m.slug === committee!.major)?.label[lang] ?? committee!.major} ·{' '}
                {DEGREE_LEVELS.find((d) => d.key === committee!.degreeLevel)?.label[lang] ?? committee!.degreeLevel} ·{' '}
                {committee!.type === 'thesis' ? L('תזה', 'Thesis') : L('פרויקט גמר', 'Final Project')}
              </Text>
            )}

            {!!conflicting && (
              <Text accessibilityRole="alert" style={{ backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, fontSize: 12, ...align }}>
                ⚠️ {L('ועדה כבר קיימת עבור שילוב זה — שמירה תחליף את חבריה הקיימים.', 'A committee already exists for this combination — saving will replace its existing members.')}
              </Text>
            )}

            <View>
              {fieldLabel(L(`חברי ועדה (${memberIds.length})`, `Committee Members (${memberIds.length})`))}
              <TextInput
                accessibilityLabel={L('חיפוש לפי שם או אימייל', 'Search by name or email')}
                value={search}
                onChangeText={setSearch}
                placeholder={L('חיפוש לפי שם או אימייל', 'Search by name or email')}
                placeholderTextColor={C.faint}
                autoCapitalize="none"
                style={{ borderWidth: 1, borderColor: C.line, borderRadius: 10, backgroundColor: '#fff', paddingHorizontal: 10, paddingVertical: 8, color: C.ink, marginBottom: 6, ...align }}
              />
              {loadingCandidates ? (
                <ActivityIndicator color={C.primary} />
              ) : (
                <View style={{ backgroundColor: C.card, borderRadius: 10, borderWidth: 1, borderColor: C.line }}>
                  {shown.length === 0 && <Text style={{ fontSize: 12, color: C.muted, padding: 10, ...align }}>{L('לא נמצאו מועמדים', 'No candidates found')}</Text>}
                  {shown.map((c) => {
                    const checked = memberIds.includes(c.id);
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => toggleMember(c.id)}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked }}
                        style={{ flexDirection: row, alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.bg }}
                      >
                        <Text style={{ fontSize: 16, color: checked ? C.primary : C.faint }}>{checked ? '☑' : '☐'}</Text>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: C.ink, fontSize: 14, ...align }} numberOfLines={1}>{c.displayName || c.email}</Text>
                          {!!c.email && <Text style={{ color: C.muted, fontSize: 11, ...align }} numberOfLines={1}>{c.email}</Text>}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>

            {memberIds.length > 0 && (
              <View>
                {fieldLabel(L('יו"ר הוועדה', 'Chairman'))}
                <View style={chips}>
                  {chip('__none', L('לא נבחר', 'Not set'), !chairmanId, () => setChairmanId(null))}
                  {memberIds.map((id) => chip(id, nameOf(id), chairmanId === id, () => setChairmanId(id)))}
                </View>
              </View>
            )}

            {!!error && (
              <Text accessibilityRole="alert" style={{ backgroundColor: C.dangerBg, color: C.danger, padding: 10, borderRadius: 8, ...align }}>{error}</Text>
            )}

            <View style={{ flexDirection: row, gap: 8, marginBottom: 24 }}>
              <Pressable onPress={onClose} accessibilityRole="button" style={{ flex: 1, borderRadius: 10, borderWidth: 1, borderColor: C.line, paddingVertical: 11, alignItems: 'center', backgroundColor: C.card }}>
                <Text style={{ color: C.ink, fontWeight: '600' }}>{L('ביטול', 'Cancel')}</Text>
              </Pressable>
              <Pressable onPress={handleSave} disabled={saving} accessibilityRole="button" style={{ flex: 1, borderRadius: 10, backgroundColor: C.primary, paddingVertical: 11, alignItems: 'center', opacity: saving ? 0.6 : 1 }}>
                {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>{L('שמירה', 'Save')}</Text>}
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
