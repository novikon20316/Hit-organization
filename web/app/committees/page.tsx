'use client';

// app/committees/page.tsx
// Top-level route, not nested under any one role dashboard (mirrors
// /workflow-templates, /reports) — a committee's chairman can be ANY staff
// account a system_admin picked (see committeeController.ts's doc comment
// on why chairman isn't derived from the program_head role), so this can't
// live under one specific role's dashboard tree.

import { useCallback, useEffect, useRef, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLanguage } from '@/contexts/LanguageContext';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { apiClient, type CommitteeRecord, type CommitteePendingReview, type ChairDecisionPendingReview } from '@/lib/apiClient';
import { facultyLabel, type FacultyId } from '@/lib/i18n';
import { majorsForFaculty, DEGREE_LEVELS } from '@/lib/permissions';
import { STAFF_ROLES } from '@/lib/roles';
import { EditCommitteeModal } from './EditCommitteeModal';
import { CommitteeReviewModal } from './CommitteeReviewModal';
import { ChairDecisionModal } from './ChairDecisionModal';

export default function CommitteesPage() {
  const { loading: guardLoading, isAllowed, firebaseUser, userData } = useRequireRole(STAFF_ROLES);
  const { lang } = useLanguage();
  const isSystemAdmin = userData?.role === 'system_admin' || (userData?.roles ?? []).includes('system_admin');

  const [allCommittees, setAllCommittees] = useState<CommitteeRecord[]>([]);
  const [myCommittees, setMyCommittees] = useState<CommitteeRecord[]>([]);
  const [pendingReviews, setPendingReviews] = useState<CommitteePendingReview[]>([]);
  const [pendingChairDecisions, setPendingChairDecisions] = useState<ChairDecisionPendingReview[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [creatingCommittee, setCreatingCommittee] = useState(false);
  const [editingCommittee, setEditingCommittee] = useState<CommitteeRecord | null>(null);
  const [reviewingMilestoneId, setReviewingMilestoneId] = useState<string | null>(null);
  const [decidingReview, setDecidingReview] = useState<ChairDecisionPendingReview | null>(null);

  const fetchAll = useCallback(async () => {
    try {
      const [mine, reviews, chairDecisions] = await Promise.all([
        apiClient.getMyCommittees(),
        apiClient.getMyPendingCommitteeReviews({ includeVoted: true }),
        apiClient.getMyPendingChairDecisions(),
      ]);
      setMyCommittees(mine.committees);
      setPendingReviews(reviews.reviews);
      setPendingChairDecisions(chairDecisions.reviews);
      if (isSystemAdmin) {
        const all = await apiClient.listCommittees();
        setAllCommittees(all.committees);
      }
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : lang === 'he' ? 'הטעינה נכשלה' : 'Failed to load');
    } finally {
      setLoadingData(false);
    }
  }, [isSystemAdmin, lang]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
    if (isAllowed) fetchAll();
  }, [isAllowed, fetchAll]);

  // New notification → reload in place (see hooks/useLiveRefresh.ts).
  useLiveRefresh(() => { if (isAllowed) fetchAll(); });

  // ?milestoneId=… (the supervisor dashboard's Quick Tasks committee row)
  // opens that review's form directly, once, after the list has loaded.
  // Read from window.location rather than useSearchParams so this static
  // page needs no Suspense boundary just for a one-shot deep link.
  const deepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (loadingData || deepLinkHandledRef.current) return;
    deepLinkHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    // ?chairMilestoneId=… (coordinator home's "Committee Chair Decision"
    // Urgent Actions row) opens the chair's decision form instead.
    const chairId = params.get('chairMilestoneId');
    const chairReview = chairId ? pendingChairDecisions.find((r) => r.milestoneId === chairId) : undefined;
    if (chairReview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot deep link, waits on the async list load
      setDecidingReview(chairReview);
      return;
    }
    const id = params.get('milestoneId');
    if (!id) return;
    if (pendingReviews.some((r) => r.milestoneId === id && !r.alreadyVoted)) {
      setReviewingMilestoneId(id);
    } else {
      document.getElementById(`committee-review-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [loadingData, pendingReviews, pendingChairDecisions]);

  if (guardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  // Votes already cast stay visible (separately) until the chair decides —
  // otherwise a member's item just vanishes after voting.
  const awaitingMyAction = pendingReviews.filter((r) => !r.alreadyVoted);
  const votedAwaitingChair = pendingReviews.filter((r) => r.alreadyVoted);

  const committeeLabel = (c: CommitteeRecord) =>
    `${facultyLabel(c.facultyId as FacultyId, lang)} · ${majorsForFaculty(c.facultyId).find((m) => m.slug === c.major)?.label[lang] ?? c.major} · ${
      DEGREE_LEVELS.find((d) => d.key === c.degreeLevel)?.label[lang] ?? c.degreeLevel
    } · ${
      c.type === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : lang === 'he' ? 'פרויקט גמר' : 'Final Project'
    }`;

  return (
    <DashboardShell
      title={lang === 'he' ? 'ועדות' : 'Committees'}
      subtitle={lang === 'he' ? 'ועדות תזה ופרויקט גמר' : 'Thesis and final-project review committees'}
    >
      {loadError && <p className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{loadError}</p>}

      {loadingData ? (
        <p className="text-sm text-muted">…</p>
      ) : (
        <div className="grid gap-6">
          {isSystemAdmin && (
            <section>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold text-ink">{lang === 'he' ? 'כל הוועדות (מנהל מערכת)' : 'All Committees (system_admin)'}</p>
                <button
                  type="button"
                  onClick={() => setCreatingCommittee(true)}
                  className="rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-ink hover:bg-primary-hover"
                >
                  ＋ {lang === 'he' ? 'ועדה חדשה' : 'New Committee'}
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {allCommittees.length === 0 && <p className="text-sm text-muted">{lang === 'he' ? 'אין ועדות עדיין' : 'No committees yet'}</p>}
                {allCommittees.map((c) => (
                  <div key={c.id} className="rounded-lg border border-line bg-surface p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 truncate text-sm font-medium text-ink">{committeeLabel(c)}</p>
                      <button type="button" onClick={() => setEditingCommittee(c)} className="shrink-0 text-xs font-medium text-primary hover:underline">
                        ✏️ {lang === 'he' ? 'עריכה' : 'Edit'}
                      </button>
                    </div>
                    <div className="mt-1.5 text-xs text-muted">
                      {(c.members ?? []).length === 0 ? (
                        <p>{lang === 'he' ? 'אין חברים' : 'No members'}</p>
                      ) : (
                        <ul>
                          {(c.members ?? []).map((m) => (
                            <li key={m.id} className="truncate">
                              {m.displayName || m.email || m.id}
                              {m.id === c.chairmanId && (
                                <span className="ms-1 font-semibold text-primary">
                                  {lang === 'he' ? '(יו"ר)' : '(Chairman)'}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {!c.chairmanId && <p className="mt-0.5">{lang === 'he' ? 'אין יו"ר' : 'No chairman set'}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <p className="mb-2 text-sm font-semibold text-ink">{lang === 'he' ? 'הוועדות שלי' : 'My Committees'}</p>
            {myCommittees.length === 0 ? (
              <p className="text-sm text-muted">{lang === 'he' ? 'אינך חבר/ה באף ועדה' : "You're not a member of any committee"}</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {myCommittees.map((c) => {
                  const isChairman = c.chairmanId === firebaseUser?.uid;
                  return (
                    <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{committeeLabel(c)}</p>
                        <p className="text-xs text-muted">
                          {isChairman ? (lang === 'he' ? "את/ה היו\"ר" : "You're the chairman") : (lang === 'he' ? 'חבר/ת ועדה' : 'Committee member')}
                          {' · '}
                          {lang === 'he' ? `${c.memberIds.length} חברים` : `${c.memberIds.length} members`}
                        </p>
                      </div>
                      {isChairman && (
                        <button type="button" onClick={() => setEditingCommittee(c)} className="shrink-0 text-xs font-medium text-primary hover:underline">
                          ✏️ {lang === 'he' ? 'עריכה' : 'Edit'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <p className="mb-2 text-sm font-semibold text-ink">{lang === 'he' ? 'בדיקות ממתינות' : 'Pending Reviews'}</p>
            {awaitingMyAction.length === 0 ? (
              <p className="text-sm text-muted">{lang === 'he' ? '✅ אין הגשות הממתינות לבדיקתך' : '✅ No submissions awaiting your review'}</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {awaitingMyAction.map((r) => (
                  <div key={r.milestoneId} className="rounded-lg border border-line bg-surface p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-medium text-ink">{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</p>
                      {r.isChairman && (
                        <span className="shrink-0 rounded-full bg-[#EDE9FE] px-2 py-0.5 text-[10px] font-semibold text-primary">
                          {lang === 'he' ? "יו\"ר" : 'Chair'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {lang === 'he' ? `${r.voteCount}/${r.memberCount} הצביעו` : `${r.voteCount}/${r.memberCount} voted`}
                    </p>
                    <button
                      type="button"
                      onClick={() => setReviewingMilestoneId(r.milestoneId)}
                      className="mt-2 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-ink hover:bg-primary-hover"
                    >
                      {lang === 'he' ? 'בדיקה' : 'Review'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {votedAwaitingChair.length > 0 && (
            <section>
              <p className="mb-2 text-sm font-semibold text-ink">{lang === 'he' ? 'הצבעת — ממתין להחלטת היו"ר' : 'You voted — awaiting the chair'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {votedAwaitingChair.map((r) => (
                  <div key={r.milestoneId} id={`committee-review-${r.milestoneId}`} className="rounded-lg border border-line bg-paper p-3">
                    <p className="truncate text-sm font-medium text-ink">{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</p>
                    <p className="mt-1 text-xs text-muted">
                      {r.myVote === 'reject'
                        ? (lang === 'he' ? '❌ הצבעת: דחייה' : '❌ Your vote: reject')
                        : (lang === 'he' ? '✅ הצבעת: אישור' : '✅ Your vote: approve')}
                      {' · '}
                      {lang === 'he' ? `${r.voteCount}/${r.memberCount} הצביעו` : `${r.voteCount}/${r.memberCount} voted`}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      ⏳ {lang === 'he'
                        ? `ממתין להחלטת היו"ר${r.chairmanName ? `: ${r.chairmanName}` : ''}`
                        : `Waiting for the chair's decision${r.chairmanName ? `: ${r.chairmanName}` : ''}`}
                    </p>
                    <button
                      type="button"
                      onClick={() => setReviewingMilestoneId(r.milestoneId)}
                      className="mt-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-paper"
                    >
                      {lang === 'he' ? 'צפייה / שינוי הצבעה' : 'View / change vote'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {pendingChairDecisions.length > 0 && (
            <section>
              <p className="mb-2 text-sm font-semibold text-ink">{lang === 'he' ? "החלטות יו\"ר ממתינות" : 'Pending chair decisions'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {pendingChairDecisions.map((r) => (
                  <div key={r.milestoneId} className="rounded-lg border border-line bg-surface p-3">
                    <p className="truncate text-sm font-medium text-ink">{lang === 'he' ? r.nameHe : r.nameEn}</p>
                    <p className="truncate text-xs text-muted">{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</p>
                    {r.studentNames.length > 0 && <p className="mt-0.5 text-xs text-muted">👤 {r.studentNames.join(', ')}</p>}
                    <button
                      type="button"
                      onClick={() => setDecidingReview(r)}
                      className="mt-2 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-ink hover:bg-primary-hover"
                    >
                      {lang === 'he' ? 'החלטה' : 'Decide'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {creatingCommittee && (
        <EditCommitteeModal isSystemAdmin={isSystemAdmin} existingCommittees={allCommittees} onClose={() => setCreatingCommittee(false)} onSaved={fetchAll} />
      )}
      {editingCommittee && (
        <EditCommitteeModal isSystemAdmin={isSystemAdmin} committee={editingCommittee} onClose={() => setEditingCommittee(null)} onSaved={fetchAll} />
      )}
      {reviewingMilestoneId && (
        <CommitteeReviewModal
          milestoneId={reviewingMilestoneId}
          currentUserId={firebaseUser?.uid}
          onClose={() => setReviewingMilestoneId(null)}
          onActed={fetchAll}
        />
      )}
      {decidingReview && (
        <ChairDecisionModal review={decidingReview} onClose={() => setDecidingReview(null)} onActed={fetchAll} />
      )}
    </DashboardShell>
  );
}
