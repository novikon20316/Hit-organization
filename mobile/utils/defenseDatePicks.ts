// utils/defenseDatePicks.ts — mobile copy of web lib/defenseDatePicks.ts.
// Coordinator-picks defense mode (server services/defenseScheduling.ts —
// Electrical M.Sc. project "סמינר, מצגת הפרויקט וההגנה"): the examiners and
// the supervisor each pick 3 dates, and the administrative coordinator
// decides. Reads who picked what from the milestone's dateMatching.

export interface DatePickParticipant {
  key: string;
  name: string;
  role: 'supervisor' | 'examiner';
  /** null = hasn't picked yet in the current round. */
  dates: string[] | null;
}

interface DateMatchingLike {
  mode?: string;
  currentRound?: number;
  participantNames?: Record<string, string>;
  rounds?: Array<{ panel?: string[] }>;
  submissions?: Record<string, { roundIndex?: number; candidateDates?: string[] }>;
}

export function isCoordinatorPickMilestone(m: { coordinatorPicksDefenseDate?: boolean; dateMatching?: DateMatchingLike | null }): boolean {
  return m.coordinatorPicksDefenseDate === true || m.dateMatching?.mode === 'coordinator_picks';
}

export function datePickParticipants(
  dm: DateMatchingLike | null | undefined,
  panel: Array<{ type: string; ref: string; displayName: string }> = [],
): DatePickParticipant[] {
  if (!dm) return [];
  const round = dm.currentRound ?? 0;
  const keys = dm.rounds?.[round]?.panel ?? [];
  return keys.map((key) => {
    const sub = dm.submissions?.[key];
    const fromPanel = panel.find((p) => `${p.type}:${p.ref}` === key)?.displayName;
    return {
      key,
      name: dm.participantNames?.[key] || fromPanel || '—',
      role: key.startsWith('supervisor:') ? 'supervisor' : 'examiner',
      dates: sub && sub.roundIndex === round ? sub.candidateDates ?? [] : null,
    };
  });
}

/** Every picked date with how many participants picked it, most-shared first, then earliest. */
export function rankPickedDates(participants: DatePickParticipant[]): Array<{ date: string; count: number }> {
  const counts = new Map<string, number>();
  participants.forEach((p) => (p.dates ?? []).forEach((d) => counts.set(d, (counts.get(d) ?? 0) + 1)));
  return [...counts.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => b.count - a.count || a.date.localeCompare(b.date));
}

export function formatPickDay(iso: string, lang: 'he' | 'en'): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
