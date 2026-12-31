// app/administrative_coordinator/dashboard/types.ts

import type { DefenseMode, DefenseZoomMeeting } from '@/lib/defenseDisplay';
import type { DatePickParticipant } from '@/lib/defenseDatePicks';
export interface MemberMilestoneGrade {
  id?: string;
  type: string;
  /** Snapshotted from the workflow template at enrollment — the only real
   *  name a custom milestone type has. See lib/milestoneLabel.ts's
   *  milestoneDisplayName. */
  nameHe?: string | null;
  nameEn?: string | null;
  status: string;
  finalGrade: number | null;
  gradeApproved: boolean;
  fileUrls: string[];
  submissionNote: string;
  examinerIds: string[];
  examinerNames: string[];
}

export interface ProjectGroup {
  id: string;
  projectTitle: string;
  supervisorId: string | null;
  supervisorName: string;
  academicYear?: string | null;
  /** fall / spring / summer — null until it's filled in. */
  semester?: string | null;
  /** Main supervisor first, then the secondary one. */
  supervisorNames?: string[];
  facultyId: string;
  major: string | null;
  trackType: 'bachelor_project' | 'masters_project';
  members: Array<{ uid: string; name: string; email: string; phoneNumber: string | null; milestones: MemberMilestoneGrade[] }>;
  currentMilestone: string;
  currentMilestoneHe?: string;
  currentMilestoneId: string | null;
  existingExaminerIds: string[];
  primaryStatus: string;
  defenseDate: string | null;
  defenseRoom: string | null;
  defenseBuilding?: string | null;
  defenseTime?: string | null;
  defenseMode?: DefenseMode | null;
  onlineDefenseLink?: string | null;
  zoomMeeting?: DefenseZoomMeeting | null;
  defenseDurationMinutes?: number | null;
  /** Coordinator-picks defense still waiting for its date — who picked what
   *  (server projectCoordinatorController.ts's pickStateOf). */
  defenseDatePick?: { status: string; participants: DatePickParticipant[] } | null;
  submissionsCount: number;
  overdueCount: number;
  /** Which milestones are late. */
  overdueMilestones?: Array<{ nameHe: string; nameEn: string; dueDate: string | null }>;
  isOverdue: boolean;
  /** Over 30 days in the current stage, due date or not. */
  isStuck?: boolean;
  daysInStage?: number;
  /** ISO; null for legacy docs with no createdAt. Drives newest-first order. */
  createdAt: string | null;
}

export interface DegreeScope {
  facultyId: string;
  major?: string;
}
