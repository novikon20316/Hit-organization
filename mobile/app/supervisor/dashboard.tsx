// app/supervisor/home.tsx
import { SupervisorIdeasPanel } from '@/components/ideas/SupervisorIdeasPanel';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as DocumentPicker from 'expo-document-picker';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, Modal, TextInput, Alert, Linking,
  type LayoutChangeEvent,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context'
import { apiClient } from '@/src/api/apiClient';
import { openApplicationDocument } from '@/src/api/applicationDocuments';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { tx, type Lang } from '../../components/i18n';
import { TopBar, StatCard, FacultyBadge, StatusBadge, getFacultyColor, FACULTY_COLORS } from '../../components/shared';
import { sharedStyles, ap } from '@/constants';
import { SupervisorExtraStyles } from '../../constants/styles';
import { NewProjectModal, RecommendedExaminerModal, ProposeMeetingModal } from '@/components/modals';
import ProjectWorkflowSection from '@/components/ProjectWorkflowSection';
import { QuickTasksPanel } from '@/components/QuickTasksPanel';
import { DefenseDatePicksPanel } from '@/components/DefenseDatePicksPanel';
import CompareApplicantsModal, { comparableProjects } from '@/components/modals/CompareApplicantsModal';
import type { PrerequisiteSpec } from '@/components/Prerequisites';
import { AppUser, MyProject, Application, isThesisExamStep, type OpenMilestoneRequest } from '@/types'
import { getProgramByKey } from '../../constants/faculties';
import { PendingSignoffsWidget } from '@/components/PendingSignoffsWidget';
import { milestonePalette } from '@/constants/milestoneTheme';
import { GradeMilestoneModal } from '@/components/GradeMilestoneModal';
import { examinerSignatureStyle } from '@/utils/examinerSignature';
import { milestoneDisplayName } from '@/utils/milestoneLabel';
import { underADayLeftLabel } from '@/utils/timeLeft';
import ChatbotFab from '@/components/ChatbotFab';
import { TourTarget } from '@/components/onboarding/TourTarget';
import { useNotifications } from '@/src/context/NotificationsContext';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useMilestoneChangeRefresh } from '@/hooks/useMilestoneChangeRefresh';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';

// Derives a human-readable file name from a Cloudinary/Storage URL for the
// grading-queue "Submitted Files" chips — same approach as web's
// components/MilestoneTimeline.tsx fileNameFromUrl / mobile's own
// components/MilestoneRoadmap.tsx, ported locally since this screen's
// pending-grades list predates that shared component.
function fileNameFromUrl(url: string, index: number, lang: 'he' | 'en'): string {
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    const last = path.split('/').filter(Boolean).pop();
    if (last) return last;
  } catch {
    // fall through to generic label below
  }
  return lang === 'he' ? `קובץ ${index + 1}` : `File ${index + 1}`;
}

// ── Firebase ──────────────────────────────────────────────────────────────────
// Adjust this import path to match your firebase config file location
import { auth, db } from '@/src/firebase/firebase';
import {
  collection,
  query,
  where,
  onSnapshot,
} from 'firebase/firestore';

// Label for the reviewedAt date, tailored to which decision it records.
const REVIEWED_LABEL: Record<string, { he: string; en: string }> = {
  approved: { he: 'אושר בתאריך:', en: 'Approved:' },
  rejected: { he: 'נדחה בתאריך:', en: 'Rejected:' },
  meeting_requested: { he: 'פגישה נקבעה בתאריך:', en: 'Meeting requested:' },
};

// Due-date urgency border color for a project card — green: more than a
// week left, orange: 1-7 days left, red: due today or already past due.
// Matches the thresholds the server computes for currentMilestone.urgency.
const URGENCY_COLOR: Record<'green' | 'orange' | 'red', string> = {
  green: '#3F6B4C',
  orange: '#B8862E',
  red: '#A8433A',
};

// ─── Types ────────────────────────────────────────────────────────────────────

// Mirrors GradingComponentSpec in server/src/services/workflowTemplates.ts.
interface GradingComponentSpec {
  key: string; labelHe: string; labelEn: string;
  maxScore: number; weight: number; hasComment: boolean; visibleToStudent: boolean;
}

interface RoutingStage {
  id: string;
  role: string;
  action: 'grade' | 'approve';
  formFields?: Array<{ key: string; labelHe: string; labelEn: string; type: 'text' | 'textarea' | 'date' | 'number' | 'table' | 'yesno'; required: boolean }>;
}

interface PendingMilestone {
  id: string; projectId: string; projectTitleHe: string; projectTitleEn: string;
  type: string; status: string; studentNames: string[]; studentIds: string[]; dueDate: any; submittedAt: any;
  fileUrls: string[]; submissionNote: string; facultyId: string;
  // Snapshotted from the workflow template at enrollment — the only real
  // name a custom milestone type has (see utils/milestoneLabel.ts's
  // milestoneDisplayName).
  nameHe?: string | null; nameEn?: string | null;
  // Per-milestone configured grading rubric — empty means the grading modal
  // falls back to the hardcoded default rubric below.
  gradingComponents?: GradingComponentSpec[];
  // The milestone's own snapshotted approval chain — see ChainStage in
  // server/src/services/workflowTemplates.ts.
  routing?: RoutingStage[] | null;
  currentStageIndex?: number;
  /** Approved by signing a form (proposalApprovalForm.ts) — opens the form. */
  signedForm?: string | null;
  // Independent parallel signoffs gating this milestone's grade — see
  // server/src/services/workflowTemplates.ts's preGradeSignoffs doc comment.
  preGradeSignoffs?: { committee?: boolean; examinerOne?: boolean } | null;
  committeeChairDecision?: { decision: 'continue' | 'not_continue'; reason: string } | null;
  examinerOneSignoff?: { approvedBy: string } | null;
}

interface Examiner {
  type: 'internal' | 'external';
  internalUserId?: string;
  name: string;
  email: string;
  institution: string;
  expertise: string;
  priority: 1 | 2 | 3;
  notes: string;
}

// ─── Milestone type labels ────────────────────────────────────────────────────
const MILESTONE_LABEL: Record<string, { he: string; en: string }> = {
  research_proposal: { he: 'הצעת מחקר',    en: 'Research Proposal' },
  progress_report:   { he: 'דו"ח התקדמות', en: 'Progress Report'   },
  final_report:      { he: 'דו"ח מסכם',    en: 'Final Report'      },
  defense:           { he: 'הגנה',          en: 'Defense'           },
  poster:            { he: 'פוסטר',        en: 'Poster Session'    },
};

// ─── Grading rubric ───────────────────────────────────────────────────────────
// A unified {key, max, weight, he, en} shape covers both this hardcoded
// legacy rubric and a milestone's configured gradingComponents — for the
// legacy rubric, weight === max, which makes the shared weighted-total
// formula ((score/max)*weight) collapse to a plain sum, exactly matching
// today's behavior. See server/src/services/milestoneRouting.ts's
// computeGradingComponentsScore for the server-side twin of this formula,
// and web/app/supervisor/dashboard/GradeMilestoneModal.tsx for the same
// pattern there.
interface ActiveGradingField { key: string; max: number; weight: number; he: string; en: string }

const DEFAULT_GRADING_FIELDS: ActiveGradingField[] = [
  { key: 'clarity',     max: 20, weight: 20, he: 'בהירות המחקר (0–20)', en: 'Research Clarity (0–20)' },
  { key: 'methodology', max: 25, weight: 25, he: 'מתודולוגיה (0–25)',   en: 'Methodology (0–25)'      },
  { key: 'feasibility', max: 20, weight: 20, he: 'ישימות (0–20)',       en: 'Feasibility (0–20)'      },
  { key: 'innovation',  max: 15, weight: 15, he: 'חדשנות (0–15)',       en: 'Innovation (0–15)'       },
  { key: 'writing',     max: 20, weight: 20, he: 'כתיבה (0–20)',        en: 'Writing Quality (0–20)'  },
];

/** A fresh value per Quick Tasks tap, so tapping the same row again re-opens
 *  its form (see OpenMilestoneRequest). */
const nextNonce = () => Date.now();

function activeGradingFields(m: PendingMilestone | null): ActiveGradingField[] {
  if (m?.gradingComponents?.length) {
    return m.gradingComponents.map((c) => ({
      key: c.key, max: c.maxScore, weight: c.weight,
      he: `${c.labelHe} (0–${c.maxScore})`, en: `${c.labelEn} (0–${c.maxScore})`,
    }));
  }
  return DEFAULT_GRADING_FIELDS;
}

// Clamps to [0, max] on every keystroke — mirrors web's identical
// GradeMilestoneModal.tsx helper — so a supervisor can never type/leave a
// criterion above its configured max.
function clampScoreInput(raw: string, max: number): string {
  if (raw === '') return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(Math.min(Math.max(n, 0), max));
}

export default function SupervisorHome() {
  const router = useRouter();
  const [lang, setLang] = useState<Lang>('he');
  const isRtl = lang === 'he';
  // projectFile holds the hosted Cloudinary URL once pickFile's upload
  // resolves — never the raw local device URI (see pickFile's own comment
  // for why that was the bug: a project's info PDF was silently discarded).
  const [projectFile, setProjectFile] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [uploadingProjectFile, setUploadingProjectFile] = useState(false);
  // Separate from projectFile/projectName above so opening the Edit modal
  // never shows leftover state from a previous New Project session (or
  // vice versa) — the two modals used to share one pair of state variables.
  const [editProjectFile, setEditProjectFile] = useState<string | null>(null);
  const [editProjectFileName, setEditProjectFileName] = useState<string | null>(null);
  const [myProjects,     setMyProjects]     = useState<MyProject[]>([]);
  const [applications,   setApplications]   = useState<Application[]>([]);
  const [pendingGrades,  setPendingGrades]  = useState<PendingMilestone[]>([]);
  const [supervisorName, setSupervisorName] = useState('');
  const [facultyId,      setFacultyId]      = useState('');
  const [supervisorId,   setSupervisorId]   = useState('');  
  const [currentUser, setCurrentUser] = useState<AppUser | null>(null);
  const [loading,        setLoading]        = useState(true);
  // 'projects' listed last — this tab bar's ScrollView doesn't mirror for
  // RTL (no isRtl row-reverse, unlike the rest of this file's rows), so the
  // last array item is what ends up rightmost/last-scrolled-to.
  //
  // Lets a notification's "Go to dashboard" deep-link land on a specific tab
  // (?tab=...) instead of always opening on Projects — same convention the
  // web dashboard already supports.
  type SupervisorTab = 'applications' | 'grading' | 'recommend' | 'signoffs' | 'projects';
  const SUPERVISOR_TABS: SupervisorTab[] = ['applications', 'grading', 'recommend', 'signoffs', 'projects'];
  const { tab: tabParam, calendar: calendarParam } = useLocalSearchParams<{ tab?: string; calendar?: string }>();
  const [activeTab,      setActiveTab]      = useState<SupervisorTab>(
    SUPERVISOR_TABS.includes(tabParam as SupervisorTab) ? (tabParam as SupervisorTab) : 'projects'
  );
  // "New since last opened" badges — driven by unread notifications bucketed
  // by targetScreen, same mechanism as web's SidebarShell.tsx and mobile's
  // coordinator/home.tsx. Visiting a tab clears its notification badge,
  // independent of any live queue-count the tab may also show.
  const { unreadByTargetScreen, markTabSeen } = useNotifications();
  const TAB_BADGE_TARGET_SCREENS: Partial<Record<SupervisorTab, string>> = {
    signoffs: 'supervisor_signoffs',
    projects: 'supervisor_projects',
  };
  useEffect(() => {
    const targetScreen = TAB_BADGE_TARGET_SCREENS[activeTab];
    if (targetScreen && (unreadByTargetScreen[targetScreen] ?? 0) > 0) {
      markTabSeen([targetScreen]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- TAB_BADGE_TARGET_SCREENS is a stable literal, re-declared each render but never changing shape
  }, [activeTab, unreadByTargetScreen, markTabSeen]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [applicationFilter, setApplicationFilter] = useState<'all' | 'applied' | 'approved' | 'meeting_requested' | 'meeting_proposed' | 'meeting_confirmed' | 'rejected'>('all');
  const [projectFilter, setProjectFilter] = useState<'all' | 'active' | 'offered'>('all');
  const [submitting,     setSubmitting]     = useState(false);
  const [proposingMeetingFor, setProposingMeetingFor] = useState<Application | null>(null);
  const [proposingMeetingBusy, setProposingMeetingBusy] = useState(false);
  // Whether this supervisor has granted Google Calendar write access — see
  // server/src/services/googleCalendarService.ts. `configured: false` means
  // the server itself has no GOOGLE_CALENDAR_* env vars set yet, in which
  // case the connect banner stays hidden entirely.
  const [calendarStatus, setCalendarStatus] = useState<{ configured: boolean; connected: boolean } | null>(null);

  // ── New project modal ─────────────────────────────────────────────────────
  const [selectedProgram, setSelectedProgram] = React.useState<string | null>(null);
  // This supervisor's own majors restriction (assignedMajors, set by
  // system_admin) — empty means unrestricted (every major of their
  // faculty). Fetched from their own profile alongside the dashboard data.
  const [supervisorAssignedMajors, setSupervisorAssignedMajors] = useState<string[]>([]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newTitleHe,  setNewTitleHe]  = useState('');
  const [newTitleEn,  setNewTitleEn]  = useState('');
  const [newDescHe,   setNewDescHe]   = useState('');
  const [newDescEn,   setNewDescEn]   = useState('');
  const [newDegreeTypes, setNewDegreeTypes] = useState<('bachelors' | 'masters')[]>(['bachelors']);
  const [newProjectTypes, setNewProjectTypes] = useState<('project' | 'thesis')[]>(['project']);
  const [newSkills,   setNewSkills]   = useState('');
  const [newPrerequisites, setNewPrerequisites] = useState<PrerequisiteSpec[]>([]);
  const [newMinAverageGrade, setNewMinAverageGrade] = useState<number | null>(null);
  const [newMinCreditPoints, setNewMinCreditPoints] = useState<number | null>(null);
  const [creating,    setCreating]    = useState(false);
  const [maxStudents, setMaxStudents] = useState<number>(1);
  // ── Grade modal ───────────────────────────────────────────────────────────
  const [gradeModal,      setGradeModal]      = useState(false);
  const [gradeMilestone,  setGradeMilestone]  = useState<PendingMilestone | null>(null);
  // research_proposal sign-off — a pure approve, not a grade (see
  // addResearchProposalStudentForm.ts); kept out of the grade modal entirely.
  const [signingId, setSigningId] = useState<string | null>(null);
  const [signing,   setSigning]   = useState(false);
  // Only meaningful while signingId is set — the current stage's own form
  // answers (e.g. research_proposal's supervisor_sign stage). See
  // ChainStage.formFields in server/src/services/workflowTemplates.ts.
  const [stageFormValues, setStageFormValues] = useState<Record<string, string>>({});
  // Must be ticked before "Confirm & sign" is enabled — satisfies the
  // server-side confirmedProposalRead gate in approveChainMilestone/
  // rejectChainMilestone (coordinatorController.ts). Mirrors
  // ProjectWorkflowSection.tsx's identical checkbox.
  const [confirmedProposalRead, setConfirmedProposalRead] = useState(false);
  const [activeMilestone, setActiveMilestone] = useState<any | null>(null);
  const [expandedCards,   setExpandedCards]   = useState<Record<string, boolean>>({});
  const [criteria, setCriteria] = useState<Record<string, string>>({
    clarity: '', methodology: '', feasibility: '', innovation: '', writing: '',
  });
  const [gradeComment, setGradeComment] = useState('');
  // Group projects only: per-student personal component (e.g. individual oral-exam
  // impression), entered alongside the shared group score — keyed by studentId.
  const [individualScores, setIndividualScores] = useState<Record<string, string>>({});
  // Optional — never required to grade. Accepts PDF/Word, mirrors the
  // web app's GradeMilestoneModal.tsx attach-file field.
  const [gradeAttachedFiles, setGradeAttachedFiles] = useState<{ uri: string; name: string; mimeType: string }[]>([]);

  // ── Edit project modal ────────────────────────────────────────────────────
  const [projectModal,    setProjectModal]    = useState(false);
  const [saving,          setSaving]          = useState(false);
  const [editFaculty,     setEditFaculty]     = useState('');
  const [editProject,     setEditProject]     = useState<MyProject | null>(null);
  const [editDegree,      setEditDegree]      = useState<'bachelors' | 'masters' | ''>('');
  const [editProjectType, setEditProjectType] = useState<'project' | 'thesis'>('project');
  const [editTitleHe,     setEditTitleHe]     = useState('');
  const [editTitleEn,     setEditTitleEn]     = useState('');
  const [editDescHe,      setEditDescHe]      = useState('');
  const [editDescEn,      setEditDescEn]      = useState('');
  const [editSkills,      setEditSkills]      = useState('');
  const [editPrereqs,     setEditPrereqs]     = useState<{ subject: string; minGrade?: number }[]>([]);
  const [editMinAvg,      setEditMinAvg]      = useState<number | null>(null);
  const [editMinCredits,  setEditMinCredits]  = useState<number | null>(null);
  // dd/mm/yyyy — only on a roster-imported project (the import may have
  // defaulted or left out its start date).
  const [editStartDate,   setEditStartDate]   = useState('');
  // ── Recommend examiners modal ─────────────────────────────────────────────
  const [recommendModal, setRecommendModal]   = useState(false);
  const [selectedProjectForRec, setSelectedProjectForRec] = useState<MyProject | null>(null);
  const [recExaminers, setRecExaminers]       = useState<[] | Examiner[]>([]);
  const [extName,        setExtName]        = useState('');
  const [extEmail,       setExtEmail]       = useState('');
  const [extInstitution, setExtInstitution] = useState('');
  const [extExpertise,   setExtExpertise]   = useState('');
  const [internalUsers, setInternalUsers]     = useState<AppUser[]>([]);
  const [recSubmitting, setRecSubmitting]     = useState(false);
  const [recommendations, setRecommendations] = useState<any[]>([]);
  // ── Firestore unsubscribe refs (cleanup on unmount) ───────────────────────
  const unsubApplicationsRef  = useRef<(() => void) | null>(null);
  const unsubProjectsRef      = useRef<(() => void) | null>(null);
  const toggleCardExpansion = (milestoneId: string) => {
    setExpandedCards((prev) => ({ ...prev, [milestoneId]: !prev[milestoneId] }));
  };

  // ── Quick Tasks landing ───────────────────────────────────────────────────
  // A Quick Tasks row must land on its item, not just switch tabs (that was
  // a dead tap whenever the tab was already open — e.g. a deadline row on
  // the default Projects tab). Each target card reports its y offset inside
  // the content ScrollView (onLayout); a request scrolls there right away if
  // the card is already laid out on the current tab, or as soon as it lays
  // out after the tab/filter switch. The card is ringed for a few seconds.
  const contentScrollRef = useRef<ScrollView>(null);
  const itemYRef = useRef<Record<string, number>>({});
  const pendingScrollKeyRef = useRef<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [openMilestoneRequest, setOpenMilestoneRequest] = useState<(OpenMilestoneRequest & { projectId: string }) | null>(null);
  useEffect(() => {
    if (!focusKey) return;
    const t = setTimeout(() => setFocusKey(null), 4000);
    return () => clearTimeout(t);
  }, [focusKey]);
  const scrollContentTo = (y: number) => contentScrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  const focusItem = (tab: SupervisorTab, key: string, layoutWillChange: boolean) => {
    setFocusKey(key);
    const y = itemYRef.current[key];
    if (activeTab === tab && !layoutWillChange && y != null) {
      pendingScrollKeyRef.current = null;
      scrollContentTo(y);
    } else {
      pendingScrollKeyRef.current = key;
    }
    setActiveTab(tab);
  };
  const onItemLayout = (key: string) => (e: LayoutChangeEvent) => {
    const y = e.nativeEvent.layout.y;
    itemYRef.current[key] = y;
    if (pendingScrollKeyRef.current === key) {
      pendingScrollKeyRef.current = null;
      setTimeout(() => scrollContentTo(y), 0);
    }
  };
  const focusRing = (key: string) => (focusKey === key ? { borderWidth: 2, borderColor: ap.primary } : null);

  const activeFields = activeGradingFields(gradeMilestone);
  const totalScore = Math.round(
    activeFields.reduce((sum, f) => sum + ((Number(criteria[f.key]) || 0) / f.max) * f.weight, 0)
  );

  // ── Fetch dashboard (projects + grading stay on API) ─────────────────────
  // `silent` — a background live refresh (useLiveRefresh below) must never
  // pop an error alert over whatever the supervisor is doing.
  const fetchDashboardData = async (silent = false) => {
    try {
      const res = await apiClient.get('/api/supervisor/dashboard');
      setSupervisorName(res.data.supervisorName);
      setFacultyId(res.data.facultyId);
      setSupervisorId(res.data.supervisorId);
      setCurrentUser({
        id:          res.data.supervisorId,
        displayName: res.data.supervisorName,
        facultyId:   res.data.facultyId,
        role:        res.data.role  ?? 'supervisor',
        roles:       res.data.roles ?? ['supervisor'],
      });
      setMyProjects(res.data.myProjects ?? []);
      setPendingGrades(res.data.pendingGrades ?? []);
      // Only use API applications as fallback if Firestore listener isn't up yet
      if (!unsubApplicationsRef.current) {
        setApplications(res.data.applications ?? []);
      }
    } catch (err) {
      if (!silent) Alert.alert('Error', 'Failed to load dashboard data.');
    }try {
      const recRes = await apiClient.get('/api/supervisor/examiner-recommendations');
      setRecommendations(recRes.data.recommendations ?? []);
    } catch (_) { /* non-fatal */ }
    try {
      // Own profile doc — carries assignedMajors when system_admin has
      // restricted this supervisor to specific majors (see NewUserModal /
      // EditUserModal). Not returned by /api/supervisor/dashboard itself.
      const profileRes = await apiClient.get('/api/users/profile');
      setSupervisorAssignedMajors(profileRes.data?.assignedMajors ?? []);
    } catch (_) { /* non-fatal */ }
    try {
      const calRes = await apiClient.get('/api/supervisor/calendar/status');
      setCalendarStatus(calRes.data);
    } catch (_) { /* non-fatal — the connect banner just stays hidden */ }
     finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
    // Cleanup Firestore listeners when component unmounts
    return () => {
      unsubApplicationsRef.current?.();
      unsubProjectsRef.current?.();
    };
  }, []);

  // A new notification (a submission, an application, a committee outcome)
  // reloads the dashboard in place — see hooks/useLiveRefresh.ts.
  useLiveRefresh(() => fetchDashboardData(true));
  // Same for a defense being scheduled (examiners, agreed date, logistics) —
  // see hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => fetchDashboardData(true));

  // Re-check connection status right after bouncing back from the Google
  // Calendar OAuth flow (see connectCalendar/handleCalendarCallback) — the
  // dashboard's own initial fetchDashboardData ran before the connection
  // existed, so without this the banner would keep showing "not connected"
  // until the next full reload.
  useEffect(() => {
    if (calendarParam !== 'connected') return;
    apiClient.get('/api/supervisor/calendar/status')
      .then((res) => setCalendarStatus(res.data))
      .catch(() => {});
  }, [calendarParam]);

  useEffect(() => {
    if (!supervisorId) return;
    apiClient.get('/api/examiner/get-list')
      .then(res => setInternalUsers(res.data ?? []))
      .catch(() => {});
  }, [supervisorId]);


  // ── Firestore: real-time projects listener ────────────────────────────────
  // CRITICAL FIX: this used to query `supervisorId == uid` only, so a
  // secondary_supervisor's entire dashboard (projects, applications, grading
  // below) was permanently empty — none of those collections ever get
  // filtered by secondarySupervisorId in Firestore rules or elsewhere, only
  // the project doc itself carries that field. Two listeners now (primary +
  // secondary), merged and deduped by id.
  useEffect(() => {
    if (!supervisorId) return;

    unsubProjectsRef.current?.();

    const toProject = (d: any): MyProject => {
      const data = d.data();
      return {
        id:                 d.id,
        titleHe:            data.titleHe            ?? '',
        titleEn:            data.titleEn            ?? '',
        descriptionHe:      data.descriptionHe      ?? '',
        descriptionEn:      data.descriptionEn      ?? '',
        facultyId:          data.facultyId          ?? '',
        status:             data.status             ?? '',
        degreeType:         data.degreeType         ?? '',
        projectType:        data.projectType        ?? '',
        degreeTypes:        data.degreeTypes        ?? undefined,
        projectTypes:       data.projectTypes       ?? undefined,
        academicYear:       data.academicYear       ?? '',
        projectStartDate:   data.projectStartDate?.toDate?.()?.toISOString() ?? null,
        importedFromRoster: data.importedFromRoster === true,
        titleIsPlaceholder: data.titleIsPlaceholder === true,
        startDateMissing:   data.startDateMissing === true,
        awaitingRosterStudent: data.awaitingRosterStudent === true,
        rosterStudentName:  data.rosterStudentName  ?? null,
        applicationIds:     data.applicationIds     ?? [],
        enrolledStudentIds: data.enrolledStudentIds ?? [],
        NumberOfStudents:   data.maxStudents        ?? data.NumberOfStudents ?? 1,
        requiredSkills:     data.requiredSkills     ?? [],
        projectFileUrl:     data.projectFileUrl     ?? null,
      };
    };

    let latestPrimary: MyProject[] = [];
    let latestSecondary: MyProject[] = [];
    const mergeAndSet = () => {
      const seen = new Set<string>();
      const merged = [...latestPrimary, ...latestSecondary].filter((p) => {
        if (seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
      });
      // currentMilestone (next deadline + urgency) is computed by the
      // /api/supervisor/dashboard response, not stored on the project doc —
      // carry it over so a snapshot doesn't wipe the card's deadline line,
      // urgency border and the Quick Tasks deadline rows.
      setMyProjects((prev) => {
        const prevById = new Map(prev.map((p) => [p.id, p]));
        return merged.map((p) => ({
          ...p,
          currentMilestone: p.currentMilestone ?? prevById.get(p.id)?.currentMilestone ?? null,
          thesisClosingForm: p.thesisClosingForm ?? prevById.get(p.id)?.thesisClosingForm ?? null,
        }));
      });
    };

    const unsubPrimary = onSnapshot(
      query(collection(db, 'projects'), where('supervisorId', '==', supervisorId), where('facultyId', '==', facultyId)),
      (snapshot) => { latestPrimary = snapshot.docs.map(toProject); mergeAndSet(); },
      () => {},
    );
    const unsubSecondary = onSnapshot(
      query(collection(db, 'projects'), where('secondarySupervisorId', '==', supervisorId), where('facultyId', '==', facultyId)),
      (snapshot) => { latestSecondary = snapshot.docs.map(toProject); mergeAndSet(); },
      () => {},
    );

    const unsub = () => { unsubPrimary(); unsubSecondary(); };
    unsubProjectsRef.current = unsub;
    return unsub;
  }, [supervisorId, facultyId]); // ✅ re-runs only when supervisorId/facultyId changes

  // ── Firestore: real-time applications listener ────────────────────────────
  // CRITICAL FIX: applications never carry a secondarySupervisorId field —
  // only `projectId`. Now keyed off the merged project-id list above
  // (chunked at Firestore's 30-value `in` cap) instead of supervisorId, so a
  // co-supervised project's applications show up regardless of which of the
  // two supervisors is viewing. Status is filtered in JS since Firestore
  // only allows one `in`/array clause per query and projectId already needs it.
  const myProjectIds = useMemo(() => myProjects.map((p) => p.id), [myProjects]);
  const myProjectIdsKey = myProjectIds.join(',');

  useEffect(() => {
    unsubApplicationsRef.current?.();
    if (myProjectIds.length === 0) { setApplications([]); return; }

    const idChunks: string[][] = [];
    for (let i = 0; i < myProjectIds.length; i += 30) idChunks.push(myProjectIds.slice(i, i + 30));

    const chunkResults: Application[][] = idChunks.map(() => []);
    const applyAndSet = () => setApplications(chunkResults.flat());

    const unsubs = idChunks.map((ids, i) =>
      onSnapshot(
        // supervisorId filter is required by the applications read rule
        // (firestore.rules, M21) — a query the rule can't prove is limited
        // to this supervisor's own applications is refused as a whole.
        query(collection(db, 'applications'), where('supervisorId', '==', auth.currentUser?.uid ?? ''), where('projectId', 'in', ids)),
        (snapshot) => {
          chunkResults[i] = snapshot.docs
            .map((d) => {
              const data = d.data();
              return {
                id:             d.id,
                projectId:      data.projectId      ?? '',
                projectTitleHe: data.projectTitleHe ?? '',
                projectTitleEn: data.projectTitleEn ?? '',
                studentId:      data.studentId      ?? '',
                studentName:    data.studentName ?? data.displayName ?? data.displayNameHe ?? data.name ?? '',
                studentEmail:   data.studentEmail ?? data.email ?? '',
                transcriptUrl:  data.transcriptUrl  ?? '',
                cvUrl:          data.cvUrl          ?? '',
                coverNote:      data.coverNote      ?? '',
                status:         data.status         ?? '',
                submittedAt:    data.submittedAt    ?? null,
                reviewedAt:     data.reviewedAt     ?? null,
                degreeType:     data.degreeType     ?? '',
                autoClosedReason: data.autoClosedReason ?? undefined,
                aiScreening:    data.aiScreening    ?? undefined,
                aiReview:       data.aiReview       ?? undefined,
              } as Application;
            });
          // Not filtered to a single status here — the Applications tab's
          // status filter (Approved / Set-Meeting / Rejected / All) needs
          // every application for this project, not just open ones.
          applyAndSet();
        },
        () => {},
      )
    );

    const unsub = () => unsubs.forEach((u) => u());
    unsubApplicationsRef.current = unsub;
    return unsub;
  }, [myProjectIdsKey]);

  // ── Live grading refresh ──────────────────────────────────────────────────
  // A change to any of this supervisor's milestones re-fetches the
  // dashboard, whose pendingGrades the server builds. Supervisors no longer
  // read milestone docs directly — they carry examiner-only forms — see
  // hooks/useMilestoneChangeRefresh.ts.
  useMilestoneChangeRefresh(() => fetchDashboardData(true));

  // ── Create project ────────────────────────────────────────────────────────
  const handleCreateProject = async () => {
    if (!newTitleHe.trim() || !newTitleEn.trim()) {
      Alert.alert('Error', 'Title in both languages is required');
      return;
    }
    // selectedProgram holds a level-specific program *key* (e.g. "bsc_cs");
    // the backend's `major` field expects the canonical subject *slug*
    // (e.g. "computer_science") — resolve through getProgramByKey.
    const major = selectedProgram ? getProgramByKey(selectedProgram)?.slug : undefined;
    // A supervisor restricted to specific majors must pick one of them —
    // an unrestricted supervisor may leave it blank (open to all majors).
    if (supervisorAssignedMajors.length > 0 && !major) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he'
          ? 'יש לבחור מגמה מתוך המגמות המשויכות אליך'
          : 'You must select one of your assigned majors'
      );
      return;
    }
    if (newDegreeTypes.length === 0 || newProjectTypes.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור לפחות סוג תואר אחד וסוג פרויקט אחד' : 'Select at least one degree type and one project type');
      return;
    }
    setCreating(true);
    try {
      await apiClient.post('/api/supervisor/projects', {
        titleHe: newTitleHe,
        titleEn: newTitleEn,
        descriptionHe: newDescHe,
        descriptionEn: newDescEn,
        degreeTypes: newDegreeTypes,
        projectTypes: newProjectTypes,
        projectFileUrl: projectFile,
        NumberOfStudents: maxStudents,
        requiredSkills: newSkills.split(',').map(s => s.trim()).filter(Boolean),
        prerequisites: newPrerequisites.filter((p) => p.subject.trim()).map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null ? { minGrade: p.minGrade } : {}) })),
        ...(newMinAverageGrade != null ? { minAverageGrade: newMinAverageGrade } : {}),
        ...(newMinCreditPoints != null ? { minCreditPoints: newMinCreditPoints } : {}),
        facultyId,
        // Optional single-major restriction — omitted means open to every
        // major in the faculty (today's default, unchanged).
        ...(major ? { major } : {}),
      });
      setShowNewProject(false);
      setNewPrerequisites([]);
      setNewMinAverageGrade(null);
      setNewMinCreditPoints(null);
      setSelectedProgram(null);
      setProjectFile(null);
      setProjectName(null);
      fetchDashboardData();
      Alert.alert('✅', 'Project published successfully!');
    } catch (e: any) {
      Alert.alert('Error', e?.response?.data?.message || 'Failed to create project.');
    } finally {
      setCreating(false);
    }
  };

  const handleSubmitRecommendation = async () => {
    if (!selectedProjectForRec || recExaminers.length === 0) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'יש לבחור פרויקט ולהוסיף לפחות בוחן אחד' : 'Select a project and add at least one examiner'
      );
      return;
    }
    setRecSubmitting(true);
    try {
      await apiClient.post('/api/supervisor/examiner-recommendations', {
        projectId: selectedProjectForRec.id,
        projectTitleHe: selectedProjectForRec.titleHe,
        projectTitleEn: selectedProjectForRec.titleEn,
        recommendedExaminers: recExaminers,
      });
      Alert.alert('✅', tx('examinerRecommendSent', lang));
      setRecommendModal(false);
      setRecExaminers([]);
      setSelectedProjectForRec(null);
      fetchDashboardData();
    } catch (err) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', 'Failed to send recommendation.');
    } finally {
      setRecSubmitting(false);
    }
  };

  // ── Application decision ──────────────────────────────────────────────────
  // Still goes through the API (backend handles the business logic + updates Firestore)
  // The Firestore listener will automatically reflect the status change in real-time
  const handleDecision = async (appId: string, projectId: string, decision: string, studentId: string) => {
    try {
      await apiClient.post('/api/supervisor/applications/decision', {
        applicationId: appId,
        projectId,
        decision,
        studentId,
        facultyId,
      });
      // No need to call fetchDashboardData() for applications —
      // the Firestore onSnapshot listener updates the list automatically
      Alert.alert('✅', 'Decision saved successfully.');
    } catch (e: any) {
      // Surface the server's actual reason (e.g. the student having already
      // been accepted into another project) instead of a generic failure —
      // see handleApplicationDecision's 409 branches in supervisorController.ts.
      Alert.alert('Error', e?.response?.data?.message || 'Failed to process decision.');
    }
  };

  // ── Meeting proposal ────────────────────────────────────────────────────────
  // Real scheduling (replaces the old one-click 'meeting_requested' decision
  // above, kept only for backward compatibility with historic data) — see
  // server/src/controllers/supervisorController.ts's proposeMeeting. Never
  // decides the application; Approve/Reject stay available throughout.
  const submitMeetingProposal = async (slots: string[]) => {
    if (!proposingMeetingFor) return;
    setProposingMeetingBusy(true);
    try {
      await apiClient.post(`/api/supervisor/applications/${proposingMeetingFor.id}/propose-meeting`, { slots });
      Alert.alert('✅', lang === 'he' ? 'ההצעה נשלחה' : 'Proposal sent.');
      setProposingMeetingFor(null);
    } catch (e: any) {
      Alert.alert('Error', e?.response?.data?.message || 'Failed to propose meeting times.');
    } finally {
      setProposingMeetingBusy(false);
    }
  };

  const connectCalendar = async () => {
    try {
      // platform=mobile tells the server's OAuth callback (supervisorController
      // .ts's handleCalendarCallback) to bounce back into this app via its
      // mobile:// deep link afterward, instead of the web dashboard.
      const res = await apiClient.get('/api/supervisor/calendar/connect?platform=mobile');
      const url = res.data?.url;
      if (url) await Linking.openURL(url);
    } catch (e: any) {
      Alert.alert('Error', e?.response?.data?.message || 'Failed to connect Google Calendar.');
    }
  };

  // ── Grade submission ──────────────────────────────────────────────────────
  const handleGrade = async () => {
    if (!activeMilestone) return;
    setSubmitting(true);
    try {
      // Switches to multipart only when at least one file is attached —
      // otherwise behaves exactly as before (plain JSON body). Mirrors the
      // web app's apiClient.submitMilestoneGrade.
      const criteriaPayload = Object.fromEntries(activeFields.map((f) => [f.key, Number(criteria[f.key]) || 0]));
      let res;
      if (gradeAttachedFiles.length > 0) {
        const formData = new FormData();
        formData.append('givenScore', String(totalScore));
        formData.append('comments', gradeComment);
        formData.append('projectId', activeMilestone.projectId);
        formData.append('criteria', JSON.stringify(criteriaPayload));
        gradeAttachedFiles.forEach((f) => {
          formData.append('files', { uri: f.uri, type: f.mimeType, name: f.name } as any);
        });
        res = await apiClient.post(`/api/projects/milestones/${activeMilestone.id}/grade`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          transformRequest: (data: any) => data,
        });
      } else {
        res = await apiClient.post(`/api/projects/milestones/${activeMilestone.id}/grade`, {
          givenScore: totalScore, // Map your calculated total score
          comments: gradeComment, // Map your text input comment
          projectId: activeMilestone.projectId,
          criteria: criteriaPayload,
        });
      }
      // Group projects: layer each student's individual component on top of
      // the shared group score just submitted above (see
      // submitIndividualGrade). Each student's submission is tried
      // independently — a failure here must not be reported as "the whole
      // grade failed" (via the outer catch below) when the group grade
      // above already saved successfully; that used to be exactly what
      // happened, since this loop had no try/catch of its own.
      const groupStudentIds = (activeMilestone as PendingMilestone).studentIds ?? [];
      const individualFailures: string[] = [];
      for (const sid of groupStudentIds) {
        const raw = individualScores[sid];
        if (raw === undefined || raw.trim() === '') continue;
        try {
          await apiClient.post(`/api/projects/milestones/${activeMilestone.id}/individual-grade`, {
            studentId: sid,
            score: Number(raw),
          });
        } catch (individualError) {
          const idx = groupStudentIds.indexOf(sid);
          individualFailures.push((activeMilestone as PendingMilestone).studentNames?.[idx] ?? sid);
        }
      }

      if (res.status === 200 || res.status === 201 || res.data?.success) {
        if (individualFailures.length > 0) {
          Alert.alert(
            lang === 'he' ? 'הצלחה חלקית' : 'Partial success',
            lang === 'he'
              ? `הציון הקבוצתי נשמר, אך הציון האישי נכשל עבור: ${individualFailures.join(', ')}`
              : `Group grade saved, but the individual score failed for: ${individualFailures.join(', ')}`,
          );
        } else {
          Alert.alert(lang === 'he' ? 'הצלחה' : 'Success', lang === 'he' ? 'הציון נשמר!' : 'Grade submitted!');
        }
        setGradeModal(false);
        setPendingGrades(prev => prev.filter(m => m.id !== activeMilestone.id));
      }
      setGradeModal(false);
      setGradeComment('');
      setIndividualScores({});
      setGradeAttachedFiles([]);
      fetchDashboardData(); // refresh grading list from API
    } catch (error: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        // Surfaces the server's message when there is one — in particular the
        // post-approval grade lock (see projectController.ts submitMilestoneGrade)
        // returns a specific 409 explaining an authorized unlock is needed first,
        // which a generic fallback here would otherwise hide.
        error?.response?.data?.message || (lang === 'he' ? 'שגיאה בשמירת הציון' : 'Failed to submit grade.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Approve-stage counterpart to handleGrade above — the milestone's own
  // configured chain routed the supervisor's current turn through a plain
  // sign-off instead of a numeric grade (see workflowTemplates.ts's
  // ChainStage.action), so GradeMilestoneModal renders Approve/Disapprove
  // buttons instead of the grading form. Reuses the same optional
  // gradeAttachedFiles/gradeComment as the grade flow. Mirrors web's
  // identical GradeMilestoneModal.tsx addition.
  const handleApprove = async () => {
    if (!gradeMilestone) return;
    setSubmitting(true);
    try {
      let res;
      if (gradeAttachedFiles.length > 0) {
        const formData = new FormData();
        if (gradeComment) formData.append('comment', gradeComment);
        gradeAttachedFiles.forEach((f) => {
          formData.append('files', { uri: f.uri, type: f.mimeType, name: f.name } as any);
        });
        res = await apiClient.post(`/api/coordinator/${gradeMilestone.id}/approve`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          transformRequest: (data: any) => data,
        });
      } else {
        res = await apiClient.post(`/api/coordinator/${gradeMilestone.id}/approve`, gradeComment ? { comment: gradeComment } : undefined);
      }
      if (res.data?.partialSignoff) {
        Alert.alert(lang === 'he' ? 'נחתם' : 'Signed', res.data.message);
      } else {
        Alert.alert(lang === 'he' ? 'הצלחה' : 'Success', lang === 'he' ? 'אבן הדרך אושרה' : 'Milestone approved');
      }
      setGradeModal(false);
      setGradeComment('');
      setGradeAttachedFiles([]);
      fetchDashboardData();
    } catch (error: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        error?.response?.data?.message || (lang === 'he' ? 'האישור נכשל' : 'Failed to approve')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (reason: string) => {
    if (!gradeMilestone) return;
    // The modal already enforces "reason, or (CS pilot) a comments file" —
    // the server re-checks which of the two this department accepts.
    if (!reason.trim() && gradeAttachedFiles.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לציין סיבה לדחייה' : 'A reason is required to reject');
      return;
    }
    setSubmitting(true);
    try {
      if (gradeAttachedFiles.length > 0) {
        const formData = new FormData();
        formData.append('reason', reason.trim());
        gradeAttachedFiles.forEach((f) => {
          formData.append('files', { uri: f.uri, type: f.mimeType, name: f.name } as any);
        });
        await apiClient.post(`/api/coordinator/${gradeMilestone.id}/reject`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          transformRequest: (data: any) => data,
        });
      } else {
        await apiClient.post(`/api/coordinator/${gradeMilestone.id}/reject`, { reason: reason.trim() });
      }
      setGradeModal(false);
      setGradeComment('');
      setGradeAttachedFiles([]);
      fetchDashboardData();
    } catch (error: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        error?.response?.data?.message || (lang === 'he' ? 'הדחייה נכשלה' : 'Failed to reject')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEditModal = (project: MyProject | null) => {
    if (!project) return;
    setEditProject(project);
    setEditTitleHe(project.titleHe);
    setEditTitleEn(project.titleEn);
    setEditDegree(project.degreeType as 'bachelors' | 'masters' | '');
    setEditProjectType(project.projectType as 'project' | 'thesis');
    setEditFaculty(project.facultyId);
    setEditDescHe(project.descriptionHe);
    setEditDescEn(project.descriptionEn);
    // Previously never reset — editing project A then B without touching
    // this field silently carried A's skills/file over onto B's save.
    setEditSkills((project.requiredSkills ?? []).join(', '));
    setEditPrereqs(project.prerequisites ?? []);
    setEditMinAvg(project.minAverageGrade ?? null);
    setEditMinCredits(project.minCreditPoints ?? null);
    setEditStartDate(project.projectStartDate && !project.startDateMissing
      ? (() => { const d = new Date(project.projectStartDate); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; })()
      : '');
    setEditProjectFile(project.projectFileUrl ?? null);
    setEditProjectFileName(project.projectFileUrl ? (lang === 'he' ? 'קובץ קיים' : 'Existing file') : null);
    setProjectModal(true);
  };

  // ── Edit project ──────────────────────────────────────────────────────────
  const handleEditProject = async (project: MyProject | null) => {
    if (!project) return;
    if (!editTitleHe.trim() || !editTitleEn.trim()) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'כותרת הפרויקט (עברית ואנגלית) לא יכולה להיות ריקה' : 'Project title (Hebrew and English) cannot be empty'
      );
      return;
    }
    // dd/mm/yyyy → yyyy-mm-dd for the server; empty = leave as is.
    let projectStartDate: string | undefined;
    if (project.importedFromRoster && editStartDate.trim()) {
      const m = editStartDate.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
      if (!m) {
        Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'תאריך ההתחלה צריך להיות בפורמט dd/mm/yyyy' : 'Start date must be dd/mm/yyyy');
        return;
      }
      projectStartDate = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    }
    setSaving(true);
    try {
      await apiClient.put(`/api/supervisor/projects/${project.id}`, {
        titleHe:       editTitleHe,
        titleEn:       editTitleEn,
        descriptionHe: editDescHe,
        descriptionEn: editDescEn,
        degreeType:    editDegree,
        projectType:   editProjectType,
        requiredSkills: editSkills.split(',').map(s => s.trim()).filter(Boolean),
        prerequisites: editPrereqs
          .filter((p) => p.subject.trim())
          .map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null && !Number.isNaN(p.minGrade) ? { minGrade: p.minGrade } : {}) })),
        minAverageGrade: editMinAvg,
        minCreditPoints: editMinCredits,
        ...(editProjectFile ? { projectFileUrl: editProjectFile } : {}),
        ...(projectStartDate ? { projectStartDate } : {}),
      });
      Alert.alert('Success', 'Project updated!');
      setProjectModal(false);
      fetchDashboardData();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e?.response?.data?.message || (lang === 'he' ? 'העדכון נכשל.' : 'Update failed.'));
    } finally {
      setSaving(false);
    }
  };

  // ── Request project erasure ───────────────────────────────────────────────
  // Supervisors can no longer erase a project directly — only ask the
  // coordinator to. See server/src/services/projectErasure.ts.
  const [erasureProject, setErasureProject] = useState<MyProject | null>(null);
  const [erasureReason, setErasureReason] = useState('');
  const [submittingErasure, setSubmittingErasure] = useState(false);

  const submitErasureRequest = async () => {
    if (!erasureProject) return;
    if (!erasureReason.trim()) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש להזין סיבה' : 'A reason is required');
      return;
    }
    setSubmittingErasure(true);
    try {
      await apiClient.requestProjectErasure(erasureProject.id, erasureReason.trim());
      setErasureProject(null);
      setErasureReason('');
      Alert.alert(lang === 'he' ? 'נשלח' : 'Sent', tx('requestErasureSent', lang));
      fetchDashboardData();
    } catch (e) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'שליחת הבקשה נכשלה' : 'Failed to send request');
    } finally {
      setSubmittingErasure(false);
    }
  };

  // L8: the link is fetched from the API (access-checked) — a protected
  // stored URL doesn't open on its own.
  const handleOpenDocument = async (applicationId: string, kind: 'cv' | 'transcript') => {
    try {
      await openApplicationDocument(applicationId, kind);
    } catch (e) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error opening document');
    }
  };

  // CRITICAL FIX: this used to set projectFile to the raw LOCAL device URI
  // and stop there — never actually uploaded anywhere, so publishing a
  // project silently discarded whatever PDF was picked, with no error. Now
  // uploads to the same Cloudinary cloud/preset already used elsewhere in
  // this app (Browseprojects.tsx's CV/transcript upload) and stores the
  // returned hosted URL — the only thing createSupervisorProject/
  // updateSupervisorProject can actually persist as projectFileUrl. The
  // isNew=false (edit) branch was a complete no-op before; it now uploads
  // into its own editProjectFile/editProjectFileName state so it can never
  // leak into (or be leaked into by) the New Project modal's state.
  const pickFile = async (isNew: boolean) => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf' });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];

    setUploadingProjectFile(true);
    try {
      // Uploads through the server (authenticated) rather than straight to
      // Cloudinary — the old path posted directly via a hardcoded unsigned
      // preset anyone could extract from the client bundle and abuse; see
      // AUDIT_CODE_QUALITY_BUTTONS_CLOUDINARY_2026_09_24.md finding #1.
      const formData = new FormData();
      formData.append('files', { uri: asset.uri, type: 'application/pdf', name: asset.name } as any);
      const response = await apiClient.post<{ url: string }>('/api/supervisor/projects/upload-file', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        transformRequest: (data: any) => data,
      });

      if (isNew) {
        setProjectFile(response.data.url);
        setProjectName(asset.name);
      } else {
        setEditProjectFile(response.data.url);
        setEditProjectFileName(asset.name);
      }
    } catch (e) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'העלאת הקובץ נכשלה. נסה שוב.' : 'File upload failed. Please try again.'
      );
    } finally {
      setUploadingProjectFile(false);
    }
  };

  // Optional file(s) attached alongside a grade (e.g. an annotated copy of
  // the student's submission) — never required. Picked files are only sent
  // to the server inside handleGrade's own FormData, not uploaded here.
  const pickGradeFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      multiple: true,
    });
    if (result.canceled || !result.assets?.length) return;
    setGradeAttachedFiles((prev) => [
      ...prev,
      ...result.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType ?? 'application/octet-stream' })),
    ]);
  };

  const removeGradeFile = (index: number) => {
    setGradeAttachedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={ap.primary} />
      </View>
    );
  }

  const pendingApplicationsCount = applications.filter((app) => app.status === 'applied').length;
  const filteredApplications =
    applicationFilter === 'all' ? applications : applications.filter((app) => app.status === applicationFilter);

  const APPLICATION_FILTERS: { key: 'all' | 'applied' | 'approved' | 'meeting_requested' | 'meeting_proposed' | 'meeting_confirmed' | 'rejected'; he: string; en: string }[] = [
    { key: 'all', he: 'הכל', en: 'All' },
    { key: 'applied', he: 'ממתין לטיפול', en: 'Awaiting Response' },
    { key: 'approved', he: 'אושרו', en: 'Approved' },
    { key: 'meeting_proposed', he: 'ממתין לבחירת מועד', en: 'Awaiting Time Pick' },
    { key: 'meeting_confirmed', he: 'פגישה נקבעה', en: 'Meeting Set' },
    { key: 'rejected', he: 'נדחו', en: 'Rejected' },
  ];

  // "active" = has at least one enrolled student; "offered" = posted but no
  // student has been accepted into it yet. Keyed off enrolledStudentIds
  // rather than the project doc's own `status` field — that field is
  // literally 'active' for a freshly-posted, student-less project (see
  // createSupervisorProject) and only flips to 'in_progress' once a
  // student enrolls, the opposite of what "active" means here.
  const PROJECT_FILTERS: { key: 'all' | 'active' | 'offered'; he: string; en: string }[] = [
    { key: 'all', he: 'הכל', en: 'All' },
    { key: 'active', he: 'פעילים', en: 'Active' },
    { key: 'offered', he: 'מוצעים', en: 'Offered' },
  ];
  const filteredProjects =
    projectFilter === 'all'
      ? myProjects
      : myProjects.filter((p) =>
          projectFilter === 'active'
            ? (p.enrolledStudentIds?.length ?? 0) > 0 || !!p.awaitingRosterStudent
            : (p.enrolledStudentIds?.length ?? 0) === 0 && !p.awaitingRosterStudent
        );

  return (
    <SafeAreaView style={styles.root}>
      <TopBar
        name={supervisorName}
        role="supervisor"
        lang={lang}
        isRtl={isRtl}
        onToggleLang={() => setLang(lang === 'he' ? 'en' : 'he')}
        isHome
      />

      {/* Stats row — each card is a quick jump to the tab that actually
          lists those items, same "tap the metric, land on the right
          screen" convention as the coordinator dashboard's overview cards,
          so a supervisor never has to go hunting for where a stat came from. */}
      <View style={[styles.statsRow, isRtl && styles.rowReverse]}>
        <StatCard emoji="📁" value={myProjects.length}
          label={lang === 'he' ? 'הפרויקטים שלי' : 'My Projects'} color={ap.primary} isRtl={isRtl}
          onPress={() => setActiveTab('projects')} />
        <View style={styles.statGap} />
        <StatCard emoji="📨" value={pendingApplicationsCount}
          label={lang === 'he' ? 'מועמדויות ממתינות' : 'Pending Applications'} color="#F59E0B" isRtl={isRtl}
          onPress={() => setActiveTab('applications')} />
        <View style={styles.statGap} />
        <StatCard emoji="✏️" value={pendingGrades.length}
          label={lang === 'he' ? 'ממתינות לציון' : 'Need Grading'} color="#8B5CF6" isRtl={isRtl}
          onPress={() => setActiveTab('grading')} />
      </View>

      <QuickTasksPanel
        lang={lang}
        myProjects={myProjects}
        applications={applications}
        pendingGrades={pendingGrades}
        milestoneLabel={(m) => milestoneDisplayName(m, lang, MILESTONE_LABEL)}
        onOpenGrade={(m) => {
          setExpandedCards((prev) => ({ ...prev, [m.id]: true }));
          focusItem('grading', `grade-${m.id}`, false);
        }}
        onOpenProject={(p) => {
          const cm = p.currentMilestone;
          // A CS thesis exam in its exam_* steps is worked on in the thesis
          // exam screen — nothing to do for it in the project card.
          if (cm?.id && isThesisExamStep(cm)) {
            router.push(`/thesis-exam?milestoneId=${encodeURIComponent(cm.id)}` as any);
            return;
          }
          // Already submitted and waiting on this supervisor — graded on the
          // Grading tab, not in the project card.
          const pending = cm?.id ? pendingGrades.find((g) => g.id === cm.id) : undefined;
          if (pending) {
            setExpandedCards((prev) => ({ ...prev, [pending.id]: true }));
            focusItem('grading', `grade-${pending.id}`, false);
            return;
          }
          const filterChanges = projectFilter !== 'all';
          setProjectFilter('all');
          if (cm) setOpenMilestoneRequest({ projectId: p.id, milestoneId: cm.id ?? null, milestoneType: cm.type, nonce: nextNonce() });
          focusItem('projects', `proj-${p.id}`, filterChanges);
        }}
        onOpenApplication={(a) => {
          const filterChanges = applicationFilter !== 'all';
          setApplicationFilter('all');
          setExpandedCards((prev) => ({ ...prev, [a.id]: true }));
          focusItem('applications', `app-${a.id}`, filterChanges);
        }}
        onOpenCommitteeReview={(milestoneId) => router.push(`/committees?milestoneId=${encodeURIComponent(milestoneId)}` as any)}
      />

      {/* Tabs */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabBar}>
        {([
          { key: 'applications', heLabel: 'מועמדויות',  enLabel: 'Applications', badge: pendingApplicationsCount  },
          { key: 'grading',      heLabel: 'מתן ציונים', enLabel: 'Grading',      badge: pendingGrades.length },
          { key: 'recommend', heLabel: 'המלצת בוחנים', enLabel: 'Recommend Examiners', badge: 0 },
        ] as const).map((tab) => (
          <TourTarget key={tab.key} tourKey={tab.key}>
            <Pressable
              style={[styles.tab, activeTab === tab.key && styles.tabActive]}
              onPress={() => setActiveTab(tab.key)}
              accessibilityRole="button"
            >
              <Text style={[styles.tabText, activeTab === tab.key && styles.tabTextActive]} numberOfLines={1}>
                {lang === 'he' ? tab.heLabel : tab.enLabel}
              </Text>
              {tab.badge > 0 && (
                <View style={[styles.tabBadge, activeTab === tab.key && styles.tabBadgeActive]}>
                  <Text style={styles.tabBadgeText}>{tab.badge}</Text>
                </View>
              )}
            </Pressable>
          </TourTarget>
        ))}
        <TourTarget tourKey="signoffs">
          <Pressable
            style={[styles.tab, activeTab === 'signoffs' && styles.tabActive]}
            onPress={() => setActiveTab('signoffs')}
            accessibilityRole="button"
          >
            <Text style={[styles.tabText, activeTab === 'signoffs' && styles.tabTextActive]} numberOfLines={1}>
              {lang === 'he' ? 'ממתין לאישור ציונים ובוחנים' : 'Awaiting Grade/Examiner Approval'}
            </Text>
            {(unreadByTargetScreen['supervisor_signoffs'] ?? 0) > 0 && (
              <View style={[styles.tabBadge, activeTab === 'signoffs' && styles.tabBadgeActive]}>
                <Text style={styles.tabBadgeText}>{unreadByTargetScreen['supervisor_signoffs']}</Text>
              </View>
            )}
          </Pressable>
        </TourTarget>
        <TourTarget tourKey="projects">
          <Pressable
            style={[styles.tab, activeTab === 'projects' && styles.tabActive]}
            onPress={() => setActiveTab('projects')}
            accessibilityRole="button"
          >
            <Text style={[styles.tabText, activeTab === 'projects' && styles.tabTextActive]} numberOfLines={1}>
              {lang === 'he' ? 'פרויקטים' : 'Projects'}
            </Text>
            {myProjects.length > 0 && (
              <View style={[styles.tabBadge, activeTab === 'projects' && styles.tabBadgeActive]}>
                <Text style={styles.tabBadgeText}>{myProjects.length}</Text>
              </View>
            )}
          </Pressable>
        </TourTarget>
      </ScrollView>

      <ScrollView ref={contentScrollRef} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

        {/* ════ PROJECTS TAB ════ */}
        {activeTab === 'projects' && (
          <>
            <DefenseDatePicksPanel lang={lang} />
            <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }, isRtl && styles.rowReverse]}>
              {PROJECT_FILTERS.map((f) => (
                <Pressable
                  key={f.key}
                  onPress={() => setProjectFilter(f.key)}
                  accessibilityRole="button"
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 20,
                    backgroundColor: projectFilter === f.key ? ap.primary : ap.surfaceContainerLow,
                    borderWidth: 1,
                    borderColor: projectFilter === f.key ? ap.primary : ap.outlineVariant,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: projectFilter === f.key ? ap.onPrimary : ap.onSurfaceVariant }}>
                    {lang === 'he' ? f.he : f.en}
                  </Text>
                </Pressable>
              ))}
            </View>
            {!filteredProjects || filteredProjects.length === 0 ? (
              <EmptyState
                emoji="📭"
                text={
                  myProjects.length === 0
                    ? lang === 'he' ? 'טרם פרסמת פרויקטים' : 'No projects posted yet'
                    : lang === 'he' ? 'אין פרויקטים התואמים את הסינון' : 'No projects match this filter'
                }
              />
            ) : (
              filteredProjects.map((p) => {
                const fc = getFacultyColor(p.facultyId);
                const urgencyColor = p.currentMilestone?.urgency ? URGENCY_COLOR[p.currentMilestone.urgency] : 'transparent';
                return (
                  <View
                    key={p.id}
                    onLayout={onItemLayout(`proj-${p.id}`)}
                    style={{ borderWidth: 3, borderColor: focusKey === `proj-${p.id}` ? ap.primary : urgencyColor, borderRadius: 22, padding: 3, marginBottom: 14 }}
                  >
                  <View style={[styles.projectCard, { marginBottom: 0 }, isRtl ? { borderRightColor: fc.primary, borderRightWidth: 4 } : { borderLeftColor: fc.primary, borderLeftWidth: 4 }]}>
                    <View style={[styles.row, isRtl && styles.rowReverse, { marginBottom: 8 }]}>
                      <FacultyBadge facultyId={p.facultyId} lang={lang} />
                      <View style={styles.rowGap} />
                      <StatusBadge status={p.status} lang={lang} />
                    </View>
                    <Text style={[styles.cardTitle, isRtl && styles.textRight]}>
                      {lang === 'he' ? p.titleHe : p.titleEn}
                    </Text>
                    {(p.titleIsPlaceholder || p.startDateMissing) && (
                      <Pressable
                        onPress={() => handleOpenEditModal(p)}
                        accessibilityRole="button"
                        style={[styles.row, isRtl && styles.rowReverse, { flexWrap: 'wrap', gap: 6, marginTop: 6 }]}
                      >
                        {p.titleIsPlaceholder && (
                          <Text style={{ backgroundColor: '#FEE2E2', color: '#DC2626', fontWeight: '700', fontSize: 11, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                            ✏️ {lang === 'he' ? 'שם זמני — יש לעדכן' : 'Temporary name — rename'}
                          </Text>
                        )}
                        {p.startDateMissing && (
                          <Text style={{ backgroundColor: '#FEE2E2', color: '#DC2626', fontWeight: '700', fontSize: 11, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                            📅 {lang === 'he' ? 'חסר תאריך התחלה' : 'Start date missing'}
                          </Text>
                        )}
                      </Pressable>
                    )}
                    <View style={[styles.row, isRtl && styles.rowReverse, { marginTop: 6 }]}>
                      <Text style={[styles.cardMeta, isRtl && styles.textRight]}>
                        {(p.degreeTypes?.length ? p.degreeTypes : [p.degreeType])
                          .map((d) => (lang === 'he'
                            ? d === 'bachelors' ? 'תואר ראשון' : 'תואר שני'
                            : d === 'bachelors' ? "Bachelor's" : "Master's"))
                          .join('/')}
                        {' · '}
                        {(p.projectTypes?.length ? p.projectTypes : [p.projectType])
                          .map((tp) => (lang === 'he'
                            ? tp === 'project' ? 'פרויקט' : 'תזה'
                            : tp === 'project' ? 'Project' : 'Thesis'))
                          .join('/')}
                        {' · '}
                        {/* Enrolled students by name, not a count (supervisor feedback). */}
                        {(p.enrolledStudents?.length ?? 0) > 0
                          ? `👤 ${p.enrolledStudents!.map((st) => st.name || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')).join(', ')}`
                          : lang === 'he' ? 'אין סטודנטים רשומים עדיין' : 'No students enrolled yet'}
                      </Text>
                    </View>

                    {p.awaitingRosterStudent && (
                      <Text style={{ marginTop: 6, fontSize: 12, color: '#6B7280', textAlign: lang === 'he' ? 'right' : 'left' }}>
                        {lang === 'he'
                          ? `⏳ ממתין להרשמת ${p.rosterStudentName || 'הסטודנט/ית'} למערכת — אבני הדרך ייפתחו כשיירשם/תירשם`
                          : `⏳ Waiting for ${p.rosterStudentName || 'the student'} to sign up — milestones open once they do`}
                      </Text>
                    )}

                    {(p.enrolledStudents?.length ?? 0) > 0 && (
                      <View style={{ marginTop: 6 }}>
                        {p.enrolledStudents!.map((s) => (
                          <Text key={s.id} style={[styles.cardMeta, isRtl && styles.textRight]}>
                            👤 {s.name || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')}
                            {s.degreeType ? ` · ${s.degreeType === 'bachelors' ? (lang === 'he' ? 'תואר ראשון' : "Bachelor's") : (lang === 'he' ? 'תואר שני' : "Master's")}` : ''}
                            {s.yearOfStudy ? ` · ${lang === 'he' ? 'שנה' : 'Year'} ${s.yearOfStudy}` : ''}
                          </Text>
                        ))}
                      </View>
                    )}

                    {p.currentMilestone && (
                      <Text style={[styles.cardMeta, isRtl && styles.textRight, { marginTop: 6, fontWeight: '700', color: urgencyColor }]}>
                        🗓 {lang === 'he' ? p.currentMilestone.nameHe : p.currentMilestone.nameEn}
                        {p.currentMilestone.daysLeft !== null &&
                          ` — ${
                            p.currentMilestone.daysLeft < 0
                              ? lang === 'he'
                                ? `באיחור של ${Math.abs(p.currentMilestone.daysLeft)} ימים`
                                : `${Math.abs(p.currentMilestone.daysLeft)}d overdue`
                              : (p.currentMilestone.type !== 'defense' && underADayLeftLabel(p.currentMilestone.dueDate, lang)) || (lang === 'he'
                                ? `${p.currentMilestone.daysLeft} ימים נותרו`
                                : `${p.currentMilestone.daysLeft}d left`)
                          }`}
                      </Text>
                    )}

                    {p.thesisClosingForm && (
                      <Pressable
                        onPress={() => router.push(`/thesis-closing-form?projectId=${encodeURIComponent(p.id)}&lang=${lang}` as any)}
                        accessibilityRole="button"
                        style={{ marginTop: 8, borderWidth: 1, borderColor: p.thesisClosingForm.status === 'open' ? '#2E86FF' : '#D0D7E5', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 }}
                      >
                        <Text style={[styles.cardMeta, isRtl && styles.textRight, { fontWeight: '700', color: p.thesisClosingForm.status === 'open' ? '#2E86FF' : '#555' }]}>
                          📄 {lang === 'he' ? 'טופס מעקב בסיום תזה' : 'Thesis closing form'}
                          {' — '}
                          {p.thesisClosingForm.status === 'open'
                            ? (lang === 'he' ? 'למילוי וחתימה' : 'fill in and sign')
                            : (lang === 'he' ? '✓ הוגש — לצפייה' : '✓ submitted — view')}
                        </Text>
                      </Pressable>
                    )}

                    {(p.applicationIds?.length ?? 0) > 0 && (
                      <View style={styles.appCount}>
                        <Text style={styles.appCountText}>
                          📨 {p.applicationIds?.length ?? 0}{' '}
                          {lang === 'he' ? 'מועמדויות' : 'applications'}
                        </Text>
                      </View>
                    )}
                    <View style={[styles.actionRow, isRtl && styles.rowReverse]}>
                      <Pressable style={[styles.actionBtn, styles.editBtn]} onPress={() => handleOpenEditModal(p)} accessibilityRole="button">
                        <Text style={styles.actionBtnText}>{lang === 'he' ? 'עריכה' : 'Edit'}</Text>
                      </Pressable>
                      <Pressable style={[styles.actionBtn, styles.deleteBtn]} onPress={() => setErasureProject(p)} accessibilityRole="button">
                        <Text style={styles.actionBtnText}>{tx('requestErasure', lang)}</Text>
                      </Pressable>
                    </View>

                    <ProjectWorkflowSection
                      lang={lang}
                      projectId={p.id}
                      project={p}
                      openRequest={openMilestoneRequest?.projectId === p.id ? openMilestoneRequest : null}
                    />
                  </View>
                  </View>
                );
              })
            )}
          </>
        )}
        {/* ════ APPLICATIONS TAB ════ */}
        {activeTab === 'applications' && (
          <>
            <SupervisorIdeasPanel lang={lang} isRtl={isRtl} onProjectCreated={() => fetchDashboardData(true)} />
            {calendarParam === 'connected' && (
              <View style={{ backgroundColor: '#ECFDF5', borderRadius: 10, padding: 10, marginBottom: 12 }}>
                <Text style={{ fontSize: 12, color: '#166534', fontWeight: '600' }}>
                  ✅ {lang === 'he' ? 'יומן Google חובר בהצלחה.' : 'Google Calendar connected successfully.'}
                </Text>
              </View>
            )}
            {calendarParam === 'error' && (
              <View style={{ backgroundColor: '#FEF2F2', borderRadius: 10, padding: 10, marginBottom: 12 }}>
                <Text style={{ fontSize: 12, color: '#B91C1C', fontWeight: '600' }}>
                  {lang === 'he' ? 'חיבור יומן Google נכשל, נסה שוב.' : 'Failed to connect Google Calendar — please try again.'}
                </Text>
              </View>
            )}
            {calendarStatus?.configured && !calendarStatus.connected && (
              <View style={[
                { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
                { backgroundColor: ap.surfaceContainerLow, borderRadius: 12, borderWidth: 1, borderColor: ap.outlineVariant, padding: 10, marginBottom: 12 },
                isRtl && styles.rowReverse,
              ]}>
                <Text style={{ fontSize: 12, color: ap.onSurface, flex: 1 }}>
                  📅 {lang === 'he'
                    ? 'חבר/י יומן Google כדי שפגישות מאושרות ייכנסו ליומנך אוטומטית.'
                    : 'Connect Google Calendar so confirmed meetings are added to your calendar automatically.'}
                </Text>
                <Pressable
                  onPress={connectCalendar}
                  accessibilityRole="button"
                  style={{ backgroundColor: ap.primary, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }}
                >
                  <Text style={{ color: ap.onPrimary, fontSize: 12, fontWeight: '700' }}>
                    {lang === 'he' ? 'חבר יומן' : 'Connect Calendar'}
                  </Text>
                </Pressable>
              </View>
            )}
            <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }, isRtl && styles.rowReverse]}>
              {APPLICATION_FILTERS.map((f) => (
                <Pressable
                  key={f.key}
                  onPress={() => setApplicationFilter(f.key)}
                  accessibilityRole="button"
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 20,
                    backgroundColor: applicationFilter === f.key ? ap.primary : ap.surfaceContainerLow,
                    borderWidth: 1,
                    borderColor: applicationFilter === f.key ? ap.primary : ap.outlineVariant,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: applicationFilter === f.key ? ap.onPrimary : ap.onSurfaceVariant }}>
                    {lang === 'he' ? f.he : f.en}
                  </Text>
                </Pressable>
              ))}
            </View>
            {comparableProjects(applications).length > 0 && (
              <Pressable
                onPress={() => setCompareOpen(true)}
                accessibilityRole="button"
                style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 12 }}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: ap.onSurface }}>⚖️ {lang === 'he' ? 'השוואת מועמדים' : 'Compare applicants'}</Text>
              </Pressable>
            )}
            {compareOpen && (
              <CompareApplicantsModal visible lang={lang} applications={applications} onClose={() => setCompareOpen(false)} />
            )}
            {filteredApplications.length === 0 ? (
              <EmptyState
                emoji="📬"
                text={
                  applicationFilter === 'all'
                    ? lang === 'he' ? 'אין מועמדויות חדשות' : 'No pending applications'
                    : lang === 'he' ? 'אין מועמדויות התואמות את הסינון' : 'No applications match this filter'
                }
              />
            ) : (
              filteredApplications.map((app) => {
                const isExpanded = expandedCards[app.id] ?? false;
                return (
                  <Pressable
                    key={app.id}
                    onLayout={onItemLayout(`app-${app.id}`)}
                    style={[styles.appCard, focusRing(`app-${app.id}`)]}
                    onPress={() => toggleCardExpansion(app.id)}
                    accessibilityRole="button"
                  >
                    {/* ── Always visible header ── */}
                    <View style={[styles.row, isRtl && styles.rowReverse, { justifyContent: 'space-between' }]}>
                      <Text style={[styles.appProjectLabel, isRtl && styles.textRight, { flex: 1 }]}>
                        📁 {lang === 'he' ? app.projectTitleHe : app.projectTitleEn}
                      </Text>
                      <Text style={{ fontSize: 18, color: ap.onSurfaceVariant }}>{isExpanded ? '▲' : '▼'}</Text>
                    </View>

                    <View style={[styles.row, isRtl && styles.rowReverse, { marginVertical: 8 }]}>
                      <View style={styles.studentAvatar}>
                        <Text style={styles.studentAvatarText}>
                          {app.studentName?.charAt(0)?.toUpperCase() ?? 'S'}
                        </Text>
                      </View>
                      <View style={{ marginLeft: isRtl ? 0 : 10, marginRight: isRtl ? 10 : 0, flex: 1 }}>
                        <Text style={[styles.studentName, isRtl && styles.textRight]}>
                          {app.studentName || (lang === 'he' ? 'שם לא זמין' : 'Name unavailable')}
                        </Text>
                        <Text style={[styles.studentEmail, isRtl && styles.textRight]}>
                          {app.studentEmail}
                        </Text>
                        {/* ← Degree shown here, always visible */}
                        {app.degreeType ? (
                          <Text style={[styles.cardMeta, isRtl && styles.textRight]}>
                            🎓 {lang === 'he'
                              ? app.degreeType === 'bachelors' ? 'תואר ראשון' : 'תואר שני'
                              : app.degreeType === 'bachelors' ? "Bachelor's" : "Master's"}
                          </Text>
                        ) : null}
                      </View>
                      <StatusBadge status={app.status} lang={lang} />
                    </View>

                    {app.autoClosedReason === 'accepted_elsewhere' && (
                      <View style={{ marginTop: 8, backgroundColor: '#FFF8E1', borderRadius: 10, paddingVertical: 6, paddingHorizontal: 10 }}>
                        <Text style={[{ fontSize: 12, color: '#6D4C00' }, isRtl && styles.textRight]}>
                          🔒 {lang === 'he'
                            ? 'נסגר אוטומטית — הסטודנט/ית התקבל/ה לפרויקט אחר'
                            : 'Auto-closed — the student was accepted into another project'}
                        </Text>
                      </View>
                    )}

                    {/* ── Expanded content ── */}
                    {isExpanded && (
                      <>
                        {/* Submitted date */}
                        {app.submittedAt && (
                          <Text style={[styles.cardMeta, isRtl && styles.textRight, { marginBottom: 8 }]}>
                            🗓 {lang === 'he' ? 'הוגש ב:' : 'Submitted:'}{' '}
                            {new Date(
                              app.submittedAt?.seconds
                                ? app.submittedAt.seconds * 1000
                                : app.submittedAt
                            ).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}
                          </Text>
                        )}

                        {/* Date the supervisor answered (approve/reject/meeting) */}
                        {app.reviewedAt && REVIEWED_LABEL[app.status] && app.autoClosedReason !== 'accepted_elsewhere' && (
                          <Text style={[styles.cardMeta, isRtl && styles.textRight, { marginBottom: 8 }]}>
                            ✅ {REVIEWED_LABEL[app.status][lang]}{' '}
                            {new Date(
                              app.reviewedAt?.seconds
                                ? app.reviewedAt.seconds * 1000
                                : app.reviewedAt
                            ).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US')}
                          </Text>
                        )}

                        {/* Cover note */}
                        {app.coverNote ? (
                          <View style={styles.coverNote}>
                            <Text style={[styles.coverNoteText, isRtl && styles.textRight]}>
                              {app.coverNote}
                            </Text>
                          </View>
                        ) : (
                          <Text style={[styles.cardMeta, isRtl && styles.textRight, { marginBottom: 8, fontStyle: 'italic' }]}>
                            {lang === 'he' ? 'אין מכתב מוטיבציה' : 'No cover note provided'}
                          </Text>
                        )}

                        {/* Documents */}
                        <View style={[styles.docsRow, isRtl && styles.rowReverse]}>
                          {app.transcriptUrl ? (
                            <Pressable
                              style={styles.docChip}
                              onPress={(e) => { e.stopPropagation?.(); handleOpenDocument(app.id, 'transcript'); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.docChipText}>📄 {lang === 'he' ? 'גיליון ציונים' : 'Transcript'}</Text>
                            </Pressable>
                          ) : null}
                          {app.cvUrl ? (
                            <Pressable
                              style={styles.docChip}
                              onPress={(e) => { e.stopPropagation?.(); handleOpenDocument(app.id, 'cv'); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.docChipText}>📋 {lang === 'he' ? 'קורות חיים' : 'CV'}</Text>
                            </Pressable>
                          ) : null}
                        </View>

                        {/* AI CV-vs-prerequisites screening */}
                        {app.aiScreening && (
                          <View style={[
                            styles.coverNote,
                            {
                              backgroundColor: app.aiScreening.verdict === 'strong_fit' ? '#ECFDF5'
                                : app.aiScreening.verdict === 'partial_fit' ? '#FFFBEB'
                                : app.aiScreening.verdict === 'weak_fit' ? '#FEF2F2'
                                : '#F1F5F9',
                            },
                          ]}>
                            <Text style={[styles.cardMeta, isRtl && styles.textRight, { fontWeight: '700', marginBottom: 4 }]}>
                              🤖 {lang === 'he' ? 'התאמת קורות חיים לדרישות:' : 'CV-vs-prerequisites fit:'}{' '}
                              {app.aiScreening.verdict === 'strong_fit' ? (lang === 'he' ? 'התאמה גבוהה' : 'Strong fit')
                                : app.aiScreening.verdict === 'partial_fit' ? (lang === 'he' ? 'התאמה חלקית' : 'Partial fit')
                                : app.aiScreening.verdict === 'weak_fit' ? (lang === 'he' ? 'התאמה חלשה' : 'Weak fit')
                                : (lang === 'he' ? 'לא ניתן להעריך' : 'Unable to assess')}
                            </Text>
                            <Text style={[styles.coverNoteText, isRtl && styles.textRight]}>
                              {app.aiScreening.reasoning}
                            </Text>
                          </View>
                        )}

                        {/* AI review — independent pass/fail checks rolled into one recommendation */}
                        {app.aiReview && (
                          <View style={[
                            styles.coverNote,
                            {
                              backgroundColor: app.aiReview.recommendation === 'approve' ? '#ECFDF5'
                                : app.aiReview.recommendation === 'meeting' ? '#FFFBEB'
                                : '#FEF2F2',
                            },
                          ]}>
                            <Text style={[styles.cardMeta, isRtl && styles.textRight, { fontWeight: '700', marginBottom: 4 }]}>
                              🤖 {lang === 'he' ? 'בדיקת AI:' : 'AI review:'}{' '}
                              {app.aiReview.recommendation === 'approve' ? (lang === 'he' ? '✓ מומלץ לאשר' : '✓ Recommend approving')
                                : app.aiReview.recommendation === 'meeting' ? (lang === 'he' ? '📅 מומלץ לתאם פגישה' : '📅 Recommend a meeting')
                                : (lang === 'he' ? '✕ מומלץ לדחות' : '✕ Recommend rejecting')}
                            </Text>
                            {app.aiReview.checks.map((c) => (
                              <Text key={c.id} style={[styles.coverNoteText, isRtl && styles.textRight]}>
                                {c.passed === true ? '✅' : c.passed === false ? '❌' : '❓'} {lang === 'he' ? c.labelHe : c.labelEn}
                                {c.reasoning ? ` — ${c.reasoning}` : ''}
                              </Text>
                            ))}
                          </View>
                        )}

                        {app.status === 'meeting_proposed' && !!app.meetingSlots?.length && (
                          <View style={[styles.coverNote, { backgroundColor: '#FFFBEB' }]}>
                            <Text style={[styles.cardMeta, isRtl && styles.textRight, { fontWeight: '700', marginBottom: 4 }]}>
                              📅 {lang === 'he' ? 'המועדים שהוצעו — ממתין לבחירת הסטודנט/ית:' : 'Proposed times — awaiting the student\'s pick:'}
                            </Text>
                            {app.meetingSlots.map((slot: string) => (
                              <Text key={slot} style={[styles.coverNoteText, isRtl && styles.textRight]}>
                                • {new Date(slot).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}
                              </Text>
                            ))}
                          </View>
                        )}

                        {app.status === 'meeting_confirmed' && !!app.meetingDate && (
                          <View style={[styles.coverNote, { backgroundColor: '#ECFDF5' }]}>
                            <Text style={[styles.cardMeta, isRtl && styles.textRight, { fontWeight: '700' }]}>
                              ✅ {lang === 'he' ? 'נקבעה פגישה בתאריך' : 'Meeting confirmed for'}{' '}
                              {new Date(app.meetingDate).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'full', timeStyle: 'short' })}
                            </Text>
                          </View>
                        )}

                        {/* Decision buttons — hidden once a final decision (approved/rejected) is made */}
                        {['applied', 'meeting_requested', 'meeting_proposed', 'meeting_confirmed'].includes(app.status) && (
                          <View style={[styles.decisionRow, isRtl && styles.rowReverse]}>
                            <Pressable
                              style={styles.approveBtn}
                              onPress={(e) => { e.stopPropagation?.(); handleDecision(app.id, app.projectId, 'approved', app.studentId); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.approveBtnText}>✓ {lang === 'he' ? 'אשר' : 'Approve'}</Text>
                            </Pressable>
                            <Pressable
                              style={styles.meetingBtn}
                              onPress={(e) => { e.stopPropagation?.(); setProposingMeetingFor(app); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.meetingBtnText}>
                                📅 {app.status === 'meeting_proposed' || app.status === 'meeting_confirmed'
                                  ? (lang === 'he' ? 'הצע מועדים חדשים' : 'Propose New Times')
                                  : (lang === 'he' ? 'הצע פגישה' : 'Propose Meeting')}
                              </Text>
                            </Pressable>
                            <Pressable
                              style={styles.rejectBtn}
                              onPress={(e) => { e.stopPropagation?.(); handleDecision(app.id, app.projectId, 'rejected', app.studentId); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.rejectBtnText}>✕ {lang === 'he' ? 'דחה' : 'Reject'}</Text>
                            </Pressable>
                          </View>
                        )}
                      </>
                    )}
                  </Pressable>
                );
              })
            )}
          </>
        )}
        {/* ════ GRADING TAB ════ */}
        {activeTab === 'grading' && (
          <>
            {pendingGrades.length === 0 ? (
              <EmptyState emoji="✅" text={lang === 'he' ? 'אין הגשות הממתינות לציון' : 'No submissions awaiting grading'} />
            ) : (
              pendingGrades.map((m) => {
                const fc    = getFacultyColor(m.facultyId);
                const isExpanded = expandedCards[m.id] ?? false;
                const label = milestoneDisplayName(m, lang, MILESTONE_LABEL);
                // Calculate timing metadata
                const dueTime = m.dueDate ? new Date(m.dueDate).getTime() : null;
                const submitTime = m.submittedAt ? new Date(m.submittedAt).getTime() : null;
                
                let targetDaysText = '';
                let targetDaysColor: string = ap.onSurfaceVariant;

                if (dueTime && submitTime) {
                  const diffMs = dueTime - submitTime;
                  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                  
                  if (diffDays > 0) {
                    targetDaysText = lang === 'he' ? `✅ הוגש בזמן (${diffDays} ${tx('daysLeft', lang)})` : `✅ Submitted on time (${diffDays} ${tx('daysLeft', lang)})`;
                    targetDaysColor = '#10B981';
                  } else if (diffDays === 0) {
                    targetDaysText = lang === 'he' ? '✅ הוגש ביום היעד' : '✅ Submitted today on due date';
                    targetDaysColor = '#F59E0B';
                  } else {
                    targetDaysText = lang === 'he' ? `⚠️ איחור של ${Math.abs(diffDays)} ימים` : `⚠️ ${Math.abs(diffDays)} ${tx('daysOverdue', lang)}`;
                    targetDaysColor = '#D32F2F';
                  }
                }
                return (
                  <Pressable
                    key={m.id}
                    onLayout={onItemLayout(`grade-${m.id}`)}
                    style={[styles.gradeCard, focusRing(`grade-${m.id}`), isRtl ? { borderRightColor: fc.primary, borderRightWidth: 4 } : { borderLeftColor: fc.primary, borderLeftWidth: 4 }]}
                    onPress={() => toggleCardExpansion(m.id)}
                    accessibilityRole="button"
                  >
                    {/* Header Content Info */}
                    <View style={[styles.row, isRtl && styles.rowReverse, { justifyContent: 'space-between', alignItems: 'center' }]}>
                      <Text style={[styles.gradeMilestoneType, { color: fc.primary, marginBottom: 0, flexShrink: 1 }, isRtl && styles.textRight]}>
                        {label}
                      </Text>
                      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ backgroundColor: '#fbf3e3', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 }}>
                          <Text style={{ fontSize: 10, fontWeight: '700', color: '#b8862e', textTransform: 'uppercase' }}>
                            📤 {lang === 'he' ? 'הוגש' : 'Submitted'}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 16, color: ap.onSurfaceVariant }}>{isExpanded ? '▲' : '▼'}</Text>
                      </View>
                    </View>

                    <Text style={[styles.gradeProjectTitle, isRtl && styles.textRight, { marginTop: 6 }]}>
                      📁 {(() => {
                          // Milestone doc may have empty title — fall back to myProjects lookup
                          const titleHe = m.projectTitleHe || myProjects.find(p => p.id === m.projectId)?.titleHe || '';
                          const titleEn = m.projectTitleEn || myProjects.find(p => p.id === m.projectId)?.titleEn || '';
                          return lang === 'he' ? titleHe : titleEn;
                        })()}
                    </Text>
                    <Text style={[styles.gradeStudents, isRtl && styles.textRight]}>
                      👤 {m.studentNames.join(', ')}
                    </Text>

                    {/* ── Collapsed vs Expanded Area ── */}
                    {!isExpanded ? (
                      m.fileUrls.length > 0 && (
                        <Text style={styles.filesNote}>
                          📎 {m.fileUrls.length} {lang === 'he' ? 'קבצים מצורפים' : 'files attached'}
                        </Text>
                      )
                    ) : (
                      <View style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: ap.outlineVariant, paddingTop: 10 }}>
                        {/* 1. Days info / Status logic */}
                        {targetDaysText ? (
                          <Text style={[isRtl && styles.textRight, { color: targetDaysColor, fontWeight: '600', marginBottom: 8, fontSize: 13 }]}>
                            {targetDaysText}
                          </Text>
                        ) : null}

                        {/* Submission note if it exists */}
                        {m.submissionNote ? (
                          <Text style={[styles.submissionNote, isRtl && styles.textRight, { marginBottom: 12 }]}>
                            💬 {m.submissionNote}
                          </Text>
                        ) : null}

                        {/* 2. Submitted Files — icon + real filename chips,
                            matching the "Mobile Milestone Tracker with Files"
                            card design (components/MilestoneRoadmap.tsx). */}
                        {m.fileUrls.length > 0 ? (
                          <View>
                            <Text style={{ fontSize: 9, fontWeight: '700', color: milestonePalette.onSurfaceVariant, textTransform: 'uppercase', marginBottom: 6 }}>
                              {lang === 'he' ? 'קבצים שהוגשו' : 'Submitted Files'}
                            </Text>
                            <View style={[styles.docsRow, isRtl && styles.rowReverse, { marginBottom: 12, flexWrap: 'wrap' }]}>
                              {m.fileUrls.map((url, uIdx) => (
                                <Pressable
                                  key={uIdx}
                                  style={[styles.docChip, { backgroundColor: milestonePalette.surfaceContainerLow, borderColor: milestonePalette.outlineVariant, borderWidth: 1, maxWidth: 220 }]}
                                  onPress={(e) => {
                                    e.stopPropagation();
                                    // Submitted milestone files' Cloudinary URLs carry no
                                    // file extension, so handing the raw URL to the OS via
                                    // Linking.openURL (like handleOpenDocument does for CVs/
                                    // transcripts below) can't be viewed reliably — same web
                                    // bug just fixed for the supervisor/coordinator dashboards.
                                    // coordinator/home.tsx and examinor/home.tsx already route
                                    // milestone files through /pdfViewer instead, which
                                    // downloads the file locally and re-tags it as a .pdf
                                    // before opening it — do the same here.
                                    router.push({ pathname: '/pdfViewer', params: { url } });
                                  }}
                                  accessibilityRole="button"
                                >
                                  <Text style={[styles.docChipText, { color: milestonePalette.onSurface }]} numberOfLines={1}>
                                    📄 {fileNameFromUrl(url, uIdx, lang)}
                                  </Text>
                                </Pressable>
                              ))}
                            </View>
                          </View>
                        ) : (
                          <Text style={[isRtl && styles.textRight, { fontStyle: 'italic', color: ap.onSurfaceVariant, marginBottom: 12, fontSize: 12 }]}>
                            {lang === 'he' ? 'אין קבצים מצורפים להורדה' : 'No attached files available'}
                          </Text>
                        )}

                        {/* research_proposal's supervisor stage is a pure
                            sign-off ('approve'), not a numeric grade — see
                            addResearchProposalStudentForm.ts — so it gets its
                            own button instead of opening GradeMilestoneModal. */}
                        {m.signedForm ? (
                          <Pressable
                            style={[styles.gradeBtn, { backgroundColor: fc.primary, marginTop: 4 }]}
                            onPress={(e) => { e.stopPropagation(); router.push(`/proposal-approval-form?milestoneId=${encodeURIComponent(m.id)}&lang=${lang}` as any); }}
                            accessibilityRole="button"
                          >
                            <Text style={styles.gradeBtnText}>📝 {lang === 'he' ? 'מילוי וחתימה על טופס האישור' : 'Fill in and sign the approval form'}</Text>
                          </Pressable>
                        ) : m.type === 'research_proposal' ? (
                          signingId === m.id ? (
                            <View style={{ marginTop: 4 }}>
                              {(() => {
                                const stage = m.routing?.[m.currentStageIndex ?? 0];
                                if (!stage || stage.role !== 'supervisor' || !stage.formFields?.length) return null;
                                return (
                                  <View style={{ gap: 8, marginBottom: 8 }}>
                                    {stage.formFields.map((f) => (
                                      <View key={f.key}>
                                        <Text style={{ fontSize: 11, fontWeight: '600', color: ap.onSurfaceVariant, marginBottom: 4 }}>
                                          {lang === 'he' ? f.labelHe : f.labelEn}{f.required ? ' *' : ''}
                                        </Text>
                                        {f.type === 'yesno' ? (
                                          <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8 }}>
                                            {(['yes', 'no'] as const).map((opt) => (
                                              <Pressable
                                                key={opt}
                                                onPress={(e) => { e.stopPropagation(); setStageFormValues((v) => ({ ...v, [f.key]: opt })); }}
                                                style={{ flex: 1, borderRadius: 6, padding: 6, alignItems: 'center', backgroundColor: stageFormValues[f.key] === opt ? '#D1FAE5' : '#F1F5F9' }}
                                                accessibilityRole="button"
                                              >
                                                <Text style={{ fontSize: 12, fontWeight: '600' }}>
                                                  {opt === 'yes' ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No')}
                                                </Text>
                                              </Pressable>
                                            ))}
                                          </View>
                                        ) : (
                                          <TextInput accessibilityLabel={lang === 'he' ? f.labelHe : f.labelEn}
                                            value={stageFormValues[f.key] ?? ''}
                                            onChangeText={(t) => setStageFormValues((v) => ({ ...v, [f.key]: t }))}
                                            multiline={f.type === 'textarea'}
                                            textAlign={isRtl ? 'right' : 'left'}
                                            style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 6, padding: 6, fontSize: 12, backgroundColor: '#fff' }}
                                          />
                                        )}
                                      </View>
                                    ))}
                                  </View>
                                );
                              })()}
                              <Pressable
                                onPress={(e) => { e.stopPropagation(); setConfirmedProposalRead((v) => !v); }}
                                style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'flex-start', gap: 6, marginBottom: 8 }}
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: confirmedProposalRead }}
                              >
                                <View style={{ width: 16, height: 16, marginTop: 1, borderRadius: 3, borderWidth: 1, borderColor: ap.onSurfaceVariant, backgroundColor: confirmedProposalRead ? fc.primary : '#fff', alignItems: 'center', justifyContent: 'center' }}>
                                  {confirmedProposalRead && <Text style={{ color: '#fff', fontSize: 10, fontWeight: '700' }}>✓</Text>}
                                </View>
                                <Text style={[{ fontSize: 11, color: ap.onSurface, flex: 1 }, isRtl && styles.textRight]}>
                                  {lang === 'he'
                                    ? 'אני מאשר/ת שקראתי את הצעת המחקר לעומק, ועומד/ת מאחורי ההחלטה שאני מגיש/ה.'
                                    : 'I confirm that I have read the proposal thoroughly, and I stand behind the decision I am submitting.'}
                                </Text>
                              </Pressable>
                              <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <Text
                                style={
                                  currentUser
                                    ? examinerSignatureStyle(currentUser.displayName ?? '', currentUser.facultyId ?? '', 'supervisor', null)
                                    : undefined
                                }
                              >
                                {currentUser?.displayName}
                              </Text>
                              <Pressable
                                style={[styles.gradeBtn, { backgroundColor: fc.primary, opacity: confirmedProposalRead ? 1 : 0.5 }]}
                                disabled={signing || !confirmedProposalRead}
                                onPress={async (e) => {
                                  e.stopPropagation();
                                  setSigning(true);
                                  try {
                                    await apiClient.post(`/api/coordinator/${m.id}/approve`, { stageFormData: stageFormValues, confirmedProposalRead });
                                    setSigningId(null);
                                    setStageFormValues({});
                                    setConfirmedProposalRead(false);
                                    fetchDashboardData();
                                  } catch {
                                    Alert.alert('Error', 'Failed to sign the proposal.');
                                  } finally {
                                    setSigning(false);
                                  }
                                }}
                                accessibilityRole="button"
                              >
                                <Text style={styles.gradeBtnText}>{lang === 'he' ? 'אשר וחתום' : 'Confirm & sign'}</Text>
                              </Pressable>
                              <Pressable onPress={(e) => { e.stopPropagation(); setSigningId(null); setStageFormValues({}); setConfirmedProposalRead(false); }} accessibilityRole="button">
                                <Text style={{ color: ap.onSurfaceVariant, fontSize: 12 }}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                              </Pressable>
                              </View>
                            </View>
                          ) : (
                            <Pressable
                              style={[styles.gradeBtn, { backgroundColor: fc.primary, marginTop: 4 }]}
                              onPress={(e) => { e.stopPropagation(); setSigningId(m.id); setConfirmedProposalRead(false); }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.gradeBtnText}>✍️ {lang === 'he' ? 'חתום על הצעת המחקר' : 'Sign the research proposal'}</Text>
                            </Pressable>
                          )
                        ) : (() => {
                          // See workflowTemplates.ts's preGradeSignoffs — the
                          // committee chair's decision and/or examiner #1's
                          // sign-off must both be recorded before the
                          // supervisor may grade this milestone (matches the
                          // server-side gate in submitMilestoneGrade).
                          const missingSignoffs: string[] = [];
                          if (m.preGradeSignoffs?.committee && !m.committeeChairDecision) {
                            missingSignoffs.push(lang === 'he' ? 'החלטת יו"ר הוועדה' : "the committee chair's decision");
                          }
                          if (m.preGradeSignoffs?.examinerOne && !m.examinerOneSignoff) {
                            missingSignoffs.push(lang === 'he' ? 'חתימת הבוחן הראשי' : "examiner #1's sign-off");
                          }
                          if (missingSignoffs.length > 0) {
                            return (
                              <Text style={[isRtl && styles.textRight, { color: ap.onSurfaceVariant, fontSize: 12, marginTop: 4 }]}>
                                ⏳ {lang === 'he'
                                  ? `ממתין ל${missingSignoffs.join(' ול')} לפני מתן ציון`
                                  : `Awaiting ${missingSignoffs.join(' and ')} before this can be graded`}
                              </Text>
                            );
                          }
                          return (
                            <Pressable
                              style={[styles.gradeBtn, { backgroundColor: fc.primary, marginTop: 4 }]}
                              onPress={(e) => {
                                e.stopPropagation(); // prevent collapsing layout card
                                setActiveMilestone(m);
                                setGradeComment('');
                                setCriteria(Object.fromEntries(activeGradingFields(m).map((f) => [f.key, ''])));
                                setIndividualScores({});
                                setGradeAttachedFiles([]);
                                setGradeMilestone(m);
                                setGradeModal(true);
                              }}
                              accessibilityRole="button"
                            >
                              <Text style={styles.gradeBtnText}>✏️ {lang === 'he' ? 'תן ציון' : 'Grade'}</Text>
                            </Pressable>
                          );
                        })()}
                      </View>
                    )}
                  </Pressable>
                );
              })
            )}
          </>
        )}
        {/* ════ RECOMMENDED EXAMINERS TAB ════ */}
        {activeTab === 'recommend' && (
          <>
            {/* Button to open new recommendation modal */}
            <Pressable
              style={styles.addBtn}
              onPress={() => {
                if (myProjects.length === 0) {
                  Alert.alert(
                    lang === 'he' ? 'אין פרויקטים' : 'No Projects',
                    lang === 'he' ? 'אין לך פרויקטים פעילים להמלצת בוחנים' : 'You have no active projects to recommend examiners for'
                  );
                  return;
                }
                setRecommendModal(true);
              }}
              accessibilityRole="button"
            >
              <Text style={styles.addBtnText}>
                + {tx('recommendExaminers', lang)}
              </Text>
            </Pressable>

            {/* Existing recommendations list */}
            {recommendations.length === 0 ? (
              <EmptyState emoji="👥" text={lang === 'he' ? 'טרם שלחת המלצות בוחנים' : 'No examiner recommendations sent yet'} />
            ) : (
              recommendations.map((rec: any) => (
                <View key={rec.id} style={styles.appCard}>
                  <Text style={[styles.appProjectLabel, isRtl && styles.textRight]}>
                    📁 {lang === 'he' ? rec.projectTitleHe : rec.projectTitleEn}
                  </Text>
                  <View style={{
                    alignSelf: isRtl ? 'flex-end' : 'flex-start',
                    backgroundColor:
                      rec.status === 'approved' ? '#ECFDF5' :
                      rec.status === 'rejected' ? '#FEF2F2' : '#FFF7ED',
                    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, marginTop: 6,
                  }}>
                    <Text style={{
                      fontSize: 12, fontWeight: '700',
                      color:
                        rec.status === 'approved' ? '#10B981' :
                        rec.status === 'rejected' ? '#EF4444' : '#F59E0B',
                    }}>
                      {rec.status === 'approved' ? tx('examinerRecommendApproved', lang) :
                      rec.status === 'rejected' ? tx('examinerRecommendRejected', lang) :
                      tx('examinerRecommendPending', lang)}
                    </Text>
                  </View>
                  <Text style={[styles.cardMeta, isRtl && styles.textRight, { marginTop: 6 }]}>
                    👥 {rec.recommendedExaminers?.length ?? 0}{' '}
                    {lang === 'he' ? 'בוחנים הומלצו' : 'examiners recommended'}
                  </Text>
                  {rec.coordinatorNote ? (
                    <Text style={[styles.cardMeta, isRtl && styles.textRight]}>
                      💬 {rec.coordinatorNote}
                    </Text>
                  ) : null}
                </View>
              ))
            )}
          </>
        )}

        {activeTab === 'signoffs' && <PendingSignoffsWidget lang={lang} showEmptyState />}

        <View style={{ height: activeTab === 'projects' ? 90 : 40 }} />
      </ScrollView>

      {activeTab === 'projects' && (
        <View style={{
          position: 'absolute', left: 0, right: 0, bottom: 0,
          backgroundColor: ap.surfaceContainerLowest, padding: 16,
          borderTopWidth: 1, borderTopColor: ap.outlineVariant,
        }}>
          <Pressable style={styles.addBtn} onPress={() => setShowNewProject(true)} accessibilityRole="button">
            <Text style={styles.addBtnText}>
              + {lang === 'he' ? 'פרסם פרויקט חדש' : 'Post New Project'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* ── New Project Modal ── */}
      <NewProjectModal
        visible={showNewProject}
        setVisible={setShowNewProject}
        mode="supervisor"
        lang={lang}
        isRtl={isRtl}
        titleHe={newTitleHe}   setTitleHe={setNewTitleHe}
        titleEn={newTitleEn}   setTitleEn={setNewTitleEn}
        descHe={newDescHe}     setDescHe={setNewDescHe}
        descEn={newDescEn}     setDescEn={setNewDescEn}
        skills={newSkills}     setSkills={setNewSkills}
        prerequisites={newPrerequisites} setPrerequisites={setNewPrerequisites}
        minAverageGrade={newMinAverageGrade} setMinAverageGrade={setNewMinAverageGrade}
        minCreditPoints={newMinCreditPoints} setMinCreditPoints={setNewMinCreditPoints}
        faculty={facultyId}    setFaculty={setFacultyId}
        degreeTypes={newDegreeTypes}     setDegreeTypes={setNewDegreeTypes}
        projectTypes={newProjectTypes}   setProjectTypes={setNewProjectTypes}
        onCreate={handleCreateProject}
        creating={creating}
        maxStudents={maxStudents}
        setMaxStudents={setMaxStudents}
        facultyColors={FACULTY_COLORS}
        projectName={projectName}
        setProjectName={setProjectName}
        projectFile={projectFile}
        setProjectFile={setProjectFile}
        uploadingFile={uploadingProjectFile}
        selectedProgram={selectedProgram}
        setSelectedProgram={setSelectedProgram}
        restrictedMajors={supervisorAssignedMajors}
        currentUser={currentUser ?? undefined}
        pickFile={(b) => pickFile(b)}
        styles={styles}
      />

      {/* ── Grade Modal ── */}
      <GradeMilestoneModal
        visible={gradeModal}
        milestone={gradeMilestone}
        teamSize={myProjects.find((p) => p.id === gradeMilestone?.projectId)?.NumberOfStudents ?? 1}
        lang={lang}
        isRtl={isRtl}
        activeFields={activeFields}
        criteria={criteria}
        onCriteriaChange={(key, v) => {
          const max = activeFields.find((f) => f.key === key)?.max ?? 100;
          setCriteria({ ...criteria, [key]: clampScoreInput(v, max) });
        }}
        individualScores={individualScores}
        onIndividualScoreChange={(sid, v) =>
          setIndividualScores({ ...individualScores, [sid]: clampScoreInput(v, 100) })
        }
        comment={gradeComment}
        onCommentChange={setGradeComment}
        attachedFiles={gradeAttachedFiles}
        onPickFile={pickGradeFile}
        onRemoveFile={removeGradeFile}
        totalScore={totalScore}
        submitting={submitting}
        onClose={() => { setGradeModal(false); setGradeComment(''); setGradeAttachedFiles([]); }}
        onSubmit={handleGrade}
        onApprove={handleApprove}
        onReject={handleReject}
      />

      {/* ── Edit Project Modal ── */}
      <Modal visible={projectModal} animationType="slide">
        <View style={styles.modalRoot}>
          <ScrollView contentContainerStyle={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{lang === 'he' ? 'עריכת פרויקט' : 'Edit Project'}</Text>
              <Pressable
                onPress={() => setProjectModal(false)}
                accessibilityRole="button"
                accessibilityLabel={lang === 'he' ? 'סגור' : 'Close'}
              >
                <Text style={styles.close}>✕</Text>
              </Pressable>
            </View>

            {[
              { label: lang === 'he' ? 'כותרת בעברית *'   : 'Hebrew Title *',        value: editTitleHe, set: setEditTitleHe, dir: 'rtl' },
              { label: lang === 'he' ? 'כותרת באנגלית *'  : 'English Title *',       value: editTitleEn, set: setEditTitleEn, dir: 'ltr' },
              { label: lang === 'he' ? 'תיאור בעברית'     : 'Hebrew Description',    value: editDescHe,  set: setEditDescHe,  dir: 'rtl', multi: true },
              { label: lang === 'he' ? 'תיאור באנגלית'    : 'English Description',   value: editDescEn,  set: setEditDescEn,  dir: 'ltr', multi: true },
            ].map((field) => (
              <View key={field.label}>
                <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>{field.label}</Text>
                <TextInput accessibilityLabel={field.label}
                  style={[styles.input, field.multi && styles.textarea, { textAlign: field.dir === 'rtl' ? 'right' : 'left' }]}
                  value={field.value}
                  onChangeText={field.set}
                  multiline={field.multi}
                  numberOfLines={field.multi ? 4 : 1}
                />
              </View>
            ))}
            {/* ── Prerequisites — editable to fix a mistake made at creation ── */}
            <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>
              {lang === 'he' ? 'קורסי דרישת קדם' : 'Prerequisites'}
            </Text>
            {editPrereqs.map((row, idx) => (
              <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <TextInput accessibilityLabel={lang === 'he' ? 'שם הקורס' : 'Course name'}
                  style={[styles.input, { flex: 7, textAlign: isRtl ? 'right' : 'left' }]}
                  value={row.subject}
                  onChangeText={(v) => setEditPrereqs(editPrereqs.map((r, i) => (i === idx ? { ...r, subject: v } : r)))}
                  placeholder={lang === 'he' ? 'שם הקורס' : 'Course name'}
                />
                <TextInput accessibilityLabel={lang === 'he' ? 'ציון מינ׳' : 'Min grade'}
                  style={[styles.input, { flex: 3, textAlign: isRtl ? 'right' : 'left' }]}
                  value={row.minGrade != null ? String(row.minGrade) : ''}
                  onChangeText={(v) => setEditPrereqs(editPrereqs.map((r, i) => (i === idx ? { ...r, minGrade: v === '' ? undefined : Number(v) } : r)))}
                  keyboardType="numeric"
                  placeholder={lang === 'he' ? 'ציון מינ׳' : 'Min grade'}
                />
                <Pressable
                  onPress={() => setEditPrereqs(editPrereqs.filter((_, i) => i !== idx))}
                  accessibilityRole="button"
                  accessibilityLabel={lang === 'he' ? 'הסר קורס' : 'Remove course'}
                >
                  <Text style={{ fontSize: 16 }}>🗑️</Text>
                </Pressable>
              </View>
            ))}
            <Pressable
              onPress={() => setEditPrereqs([...editPrereqs, { subject: '' }])}
              style={{ alignSelf: isRtl ? 'flex-end' : 'flex-start', backgroundColor: ap.primary, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 12 }}
              accessibilityRole="button"
            >
              <Text style={{ color: ap.onPrimary, fontSize: 12, fontWeight: '700' }}>＋ {lang === 'he' ? 'הוסף קורס' : 'Add course'}</Text>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>{lang === 'he' ? 'ממוצע מקדים' : 'Preliminary Average'}</Text>
                <TextInput accessibilityLabel={lang === 'he' ? 'ממוצע מקדים' : 'Preliminary Average'}
                  style={[styles.input, { textAlign: isRtl ? 'right' : 'left' }]}
                  value={editMinAvg != null ? String(editMinAvg) : ''}
                  onChangeText={(v) => setEditMinAvg(v === '' ? null : Number(v))}
                  keyboardType="numeric"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>{lang === 'he' ? 'מינימום נקודות זכות' : 'Minimum Credit Points'}</Text>
                <TextInput accessibilityLabel={lang === 'he' ? 'מינימום נקודות זכות' : 'Minimum Credit Points'}
                  style={[styles.input, { textAlign: isRtl ? 'right' : 'left' }]}
                  value={editMinCredits != null ? String(editMinCredits) : ''}
                  onChangeText={(v) => setEditMinCredits(v === '' ? null : Number(v))}
                  keyboardType="numeric"
                />
              </View>
            </View>
            {editProject?.importedFromRoster && (
              <View>
                <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>
                  {lang === 'he' ? 'תאריך תחילת הפרויקט (dd/mm/yyyy)' : 'Project start date (dd/mm/yyyy)'}
                  {editProject.startDateMissing ? (lang === 'he' ? ' · חסר — יש להזין' : ' · missing — please enter') : ''}
                </Text>
                <TextInput accessibilityLabel={lang === 'he' ? 'תאריך תחילת הפרויקט' : 'Project start date'}
                  style={[styles.input, { textAlign: 'left' }]}
                  value={editStartDate}
                  onChangeText={setEditStartDate}
                  placeholder="15/10/2025"
                  keyboardType="numbers-and-punctuation"
                />
              </View>
            )}
            <Text style={[styles.fieldLabel, isRtl && styles.textRight]}>
                        {tx('uploadProjectInfo', lang)} 
            </Text>
            <Pressable
              style={[styles.uploadBtn, editProjectFile && styles.uploadBtnDone]}
              onPress={() => pickFile(false)}
              disabled={uploadingProjectFile}
              accessibilityRole="button"
            >
              {uploadingProjectFile ? (
                <ActivityIndicator color={ap.primary} />
              ) : (
                <Text style={styles.uploadBtnText}>
                  {editProjectFile
                    ? `✓ ${editProjectFileName}`
                    : `📄 ${tx('tapToUpload', lang)}`}
                </Text>
              )}
            </Pressable>
            <Pressable style={styles.submitBtn} onPress={() => handleEditProject(editProject)} disabled={saving} accessibilityRole="button">
              {saving
                ? <ActivityIndicator color={ap.onPrimary} />
                : <Text style={styles.submitBtnText}>{lang === 'he' ? 'שמור שינויים' : 'Save Changes'}</Text>
              }
            </Pressable>
          </ScrollView>
        </View>
      </Modal>

      <RecommendedExaminerModal
        recommendModal={recommendModal}
        setRecommendModal={setRecommendModal}
        lang={lang}
        isRtl={isRtl}
        extName={extName} setExtName={setExtName}
        extEmail={extEmail} setExtEmail={setExtEmail}
        extInstitution={extInstitution} setExtInstitution={setExtInstitution}
        extExpertise={extExpertise} setExtExpertise={setExtExpertise} 
        selectedProjectForRec={selectedProjectForRec} setSelectedProjectForRec={setSelectedProjectForRec}
        recExaminers={recExaminers} setRecExaminers={setRecExaminers}
        internalUsers={internalUsers} 
        myProjects={myProjects}
        recSubmitting={recSubmitting} 
        handleSubmitRecommendation={handleSubmitRecommendation}
        styles={styles}
      />

      <ProposeMeetingModal
        visible={!!proposingMeetingFor}
        application={proposingMeetingFor}
        lang={lang}
        isRtl={isRtl}
        submitting={proposingMeetingBusy}
        onClose={() => setProposingMeetingFor(null)}
        onSubmit={submitMeetingProposal}
      />

      <Modal visible={!!erasureProject} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setErasureProject(null)}>
        <View style={{ flex: 1, padding: 20, backgroundColor: ap.surfaceContainerLowest }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: ap.onSurface }}>{tx('requestErasureTitle', lang)}</Text>
          {erasureProject && (
            <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface, marginTop: 6 }}>
              {lang === 'he' ? erasureProject.titleHe : erasureProject.titleEn}
            </Text>
          )}
          <Text style={{ fontSize: 13, color: ap.onSurfaceVariant, marginTop: 8 }}>{tx('requestErasureMessage', lang)}</Text>

          <TextInput accessibilityLabel={tx('requestErasureMessage', lang)}
            value={erasureReason}
            onChangeText={setErasureReason}
            placeholder={tx('requestErasureReason', lang)}
            placeholderTextColor={ap.onSurfaceVariant}
            multiline
            numberOfLines={3}
            style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 10, marginTop: 16, fontSize: 14, minHeight: 80, textAlignVertical: 'top' }}
          />

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
            <Pressable
              onPress={() => { setErasureProject(null); setErasureReason(''); }}
              disabled={submittingErasure}
              style={{ flex: 1, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 12, alignItems: 'center' }}
              accessibilityRole="button"
            >
              <Text style={{ fontSize: 14, fontWeight: '600', color: ap.onSurface }}>{tx('cancel', lang)}</Text>
            </Pressable>
            <Pressable
              onPress={submitErasureRequest}
              disabled={submittingErasure}
              style={{ flex: 1, backgroundColor: '#A8433A', borderRadius: 8, paddingVertical: 12, alignItems: 'center', opacity: submittingErasure ? 0.6 : 1 }}
              accessibilityRole="button"
            >
              {submittingErasure
                ? <ActivityIndicator size="small" color={ap.onPrimary} />
                : <Text style={{ fontSize: 14, fontWeight: '700', color: ap.onPrimary }}>{tx('requestErasure', lang)}</Text>}
            </Pressable>
          </View>
        </View>
      </Modal>

      <ChatbotFab lang={lang} corner="bottom-left" bottomOffset={activeTab === 'projects' ? 100 : 24} />
    </SafeAreaView>
  );
}

function EmptyState({ emoji, text }: { emoji: string; text: string }) {
  return (
    <View style={es.wrap}>
      <Text style={es.emoji}>{emoji}</Text>
      <Text style={es.text}>{text}</Text>
    </View>
  );
}

const es = SupervisorExtraStyles;

const styles = sharedStyles;