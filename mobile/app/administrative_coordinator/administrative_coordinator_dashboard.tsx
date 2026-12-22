// app/administrative_coordinator/administrative_coordinator_dashboard.tsx
// Dashboard for רכזת אדמיניסטרטיבית (Administrative Coordinator).
// Manages bachelor's and master's project groups:
// open groups, assign students, schedule defenses, track submissions.

import React, { useState, useEffect, useCallback } from 'react';
import { compareByLastName, nameMatches, contactMatches } from '@/utils/personName';
import ScheduleDefenseModal from '@/components/modals/ScheduleDefenseModal';
import { SeminarsPanel } from '@/components/SeminarsPanel';
import { defenseModeIcon, defenseModeLabel, resolveDefenseMode, showsDefensePlace, type DefenseMode, type DefenseZoomMeeting } from '@/utils/defenseDisplay';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, Alert, RefreshControl,
  TextInput, Modal, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as Clipboard from 'expo-clipboard';
import { auth } from '../../src/firebase/firebase';
import { apiClient } from '@/src/api/apiClient';
import { openMilestoneFile } from '@/src/api/milestoneFiles';
import { TopBar, getFacultyColor, FACULTY_COLORS } from '../../components/shared';
import { t, tx, type Lang } from '../../components/i18n';
import DefenseBuildingPicker from '@/components/DefenseBuildingPicker';
import { BulkDueDateModal, NewProjectModal, AddStudentModal } from '@/components/modals';
import DeleteStudentButton from '@/components/DeleteStudentButton';
import type { PrerequisiteSpec } from '@/components/Prerequisites';
import { AdministrativeCoordinatorDashboardStyles, AdministrativeCoordinatorModalStyles, adminPanelStyles } from '../../constants/styles';
import { PendingSignoffsWidget } from '@/components/PendingSignoffsWidget';
import type { AppUser } from '@/types';
import type { DatePickParticipant } from '@/utils/defenseDatePicks';
import ChatbotFab from '@/components/ChatbotFab';
import { useDashboardModal, useDashboardTab } from '@/hooks/useDashboardParams';
import { ap } from '@/constants/theme';
import { saveStudentMessageRecipients } from '@/utils/studentMessageDraft';
import { InfoTooltip } from '@/components/InfoTooltip';
import { FieldGuideOverlay } from '@/components/guidance/FieldGuideOverlay';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { useUsersLiveRefresh } from '@/hooks/useUsersLiveRefresh';
import { StudentListDetails, studentMatchesSearch, type StudentListPerson } from '@/components/StudentPersonalDetails';
import { useDefenseScheduleLiveRefresh } from '@/hooks/useDefenseScheduleLiveRefresh';
import { FieldGuideTarget } from '@/components/guidance/FieldGuideTarget';
import EvaluationFormModal from '@/components/modals/EvaluationFormModal';
import ExaminerOpinionFormModal from '@/components/modals/ExaminerOpinionFormModal';
import {
  DEFENSE_LOGISTICS_FIELD_GUIDE, DEFENSE_LOGISTICS_GUIDE_KEY,
  SEND_EXAMINER_FIELD_GUIDE, SEND_EXAMINER_GUIDE_KEY,
  GROUPS_TAB_FIELD_GUIDE, GROUPS_TAB_GUIDE_KEY,
  STUDENTS_REPORT_TAB_FIELD_GUIDE, STUDENTS_REPORT_TAB_GUIDE_KEY,
  OVERRIDES_TAB_FIELD_GUIDE, OVERRIDES_TAB_GUIDE_KEY,
} from '@/constants/administrativeCoordinatorFieldGuide';
import { useScreenLang } from '@/hooks/useScreenLang';
import { supervisorsText, yearSemesterText } from '@/utils/projectCardInfo';

function sendExaminerGuideEntry(key: string) {
  return SEND_EXAMINER_FIELD_GUIDE.find((s) => s.key === key)!;
}
function logisticsGuideEntry(key: string) {
  return DEFENSE_LOGISTICS_FIELD_GUIDE.find((s) => s.key === key)!;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface ProjectGroup {
  id:              string;
  projectTitle:    string;
  supervisorId:    string | null;
  supervisorName:  string;
  academicYear?:   string | null;
  semester?:       string | null;
  supervisorNames?: string[];
  facultyId:       string;
  trackType:       'bachelor_project' | 'masters_project';
  members:         Array<{ uid: string; name: string; email: string; phoneNumber: string | null }>;
  currentMilestone:string;
  // Real milestone doc id (as opposed to the display label above) and the
  // project's already-assigned internal examiners — both needed so
  // SendExaminerModal below can invite an external examiner via the real
  // assign-examiners endpoint without wiping out an existing internal one.
  currentMilestoneId: string | null;
  existingExaminerIds: string[];
  primaryStatus:   string;
  defenseDate:     string | null;
  defenseRoom:     string | null;
  // Rest of the mirrored logistics, so the Schedule Defense modal can
  // prefill itself as an edit form.
  defenseBuilding?: string | null;
  defenseTime?:     string | null;
  defenseMode?:     DefenseMode | null;
  onlineDefenseLink?: string | null;
  zoomMeeting?:     DefenseZoomMeeting | null;
  defenseDurationMinutes?: number | null;
  /** Coordinator-picks defense still waiting for its date — who picked what
   *  (server projectCoordinatorController.ts's pickStateOf). */
  defenseDatePick?: { status: string; participants: DatePickParticipant[] } | null;
  submissionsCount:number;
  overdueCount:    number;
  isOverdue:       boolean;
  /** Too long in the current stage, due date or not. */
  isStuck?:        boolean;
  daysInStage?:    number;
  /** ISO; null for legacy docs with no createdAt. Drives newest-first order. */
  createdAt:       string | null;
}

// 0 for a missing/unparseable date, so those land at the end of a
// newest-first sort instead of throwing it off with NaN.
function createdAtMs(g: ProjectGroup): number {
  const t = g.createdAt ? Date.parse(g.createdAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

interface DashboardData {
  coordinatorName: string;
  facultyId:       string;
  // Her resolved coordinatorScopes (one entry per facultyId+major, major
  // omitted = every major in that faculty) — see resolveCoordinatorScopes in
  // projectCoordinatorController.ts. Used to lock the "Add Student" form's
  // faculty/major pickers to what the server would actually accept, instead
  // of offering every faculty and letting isStudentWithinStaffScope reject
  // an out-of-scope pick after the fact.
  scopes?:         Array<{ facultyId: string; major?: string }>;
  groups:          ProjectGroup[];
  stats: {
    totalGroups:     number;
    activeGroups:    number;
    scheduledDefenses:number;
    overdueGroups:   number;
    stuckGroups?:    number;
  };
}

// ─── Students Report tab ────────────────────────────────────────────────────
// Full roster of every student in the coordinator's assigned degree(s) —
// unlike the group cards above (enrolled students only), this includes
// students who haven't enrolled in a project yet. See
// server/src/controllers/projectCoordinatorController.ts's getStudentsReport.
type StudentStatus = 'not_in_project' | 'applied' | 'in_project' | 'awaiting_defense' | 'finished';

interface StudentReportRow extends StudentListPerson {
  status: StudentStatus;
  appliedProjects: Array<{ titleHe: string; titleEn: string; projectType?: 'project' | 'thesis' }>;
  /** Project vs thesis the student is actually doing — set while enrolled. */
  projectType?: 'project' | 'thesis' | null;
  projectTitleHe: string | null;
  projectTitleEn: string | null;
  supervisorName: string | null;
  milestoneNameHe: string | null;
  milestoneNameEn: string | null;
  days: number | null;
  lastLoginAt: string | null;
  lastLoginPlatform: 'web' | 'mobile' | null;
  lastLogoutAt: string | null;
  lastLogoutPlatform: 'web' | 'mobile' | null;
}

function formatLastAt(iso: string | null, platform: 'web' | 'mobile' | null, lang: Lang): string {
  if (!iso) return lang === 'he' ? 'מעולם לא' : 'never';
  const dateStr = new Date(iso).toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
  return platform ? `${dateStr} (${platform})` : dateStr;
}

const STUDENT_STATUS_ORDER: StudentStatus[] = ['not_in_project', 'applied', 'in_project', 'awaiting_defense', 'finished'];
type ReportSortKey = 'name' | 'status' | 'supervisor' | 'days' | 'lastLogin';
const REPORT_SORT_LABEL: Record<ReportSortKey, { he: string; en: string }> = {
  name: { he: 'שם משפחה', en: 'Last name' },
  status: { he: 'סטטוס', en: 'Status' },
  supervisor: { he: 'מנחה', en: 'Supervisor' },
  days: { he: 'ימים', en: 'Days' },
  lastLogin: { he: 'כניסה אחרונה', en: 'Last login' },
};

const STUDENT_STATUS_LABEL: Record<StudentStatus, { he: string; en: string }> = {
  not_in_project:   { he: 'לא נמצא בפרויקט/תזה',  en: 'Not in a project/thesis' },
  applied:          { he: 'הגיש בקשה ל־',          en: 'Submitted application to' },
  in_project:       { he: 'בפרויקט/תזה',           en: 'In project/thesis' },
  awaiting_defense: { he: 'ממתין לבחינת הגנה',      en: 'Awaiting defense exam' },
  finished:         { he: 'סיים',                  en: 'Finished' },
};

const STUDENT_STATUS_COLOR: Record<StudentStatus, string> = {
  not_in_project:   '#8899BB',
  applied:          '#F59E0B',
  in_project:       '#3E6C8C',
  awaiting_defense: '#7C3AED',
  finished:         '#10B981',
};

// While enrolled, "In project/thesis" becomes "In project" or "In thesis";
// an application lists each one as "<track>: <title>". Mirrors web's
// StudentsReportTab.tsx statusText.
function studentStatusText(row: StudentReportRow, lang: Lang): string {
  if (row.status === 'in_project' && row.projectType) {
    return row.projectType === 'thesis' ? (lang === 'he' ? 'בתזה' : 'In thesis') : (lang === 'he' ? 'בפרויקט' : 'In project');
  }
  const base = STUDENT_STATUS_LABEL[row.status][lang];
  if (row.status === 'applied' && row.appliedProjects.length > 0) {
    const names = row.appliedProjects
      .map((p) => {
        const title = (lang === 'he' ? p.titleHe : p.titleEn) || '—';
        if (!p.projectType) return title;
        const track = p.projectType === 'thesis' ? (lang === 'he' ? 'תזה' : 'thesis') : (lang === 'he' ? 'פרויקט' : 'project');
        return `${track}: ${title}`;
      })
      .join('; ');
    return `${base} ${names}`;
  }
  return base;
}

// ─── Grade Overrides tab ────────────────────────────────────────────────────
// The coordinator's half of the three-rubric final-grade override workflow
// (see workflowTemplates.ts's finalGradeComponents) — a supervisor proposed
// changing a defense milestone's auto-calculated grade with a mandatory
// reason (supervisorController.ts's decideFinalGrade); she either approves
// the change or keeps the automatic grade (gradSchoolHeadController.ts's
// decideGradeOverride). Mirrors
// web/app/administrative_coordinator/dashboard/GradeOverridesTab.tsx.
interface GradeOverrideRow {
  milestoneId: string;
  projectId: string | null;
  projectTitleHe: string;
  projectTitleEn: string;
  studentNames: string[];
  // 'auto_confirmed' = supervisor accepted the computed grade as-is (no
  // dispute) — still routed here so the coordinator signs off on every
  // final grade, not just contested ones (see supervisorController.ts's
  // decideFinalGrade). Legacy pending rows default to 'override' server-side.
  kind: 'auto_confirmed' | 'override';
  autoCalculatedFinalGrade: number | null;
  proposedGrade: number | null;
  reason: string;
  proposedAt: string | null;
  supervisorEvaluationTotal: number | null;
  examinerProjectAvg: number | null;
  examinerDefenseAvg: number | null;
  supervisorEvaluationFileUrls: string[];
  examinerProjectFileUrls: string[];
  examinerDefenseFileUrls: string[];
  gradeOverrideFileUrls: string[];
  /** Per-student evaluation form — one computed/proposed grade per student. */
  perStudent?: boolean;
  milestoneNameHe?: string;
  milestoneNameEn?: string;
  students?: Array<{ id: string; name: string; autoCalculatedFinalGrade: number | null; proposedGrade: number | null }>;
}

// "Replace Committee Member" — see web/app/administrative_coordinator/
// dashboard/CommitteeConflictsTab.tsx and server/src/services/
// committeeConflicts.ts, which this mirrors.
interface CommitteeConflictRow {
  projectId: string;
  milestoneId: string;
  projectTitleHe: string;
  projectTitleEn: string;
  facultyId: string;
  major: string;
  conflictedUserId: string;
  conflictedUserName: string;
  conflictRole: 'chairman' | 'member';
  supervisorRole: 'supervisor' | 'secondary_supervisor';
  milestoneNameHe: string;
  milestoneNameEn: string;
  /** Held back from the committee until a replacement is picked (CS pilot). */
  blocking: boolean;
  /** A CS thesis exam whose committee still includes the supervisor. */
  thesisExam?: boolean;
  /** Last stand-in used for this person elsewhere in the project — pre-selected. */
  suggestedReplacementId: string | null;
  /** Current members (chairman included) — left out of the picker. */
  committeeMemberIds: string[];
}
interface EligibleMember {
  id: string;
  displayName: string;
  email: string;
  role: string;
}

// L8: these files are private on Cloudinary — each tap gets a signed link
// from the API (openMilestoneFile) instead of opening the stored URL.
function FileLinksRow({ label, urls, milestoneId, lang }: { label: string; urls: string[]; milestoneId: string; lang: 'he' | 'en' }) {
  if (urls.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>
      <Text style={{ fontSize: 10, color: ap.onSurfaceVariant }}>{label}</Text>
      {urls.map((url, i) => (
        <Pressable
          key={i}
          onPress={() => { openMilestoneFile(milestoneId, url).catch(() => Alert.alert(lang === 'he' ? 'לא ניתן לפתוח את הקובץ' : 'Could not open the file')); }}
          style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}
          accessibilityRole="link"
          accessibilityLabel={`${label} ${i + 1}`}
        >
          <Text style={{ fontSize: 11, color: ap.onSurface }}>📄 {i + 1}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// ─── Send Examiner Modal ───────────────────────────────────────────────────────
// Previously wrote an examinerTokens doc directly to Firestore
// (src/firebase/createExaminerToken.ts) — that path only checks the caller's
// ROLE (Firestore rules), never her assigned degree scope, so any
// the administrative coordinator role could invite an examiner for a project outside
// her own faculty/major. It also never emailed the examiner (she had to
// copy/paste the link herself) and passed group.currentMilestone — a
// display label like "Final Report", not a real milestone doc id — as
// milestoneId. Now routed through the same POST
// /api/coordinator/projects/:id/assign-examiners endpoint the coordinator's
// own assign-examiners flow uses (see app/coordinator/home.tsx), which
// enforces withinCoordinatorScope server-side and emails the access link.
interface SendExaminerModalProps {
  visible:  boolean;
  group:    ProjectGroup | null;
  lang:     Lang;
  onClose:  () => void;
}

function SendExaminerModal({
  visible, group, lang, onClose,
}: SendExaminerModalProps) {
  const [examinerName,        setExaminerName]        = useState('');
  const [examinerEmail,       setExaminerEmail]       = useState('');
  const [examinerInstitution, setExaminerInstitution] = useState('');
  const [examinerLanguage,    setExaminerLanguage]    = useState<'he' | 'en'>('he');
  const [sending,             setSending]             = useState(false);
  const [sent,                setSent]                = useState(false);

  const reset = () => {
    setExaminerName(''); setExaminerEmail(''); setExaminerInstitution('');
    setSent(false); setExaminerLanguage('he');
  };

  const handleClose = () => { reset(); onClose(); };

  const handleSend = async () => {
    if (!group) return;
    if (!examinerName.trim() || !examinerEmail.trim()) {
      Alert.alert(
        lang === 'he' ? 'שדות חובה' : 'Required fields',
        lang === 'he' ? 'יש להזין שם ומייל של הבוחן' : 'Please enter examiner name and email',
      );
      return;
    }
    setSending(true);
    try {
      const res = await apiClient.post(`/api/coordinator/projects/${group.id}/assign-examiners`, {
        // Existing internal examiners must be re-sent — the endpoint
        // replaces the project's whole examiner panel with what's passed
        // here, so omitting them would silently unassign them.
        examiners: [
          ...group.existingExaminerIds.map((uid) => ({ type: 'internal' as const, uid })),
          {
            type: 'external' as const,
            name: examinerName.trim(),
            email: examinerEmail.trim(),
            institution: examinerInstitution.trim(),
          },
        ],
        ...(group.currentMilestoneId ? { milestoneId: group.currentMilestoneId } : {}),
        lang: examinerLanguage,
      });
      if ((res.data.externalFailed ?? []).length > 0) {
        Alert.alert(
          lang === 'he' ? 'שגיאה' : 'Error',
          lang === 'he'
            ? 'הבקשה נשמרה אך שליחת המייל לבוחן נכשלה — נסה שוב מאוחר יותר'
            : 'The request was saved, but the email to the examiner failed to send — please try again later.',
        );
        return;
      }
      setSent(true);
      Alert.alert(
        lang === 'he' ? '✅ נשלח' : '✅ Sent',
        lang === 'he'
          ? 'קישור הגישה נשלח לבוחן במייל.'
          : 'The access link was emailed directly to the examiner.',
      );
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.response?.data?.message || String(e));
    } finally {
      setSending(false);
    }
  };

  const isRtl = lang === 'he';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet">
      <ScrollView style={m.modal} contentContainerStyle={m.modalContent}>
        {visible && <FieldGuideOverlay guideKey={SEND_EXAMINER_GUIDE_KEY} steps={SEND_EXAMINER_FIELD_GUIDE} />}
        <Text style={m.modalTitle}>
          📧 {tx('send', lang)} {tx('externalExaminer', lang)}
        </Text>

        {group && (
          <View style={m.contextCard}>
            <Text style={m.contextTitle}>{group.projectTitle}</Text>
            <Text style={m.contextSub}>
              👥 {group.members.map(mem => mem.name).join(', ')}
            </Text>
          </View>
        )}

        {/* Examiner details */}
        {[
          { label: lang === 'he' ? 'שם הבוחן *' : 'Examiner name *',         value: examinerName,        set: setExaminerName,        key: 'name' },
          { label: lang === 'he' ? 'דוא"ל *' : 'Email *',                    value: examinerEmail,       set: setExaminerEmail,       key: 'email' },
          { label: lang === 'he' ? 'מוסד' : 'Institution',                   value: examinerInstitution, set: setExaminerInstitution, key: 'inst' },
        ].map(field => (
          <FieldGuideTarget key={field.key} fieldKey={field.key}>
          <View style={m.fieldWrap}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={m.fieldLabel}>{field.label}</Text>
              <InfoTooltip textHe={sendExaminerGuideEntry(field.key).description.he} textEn={sendExaminerGuideEntry(field.key).description.en} />
            </View>
            <TextInput accessibilityLabel={field.label}
              style={[m.input, isRtl && { textAlign: 'right' }]}
              value={field.value}
              onChangeText={field.set}
              keyboardType={field.key === 'email' ? 'email-address' : 'default'}
              autoCapitalize="none"
              placeholderTextColor={ap.onSurfaceVariant}
            />
          </View>
          </FieldGuideTarget>
        ))}

        {/* Language preference */}
        <FieldGuideTarget fieldKey="language">
        <View>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={m.fieldLabel}>{tx('examinerPreferredLanguage', lang)}</Text>
          <InfoTooltip textHe={sendExaminerGuideEntry('language').description.he} textEn={sendExaminerGuideEntry('language').description.en} />
        </View>
        <View style={m.langRow}>
          {(['he', 'en'] as const).map(l => (
            <Pressable
              key={l}
              style={[m.langBtn, examinerLanguage === l && m.langBtnActive]}
              onPress={() => setExaminerLanguage(l)}
              accessibilityRole="button"
            >
              <Text style={[m.langBtnText, examinerLanguage === l && m.langBtnTextActive]}>
                {l === 'he' ? 'עברית' : 'English'}
              </Text>
            </Pressable>
          ))}
        </View>
        </View>
        </FieldGuideTarget>

        {/* Sent confirmation */}
        {sent && (
          <View style={m.linkBox}>
            <Text style={m.linkLabel}>
              {lang === 'he' ? '✅ קישור הגישה נשלח לבוחן במייל.' : '✅ The access link was emailed directly to the examiner.'}
            </Text>
          </View>
        )}

        <Pressable
          style={[m.btnSend, sending && { opacity: 0.6 }]}
          onPress={handleSend}
          disabled={sending}
          accessibilityRole="button"
        >
          {sending
            ? <ActivityIndicator color={ap.onPrimary} />
            : <Text style={m.btnSendText}>
                {sent
                  ? (lang === 'he' ? 'שלח שוב' : 'Send again')
                  : (lang === 'he' ? '📧 שלח בקשה' : '📧 Send Request')}
              </Text>
          }
        </Pressable>

        <Pressable style={m.btnCancel} onPress={handleClose} accessibilityRole="button">
          <Text style={m.btnCancelText}>{tx('cancel', lang)}</Text>
        </Pressable>
      </ScrollView>
    </Modal>
  );
}

// Popup shown when she taps a student's name inside a project card, so she
// can actually reach them — email/phone straight from their own user doc,
// tappable via mailto:/tel:.
interface ContactMember { uid?: string; name: string; email: string; phoneNumber: string | null }

function StudentContactModal({ member, lang, onClose, onOpenStudent }: { member: ContactMember | null; lang: Lang; onClose: () => void; onOpenStudent?: (uid: string) => void }) {
  return (
    <Modal visible={!!member} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel={lang === 'he' ? 'סגור' : 'Close'} style={contactStyles.backdrop} onPress={onClose}>
        <View style={contactStyles.card}>
          <View style={contactStyles.header}>
            <Text style={contactStyles.title}>👤 {member?.name}</Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={lang === 'he' ? 'סגור' : 'Close'}
            >
              <Text style={contactStyles.closeIcon}>✕</Text>
            </Pressable>
          </View>

          {member?.email ? (
            <Pressable style={contactStyles.row} onPress={() => Linking.openURL(`mailto:${member.email}`)} accessibilityRole="link">
              <Text style={contactStyles.rowText}>✉️ {member.email}</Text>
            </Pressable>
          ) : (
            <Text style={contactStyles.emptyText}>{lang === 'he' ? 'לא הוגדר אימייל' : 'No email on file'}</Text>
          )}

          {member?.phoneNumber ? (
            <Pressable style={contactStyles.row} onPress={() => Linking.openURL(`tel:${member.phoneNumber}`)} accessibilityRole="link">
              <Text style={contactStyles.rowText}>📞 {member.phoneNumber}</Text>
            </Pressable>
          ) : (
            <Text style={contactStyles.emptyText}>{lang === 'he' ? 'לא הוגדר טלפון' : 'No phone number on file'}</Text>
          )}

          {/* The student page — with the edit for missing details. */}
          {!!member?.uid && onOpenStudent && (
            <Pressable
              style={[contactStyles.row, { backgroundColor: ap.primary, justifyContent: 'center' }]}
              onPress={() => onOpenStudent(member.uid!)}
              accessibilityRole="button"
            >
              <Text style={[contactStyles.rowText, { color: '#fff', fontWeight: '700' }]}>
                📄 {lang === 'he' ? 'לדף הסטודנט / עריכת פרטים' : 'Student page / edit details'}
              </Text>
            </Pressable>
          )}
        </View>
      </Pressable>
    </Modal>
  );
}

const contactStyles = {
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.4)', alignItems: 'center', justifyContent: 'center', padding: 20 } as const,
  card: { width: '100%', maxWidth: 320, backgroundColor: ap.surfaceContainerLowest, borderRadius: 16, padding: 18 } as const,
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 } as const,
  title: { fontSize: 16, fontWeight: '700', color: ap.onSurface } as const,
  closeIcon: { fontSize: 16, color: ap.onSurfaceVariant } as const,
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: ap.surfaceContainerLow, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 10 } as const,
  rowText: { fontSize: 14, color: ap.onSurface, writingDirection: 'ltr' } as const,
  emptyText: { fontSize: 13, color: ap.onSurfaceVariant, fontStyle: 'italic', marginBottom: 10 } as const,
};

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ProjectCoordinatorDashboard() {
  const router              = useRouter();
  const [lang, setLang]     = useScreenLang();
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData]             = useState<DashboardData | null>(null);
  const [filterTrack, setFilterTrack] = useState<'all' | 'bachelor_project' | 'masters_project'>('all');
  const [filterOverdue, setFilterOverdue] = useState(false);
  const [searchText, setSearchText] = useState('');
  // ── Project Groups tab: supervisor list → drill into that supervisor's
  // own groups, instead of one flat list of every project at once. Grouped
  // by supervisorId when present (two supervisors can share a display
  // name); falls back to a name-keyed bucket for legacy/unassigned projects
  // with no supervisorId at all.
  const [viewingSupervisorKey, setViewingSupervisorKey] = useState<string | null>(null);
  const [supervisorSearchText, setSupervisorSearchText] = useState('');
  const [examinerModalGroup, setExaminerModalGroup] = useState<ProjectGroup | null>(null);
  const [defenseModalGroup, setDefenseModalGroup] = useState<ProjectGroup | null>(null);
  const [contactMember, setContactMember] = useState<ContactMember | null>(null);
  // Landing view: one row per student (default) or browse by supervisor.
  const [groupsView, setGroupsView] = useState<'students' | 'supervisors'>('students');
  const [studentViewSearch, setStudentViewSearch] = useState('');
  const [onlyStuck, setOnlyStuck] = useState(false);
  const [showBulkDueDate, setShowBulkDueDate] = useState(false);

  // ── Students Report tab ───────────────────────────────────────────────────
  // Lets a notification's "Go to dashboard" deep-link land on a specific tab
  // (?tab=...) instead of always opening on Groups — same convention the web
  // dashboard already supports.
  type AdminCoordinatorTab = 'groups' | 'students' | 'overrides' | 'committeeConflicts' | 'seminars';
  const ADMIN_COORDINATOR_TABS: AdminCoordinatorTab[] = ['groups', 'students', 'overrides', 'committeeConflicts', 'seminars'];
  const [activeTab] = useDashboardTab(ADMIN_COORDINATOR_TABS, 'groups');
  const [studentsReport, setStudentsReport] = useState<StudentReportRow[]>([]);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsLoaded, setStudentsLoaded] = useState(false);
  const [studentsNoScope, setStudentsNoScope] = useState(false);
  const [reportSearchText, setReportSearchText] = useState('');
  const [reportFilterStatus, setReportFilterStatus] = useState<'all' | StudentStatus>('all');
  // Which student's password reset is in flight — keyed by uid so resetting
  // one student's card doesn't disable every other card's button too.
  const [resettingPasswordId, setResettingPasswordId] = useState<string | null>(null);

  // ── Grade Overrides tab ───────────────────────────────────────────────────
  const [overrides, setOverrides] = useState<GradeOverrideRow[]>([]);
  const [evaluationFormFor, setEvaluationFormFor] = useState<string | null>(null);
  // Thesis examiner opinions awaiting her action — see server's
  // examinerOpinionController.ts's getThesisOpinionQueue.
  const [thesisOpinions, setThesisOpinions] = useState<Array<{ milestoneId: string; projectTitleHe: string; projectTitleEn: string; students: Array<{ name: string }>; outcome: 'continue' | 'revise' | 'reject'; round: number }>>([]);
  const [opinionFormFor, setOpinionFormFor] = useState<string | null>(null);
  const [overridesLoading, setOverridesLoading] = useState(false);
  const [overridesLoaded, setOverridesLoaded] = useState(false);
  const [overrideBusyId, setOverrideBusyId] = useState<string | null>(null);

  // ── Replace Committee Member tab ─────────────────────────────────────────
  const [conflicts, setConflicts] = useState<CommitteeConflictRow[]>([]);
  const [conflictsLoading, setConflictsLoading] = useState(false);
  const [conflictsLoaded, setConflictsLoaded] = useState(false);
  const [replacingKey, setReplacingKey] = useState<string | null>(null);
  const [membersByFaculty, setMembersByFaculty] = useState<Record<string, EligibleMember[]>>({});
  const [selectedReplacement, setSelectedReplacement] = useState('');
  const [conflictBusy, setConflictBusy] = useState(false);

  // ── Add Project modal state ─────────────────────────────────────────────
  // Net-new — the administrative coordinator role previously had no project-creation
  // capability at all (POST /api/admin/projects hard-403'd every role
  // except faculty_admin/system_admin; now widened). She's a cross-faculty
  // role (facultyId 'all' by convention, no single "own" faculty), so this
  // reuses NewProjectModal's mode="admin" — full faculty checkbox list
  // scoped to whatever add_projects grants she holds (see
  // FacultyCheckboxes) plus a supervisor picker, same as the system_admin flow.
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectFacultyIds, setNewProjectFacultyIds] = useState<string[]>([]);
  const [newTitleHe, setNewTitleHe] = useState('');
  const [newTitleEn, setNewTitleEn] = useState('');
  const [newDescHe, setNewDescHe] = useState('');
  const [newDescEn, setNewDescEn] = useState('');
  const [newDegreeTypes, setNewDegreeTypes] = useState<('bachelors' | 'masters')[]>(['bachelors']);
  const [newProjectTypes, setNewProjectTypes] = useState<('project' | 'thesis')[]>(['project']);
  const [newSkills, setNewSkills] = useState('');
  const [newPrerequisites, setNewPrerequisites] = useState<PrerequisiteSpec[]>([]);
  const [newMinAverageGrade, setNewMinAverageGrade] = useState<number | null>(null);
  const [newMinCreditPoints, setNewMinCreditPoints] = useState<number | null>(null);
  const [newMaxStudents, setNewMaxStudents] = useState(1);
  const [selectedProgram, setSelectedProgram] = useState<string | null>(null);
  const [allSupervisors, setAllSupervisors] = useState<AppUser[]>([]);
  const [selectedSupervisor, setSelectedSupervisor] = useState<AppUser | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectFile, setProjectFile] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);

  const uid  = auth.currentUser?.uid ?? '';

  // ── Fetch ──────────────────────────────────────────────────────────────────
  // `silent` = a background live refresh: no error alert.
  const fetchData = useCallback(async (silent = false) => {
    try {
      const res = await apiClient.get(`/api/project-coordinator/${uid}/dashboard`);
      setData(res.data);
    } catch (e: any) {
      if (silent) return;
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [uid, lang]);

  useEffect(() => { fetchData(); }, [fetchData]);
  const onRefresh = () => { setRefreshing(true); fetchData(); };
  // Defense examiners / agreed date / logistics changed — see
  // hooks/useDefenseScheduleLiveRefresh.ts.
  useDefenseScheduleLiveRefresh(() => fetchData(true));

  // `silent` = a background live refresh: no spinner, no error alert.
  const fetchStudentsReport = useCallback(async (silent = false) => {
    if (!silent) setStudentsLoading(true);
    try {
      const res = await apiClient.get('/api/project-coordinator/students-report');
      setStudentsReport(res.data.students ?? []);
      setStudentsNoScope(!!res.data.noScopeAssigned);
    } catch (e: any) {
      if (!silent) Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data',
      );
    } finally {
      setStudentsLoading(false);
      setStudentsLoaded(true);
    }
  }, [lang]);

  // Fetched lazily, the first time the tab is opened.
  useEffect(() => {
    // The landing's by-student view also lists students with no project
    // yet, from the same Students Report data.
    if ((activeTab === 'students' || (activeTab === 'groups' && groupsView === 'students')) && !studentsLoaded) fetchStudentsReport();
  }, [activeTab, groupsView, studentsLoaded, fetchStudentsReport]);

  // A student added/edited/removed anywhere (incl. by a script or another
  // staff member) — reload the report if it's already been opened.
  useUsersLiveRefresh(() => { if (studentsLoaded) fetchStudentsReport(true); });

  // administrative_secretary ("administrative coordinator") may reset a
  // student's password — scoped server-side to her own faculty/major via
  // withinCoordinatorScope (adminController.ts's resetUserPasswordAdmin).
  // Surfaced as a quick action on each card in this tab, same as web's
  // Users tab (StudentsListTab.tsx's ResetPasswordAction).
  const handleResetPassword = (studentId: string, studentName: string) => {
    Alert.alert(
      lang === 'he' ? 'איפוס סיסמה' : 'Reset Password',
      lang === 'he'
        ? `תיווצר סיסמה זמנית חדשה עבור ${studentName}, והוא/היא יידרש/תידרש להחליף אותה בכניסה הבאה. להמשיך?`
        : `A new temporary password will be generated for ${studentName}, and they'll be required to change it on next login. Continue?`,
      [
        { text: lang === 'he' ? 'ביטול' : 'Cancel', style: 'cancel' },
        {
          text: lang === 'he' ? 'כן, אפס' : 'Yes, reset',
          onPress: async () => {
            setResettingPasswordId(studentId);
            try {
              const { data: result } = await apiClient.post<{ tempPassword: string }>(`/api/admin/users/${studentId}/reset-password`);
              const tempPassword = result?.tempPassword;
              Alert.alert(
                '✅',
                (lang === 'he' ? 'הסיסמה אופסה בהצלחה' : 'Password reset successfully') +
                  (tempPassword ? `\n\n${lang === 'he' ? 'סיסמה זמנית' : 'Temporary password'}: ${tempPassword}` : ''),
                tempPassword
                  ? [
                      { text: lang === 'he' ? 'העתק סיסמה' : 'Copy password', onPress: () => { Clipboard.setStringAsync(tempPassword); } },
                      { text: lang === 'he' ? 'סגור' : 'Close', style: 'cancel' },
                    ]
                  : undefined
              );
            } catch (err: any) {
              Alert.alert(
                lang === 'he' ? 'שגיאה' : 'Error',
                err?.response?.data?.message || (lang === 'he' ? 'איפוס הסיסמה נכשל' : 'Failed to reset password')
              );
            } finally {
              setResettingPasswordId(null);
            }
          },
        },
      ]
    );
  };

  // Sorted by last name by default; a sort chip picks another order, and
  // tapping the chosen chip again flips the direction. Empty values last.
  const [reportSort, setReportSort] = useState<{ key: ReportSortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const filteredStudentsReport = studentsReport.filter((row) => {
    const matchesSearch = studentMatchesSearch(row, reportSearchText);
    const matchesStatus = reportFilterStatus === 'all' || row.status === reportFilterStatus;
    return matchesSearch && matchesStatus;
  }).sort((a, b) => {
    if (reportSort.key === 'name') return reportSort.dir * compareByLastName(a.name, b.name);
    const value = (r: StudentReportRow): string | number | null =>
      reportSort.key === 'status' ? STUDENT_STATUS_ORDER.indexOf(r.status)
        : reportSort.key === 'supervisor' ? r.supervisorName || null
          : reportSort.key === 'days' ? r.days
            : r.lastLoginAt ? Date.parse(r.lastLoginAt) : null;
    const va = value(a);
    const vb = value(b);
    const aEmpty = va === null || va === '';
    const bEmpty = vb === null || vb === '';
    if (aEmpty || bEmpty) return aEmpty === bEmpty ? compareByLastName(a.name, b.name) : aEmpty ? 1 : -1;
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), lang === 'he' ? 'he' : 'en');
    return c !== 0 ? reportSort.dir * c : compareByLastName(a.name, b.name);
  });

  // "Pick students → Send message" (same flow as web's StudentsReportTab).
  // Survives search/filter changes on purpose, so she can search one name,
  // tick it, search the next, and so on.
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());
  const allShownSelected = filteredStudentsReport.length > 0 && filteredStudentsReport.every((r) => selectedStudentIds.has(r.id));
  const toggleStudentSelected = (id: string) => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Acts on what's currently shown (search + status filter).
  const toggleAllShownStudents = () => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) filteredStudentsReport.forEach((r) => next.delete(r.id));
      else filteredStudentsReport.forEach((r) => next.add(r.id));
      return next;
    });
  };
  const goToStudentMessageCompose = () => {
    const recipients = studentsReport.filter((r) => selectedStudentIds.has(r.id)).map((r) => ({ id: r.id, name: r.name }));
    if (recipients.length === 0) return;
    saveStudentMessageRecipients(recipients);
    router.push('/(tabs)/notifications?compose=students' as any);
  };

  const fetchOverrides = useCallback(async () => {
    setOverridesLoading(true);
    try {
      const res = await apiClient.get('/api/project-coordinator/grade-overrides');
      setOverrides(res.data.overrides ?? []);
      apiClient.get('/api/project-coordinator/thesis-opinions')
        .then((r) => setThesisOpinions(r.data.items ?? []))
        .catch(() => setThesisOpinions([]));
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data',
      );
    } finally {
      setOverridesLoading(false);
      setOverridesLoaded(true);
    }
  }, [lang]);

  // Fetched lazily, the first time the tab is opened.
  useEffect(() => {
    if (activeTab === 'overrides' && !overridesLoaded) fetchOverrides();
  }, [activeTab, overridesLoaded, fetchOverrides]);

  const fetchConflicts = useCallback(async () => {
    setConflictsLoading(true);
    try {
      const res = await apiClient.get('/api/committees/conflicts');
      setConflicts(res.data.conflicts ?? []);
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'לא ניתן לטעון נתונים' : 'Could not load data');
    } finally {
      setConflictsLoading(false);
      setConflictsLoaded(true);
    }
  }, [lang]);

  useEffect(() => {
    if (activeTab === 'committeeConflicts' && !conflictsLoaded) fetchConflicts();
  }, [activeTab, conflictsLoaded, fetchConflicts]);

  // A new conflict-of-interest hold arrives as a notification — reload the
  // list if it's already been opened (see hooks/useLiveRefresh.ts).
  useLiveRefresh(() => { if (conflictsLoaded) fetchConflicts(); });

  const openReplace = async (c: CommitteeConflictRow) => {
    const key = `${c.milestoneId}:${c.conflictedUserId}`;
    setReplacingKey(key);
    setSelectedReplacement(c.suggestedReplacementId ?? '');
    const poolKey = `${c.facultyId}/${c.major}`;
    if (!membersByFaculty[poolKey]) {
      try {
        // Only active staff of the project's own department (see server's
        // listEligibleReplacementsForMajor).
        const res = await apiClient.get('/api/committees/eligible-members', { params: { facultyId: c.facultyId, major: c.major } });
        setMembersByFaculty((prev) => ({ ...prev, [poolKey]: res.data.members ?? [] }));
      } catch {
        // The picker just shows "no candidates" below if this failed.
      }
    }
  };

  // Exactly one eligible replacement once the pool loads — select it rather
  // than make her tap the only row (the swap still needs Confirm). Same rule
  // as web's components/ui/Select.tsx.
  useEffect(() => {
    if (!replacingKey || selectedReplacement) return;
    const c = conflicts.find((x) => `${x.milestoneId}:${x.conflictedUserId}` === replacingKey);
    if (!c) return;
    const candidates = (membersByFaculty[`${c.facultyId}/${c.major}`] ?? []).filter((m) => m.id !== c.conflictedUserId && !(c.committeeMemberIds ?? []).includes(m.id));
    if (candidates.length === 1) setSelectedReplacement(candidates[0]!.id);
  }, [replacingKey, selectedReplacement, conflicts, membersByFaculty]);

  const handleSubstitute = async (c: CommitteeConflictRow) => {
    if (!selectedReplacement) return;
    setConflictBusy(true);
    try {
      await apiClient.post(`/api/committees/projects/${c.projectId}/substitute-member`, {
        originalUserId: c.conflictedUserId,
        replacementUserId: selectedReplacement,
        // A held (CS pilot) milestone is swapped for that milestone only —
        // which also releases it to the committee; otherwise whole-project.
        // A thesis exam's pick is sent for that milestone too (it becomes
        // the project-wide stand-in and joins the exam's committee).
        ...(c.blocking || c.thesisExam ? { milestoneId: c.milestoneId } : {}),
      });
      setReplacingKey(null);
      setSelectedReplacement('');
      await fetchConflicts();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.response?.data?.message || (lang === 'he' ? 'ההחלפה נכשלה' : 'Failed to replace the member'));
    } finally {
      setConflictBusy(false);
    }
  };

  const decideOverride = async (milestoneId: string, decision: 'approve_override' | 'keep_auto') => {
    setOverrideBusyId(milestoneId);
    try {
      await apiClient.post(`/api/grad-school-head/milestones/${milestoneId}/grade-override-decision`, { decision });
      await fetchOverrides();
    } catch (e: any) {
      Alert.alert(
        lang === 'he' ? 'שגיאה' : 'Error',
        e.response?.data?.message || (lang === 'he' ? 'הפעולה נכשלה' : 'The action failed'),
      );
    } finally {
      setOverrideBusyId(null);
    }
  };

  // Fetches per selected faculty and merges (dedup by id).
  useEffect(() => {
    if (!showNewProject || newProjectFacultyIds.length === 0) {
      setAllSupervisors([]);
      return;
    }
    let cancelled = false;
    // Note: the server reads `facultyIds` (plural) — a single `facultyId` key
    // here would never match, silently returning an empty list regardless of
    // selection. Passing the whole array once (rather than one request per
    // faculty) also lets a single-faculty account's cross-faculty grant
    // (supervisorFacultyIds/secondarySupervisorFacultyIds) match correctly.
    apiClient.get('/api/admin/supervisors', { params: { facultyIds: newProjectFacultyIds } })
      .then((r) => {
        if (cancelled) return;
        // Single-select picker (one primary supervisor per project) — only
        // offer candidates actually eligible as a PRIMARY supervisor for the
        // selected faculty/ies (see getSupervisorsList's eligibleAsSupervisor).
        const eligible: AppUser[] = (r.data || []).filter((sup: any) => sup.eligibleAsSupervisor);
        setAllSupervisors(eligible);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [newProjectFacultyIds.join(','), showNewProject]);

  const pickProjectFile = async (isNew: boolean) => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf' });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    if (isNew) {
      setProjectFile(asset.uri);
      setProjectName(asset.name);
    }
  };

  const handleCreateProject = async () => {
    if (!selectedSupervisor || !newTitleHe.trim() || !newTitleEn.trim() || newProjectFacultyIds.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש למלא את כל השדות' : 'Missing required fields');
      return;
    }
    if (newDegreeTypes.length === 0 || newProjectTypes.length === 0) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש לבחור לפחות סוג תואר אחד וסוג פרויקט אחד' : 'Select at least one degree type and one project type');
      return;
    }
    setCreatingProject(true);
    try {
      await apiClient.post('/api/admin/projects', {
        supervisorId: selectedSupervisor.id,
        facultyIds: newProjectFacultyIds,
        titleHe: newTitleHe.trim(),
        titleEn: newTitleEn.trim(),
        descriptionHe: newDescHe.trim(),
        descriptionEn: newDescEn.trim(),
        degreeTypes: newDegreeTypes,
        projectTypes: newProjectTypes,
        maxStudents: newMaxStudents,
        requiredSkills: newSkills.split(',').map((sk) => sk.trim()).filter(Boolean),
        prerequisites: newPrerequisites.filter((p) => p.subject.trim()).map((p) => ({ subject: p.subject.trim(), ...(p.minGrade != null ? { minGrade: p.minGrade } : {}) })),
        ...(newMinAverageGrade != null ? { minAverageGrade: newMinAverageGrade } : {}),
        ...(newMinCreditPoints != null ? { minCreditPoints: newMinCreditPoints } : {}),
        major: selectedProgram || undefined,
      });
      setShowNewProject(false);
      setNewTitleHe(''); setNewTitleEn('');
      setNewDescHe(''); setNewDescEn('');
      setNewSkills(''); setNewPrerequisites([]);
      setNewMinAverageGrade(null); setNewMinCreditPoints(null);
      setSelectedProgram(null);
      setSelectedSupervisor(null);
      Alert.alert('✅', lang === 'he' ? 'הפרויקט פורסם בהצלחה!' : 'Project published successfully!');
      fetchData();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e?.response?.data?.message || (lang === 'he' ? 'פרסום הפרויקט נכשל' : 'Failed to publish the project'));
    } finally {
      setCreatingProject(false);
    }
  };

  // ── Filter ─────────────────────────────────────────────────────────────────
  const supervisorKey = (g: ProjectGroup) => g.supervisorId ?? `name:${g.supervisorName}`;

  // Grouped for AddStudentModal's `allowedScopes` prop — one entry per
  // faculty, collecting every major named for it (undefined majors = every
  // major in that faculty is allowed), mirroring the web equivalent in
  // app/administrative_coordinator/dashboard/page.tsx.
  const addStudentAllowedScopes = React.useMemo(() => {
    if (!data?.scopes?.length) return undefined;
    const byFaculty = new Map<string, Set<string> | null>();
    for (const scope of data.scopes) {
      if (!scope.major) {
        byFaculty.set(scope.facultyId, null);
      } else if (byFaculty.get(scope.facultyId) !== null) {
        const set = byFaculty.get(scope.facultyId) ?? new Set<string>();
        set.add(scope.major);
        byFaculty.set(scope.facultyId, set);
      }
    }
    return [...byFaculty.entries()].map(([facultyId, majors]) => ({ facultyId, ...(majors ? { majors: [...majors] } : {}) }));
  }, [data?.scopes]);

  // Newest first, same as web: a supervisor ranks by their most recently
  // created project, and their own projects list newest-to-oldest. Legacy
  // projects with no createdAt sort last; ties fall back to name.
  const supervisorSummaries = React.useMemo(() => {
    const map = new Map<string, { key: string; name: string; projectCount: number; overdueCount: number; latestCreatedAt: number }>();
    (data?.groups ?? []).forEach((g) => {
      const key = supervisorKey(g);
      const created = createdAtMs(g);
      const existing = map.get(key);
      if (existing) {
        existing.projectCount++;
        if (g.isOverdue) existing.overdueCount++;
        existing.latestCreatedAt = Math.max(existing.latestCreatedAt, created);
      } else {
        map.set(key, { key, name: g.supervisorName, projectCount: 1, overdueCount: g.isOverdue ? 1 : 0, latestCreatedAt: created });
      }
    });
    return [...map.values()].sort((a, b) => b.latestCreatedAt - a.latestCreatedAt || a.name.localeCompare(b.name));
  }, [data?.groups]);

  const filteredSupervisors = supervisorSummaries.filter((s) =>
    !supervisorSearchText.trim() || s.name.toLowerCase().includes(supervisorSearchText.trim().toLowerCase())
  );

  const viewingSupervisor = supervisorSummaries.find((s) => s.key === viewingSupervisorKey) ?? null;

  // "By student" view: one row per student across every group, by name.
  const allGroups = data?.groups ?? [];
  const studentCount = new Set(allGroups.flatMap((g) => g.members.map((m) => m.uid))).size;
  const studentRows = (() => {
    const seen = new Set<string>();
    const out: Array<{ uid: string; name: string; email: string; supervisorName: string; projectTitle: string; currentMilestone: string; isOverdue: boolean; isStuck: boolean; daysInStage: number }> = [];
    for (const g of allGroups) {
      for (const m of g.members) {
        if (seen.has(m.uid)) continue;
        seen.add(m.uid);
        out.push({ uid: m.uid, name: m.name, email: m.email, supervisorName: g.supervisorName, projectTitle: g.projectTitle, currentMilestone: g.currentMilestone, isOverdue: !!g.isOverdue, isStuck: !!g.isStuck, daysInStage: g.daysInStage ?? 0 });
      }
    }
    // Registered students in scope with no project yet (e.g. no supervisor
    // on the roster) — otherwise they appear nowhere on the landing page.
    for (const st of studentsReport) {
      if (seen.has(st.id) || st.status === 'in_project' || st.status === 'awaiting_defense' || st.status === 'finished') continue;
      seen.add(st.id);
      out.push({
        uid: st.id, name: st.name, email: st.email ?? '', supervisorName: '', projectTitle: '',
        currentMilestone: st.status === 'applied' ? (lang === 'he' ? 'הגיש/ה בקשה לפרויקט' : 'Applied to a project') : (lang === 'he' ? 'ללא פרויקט' : 'No project yet'),
        isOverdue: false, isStuck: false, daysInStage: 0,
      });
    }
    const q = studentViewSearch.trim().toLowerCase();
    return out
      .filter((r) => !onlyStuck || r.isStuck)
      .filter((r) => !q || nameMatches(r.name, q) || contactMatches(q, r.email) || nameMatches(r.supervisorName, q) || nameMatches(r.projectTitle, q))
      .sort((a, b) => compareByLastName(a.name, b.name));
  })();

  const filteredGroups = (data?.groups ?? [])
    .filter((g) => !viewingSupervisorKey || supervisorKey(g) === viewingSupervisorKey)
    .filter(g => {
      const q = searchText.toLowerCase();
      const matchesSearch =
        !q ||
        nameMatches(g.projectTitle, q) ||
        nameMatches(g.supervisorName, q) ||
        g.members.some(m => nameMatches(m.name, q));
      const matchesTrack   = filterTrack === 'all' || g.trackType === filterTrack;
      const matchesOverdue = !filterOverdue || g.isOverdue;
      return matchesSearch && matchesTrack && matchesOverdue;
    })
    .sort((a, b) => createdAtMs(b) - createdAtMs(a));

  useDashboardModal({
    newProject: () => setShowNewProject(true),
    bulkDueDates: () => setShowBulkDueDate(true),
  }, !loading);

  if (loading) {
    return (
      <View style={s.centered}>
        <ActivityIndicator size="large" color="#F59E0B" />
      </View>
    );
  }

  const fc = getFacultyColor(data?.facultyId ?? 'all');

  return (
    <SafeAreaView style={s.root}>
      <TopBar
        isHome
        name={data?.coordinatorName ?? ''}
        role="administrative_secretary"
        lang={lang}
        isRtl={lang === 'he'}
        onToggleLang={() => setLang(l => l === 'he' ? 'en' : 'he')}
      />

      {/* Stats strip */}
      <View style={s.statsStrip}>
        {[
          // Students, not groups — "34 groups" read wrong in one-student
          // programs; groups are added only when the numbers differ.
          {
            label: lang === 'he'
              ? `סטודנטים${studentCount !== (data?.stats.totalGroups ?? 0) ? ` (${data?.stats.totalGroups ?? 0} קבוצות)` : ''}`
              : `Students${studentCount !== (data?.stats.totalGroups ?? 0) ? ` (${data?.stats.totalGroups ?? 0} groups)` : ''}`,
            value: studentCount, color: '#F59E0B',
          },
          { label: lang === 'he' ? 'פעילות' : 'Active',           value: data?.stats.activeGroups     ?? 0, color: '#10B981' },
          { label: lang === 'he' ? 'הגנות מתוכננות' : 'Defenses', value: data?.stats.scheduledDefenses ?? 0, color: '#2E86FF' },
          { label: lang === 'he' ? 'באיחור' : 'Overdue',          value: data?.stats.overdueGroups    ?? 0, color: '#EF4444' },
          // Over 30 days in the current stage, due date or not — the heads' "stuck".
          { label: lang === 'he' ? 'תקועים' : 'Stuck',            value: data?.stats.stuckGroups      ?? 0, color: '#B45309' },
        ].map(st => (
          <View key={st.label} style={s.statCard}>
            <Text style={[s.statValue, { color: st.color }]}>{st.value}</Text>
            <Text style={s.statLabel} numberOfLines={2}>{st.label}</Text>
          </View>
        ))}
      </View>

      <ScrollView
        contentContainerStyle={s.scroll}
        refreshControl={
          <RefreshControl
            refreshing={activeTab === 'groups' ? refreshing : activeTab === 'students' ? studentsLoading : activeTab === 'committeeConflicts' ? conflictsLoading : overridesLoading}
            onRefresh={activeTab === 'groups' ? onRefresh : activeTab === 'students' ? () => fetchStudentsReport() : activeTab === 'committeeConflicts' ? fetchConflicts : fetchOverrides}
          />
        }
      >
        <PendingSignoffsWidget lang={lang} />

        {activeTab === 'overrides' ? (
          <View>
            <FieldGuideOverlay guideKey={OVERRIDES_TAB_GUIDE_KEY} steps={OVERRIDES_TAB_FIELD_GUIDE} />
            {overridesLoading && !overridesLoaded ? (
              <ActivityIndicator style={{ marginTop: 24 }} />
            ) : overrides.length === 0 ? (
              <View style={s.empty}>
                <Text style={s.emptyEmoji}>✅</Text>
                <Text style={s.emptyText}>
                  {lang === 'he' ? 'אין ציונים סופיים ממתינים לאישור' : 'No final grades pending approval'}
                </Text>
              </View>
            ) : (
              overrides.map((r) => (
                <View key={r.milestoneId} style={[s.card, { borderLeftColor: '#F59E0B' }]}>
                  <Text style={s.cardTitle}>{lang === 'he' ? r.projectTitleHe : r.projectTitleEn}</Text>
                  {r.perStudent && !!(r.milestoneNameHe || r.milestoneNameEn) && (
                    <Text style={[s.cardSub, { fontWeight: '700', color: '#00236F' }]}>{lang === 'he' ? r.milestoneNameHe : r.milestoneNameEn}</Text>
                  )}
                  <Text style={s.cardSub}>👤 {r.studentNames.join(', ')}</Text>

                  {r.perStudent && (
                    <View style={{ marginTop: 8, gap: 4 }}>
                      {(r.students ?? []).map((st) => (
                        <Text key={st.id} style={s.cardSub}>
                          {st.name}: {lang === 'he' ? 'מחושב' : 'computed'} {st.autoCalculatedFinalGrade ?? '—'}
                          {r.kind === 'override' ? ` → ${lang === 'he' ? 'מוצע' : 'proposed'} ${st.proposedGrade ?? '—'}` : ''}
                        </Text>
                      ))}
                      <Pressable onPress={() => setEvaluationFormFor(r.milestoneId)} accessibilityRole="button">
                        <Text style={{ fontSize: 13, fontWeight: '600', color: '#00236F' }}>
                          📄 {lang === 'he' ? 'צפייה בטופס ההערכה החתום' : 'View the signed evaluation form'}
                        </Text>
                      </Pressable>
                    </View>
                  )}

                  {!r.perStudent && (r.supervisorEvaluationTotal != null || r.examinerProjectAvg != null || r.examinerDefenseAvg != null) && (
                    <View style={s.overrideSplit}>
                      <View style={s.overrideBox}>
                        <Text style={s.overrideLabel}>{lang === 'he' ? 'מנחה' : 'Supervisor'}</Text>
                        <Text style={s.overrideBreakdownValue}>{r.supervisorEvaluationTotal ?? '—'}</Text>
                      </View>
                      <View style={s.overrideBox}>
                        <Text style={s.overrideLabel}>{lang === 'he' ? 'בוחן — עבודה' : 'Examiner — project'}</Text>
                        <Text style={s.overrideBreakdownValue}>{r.examinerProjectAvg ?? '—'}</Text>
                      </View>
                      <View style={s.overrideBox}>
                        <Text style={s.overrideLabel}>{lang === 'he' ? 'בוחן — הגנה' : 'Examiner — defense'}</Text>
                        <Text style={s.overrideBreakdownValue}>{r.examinerDefenseAvg ?? '—'}</Text>
                      </View>
                    </View>
                  )}

                  <FileLinksRow label={lang === 'he' ? '📎 מנחה:' : '📎 Supervisor:'} urls={r.supervisorEvaluationFileUrls} milestoneId={r.milestoneId} lang={lang} />
                  <FileLinksRow label={lang === 'he' ? '📎 בוחן — עבודה:' : '📎 Examiner — project:'} urls={r.examinerProjectFileUrls} milestoneId={r.milestoneId} lang={lang} />
                  <FileLinksRow label={lang === 'he' ? '📎 בוחן — הגנה:' : '📎 Examiner — defense:'} urls={r.examinerDefenseFileUrls} milestoneId={r.milestoneId} lang={lang} />
                  <FileLinksRow label={lang === 'he' ? '📎 טופס הציון הסופי:' : '📎 Final-grade form:'} urls={r.gradeOverrideFileUrls} milestoneId={r.milestoneId} lang={lang} />

                  {r.kind === 'override' ? (
                    <>
                      {!r.perStudent && <View style={s.overrideSplit}>
                        <View style={s.overrideBox}>
                          <Text style={s.overrideLabel}>{lang === 'he' ? 'ציון מחושב' : 'Computed'}</Text>
                          <Text style={s.overrideValue}>{r.autoCalculatedFinalGrade ?? '—'}</Text>
                        </View>
                        <View style={[s.overrideBox, s.overrideBoxProposed]}>
                          <Text style={[s.overrideLabel, { color: '#B45309' }]}>{lang === 'he' ? 'ציון מוצע' : 'Proposed'}</Text>
                          <Text style={[s.overrideValue, { color: '#B45309' }]}>{r.proposedGrade ?? '—'}</Text>
                        </View>
                      </View>}

                      <Text style={s.overrideReason}>💬 {r.reason}</Text>

                      <View style={s.overrideActionRow}>
                        <Pressable
                          style={[s.btnApproveOverride, overrideBusyId === r.milestoneId && { opacity: 0.6 }]}
                          onPress={() => decideOverride(r.milestoneId, 'approve_override')}
                          disabled={overrideBusyId === r.milestoneId}
                          accessibilityRole="button"
                        >
                          <Text style={s.btnApproveOverrideText}>{lang === 'he' ? '✓ אשר את השינוי' : '✓ Approve change'}</Text>
                        </Pressable>
                        <Pressable
                          style={[s.btnKeepAuto, overrideBusyId === r.milestoneId && { opacity: 0.6 }]}
                          onPress={() => decideOverride(r.milestoneId, 'keep_auto')}
                          disabled={overrideBusyId === r.milestoneId}
                          accessibilityRole="button"
                        >
                          <Text style={s.btnKeepAutoText}>{lang === 'he' ? 'השאר מחושב' : 'Keep computed'}</Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <>
                      <View style={s.overrideBox}>
                        <Text style={s.overrideLabel}>{lang === 'he' ? 'המנחה אישר את הציון המחושב' : 'Supervisor confirmed the computed grade'}</Text>
                        {!r.perStudent && <Text style={s.overrideValue}>{r.proposedGrade ?? '—'}</Text>}
                      </View>

                      <View style={s.overrideActionRow}>
                        <Pressable
                          style={[s.btnApproveOverride, { flex: 1 }, overrideBusyId === r.milestoneId && { opacity: 0.6 }]}
                          onPress={() => decideOverride(r.milestoneId, 'approve_override')}
                          disabled={overrideBusyId === r.milestoneId}
                          accessibilityRole="button"
                        >
                          <Text style={s.btnApproveOverrideText}>{lang === 'he' ? '✓ אשר ציון סופי' : '✓ Approve final grade'}</Text>
                        </Pressable>
                      </View>
                    </>
                  )}
                </View>
              ))
            )}
          </View>
        ) : null}
        {activeTab === 'overrides' && thesisOpinions.length > 0 && (
          <View style={{ marginTop: 16 }}>
            <Text style={[s.cardTitle, { marginBottom: 8 }]}>{lang === 'he' ? 'עבודות תזה — חוות דעת בוחנים' : 'Theses — examiner opinions'}</Text>
            {thesisOpinions.map((item) => (
              <Pressable key={item.milestoneId} onPress={() => setOpinionFormFor(item.milestoneId)} accessibilityRole="button" style={[s.card, { borderLeftColor: item.outcome === 'continue' ? '#10B981' : item.outcome === 'revise' ? '#F59E0B' : '#DC2626' }]}>
                <Text style={s.cardTitle}>{lang === 'he' ? item.projectTitleHe : item.projectTitleEn}</Text>
                <Text style={s.cardSub}>👤 {item.students.map((st) => st.name).join(', ')}</Text>
                <Text style={[s.cardSub, { fontWeight: '700' }]}>
                  {item.outcome === 'continue'
                    ? (lang === 'he' ? '✅ הבוחנים אישרו — יש להזין ציון סופי' : '✅ Examiners approved — enter the final grade')
                    : item.outcome === 'revise'
                      ? (lang === 'he' ? '✏️ בוחן/ת ביקש/ה תיקונים מהותיים' : '✏️ An examiner requested major corrections')
                      : (lang === 'he' ? '⛔ בוחן/ת קבע/ה שהעבודה אינה ראויה' : '⛔ An examiner found the thesis not acceptable')}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {activeTab === 'overrides' ? null : activeTab === 'seminars' ? (
          <SeminarsPanel lang={lang} isRtl={lang === 'he'} />
        ) : activeTab === 'committeeConflicts' ? (
          <View>
            <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, marginBottom: 10 }}>
              {lang === 'he'
                ? 'אבני דרך בהן המנחה הוא גם חבר/יו"ר בוועדה שתבחן אותן — יש לבחור מחליף/ה. המחליף/ה הראשון/ה שנבחר/ת בפרויקט מחליף/ה את המנחה בוועדה לאורך כל הפרויקט, כולל בחינת התזה; אבן דרך מעוכבת תועבר לוועדה מיד לאחר ההחלפה.'
                : "Milestones where the supervisor is also a member/chairman of the committee reviewing them — choose a replacement. The first replacement chosen for a project replaces the supervisor on the committee for the whole project, thesis exam included; a held milestone goes to the committee as soon as you swap."}
            </Text>
            {conflictsLoading && !conflictsLoaded ? (
              <ActivityIndicator style={{ marginTop: 24 }} />
            ) : conflicts.length === 0 ? (
              <View style={s.empty}>
                <Text style={s.emptyEmoji}>✅</Text>
                <Text style={s.emptyText}>{lang === 'he' ? 'אין ניגודי עניינים כרגע' : 'No conflicts right now'}</Text>
              </View>
            ) : (
              conflicts.map((c) => {
                const key = `${c.milestoneId}:${c.conflictedUserId}`;
                const isReplacing = replacingKey === key;
                const candidates = (membersByFaculty[`${c.facultyId}/${c.major}`] ?? []).filter((m) => m.id !== c.conflictedUserId && !(c.committeeMemberIds ?? []).includes(m.id));
                return (
                  <View key={key} style={[s.card, { borderLeftColor: '#EF4444' }]}>
                    <Text style={s.cardTitle}>{lang === 'he' ? (c.projectTitleHe || c.projectTitleEn) : (c.projectTitleEn || c.projectTitleHe)}</Text>
                    <Text style={s.cardSub}>
                      🏁 {lang === 'he' ? (c.milestoneNameHe || c.milestoneNameEn) : (c.milestoneNameEn || c.milestoneNameHe)}
                    </Text>
                    {c.blocking && (
                      <Text style={[s.cardSub, { color: '#B91C1C', fontWeight: '700' }]}>
                        ⏸ {lang === 'he' ? 'מעוכב — לא הועבר לוועדה עד להחלפה' : 'On hold — not sent to the committee until replaced'}
                      </Text>
                    )}
                    {c.thesisExam && (
                      <Text style={[s.cardSub, { color: '#B91C1C', fontWeight: '700' }]}>
                        🎓 {lang === 'he' ? 'ועדת בחינת התזה' : 'Thesis exam committee'}
                      </Text>
                    )}
                    <Text style={s.cardSub}>
                      {lang === 'he'
                        ? `${c.conflictedUserName} הוא ${c.conflictRole === 'chairman' ? 'יו"ר' : 'חבר'} הוועדה, וגם ${c.supervisorRole === 'supervisor' ? 'המנחה' : 'המנחה המשני'} של הפרויקט.`
                        : `${c.conflictedUserName} is ${c.conflictRole === 'chairman' ? 'the chairman' : 'a member'} of the committee, and also the project's ${c.supervisorRole === 'supervisor' ? 'supervisor' : 'secondary supervisor'}.`}
                    </Text>

                    {isReplacing ? (
                      <View style={{ marginTop: 10 }}>
                        {candidates.length === 0 ? (
                          <Text style={{ fontSize: 12, color: ap.onSurfaceVariant }}>
                            {lang === 'he' ? 'אין מועמדים זמינים' : 'No candidates available'}
                          </Text>
                        ) : (
                          candidates.map((m) => (
                            <Pressable
                              key={m.id}
                              onPress={() => setSelectedReplacement(m.id)}
                              style={{
                                flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8,
                                borderBottomWidth: 1, borderBottomColor: ap.outlineVariant,
                              }}
                              accessibilityRole="radio"
                              accessibilityState={{ checked: selectedReplacement === m.id }}
                            >
                              <View style={{
                                width: 16, height: 16, borderRadius: 8, borderWidth: 2,
                                borderColor: selectedReplacement === m.id ? '#EF4444' : ap.outlineVariant,
                                backgroundColor: selectedReplacement === m.id ? '#EF4444' : 'transparent',
                              }} />
                              <Text style={{ fontSize: 13, color: ap.onSurface }}>{m.displayName} ({m.role})</Text>
                            </Pressable>
                          ))
                        )}
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                          <Pressable
                            style={[s.btnApproveOverride, { flex: 1, backgroundColor: selectedReplacement ? '#EF4444' : '#FCA5A5' }]}
                            onPress={() => handleSubstitute(c)}
                            disabled={!selectedReplacement || conflictBusy}
                            accessibilityRole="button"
                          >
                            <Text style={s.btnApproveOverrideText}>
                              {conflictBusy ? (lang === 'he' ? 'מחליף...' : 'Replacing...') : (lang === 'he' ? 'אשר/י החלפה' : 'Confirm replacement')}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[s.btnKeepAuto, { flex: 1 }]}
                            onPress={() => { setReplacingKey(null); setSelectedReplacement(''); }}
                            accessibilityRole="button"
                          >
                            <Text style={s.btnKeepAutoText}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <Pressable
                        style={[s.btnApproveOverride, { marginTop: 10, backgroundColor: '#EF4444' }]}
                        onPress={() => openReplace(c)}
                        accessibilityRole="button"
                      >
                        <Text style={s.btnApproveOverrideText}>🔁 {lang === 'he' ? 'החלף/י חבר ועדה' : 'Replace committee member'}</Text>
                      </Pressable>
                    )}
                  </View>
                );
              })
            )}
          </View>
        ) : activeTab === 'students' ? (
          <View>
            <FieldGuideOverlay guideKey={STUDENTS_REPORT_TAB_GUIDE_KEY} steps={STUDENTS_REPORT_TAB_FIELD_GUIDE} />
            <View style={{ marginBottom: 12 }}>
              <AddStudentModal lang={lang} isRtl={lang === 'he'} onCreated={() => fetchStudentsReport()} allowedScopes={addStudentAllowedScopes} />
            </View>
            <TextInput accessibilityLabel={lang === 'he' ? 'חיפוש לפי שם, ת.ז., טלפון או אימייל...' : 'Search by name, ID, phone or email...'}
              style={s.searchInput}
              value={reportSearchText}
              onChangeText={setReportSearchText}
              placeholder={lang === 'he' ? 'חיפוש לפי שם, ת.ז., טלפון או אימייל...' : 'Search by name, ID, phone or email...'}
              placeholderTextColor={ap.onSurfaceVariant}
              textAlign={lang === 'he' ? 'right' : 'left'}
            />
            <View style={s.filterRow}>
              {(['all', 'not_in_project', 'applied', 'in_project', 'awaiting_defense', 'finished'] as const).map((st) => (
                <Pressable
                  key={st}
                  style={[s.filterChip, reportFilterStatus === st && { backgroundColor: fc.primary }]}
                  onPress={() => setReportFilterStatus(st)}
                  accessibilityRole="button"
                >
                  <Text style={[s.filterChipText, reportFilterStatus === st && { color: '#fff' }]}>
                    {st === 'all' ? (lang === 'he' ? 'הכל' : 'All') : STUDENT_STATUS_LABEL[st][lang]}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={[s.filterRow, { alignItems: 'center' }]}>
              <Text style={{ fontSize: 12, color: ap.onSurfaceVariant }}>{lang === 'he' ? 'מיון:' : 'Sort:'}</Text>
              {(Object.keys(REPORT_SORT_LABEL) as ReportSortKey[]).map((key) => {
                const on = reportSort.key === key;
                return (
                  <Pressable
                    key={key}
                    style={[s.filterChip, on && { backgroundColor: fc.primary }]}
                    onPress={() => setReportSort((prev) => (prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: 1 }))}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={`${lang === 'he' ? 'מיון לפי' : 'Sort by'} ${REPORT_SORT_LABEL[key][lang]}`}
                  >
                    <Text style={[s.filterChipText, on && { color: '#fff' }]}>
                      {REPORT_SORT_LABEL[key][lang]}{on ? (reportSort.dir === 1 ? ' ▲' : ' ▼') : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {!studentsNoScope && (
              <View style={{ flexDirection: lang === 'he' ? 'row-reverse' : 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                <Pressable
                  onPress={goToStudentMessageCompose}
                  disabled={selectedStudentIds.size === 0}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: selectedStudentIds.size === 0 }}
                  style={{ backgroundColor: fc.primary, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 14, opacity: selectedStudentIds.size === 0 ? 0.4 : 1 }}
                >
                  <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                    ✉️ {lang === 'he' ? 'שליחת הודעה' : 'Send message'}{selectedStudentIds.size > 0 ? ` (${selectedStudentIds.size})` : ''}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={toggleAllShownStudents}
                  disabled={filteredStudentsReport.length === 0}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: allShownSelected }}
                  hitSlop={6}
                >
                  <Text style={{ fontSize: 13, color: ap.onSurface }}>
                    {allShownSelected ? '☑' : '☐'} {lang === 'he' ? 'בחירת כל המוצגים' : 'Select all shown'}
                  </Text>
                </Pressable>
                {selectedStudentIds.size > 0 && (
                  <Pressable onPress={() => setSelectedStudentIds(new Set())} accessibilityRole="button" hitSlop={6}>
                    <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textDecorationLine: 'underline' }}>
                      {lang === 'he' ? 'ניקוי בחירה' : 'Clear selection'}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}

            {studentsNoScope ? (
              <View style={s.empty}>
                <Text style={s.emptyText}>
                  {lang === 'he'
                    ? 'לא הוקצה לך עדיין תחום אחריות (פקולטה/תואר).'
                    : 'No degree has been assigned to your account yet.'}
                </Text>
              </View>
            ) : studentsLoading && !studentsLoaded ? (
              <ActivityIndicator style={{ marginTop: 24 }} />
            ) : filteredStudentsReport.length === 0 ? (
              <View style={s.empty}>
                <Text style={s.emptyEmoji}>📭</Text>
                <Text style={s.emptyText}>{lang === 'he' ? 'אין סטודנטים להצגה' : 'No students to show'}</Text>
              </View>
            ) : (
              filteredStudentsReport.map((row) => {
                const projectTitle = row.projectTitleHe || row.projectTitleEn ? (lang === 'he' ? row.projectTitleHe : row.projectTitleEn) : null;
                const milestoneName = row.milestoneNameHe || row.milestoneNameEn ? (lang === 'he' ? row.milestoneNameHe : row.milestoneNameEn) : null;
                const daysLabel =
                  row.days === null
                    ? '—'
                    : row.status === 'not_in_project' || row.status === 'applied'
                      ? (lang === 'he' ? `${row.days} ימים בחיפוש` : `${row.days}d searching`)
                      : `${row.days}`;
                return (
                  <Pressable
                    key={row.id}
                    style={[s.card, { borderLeftColor: fc.primary }]}
                    onPress={() => router.push(`/administrative_coordinator/students/${row.id}` as any)}
                    accessibilityRole="link"
                  >
                    <View style={{ flexDirection: lang === 'he' ? 'row-reverse' : 'row', alignItems: 'center', gap: 8 }}>
                      {/* Its own tap target — the rest of the card still
                          opens the student's detail page. */}
                      <Pressable
                        onPress={() => toggleStudentSelected(row.id)}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: selectedStudentIds.has(row.id) }}
                        accessibilityLabel={lang === 'he' ? `בחירת ${row.name}` : `Select ${row.name}`}
                        hitSlop={10}
                      >
                        <Text style={{ fontSize: 20, color: selectedStudentIds.has(row.id) ? fc.primary : ap.outline }}>
                          {selectedStudentIds.has(row.id) ? '☑' : '☐'}
                        </Text>
                      </Pressable>
                      <Text style={[s.cardTitle, { flex: 1 }]}>{row.name}</Text>
                    </View>
                    <Text style={[s.cardSub, { color: STUDENT_STATUS_COLOR[row.status], fontWeight: '700' }]}>
                      {studentStatusText(row, lang)}
                    </Text>
                    <Text style={s.cardSub}>📁 {projectTitle ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                    <Text style={s.cardSub}>👨‍🏫 {row.supervisorName ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                    <Text style={s.cardSub}>📍 {milestoneName ?? (lang === 'he' ? 'אין' : 'None')}</Text>
                    <Text style={[s.cardSub, { fontWeight: '700', color: row.days !== null && row.days < 0 ? '#EF4444' : undefined }]}>
                      ⏳ {daysLabel}
                    </Text>
                    <StudentListDetails row={row} lang={lang} onSaved={() => fetchStudentsReport(true)} />
                    <Text style={{ fontSize: 10, color: ap.onSurfaceVariant, marginTop: 2 }}>
                      {lang === 'he' ? 'כניסה: ' : 'Login: '}{formatLastAt(row.lastLoginAt, row.lastLoginPlatform, lang)}
                      {'  ·  '}
                      {lang === 'he' ? 'יציאה: ' : 'Logout: '}{formatLastAt(row.lastLogoutAt, row.lastLogoutPlatform, lang)}
                    </Text>
                    <Pressable
                      disabled={resettingPasswordId === row.id}
                      onPress={() => handleResetPassword(row.id, row.name)}
                      style={{
                        marginTop: 8,
                        alignSelf: lang === 'he' ? 'flex-end' : 'flex-start',
                        borderWidth: 1,
                        borderColor: ap.outlineVariant,
                        borderRadius: 8,
                        paddingVertical: 6,
                        paddingHorizontal: 10,
                        opacity: resettingPasswordId === row.id ? 0.6 : 1,
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: resettingPasswordId === row.id }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: ap.onSurface }}>
                        🔑 {resettingPasswordId === row.id ? (lang === 'he' ? 'מאפס…' : 'Resetting…') : (lang === 'he' ? 'איפוס סיסמה' : 'Reset password')}
                      </Text>
                    </Pressable>
                    <DeleteStudentButton
                      lang={lang}
                      studentId={row.id}
                      studentName={row.name}
                      onDeleted={() => fetchStudentsReport()}
                      style={{
                        marginTop: 8,
                        alignSelf: lang === 'he' ? 'flex-end' : 'flex-start',
                        borderWidth: 1,
                        borderColor: ap.outlineVariant,
                        borderRadius: 8,
                        paddingVertical: 6,
                        paddingHorizontal: 10,
                      }}
                      textStyle={{ fontSize: 12, fontWeight: '600', color: '#EF4444' }}
                    />
                  </Pressable>
                );
              })
            )}
          </View>
        ) : groupsView === 'students' && !viewingSupervisorKey ? (
        <>
        <View style={{ flexDirection: lang === 'he' ? 'row-reverse' : 'row', gap: 6, marginBottom: 10 }}>
          {([['students', '👤', 'לפי סטודנט', 'By student'], ['supervisors', '👨‍🏫', 'לפי מנחה', 'By supervisor']] as const).map(([key, icon, heLabel, enLabel]) => {
            const active = groupsView === key;
            return (
              <Pressable
                key={key}
                onPress={() => { setGroupsView(key); setViewingSupervisorKey(null); }}
                style={{ borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, borderColor: active ? ap.primary : ap.outlineVariant, backgroundColor: active ? ap.primary : 'transparent' }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#fff' : ap.onSurface }}>{icon} {lang === 'he' ? heLabel : enLabel}</Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput accessibilityLabel={lang === 'he' ? 'חיפוש סטודנט, מנחה או פרויקט...' : 'Search student, supervisor or project...'}
          style={s.searchInput}
          value={studentViewSearch}
          onChangeText={setStudentViewSearch}
          placeholder={lang === 'he' ? 'חיפוש סטודנט, מנחה או פרויקט...' : 'Search student, supervisor or project...'}
          placeholderTextColor={ap.onSurfaceVariant}
          textAlign={lang === 'he' ? 'right' : 'left'}
        />
        <Pressable
          onPress={() => setOnlyStuck((v) => !v)}
          style={[s.filterChip, { alignSelf: lang === 'he' ? 'flex-end' : 'flex-start', marginBottom: 10 }, onlyStuck && { backgroundColor: '#B45309' }]}
          accessibilityRole="button"
          accessibilityState={{ selected: onlyStuck }}
        >
          <Text style={[s.filterChipText, onlyStuck && { color: '#fff' }]}>⏳ {lang === 'he' ? 'תקועים (מעל 30 יום בשלב)' : 'Stuck (30+ days in stage)'}</Text>
        </Pressable>
        {studentRows.length === 0 ? (
          <Text style={s.cardSub}>📭 {lang === 'he' ? 'אין סטודנטים להצגה' : 'No students to show'}</Text>
        ) : studentRows.map((r) => (
          <Pressable
            key={r.uid}
            onPress={() => router.push(`/administrative_coordinator/students/${r.uid}` as any)}
            style={{ backgroundColor: ap.surfaceContainerLowest, borderRadius: 12, borderWidth: 1, borderColor: r.isOverdue ? '#FCA5A5' : ap.outlineVariant, padding: 12, marginBottom: 8 }}
            accessibilityRole="button"
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: ap.primary, textAlign: lang === 'he' ? 'right' : 'left' }}>
              👤 {r.name}{r.isOverdue ? (lang === 'he' ? '  ⚠️ באיחור' : '  ⚠️ Overdue') : ''}
            </Text>
            {r.isStuck && (
              <Text style={{ fontSize: 12, fontWeight: '600', color: '#B45309', textAlign: lang === 'he' ? 'right' : 'left' }}>⏳ {lang === 'he' ? `תקוע ${r.daysInStage} ימים בשלב הנוכחי` : `Stuck ${r.daysInStage} days in the current stage`}</Text>
            )}
            <Text style={[s.cardSub, { textAlign: lang === 'he' ? 'right' : 'left' }]}>👨‍🏫 {r.supervisorName || '—'}</Text>
            <Text style={[s.cardSub, { textAlign: lang === 'he' ? 'right' : 'left' }]} numberOfLines={2}>📁 {r.projectTitle || '—'}</Text>
            <Text style={[s.cardSub, { textAlign: lang === 'he' ? 'right' : 'left' }]}>📍 {r.currentMilestone || '—'}</Text>
          </Pressable>
        ))}
        </>
        ) : !viewingSupervisorKey ? (
        <>
        <FieldGuideOverlay guideKey={GROUPS_TAB_GUIDE_KEY} steps={GROUPS_TAB_FIELD_GUIDE} />
        <View style={{ flexDirection: lang === 'he' ? 'row-reverse' : 'row', gap: 6, marginBottom: 10 }}>
          {([['students', '👤', 'לפי סטודנט', 'By student'], ['supervisors', '👨‍🏫', 'לפי מנחה', 'By supervisor']] as const).map(([key, icon, heLabel, enLabel]) => {
            const active = groupsView === key;
            return (
              <Pressable
                key={key}
                onPress={() => { setGroupsView(key); setViewingSupervisorKey(null); }}
                style={{ borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, borderColor: active ? ap.primary : ap.outlineVariant, backgroundColor: active ? ap.primary : 'transparent' }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#fff' : ap.onSurface }}>{icon} {lang === 'he' ? heLabel : enLabel}</Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput accessibilityLabel={lang === 'he' ? 'חיפוש מנחה...' : 'Search supervisor...'}
          style={s.searchInput}
          value={supervisorSearchText}
          onChangeText={setSupervisorSearchText}
          placeholder={lang === 'he' ? 'חיפוש מנחה...' : 'Search supervisor...'}
          placeholderTextColor={ap.onSurfaceVariant}
          textAlign={lang === 'he' ? 'right' : 'left'}
        />

        {/* Supervisor list — click a supervisor to drill into their own
            project groups below, instead of one flat list of everyone's. */}
        {filteredSupervisors.length === 0 ? (
          <View style={s.empty}>
            <Text style={s.emptyEmoji}>📭</Text>
            <Text style={s.emptyText}>{lang === 'he' ? 'אין מנחים להצגה' : 'No supervisors to show'}</Text>
          </View>
        ) : (
          filteredSupervisors.map((sv) => (
            <Pressable
              key={sv.key}
              style={[s.card, { borderLeftColor: sv.overdueCount > 0 ? '#EF4444' : fc.primary }]}
              onPress={() => setViewingSupervisorKey(sv.key)}
              accessibilityRole="button"
            >
              <View style={s.cardHeaderRow}>
                <Text style={s.cardTitle}>👨‍🏫 {sv.name}</Text>
                {sv.overdueCount > 0 && (
                  <View style={s.overduePill}>
                    <Text style={s.overduePillText}>⚠️ {sv.overdueCount}</Text>
                  </View>
                )}
              </View>
              <Text style={s.cardSub}>
                📁 {sv.projectCount} {lang === 'he' ? 'פרויקטים/תזות' : sv.projectCount === 1 ? 'project/thesis' : 'projects/theses'}
              </Text>
            </Pressable>
          ))
        )}
        </>
        ) : (
        <>
        <Pressable style={s.filterChip} onPress={() => setViewingSupervisorKey(null)} accessibilityRole="button">
          <Text style={s.filterChipText}>{lang === 'he' ? '← חזרה למנחים' : '← Back to supervisors'}</Text>
        </Pressable>
        <Text style={[s.cardTitle, { marginTop: 10, marginBottom: 4 }]}>👨‍🏫 {viewingSupervisor?.name}</Text>

        <TextInput accessibilityLabel={tx('searchPlaceholder', lang)}
          style={s.searchInput}
          value={searchText}
          onChangeText={setSearchText}
          placeholder={tx('searchPlaceholder', lang)}
          placeholderTextColor={ap.onSurfaceVariant}
          textAlign={lang === 'he' ? 'right' : 'left'}
        />
        <View style={s.filterRow}>
          {(['all', 'bachelor_project', 'masters_project'] as const).map(track => (
            <Pressable
              key={track}
              style={[s.filterChip, filterTrack === track && { backgroundColor: fc.primary }]}
              onPress={() => setFilterTrack(track)}
              accessibilityRole="button"
            >
              <Text style={[s.filterChipText, filterTrack === track && { color: '#fff' }]}>
                {track === 'all'
                  ? tx('all', lang)
                  : track === 'bachelor_project'
                    ? tx('trackBachelorProject', lang)
                    : tx('trackMastersProject', lang)}
              </Text>
            </Pressable>
          ))}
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

        {/* Group cards */}
        {filteredGroups.length === 0 ? (
          <View style={s.empty}>
            <Text style={s.emptyEmoji}>📭</Text>
            <Text style={s.emptyText}>{lang === 'he' ? 'אין קבוצות להצגה' : 'No groups to show'}</Text>
          </View>
        ) : (
          filteredGroups.map(group => (
            <View key={group.id} style={[s.card, { borderLeftColor: group.isOverdue ? '#EF4444' : fc.primary }]}>
              {/* Title + overdue */}
              <View style={s.cardHeaderRow}>
                <Text style={s.cardTitle} numberOfLines={2}>{group.projectTitle}</Text>
                {group.isOverdue && (
                  <View style={s.overduePill}>
                    <Text style={s.overduePillText}>⚠️ {tx('overdue', lang)}</Text>
                  </View>
                )}
              </View>

              {!!group.isStuck && (
                <Text style={[s.cardSub, { color: '#B45309', fontWeight: '600' }]}>⏳ {lang === 'he' ? `תקוע ${group.daysInStage ?? 0} ימים בשלב הנוכחי` : `Stuck ${group.daysInStage ?? 0} days in the current stage`}</Text>
              )}

              {/* Supervisor */}
              <Text style={s.cardSub}>{supervisorsText(group.supervisorNames, group.supervisorName === 'Unassigned' ? null : group.supervisorName, lang)}</Text>
              <Text style={s.cardSub}>{yearSemesterText(group.academicYear, group.semester, lang)}</Text>

              {/* Members */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
                <Text style={s.cardSub}>👥 </Text>
                {group.members.map((m, i) => (
                  <React.Fragment key={m.uid}>
                    {i > 0 && <Text style={s.cardSub}>  ·  </Text>}
                    <Pressable onPress={() => setContactMember({ uid: m.uid, name: m.name, email: m.email, phoneNumber: m.phoneNumber })} accessibilityRole="button">
                      <Text style={[s.cardSub, { textDecorationLine: 'underline' }]}>{m.name}</Text>
                    </Pressable>
                  </React.Fragment>
                ))}
              </View>

              {/* Milestone + track */}
              <View style={s.metaRow}>
                <View style={[s.trackPill, { backgroundColor: group.trackType === 'bachelor_project' ? '#EFF6FF' : '#F5F3FF' }]}>
                  <Text style={[s.trackPillText, { color: group.trackType === 'bachelor_project' ? '#1D4ED8' : '#7C3AED' }]}>
                    {group.trackType === 'bachelor_project'
                      ? tx('trackBachelorProject', lang)
                      : tx('trackMastersProject', lang)}
                  </Text>
                </View>
                <Text style={s.milestoneText}>
                  📍 {group.currentMilestone}
                </Text>
              </View>

              {/* Defense date */}
              {group.defenseDate ? (
                <View style={s.defensePill}>
                  <Text style={s.defensePillText}>
                    🛡 {tx('defenseDate', lang)} {group.defenseDate}
                    {group.defenseTime ? `  ·  ${group.defenseTime}` : ''}
                    {showsDefensePlace(group) && group.defenseRoom ? `  ·  ${group.defenseRoom}` : ''}
                    {group.defenseTime ? `  ·  ${defenseModeIcon(resolveDefenseMode(group))} ${defenseModeLabel(resolveDefenseMode(group), lang)}` : ''}
                  </Text>
                </View>
              ) : (
                <Text style={s.noDefenseText}>
                  📅 {tx('defenseNotScheduled', lang)}
                </Text>
              )}

              {/* Actions */}
              <View style={s.actionRow}>
                <Pressable
                  style={[s.actionBtn, { backgroundColor: '#EFF6FF' }]}
                  onPress={() =>
                    router.push({ pathname: '/records/[projectId]', params: { projectId: group.id, lang } } as any)
                  }
                  accessibilityRole="link"
                >
                  <Text style={[s.actionBtnText, { color: '#1D4ED8' }]}>
                    📁 {tx('view', lang)}
                  </Text>
                </Pressable>

                <Pressable
                  style={[s.actionBtn, { backgroundColor: '#F0FDF4' }]}
                  onPress={() => setDefenseModalGroup(group)}
                  accessibilityRole="button"
                >
                  <Text style={[s.actionBtnText, { color: '#065F46' }]}>
                    🛡 {group.defenseTime ? (lang === 'he' ? 'עריכת הגנה' : 'Edit defense') : tx('scheduleDefense', lang)}
                  </Text>
                </Pressable>

                <Pressable
                  style={[s.actionBtn, { backgroundColor: '#FFF7ED' }]}
                  onPress={() => setExaminerModalGroup(group)}
                  accessibilityRole="button"
                >
                  <Text style={[s.actionBtnText, { color: '#92400E' }]}>
                    📧 {tx('externalExaminer', lang)}
                  </Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
        </>
        )}

        <View style={{ height: 60 }} />
      </ScrollView>

      <StudentContactModal
        member={contactMember}
        lang={lang}
        onClose={() => setContactMember(null)}
        onOpenStudent={(uid) => { setContactMember(null); router.push(`/administrative_coordinator/students/${uid}` as any); }}
      />

      {/* Send examiner modal */}
      <SendExaminerModal
        visible={!!examinerModalGroup}
        group={examinerModalGroup}
        lang={lang}
        onClose={() => setExaminerModalGroup(null)}
      />

      {/* Defense logistics modal */}
      <ScheduleDefenseModal
        visible={!!defenseModalGroup}
        basePath="project-coordinator"
        projectId={defenseModalGroup?.id ?? null}
        projectTitle={defenseModalGroup?.projectTitle}
        confirmedDate={defenseModalGroup?.defenseDate ? new Date(defenseModalGroup.defenseDate) : null}
        initial={defenseModalGroup?.defenseTime ? defenseModalGroup : undefined}
        datePicks={defenseModalGroup?.defenseDatePick?.participants ?? null}
        lang={lang}
        isRtl={lang === 'he'}
        guideKey={DEFENSE_LOGISTICS_GUIDE_KEY}
        guideSteps={DEFENSE_LOGISTICS_FIELD_GUIDE}
        onClose={() => setDefenseModalGroup(null)}
        onSaved={() => fetchData()}
      />

      <BulkDueDateModal
        visible={showBulkDueDate}
        onClose={() => setShowBulkDueDate(false)}
        lang={lang}
        projects={(data?.groups ?? []).map((g) => ({ id: g.id, label: g.projectTitle, sublabel: g.members.map((m) => m.name).join(', ') || undefined }))}
        onSaved={() => fetchData()}
      />

      <NewProjectModal
        visible={showNewProject}
        setVisible={setShowNewProject}
        mode="admin"
        lang={lang}
        isRtl={lang === 'he'}
        titleHe={newTitleHe} setTitleHe={setNewTitleHe}
        titleEn={newTitleEn} setTitleEn={setNewTitleEn}
        descHe={newDescHe} setDescHe={setNewDescHe}
        descEn={newDescEn} setDescEn={setNewDescEn}
        skills={newSkills} setSkills={setNewSkills}
        prerequisites={newPrerequisites} setPrerequisites={setNewPrerequisites}
        minAverageGrade={newMinAverageGrade} setMinAverageGrade={setNewMinAverageGrade}
        minCreditPoints={newMinCreditPoints} setMinCreditPoints={setNewMinCreditPoints}
        facultyIds={newProjectFacultyIds}
        setFacultyIds={setNewProjectFacultyIds}
        degreeTypes={newDegreeTypes} setDegreeTypes={setNewDegreeTypes}
        projectTypes={newProjectTypes} setProjectTypes={setNewProjectTypes}
        selectedProgram={selectedProgram}
        setSelectedProgram={setSelectedProgram}
        supervisors={allSupervisors}
        selectedSupervisor={selectedSupervisor}
        setSelectedSupervisor={setSelectedSupervisor}
        setShowConfirm={setShowConfirm}
        onCreate={handleCreateProject}
        creating={creatingProject}
        maxStudents={newMaxStudents}
        setMaxStudents={setNewMaxStudents}
        projectName={projectName}
        setProjectName={setProjectName}
        projectFile={projectFile}
        setProjectFile={setProjectFile}
        pickFile={pickProjectFile}
        facultyColors={FACULTY_COLORS}
        styles={adminPanelStyles}
      />

      <ChatbotFab lang={lang} corner="bottom-left" />
      {evaluationFormFor && (
        <EvaluationFormModal visible lang={lang} milestoneId={evaluationFormFor} onClose={() => setEvaluationFormFor(null)} />
      )}
      {opinionFormFor && (
        <ExaminerOpinionFormModal visible lang={lang} milestoneId={opinionFormFor} onClose={() => setOpinionFormFor(null)} onChanged={fetchOverrides} />
      )}
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = AdministrativeCoordinatorDashboardStyles;

// ─── Send Examiner Modal styles ───────────────────────────────────────────────
const m = AdministrativeCoordinatorModalStyles;