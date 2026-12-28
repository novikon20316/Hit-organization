// src/controllers/workflowTemplateController.ts
//
// Faculty-configurable milestone templates (see services/workflowTemplates.ts).
// Approval chain: master's process types (msc_thesis, msc_project) require
// grad_school_head sign-off; bachelor's (bsc_project) is approved by the
// faculty itself — matches the requirements doc's "בתואר שני אישור הסטייה
// יהיה של בית הספר ללימודי מוסמכים; בתואר ראשון הפקולטה תאשר בעצמה."

import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest, hasAnyRole, matchedRole } from '../middleware/auth.js';
import {
  ProcessType,
  WorkflowMilestoneSpec,
  GradingComponentSpec,
  FormFieldSpec,
  ChainRole,
  ChainStage,
  MilestoneRoutingSpec,
  SubmissionRequirement,
  MilestoneFileType,
  MILESTONE_FILE_TYPES,
  DEFAULT_ALLOWED_FILE_TYPES,
  listWorkflowTemplates,
  findApprovedTemplateId,
  proposeWorkflowTemplate,
  updatePendingWorkflowTemplate,
  approveWorkflowTemplate,
  rejectWorkflowTemplate,
  deleteWorkflowTemplate,
  type WorkflowTemplateDoc,
} from '../services/workflowTemplates.js';
import { previewRetroactiveImpact, applyTemplateRetroactively } from '../services/workflowTemplateRetroactiveApply.js';
import { buildTemplateReview } from '../services/workflowTemplateReview.js';
import { majorsForFaculty } from '../config/majors.js';
import { logAuditEvent } from '../services/auditLog.js';
import { hasActionGrant, ResourceScope, facultyIdMatches, withinCoordinatorScope } from '../services/scopeAuthorization.js';
import { validateSemesterEnd } from '../services/semesterCalendar.js';
import { L } from '../utils/localize.js';

const PROCESS_TYPES: ProcessType[] = ['msc_thesis', 'msc_project', 'bsc_project'];
// grad_school_head added — previously could only approve master's templates,
// never propose/add one themselves, even though they're the head-of-school
// role this whole approval chain is built around.
const PROPOSER_ROLES = ['coordinator', 'faculty_admin', 'program_head', 'administrative_secretary', 'grad_school_head', 'system_admin'];
// administrative_secretary is a proposer only (see PROPOSER_ROLES above) —
// she can draft/edit a template version but must never be able to approve,
// reject, or delete one herself (maker/checker separation — approval stays
// with the relevant head-of-faculty/head-of-school or system_admin).
const GRAD_SCHOOL_APPROVER_ROLES = ['grad_school_head', 'system_admin'];
const FACULTY_APPROVER_ROLES = ['faculty_admin', 'coordinator', 'system_admin'];
// Roles with no single "home" faculty — must name a real target faculty
// explicitly rather than silently proposing against their own facultyId
// ('all'), which getActiveMilestonesFor would never match against a real project.
const CROSS_FACULTY_PROPOSER_ROLES = ['system_admin', 'administrative_secretary', 'grad_school_head'];

function isMastersProcess(processType: ProcessType): boolean {
  return processType === 'msc_thesis' || processType === 'msc_project';
}

// SECURITY: approval used to check the role only, so a coordinator or
// faculty_admin of faculty A could approve, reject or delete faculty B's
// templates (and an approved template can be applied retroactively to B's
// in-progress projects). Each approver role now covers only its own
// faculty/scope; system_admin stays unrestricted.
function canApprove(
  processType: ProcessType,
  user: AuthenticatedRequest['user'],
  template: { facultyId?: string; major?: string | null },
): boolean {
  if (!user) return false;
  if (hasAnyRole(user, ['system_admin'])) return true;
  const facultyId = typeof template.facultyId === 'string' ? template.facultyId : '';
  if (!facultyId) return false;
  if (isMastersProcess(processType)) {
    return hasAnyRole(user, ['grad_school_head']) && facultyIdMatches(user, facultyId, 'gradSchoolHeadFacultyIds');
  }
  if (hasAnyRole(user, ['faculty_admin']) && facultyIdMatches(user, facultyId, 'facultyAdminFacultyIds')) return true;
  if (hasAnyRole(user, ['coordinator']) && withinCoordinatorScope(user, { facultyId, ...(template.major ? { major: template.major } : {}) })) return true;
  return false;
}

/** Maps a template doc's own facultyId/major/processType to the ResourceScope
 *  shape scopeAuthorization.ts's hasActionGrant() matches ScopeRule grants
 *  against — lets a system_admin hand an individual staff member (via the
 *  detailed-permissions 'approve_templates' action) approval rights over
 *  templates outside their normal role, scoped to a faculty/major/degree/
 *  process type, without changing their role. */
function templateResourceScope(data: { facultyId: string; major?: string | null; processType: ProcessType }): ResourceScope {
  return {
    facultyId: data.facultyId,
    ...(data.major ? { major: data.major } : {}),
    degreeLevel: isMastersProcess(data.processType) ? 'masters' : 'bachelors',
    ...(data.processType === 'msc_thesis' ? { processType: 'thesis' as const }
      : data.processType === 'msc_project' ? { processType: 'project' as const }
      : {}),
  };
}

// administrative_secretary is scoped to one or more specific subjects via
// the same `coordinatorScopes` field the 'coordinator' role already uses —
// confirmed generic (no role check anywhere) in scopeAuthorization.ts/
// validateCoordinatorScope. Each scope entry is a {facultyId, major?} tuple
// (major omitted = "whole faculty, all majors" — matches e.g. "industrial
// and management faculty" as a whole-faculty assignment). Returns null if
// the requested facultyId/major isn't one of her own assigned scopes.
function resolveCoordinatorScope(
  scopes: { facultyId: string; major?: string }[],
  requested: { facultyId?: string | undefined; major?: string | null | undefined } | undefined,
): { facultyId: string; major: string | null } | null {
  if (scopes.length === 0) return null;
  if (!requested?.facultyId) {
    // No explicit choice needed/possible when she only holds one scope.
    if (scopes.length === 1) return { facultyId: scopes[0]!.facultyId, major: scopes[0]!.major ?? null };
    return null;
  }
  const match = scopes.find((s) => s.facultyId === requested.facultyId && (s.major ?? null) === (requested.major ?? null));
  if (match) return { facultyId: match.facultyId, major: match.major ?? null };
  // A whole-faculty scope covers each of its programs too.
  return requested.major && scopes.some((s) => s.facultyId === requested.facultyId && !s.major)
    ? { facultyId: requested.facultyId, major: requested.major }
    : null;
}

/** Which programs of the faculty have a template in force or waiting for
 *  approval. A template belongs to one program or (major null) to the whole
 *  faculty, and the screen shows one program at a time — this lets it open
 *  on one that has something instead of an empty "all programs" view. */
async function programsWithTemplates(facultyId: string): Promise<{ processType: string; major: string | null; status: string }[]> {
  return (await listWorkflowTemplates(facultyId))
    .filter((t) => t.status === 'approved' || t.status === 'pending_approval')
    .map((t) => ({ processType: t.processType, major: t.major ?? null, status: t.status }));
}

// A single-major faculty (e.g. data_science: one major, named after the
// faculty itself) has nothing left to narrow with a coordinatorScopes entry,
// so administrative_secretary is commonly provisioned there with a real
// facultyId on her own user doc and an empty coordinatorScopes array instead
// — same shape scopeAuthorization.ts's withinCoordinatorScope (and the Users
// tab, via studentsListController.ts, which already works for such an
// account) falls back to. Every resolveCoordinatorScope call site below used
// to read req.user.coordinatorScopes directly, so that account's real,
// single-scope facultyId fell through to "no scope assigned" everywhere in
// this controller even though it isn't. Only kicks in when she holds no
// coordinatorScopes at all; a real entry (even a single one) still wins and
// is returned as-is.
function effectiveCoordinatorScopes(user: AuthenticatedRequest['user']): { facultyId: string; major?: string }[] {
  const explicit = user?.coordinatorScopes ?? [];
  if (explicit.length > 0) return explicit;
  return user?.facultyId && user.facultyId !== 'all' ? [{ facultyId: user.facultyId }] : [];
}

// Valid roles for a chain STAGE (routing/defaultRouting) — includes
// 'examiner', which resolves to a milestone's own assigned panel (see
// scopeAuthorization.ts's resolveStaffForScope), letting a milestone type be
// graded examiner-only (e.g. a Poster session) with no supervisor stage.
// 'committee' routes to the department's thesis/final_project committee —
// see workflowTemplates.ts's ChainRole doc comment.
const CHAIN_ROLES: ChainRole[] = ['supervisor', 'examiner', 'coordinator', 'faculty_admin', 'administrative_secretary', 'grad_school_head', 'school_head', 'program_head', 'division_head', 'dean', 'committee'];
// examinerSignoffRole/finalGradeSignoffRole are a single overall approver
// resolved without any per-milestone examinerIds in scope — 'examiner' would
// always resolve to nobody there (or, worse, read as "an examiner approves
// their own submission"), so it's deliberately excluded from this narrower list.
// 'committee' is excluded for the same reason as 'examiner', plus its own:
// it's a multi-actor vote-then-chairman-decides flow, not a single approver
// the signoff endpoints (gradSchoolHeadController.ts) know how to resolve.
const SIGNOFF_ROLES: ChainRole[] = CHAIN_ROLES.filter((r) => r !== 'examiner' && r !== 'committee');

/** Validates finalReportSignatureRoles — the final report's signature lines
 *  (see services/finalReport.ts). Same single-person roles as SIGNOFF_ROLES;
 *  at least one, no duplicates. Returns undefined when absent, null when
 *  invalid. */
function validateSignatureRoles(raw: unknown): ChainRole[] | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 6) return null;
  if (!raw.every((r) => SIGNOFF_ROLES.includes(r))) return null;
  if (new Set(raw).size !== raw.length) return null;
  return raw as ChainRole[];
}
const SUBMISSION_REQUIREMENTS: SubmissionRequirement[] = ['file', 'comment', 'both', 'none'];
const MILESTONE_FILE_TYPE_KEYS: MilestoneFileType[] = MILESTONE_FILE_TYPES.map((t) => t.key);

/** Validates a milestone's `allowedFileTypes` — only meaningful when
 *  submissionRequirement is 'file'/'both'; ignored (never stored) otherwise.
 *  Missing/invalid/empty defaults to DEFAULT_ALLOWED_FILE_TYPES (PDF only),
 *  the strictest safe default, rather than rejecting the whole request —
 *  same leniency as submissionRequirement's own default above. */
function validateAllowedFileTypes(input: any): MilestoneFileType[] {
  if (!Array.isArray(input)) return DEFAULT_ALLOWED_FILE_TYPES;
  const cleaned = [...new Set(input.filter((v): v is MilestoneFileType => MILESTONE_FILE_TYPE_KEYS.includes(v)))];
  return cleaned.length > 0 ? cleaned : DEFAULT_ALLOWED_FILE_TYPES;
}

/** Validates a routing chain (either a template's defaultRouting or a
 *  milestone's per-milestone override). Returns null on malformed input —
 *  the caller decides whether "field absent entirely" (meaning "inherit",
 *  always valid) is distinguished from this, since `undefined`/`null` never
 *  reach this function directly (see validateOptionalRouting). */
function validateRoutingChain(input: any): MilestoneRoutingSpec | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const ids = new Set<string>();
  const cleaned: ChainStage[] = [];
  for (const stage of input) {
    if (!stage || typeof stage.id !== 'string' || !stage.id.trim()) return null;
    if (!CHAIN_ROLES.includes(stage.role)) return null;
    if (stage.action !== 'grade' && stage.action !== 'approve' && stage.action !== 'notify') return null;
    // 'notify' (auto-approve-and-inform) only makes sense for
    // administrative_secretary — see ChainStage.action's doc comment.
    if (stage.action === 'notify' && stage.role !== 'administrative_secretary') return null;
    if (typeof stage.rejectTo !== 'string' || !stage.rejectTo.trim()) return null;
    const id = stage.id.trim();
    if (ids.has(id)) return null; // duplicate stage id within the same chain
    ids.add(id);
    const built: ChainStage = { id, role: stage.role, action: stage.action, rejectTo: stage.rejectTo.trim() };
    if (stage.formFields !== undefined) {
      const formFields = validateFormFields(stage.formFields);
      if (formFields === null) return null;
      if (formFields.length > 0) built.formFields = formFields;
    }
    // Pre-existing gap: committeeId and requireAllAssignedSupervisors were
    // silently dropped here even though ChainEditor.tsx sets them
    // client-side — neither ever survived a template save. Fixed while
    // already touching this whitelist copy for onlyIfRequiresExaminers.
    if (typeof stage.committeeId === 'string' && stage.committeeId.trim()) built.committeeId = stage.committeeId.trim();
    if (stage.requireAllAssignedSupervisors === true) built.requireAllAssignedSupervisors = true;
    if (stage.onlyIfRequiresExaminers === true) built.onlyIfRequiresExaminers = true;
    cleaned.push(built);
  }
  // rejectTo must resolve to 'student' or another stage's id within this same chain.
  for (const stage of cleaned) {
    if (stage.rejectTo !== 'student' && !ids.has(stage.rejectTo)) return null;
  }
  return cleaned;
}

/** Wraps validateRoutingChain so "field not sent at all" (meaning "inherit
 *  the template default / DEFAULT_ROUTING") is a distinct, always-valid case
 *  from "field sent but malformed" (rejected). */
function validateOptionalRouting(input: any): { ok: true; value?: MilestoneRoutingSpec } | { ok: false } {
  if (input === undefined || input === null) return { ok: true };
  const parsed = validateRoutingChain(input);
  return parsed ? { ok: true, value: parsed } : { ok: false };
}

function validateGradingComponents(input: any): GradingComponentSpec[] | null {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  const cleaned: GradingComponentSpec[] = [];
  for (const c of input) {
    if (!c || typeof c.key !== 'string' || !c.key.trim()) return null;
    if (typeof c.labelHe !== 'string' || typeof c.labelEn !== 'string') return null;
    const maxScore = Number(c.maxScore);
    const weight = Number(c.weight);
    if (!Number.isFinite(maxScore) || maxScore <= 0) return null;
    if (!Number.isFinite(weight) || weight < 0) return null;
    cleaned.push({
      key: c.key.trim(),
      labelHe: c.labelHe.trim(),
      labelEn: c.labelEn.trim(),
      maxScore,
      weight,
      hasComment: !!c.hasComment,
      visibleToStudent: !!c.visibleToStudent,
      ...(typeof c.groupHe === 'string' && c.groupHe.trim() ? { groupHe: c.groupHe.trim() } : {}),
      ...(typeof c.groupEn === 'string' && c.groupEn.trim() ? { groupEn: c.groupEn.trim() } : {}),
      ...(c.excludeFromTotal ? { excludeFromTotal: true } : {}),
    });
  }
  return cleaned;
}

const FORM_FIELD_TYPES = ['text', 'textarea', 'date', 'number', 'table', 'yesno'];
const AUTO_FILL_KEYS: string[] = [
  'studentName', 'studentIdNumber', 'studentPhone', 'studentEmail', 'studentPhoto', 'accumulatedCredits',
  'supervisorName', 'submissionDate', 'projectNameHe', 'projectNameEn', 'examinerNames',
  'projectStartDate', 'academicYear', 'defenseDate', 'supervisorNames', 'studentTitledName',
] satisfies NonNullable<FormFieldSpec['autoFill']>[];

function validateFormFields(input: any): FormFieldSpec[] | null {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  const cleaned: FormFieldSpec[] = [];
  for (const f of input) {
    if (!f || typeof f.key !== 'string' || !f.key.trim()) return null;
    if (typeof f.labelHe !== 'string' || typeof f.labelEn !== 'string') return null;
    if (!FORM_FIELD_TYPES.includes(f.type)) return null;
    const spec: FormFieldSpec = {
      key: f.key.trim(),
      labelHe: f.labelHe.trim(),
      labelEn: f.labelEn.trim(),
      type: f.type,
      required: !!f.required,
    };
    if (f.type === 'yesno' && (f.commentRequiredOn === 'yes' || f.commentRequiredOn === 'no')) {
      spec.commentRequiredOn = f.commentRequiredOn;
    }
    // autoFill/locked used to be dropped here, so any script-authored
    // auto-filled field silently became a free-typed one the first time the
    // template was re-saved from the editor.
    if (typeof f.autoFill === 'string' && AUTO_FILL_KEYS.includes(f.autoFill)) {
      spec.autoFill = f.autoFill;
      if (f.locked === false) spec.locked = false;
      else if (f.locked === true) spec.locked = true;
    }
    if (f.type === 'table') {
      if (!Array.isArray(f.tableColumns) || f.tableColumns.length === 0) return null;
      const columns: NonNullable<FormFieldSpec['tableColumns']> = [];
      for (const c of f.tableColumns) {
        if (!c || typeof c.key !== 'string' || !c.key.trim()) return null;
        if (typeof c.labelHe !== 'string' || typeof c.labelEn !== 'string') return null;
        if (!['text', 'number', 'date'].includes(c.type)) return null;
        columns.push({ key: c.key.trim(), labelHe: c.labelHe.trim(), labelEn: c.labelEn.trim(), type: c.type });
      }
      spec.tableColumns = columns;
    }
    cleaned.push(spec);
  }
  return cleaned;
}

/** Validates one of the three final-grade rubrics — same component shape as
 *  a regular gradingComponents list (an empty list is allowed), plus its own
 *  top-level weight. Returns null on any malformed input (including a
 *  missing/non-numeric weight). */
function validateFinalGradeRubric(input: any): { components: GradingComponentSpec[]; weight: number } | null {
  if (!input || typeof input !== 'object') return null;
  const components = validateGradingComponents(input.components);
  if (components === null) return null;
  const weight = Number(input.weight);
  if (!Number.isFinite(weight) || weight < 0) return null;
  return { components, weight };
}

/** Staff who sign a finished form (see formSignoffs.ts) — only roles that
 *  resolve to people in scope, each once. Null on anything else. */
function validateFormSignoffRoles(input: unknown): ChainRole[] | null {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  if (input.some((r) => !SIGNOFF_ROLES.includes(r)) || new Set(input).size !== input.length) return null;
  return input as ChainRole[];
}

/** Validates the full three-rubric finalGradeComponents structure — 'field
 *  not sent at all' means 'this milestone uses the single shared
 *  gradingComponents rubric instead' (always valid); once present, all three
 *  rubrics are required and their weights must sum to 100. */
function validateFinalGradeComponents(input: any): { ok: true; value?: WorkflowMilestoneSpec['finalGradeComponents'] } | { ok: false } {
  if (input === undefined || input === null) return { ok: true };
  if (typeof input !== 'object') return { ok: false };
  const supervisorEvaluation = validateFinalGradeRubric(input.supervisorEvaluation);
  const examinerProjectEvaluation = validateFinalGradeRubric(input.examinerProjectEvaluation);
  const examinerDefenseEvaluation = validateFinalGradeRubric(input.examinerDefenseEvaluation);
  if (!supervisorEvaluation || !examinerProjectEvaluation || !examinerDefenseEvaluation) return { ok: false };
  // Epsilon tolerance since a rubric's share may not be a whole percent of
  // its milestone (the M.Sc. project defense's 30/20/20 out of 70).
  const weightSum = supervisorEvaluation.weight + examinerProjectEvaluation.weight + examinerDefenseEvaluation.weight;
  if (Math.abs(weightSum - 100) > 0.01) return { ok: false };
  const value: NonNullable<WorkflowMilestoneSpec['finalGradeComponents']> = { supervisorEvaluation, examinerProjectEvaluation, examinerDefenseEvaluation };
  // Per-student paper-form mode (see workflowTemplates.ts's perStudent) —
  // must survive an editor round-trip, or re-saving the template would
  // silently revert it to one shared score per team.
  if (input.perStudent === true) {
    // The form submits one flat score map per student across the examiner's
    // two rubrics, so component keys must be unique across all three.
    const keys = [...supervisorEvaluation.components, ...examinerProjectEvaluation.components, ...examinerDefenseEvaluation.components].map((c) => c.key);
    if (new Set(keys).size !== keys.length) return { ok: false };
    value.perStudent = true;
    if (typeof input.formTitleHe === 'string' && input.formTitleHe.trim()) value.formTitleHe = input.formTitleHe.trim();
    if (typeof input.formTitleEn === 'string' && input.formTitleEn.trim()) value.formTitleEn = input.formTitleEn.trim();
    const headerFields = validateFormFields(input.headerFields);
    if (headerFields === null) return { ok: false };
    if (headerFields.length > 0) value.headerFields = headerFields;
    if (typeof input.formGroup === 'string' && input.formGroup.trim()) value.formGroup = input.formGroup.trim();
    if (input.totalsDisplay === 'weighted') value.totalsDisplay = 'weighted';
    if (Array.isArray(input.examinerLabels)) {
      const labels = input.examinerLabels
        .filter((l: any) => l && typeof l.he === 'string' && typeof l.en === 'string' && l.he.trim())
        .map((l: any) => ({ he: l.he.trim(), en: l.en.trim() }));
      if (labels.length > 0) value.examinerLabels = labels;
    }
    const formSignoffRoles = validateFormSignoffRoles(input.formSignoffRoles);
    if (formSignoffRoles === null) return { ok: false };
    if (formSignoffRoles.length > 0) value.formSignoffRoles = formSignoffRoles;
    if (input.formLayout === 'graderColumns') value.formLayout = 'graderColumns';
    if (Number.isInteger(input.gradeDecimals) && input.gradeDecimals > 0 && input.gradeDecimals <= 2) value.gradeDecimals = input.gradeDecimals;
  }
  return { ok: true, value };
}

/** Why validateMilestones refused, in both languages — filled when the
 *  caller passes one, so the editor can name the milestone and field. */
type MilestoneProblem = { he: string; en: string };

export function validateMilestones(input: any, why?: MilestoneProblem): WorkflowMilestoneSpec[] | null {
  const bad = (he: string, en: string): null => {
    if (why) { why.he = he; why.en = en; }
    return null;
  };
  if (!Array.isArray(input) || input.length === 0) return bad(`התבנית חייבת לכלול לפחות אבן דרך אחת`, `The template needs at least one milestone`);
  const cleaned: WorkflowMilestoneSpec[] = [];
  for (const [i, m] of (input as any[]).entries()) {
    const n = `"${(m && (m.nameHe || m.nameEn)) || `#${i + 1}`}"`;
    if (!m || typeof m.type !== 'string' || !m.type.trim()) return bad(`באבן דרך מספר ${i + 1} חסר מזהה סוג (type)`, `Milestone #${i + 1} has no type`);
    if (typeof m.nameHe !== 'string' || typeof m.nameEn !== 'string') return bad(`באבן הדרך ${n} חסר שם בעברית או באנגלית`, `Milestone ${n} is missing its Hebrew or English name`);
    const order = Number(m.order);
    if (!Number.isFinite(order)) return bad(`לאבן הדרך ${n} אין מספר סידורי תקין`, `Milestone ${n} has no valid order number`);

    // 'fixed' means the milestone uses one absolute calendar date for every
    // student under this template instead of an offset from enrollment —
    // see workflowTemplates.ts's WorkflowMilestoneSpec/resolveMilestoneDueDate.
    const dateMode: 'offset' | 'fixed' | 'semester_end' = m.dateMode === 'fixed' || m.dateMode === 'semester_end' ? m.dateMode : 'offset';
    const semesterEnd = dateMode === 'semester_end' ? validateSemesterEnd(m.semesterEnd) : null;
    let dueDaysFromStart = 0;
    let fixedDate = '';
    if (dateMode === 'fixed') {
      if (typeof m.fixedDate !== 'string' || isNaN(new Date(m.fixedDate).getTime())) return bad(`באבן הדרך ${n} נבחר "תאריך קבוע" אבל לא נבחר תאריך תקין`, `Milestone ${n} uses a fixed date but no valid date was chosen`);
      fixedDate = m.fixedDate;
    } else if (dateMode === 'semester_end') {
      if (!semesterEnd) return bad(`באבן הדרך ${n} נבחר "סוף סמסטר" אבל לא נבחר סמסטר תקין`, `Milestone ${n} is due at the end of a semester but no valid semester was chosen`);
    } else {
      dueDaysFromStart = Number(m.dueDaysFromStart);
      if (!Number.isFinite(dueDaysFromStart) || dueDaysFromStart < 0) return bad(`באבן הדרך ${n} מספר הימים מתחילת הפרויקט ריק או שלילי`, `Milestone ${n} has an empty or negative number of days from start`);
    }

    // Ties this milestone's due date to another milestone in the same
    // template (see workflowTemplates.ts's resolveMilestoneDueDate) —
    // existence/self-reference is checked in a second pass below, once the
    // full `cleaned` array (every valid `type` in this template) exists.
    const syncDueDateWith = typeof m.syncDueDateWith === 'string' && m.syncDueDateWith.trim() ? m.syncDueDateWith.trim() : undefined;

    const gradingComponents = validateGradingComponents(m.gradingComponents);
    if (gradingComponents === null) return bad(`באבן הדרך ${n} יש קריטריון ציון לא תקין — לכל קריטריון צריך שם בעברית ובאנגלית, ציון מקסימלי גדול מ-0 ומשקל 0 ומעלה`, `Milestone ${n} has an invalid grading criterion — each needs Hebrew and English labels, a max score above 0 and a weight of 0 or more`);

    // An empty per-milestone chain is a real setting: "not chain-driven"
    // (milestoneRouting.ts's isChainDriven) — e.g. the Electrical M.Sc.
    // defenses with no pre-check, written by updateElectricalMscThesisChains.ts.
    // The editor can't author one but carries it through a save, so it must
    // validate, or that whole template could never be re-saved.
    const routing: { ok: true; value?: MilestoneRoutingSpec } | { ok: false } =
      Array.isArray(m.routing) && m.routing.length === 0 ? { ok: true, value: [] } : validateOptionalRouting(m.routing);
    if (!routing.ok) return bad(`שרשרת האישורים של אבן הדרך ${n} לא תקינה — לכל שלב צריך תפקיד ופעולה, ו"החזרה אל" חייבת להצביע על הסטודנט או על שלב קיים`, `Milestone ${n} has an invalid approval chain — every stage needs a role and action, and its reject target must be the student or an existing stage`);

    // Meaningful for any milestone type — 'none' (or omitted) keeps today's
    // student-submission-only behavior.
    const staffRecordMode: 'none' | 'upload_or_form' = m.staffRecordMode === 'upload_or_form' ? 'upload_or_form' : 'none';
    const staffFormFields = validateFormFields(m.staffFormFields);
    if (staffFormFields === null) return bad(`בטופס הצוות של אבן הדרך ${n} יש שדה לא תקין — לכל שדה צריך מזהה ותוויות, ושדה טבלה צריך לפחות עמודה אחת`, `Milestone ${n} has an invalid staff form field — each needs a key and labels, and a table needs at least one column`);

    // Non-scored examiner Q&A form (see workflowTemplates.ts's
    // examinerFormFields) — same validator as staffFormFields, just a
    // different slot on the spec. Only meaningful alongside requiresExaminers.
    const examinerFormFields = validateFormFields(m.examinerFormFields);
    if (examinerFormFields === null) return bad(`בטופס הבוחנים של אבן הדרך ${n} יש שדה לא תקין — לכל שדה צריך מזהה ותוויות, ושדה טבלה צריך לפחות עמודה אחת`, `Milestone ${n} has an invalid examiner form field — each needs a key and labels, and a table needs at least one column`);

    // How many examiner slots this milestone needs, and whether it has no
    // supervisor stage at all — both previously dropped by this function
    // entirely (never round-tripped through a template edit), which would
    // silently reset every re-proposed milestone back to the 2-examiner/
    // supervisor-required default. See workflowTemplates.ts's examinerCount/
    // examinerOnlyGrading.
    let examinerCount: number | undefined;
    if (m.examinerCount !== undefined) {
      examinerCount = Number(m.examinerCount);
      if (!Number.isFinite(examinerCount) || examinerCount < 1) return bad(`באבן הדרך ${n} מספר הבוחנים חייב להיות 1 ומעלה`, `Milestone ${n} needs at least 1 examiner`);
    }
    const examinerOnlyGrading = !!m.examinerOnlyGrading;

    // Only meaningful for the 'defense' milestone type — omitted keeps
    // today's single shared gradingComponents/hardcoded-criteria rubric.
    const finalGradeComponents = validateFinalGradeComponents(m.finalGradeComponents);
    if (!finalGradeComponents.ok) return bad(`מחוון הציון הסופי של אבן הדרך ${n} לא תקין — משקלי שלושת החלקים חייבים להסתכם ב-100, ולכל קריטריון צריך שם, ציון מקסימלי ומשקל`, `Milestone ${n} has an invalid final-grade rubric — the three parts must weigh 100 in total, and every criterion needs labels, a max score and a weight`);

    // How much this milestone counts toward the project's OVERALL final
    // grade — validated per-milestone here (range only); the sum-to-100
    // check across every milestone happens once, after this loop, since
    // that's the one property that spans the whole array.
    let percentOfFinalGrade: number | undefined;
    if (m.percentOfFinalGrade !== undefined) {
      percentOfFinalGrade = Number(m.percentOfFinalGrade);
      if (!Number.isFinite(percentOfFinalGrade) || percentOfFinalGrade < 0 || percentOfFinalGrade > 100) return bad(`באבן הדרך ${n} האחוז מהציון הסופי חייב להיות בין 0 ל-100`, `Milestone ${n} must count for 0–100% of the final grade`);
    }

    // What the student must attach to submit this milestone — defaults to
    // 'both' (today's de-facto expectation) rather than rejecting the whole
    // request on a missing/invalid value, same leniency as dateMode/
    // staffRecordMode above.
    const submissionRequirement: SubmissionRequirement = SUBMISSION_REQUIREMENTS.includes(m.submissionRequirement)
      ? m.submissionRequirement
      : 'both';

    // Only meaningful when the student is actually asked for a file —
    // never stored otherwise, so a milestone whose requirement is
    // 'comment'/'none' doesn't carry a misleading restriction it can never
    // apply (see fileMatchesAllowedTypes's own "absent means unrestricted").
    const requiresFile = submissionRequirement === 'file' || submissionRequirement === 'both';
    const allowedFileTypes = requiresFile ? validateAllowedFileTypes(m.allowedFileTypes) : undefined;

    const spec: WorkflowMilestoneSpec = {
      type: m.type.trim(),
      nameHe: m.nameHe.trim(),
      nameEn: m.nameEn.trim(),
      order,
      dueDaysFromStart,
      requiresExaminers: !!m.requiresExaminers,
      submissionRequirement,
    };
    if (allowedFileTypes) spec.allowedFileTypes = allowedFileTypes;
    if (dateMode === 'fixed') {
      spec.dateMode = 'fixed';
      spec.fixedDate = fixedDate;
    } else if (semesterEnd) {
      spec.dateMode = 'semester_end';
      spec.semesterEnd = semesterEnd;
    }
    if (gradingComponents.length > 0) spec.gradingComponents = gradingComponents;
    if (routing.value) spec.routing = routing.value;
    if (staffRecordMode === 'upload_or_form') {
      spec.staffRecordMode = staffRecordMode;
      if (staffFormFields.length > 0) spec.staffFormFields = staffFormFields;
    }
    if (finalGradeComponents.value) spec.finalGradeComponents = finalGradeComponents.value;
    if (percentOfFinalGrade !== undefined) spec.percentOfFinalGrade = percentOfFinalGrade;
    // A seminar has no examiners — its date comes from the administrative
    // coordinator, not a panel's date matching.
    if (m.seminarScheduling === true && !spec.requiresExaminers) spec.seminarScheduling = true;
    // Script-authored like examinerOpinionForm below — carried through a save.
    if (m.thesisExamFlow === true && spec.requiresExaminers) spec.thesisExamFlow = true;
    // Script-authored too (defenseScheduling.ts's coordinator-picks mode).
    if (m.coordinatorPicksDefenseDate === true && spec.type === 'defense') spec.coordinatorPicksDefenseDate = true;
    // Script-authored too (addElectricalProposalApprovalMilestone.ts).
    if (m.signedForm === 'ee_proposal_approval') spec.signedForm = 'ee_proposal_approval';
    // Script-authored too (addElectricalMscThesisForms.ts) — the blank form a
    // student downloads, fills and submits. Only kept on a milestone that
    // asks for a file, since the check reads the uploaded files.
    // An 'example' (a sample to follow, never checked) needs only the file;
    // a 'cover_page' needs its headings but no skeleton text.
    const formTemplate = m.studentFormTemplate;
    const isExample = formTemplate?.mode === 'example';
    const isCoverPage = formTemplate?.mode === 'cover_page';
    if (
      requiresFile && formTemplate && typeof formTemplate === 'object'
      && typeof formTemplate.fileUrl === 'string' && /^https:\/\//.test(formTemplate.fileUrl)
      && typeof formTemplate.fileName === 'string' && formTemplate.fileName.trim()
      && (isExample || (
        Array.isArray(formTemplate.requiredMarkers) && formTemplate.requiredMarkers.length > 0
        && formTemplate.requiredMarkers.every((s: unknown) => typeof s === 'string' && s.trim())
        && (isCoverPage || typeof formTemplate.skeletonText === 'string')
      ))
    ) {
      const minAddedWords = Number(formTemplate.minAddedWords);
      spec.studentFormTemplate = isExample ? {
        mode: 'example',
        fileUrl: formTemplate.fileUrl,
        fileName: formTemplate.fileName.trim(),
        instructionsHe: String(formTemplate.instructionsHe ?? ''),
        instructionsEn: String(formTemplate.instructionsEn ?? ''),
        requiredMarkers: [],
        skeletonText: '',
        minAddedWords: 0,
      } : {
        ...(isCoverPage ? { mode: 'cover_page' as const } : {}),
        ...(isCoverPage && Array.isArray(formTemplate.forbiddenText)
          ? { forbiddenText: formTemplate.forbiddenText.filter((s: unknown): s is string => typeof s === 'string' && !!s.trim()).map((s: string) => s.trim()) }
          : {}),
        fileUrl: formTemplate.fileUrl,
        fileName: formTemplate.fileName.trim(),
        instructionsHe: String(formTemplate.instructionsHe ?? ''),
        instructionsEn: String(formTemplate.instructionsEn ?? ''),
        requiredMarkers: formTemplate.requiredMarkers.map((s: string) => s.trim()),
        skeletonText: typeof formTemplate.skeletonText === 'string' ? formTemplate.skeletonText : '',
        minAddedWords: Number.isFinite(minAddedWords) && minAddedWords > 0 ? Math.round(minAddedWords) : 1,
      };
    }
    // Script-authored (not editable in the template editor) — carried
    // through a save unchanged so re-saving doesn't drop the thesis
    // examiner form. Only the shape is checked.
    const opinionForm = m.examinerOpinionForm;
    if (opinionForm && typeof opinionForm === 'object' && Array.isArray(opinionForm.conclusions) && Array.isArray(opinionForm.confidentialityOptions)) {
      const headerFields = validateFormFields(opinionForm.headerFields);
      if (headerFields === null) return bad(`בטופס חוות הדעת של אבן הדרך ${n} יש שדה כותרת לא תקין`, `Milestone ${n} has an invalid opinion-form header field`);
      const formSignoffRoles = validateFormSignoffRoles(opinionForm.formSignoffRoles);
      if (formSignoffRoles === null) return bad(`בטופס חוות הדעת של אבן הדרך ${n} יש תפקיד חותם לא תקין או כפול`, `Milestone ${n} has an invalid or repeated opinion-form signer`);
      spec.examinerOpinionForm = {
        titleHe: String(opinionForm.titleHe ?? ''),
        titleEn: String(opinionForm.titleEn ?? ''),
        ...(headerFields.length > 0 ? { headerFields } : {}),
        conclusions: opinionForm.conclusions
          .filter((c: any) => c && typeof c.value === 'string' && ['continue', 'revise', 'reject'].includes(c.outcome))
          .map((c: any) => ({ value: c.value, labelHe: String(c.labelHe ?? ''), labelEn: String(c.labelEn ?? ''), outcome: c.outcome })),
        confidentialityOptions: opinionForm.confidentialityOptions
          .filter((c: any) => c && typeof c.value === 'string' && ['none', 'hide_name', 'hide_marked'].includes(c.effect))
          .map((c: any) => ({ value: c.value, labelHe: String(c.labelHe ?? ''), labelEn: String(c.labelEn ?? ''), effect: c.effect })),
        ...(formSignoffRoles.length > 0 ? { formSignoffRoles } : {}),
      };
    }
    if (syncDueDateWith) spec.syncDueDateWith = syncDueDateWith;
    if (spec.requiresExaminers) {
      if (examinerCount !== undefined) spec.examinerCount = examinerCount;
      if (examinerOnlyGrading) spec.examinerOnlyGrading = true;
      if (examinerFormFields.length > 0) spec.examinerFormFields = examinerFormFields;
    }
    cleaned.push(spec);
  }

  // Cross-milestone check — the client already blocks this (see
  // ProposeVersionModal.tsx's handleSubmit), but the API must not trust the
  // client alone. Epsilon tolerance since percentages may be non-integer.
  const totalPercent = cleaned.reduce((sum, m) => sum + (m.percentOfFinalGrade ?? 0), 0);
  if (Math.abs(totalPercent - 100) > 0.01) return bad(`סכום האחוזים מהציון הסופי של כל אבני הדרך הוא ${Math.round(totalPercent * 100) / 100} — הוא חייב להיות 100`, `The milestones' shares of the final grade add up to ${Math.round(totalPercent * 100) / 100} — they must add up to 100`);

  // syncDueDateWith must reference another milestone actually present in
  // this same template — never itself. (A reference that later becomes
  // dangling, e.g. its target gets removed in a future edit, is tolerated
  // at resolve-time — see resolveMilestoneDueDate's graceful fallback — but
  // a proposal must never be SAVED with a reference that's already invalid.)
  const typesInTemplate = new Set(cleaned.map((m) => m.type));
  for (const m of cleaned) {
    if (m.syncDueDateWith && (m.syncDueDateWith === m.type || !typesInTemplate.has(m.syncDueDateWith))) {
      const n = `"${m.nameHe || m.nameEn || m.type}"`;
      return bad(`אבן הדרך ${n} מסונכרנת לתאריך של אבן דרך שלא קיימת בתבנית (או לעצמה) — בחר/י אבן דרך אחרת או בטל/י את הסנכרון`, `Milestone ${n} syncs its date with a milestone that is not in the template (or with itself) — pick another or remove the sync`);
    }
  }

  return cleaned;
}

// ─── GET /api/workflow-templates?facultyId=&major= ────────────────────────────
// Own faculty only, unless caller is grad_school_head/system_admin
// (cross-faculty). administrative_secretary is scoped further still — she
// only ever sees templates matching one of her own coordinatorScopes
// (facultyId+major) tuples, never anything outside them ("keep a
// separation between degrees").
export const getWorkflowTemplates = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const requestedFacultyId = (req.query.facultyId as string | undefined) ?? undefined;
  const requestedMajor = req.query.major === 'all' ? null : (req.query.major as string | undefined) ?? undefined;

  const isCrossFaculty = hasAnyRole(req.user, GRAD_SCHOOL_APPROVER_ROLES);
  // A head who is ALSO an administrative coordinator keeps the head's view:
  // the coordinator scope below used to win, so e.g. a grad school head with
  // both roles got an empty list for every other faculty.
  const headOfFaculty = isCrossFaculty
    || (hasAnyRole(req.user, ['faculty_admin', 'program_head', 'division_head', 'dean', 'school_head'])
      && (!requestedFacultyId || requestedFacultyId === req.user.facultyId));

  if (hasAnyRole(req.user, ['administrative_secretary']) && !headOfFaculty) {
    const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: requestedFacultyId, major: requestedMajor });
    if (!scope) {
      // No scope assigned yet, or the requested one isn't hers — either
      // way, an empty list (never someone else's subject), not an error.
      return res.status(200).json({ facultyId: requestedFacultyId ?? null, major: requestedMajor ?? null, templates: [] });
    }
    try {
      const templates = await listWorkflowTemplates(scope.facultyId, scope.major);
      const wholeFaculty = effectiveCoordinatorScopes(req.user).some((s) => s.facultyId === scope.facultyId && !s.major);
      const available = wholeFaculty ? await programsWithTemplates(scope.facultyId) : [];
      return res.status(200).json({ facultyId: scope.facultyId, major: scope.major, templates, available });
    } catch (error: any) {
      console.error('getWorkflowTemplates error:', error);
      return res.status(500).json({ message: L(req, 'Failed to load workflow templates.', 'טעינת תבניות התהליך נכשלה.') });
    }
  }

  const facultyId = isCrossFaculty ? (requestedFacultyId ?? req.user?.facultyId) : req.user?.facultyId;

  if (!facultyId) return res.status(400).json({ message: L(req, 'facultyId could not be resolved.', 'לא ניתן לאתר את מזהה הפקולטה.') });
  if (!isCrossFaculty && requestedFacultyId && requestedFacultyId !== req.user?.facultyId) {
    return res.status(403).json({ message: L(req, 'You may only view templates for your own faculty.', 'ניתן לצפות בתבניות של הפקולטה שלך בלבד.') });
  }

  try {
    const templates = await listWorkflowTemplates(facultyId, requestedMajor);
    return res.status(200).json({ facultyId, major: requestedMajor ?? null, templates, available: await programsWithTemplates(facultyId) });
  } catch (error: any) {
    console.error('getWorkflowTemplates error:', error);
    return res.status(500).json({ message: L(req, 'Failed to load workflow templates.', 'טעינת תבניות התהליך נכשלה.') });
  }
};

// ─── POST /api/workflow-templates ──────────────────────────────────────────────
// Body: { processType, milestones, note?, major?, applyMode? } — facultyId
// is the caller's own (system_admin may pass facultyId explicitly to
// propose for another faculty). administrative_secretary never sends
// facultyId/major at all (or, if she holds multiple scopes, names one of
// her OWN — never an arbitrary one) — both are derived from her
// coordinatorScopes server-side, same as getWorkflowTemplates above.
export const createWorkflowTemplateProposal = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = matchedRole(req.user, PROPOSER_ROLES);
  if (!role) {
    return res.status(403).json({ message: L(req, 'You do not have permission to propose workflow templates.', 'אין לך הרשאה להציע תבניות תהליך.') });
  }

  let facultyId: string | undefined;
  let major: string | null = req.body.major === 'all' || req.body.major === undefined ? null : req.body.major;

  if (role === 'administrative_secretary') {
    const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: req.body.facultyId, major: req.body.major });
    if (!scope) {
      return res.status(403).json({
        message: (effectiveCoordinatorScopes(req.user)).length === 0
          ? L(req, 'No subject has been assigned to your account yet — ask your system_admin to assign one.', 'לא הוקצה לך עדיין נושא — יש לבקש ממנהל המערכת להקצות נושא.')
          : L(req, 'You may only propose templates for a subject assigned to you.', 'ניתן להציע תבניות רק עבור נושא שהוקצה לך.'),
      });
    }
    facultyId = scope.facultyId;
    major = scope.major;
  } else {
    facultyId = CROSS_FACULTY_PROPOSER_ROLES.includes(role)
      ? (req.body.facultyId ?? req.user?.facultyId)
      : req.user?.facultyId;
    if (!facultyId || facultyId === 'all') {
      return res.status(400).json({
        message: CROSS_FACULTY_PROPOSER_ROLES.includes(role)
          ? L(req, 'A specific facultyId is required — please choose which faculty this template applies to.', 'יש לבחור פקולטה מסוימת שעבורה תחול התבנית.')
          : L(req, 'facultyId could not be resolved.', 'לא ניתן לאתר את מזהה הפקולטה.'),
      });
    }
    if (major && !majorsForFaculty(facultyId).includes(major)) {
      return res.status(400).json({ message: L(req, `Invalid major "${major}" for faculty "${facultyId}".`, `החוג "${major}" אינו תקין עבור הפקולטה "${facultyId}".`) });
    }
  }

  const { processType, note, applyMode } = req.body;
  if (!PROCESS_TYPES.includes(processType)) {
    return res.status(400).json({ message: L(req, `Invalid processType: ${processType}`, `סוג התהליך אינו תקין: ${processType}`) });
  }
  if (applyMode !== 'now' && applyMode !== 'from_now_on') {
    return res.status(400).json({ message: L(req, 'applyMode must be "now" or "from_now_on".', 'applyMode חייב להיות "now" או "from_now_on".') });
  }

  const milestoneProblem: MilestoneProblem = { he: 'שגיאה לא ידועה', en: 'unknown problem' };
  const milestones = validateMilestones(req.body.milestones, milestoneProblem);
  if (!milestones) {
    return res.status(400).json({ message: L(req, `Invalid milestones — ${milestoneProblem.en}`, `אבני דרך לא תקינות — ${milestoneProblem.he}`) });
  }

  const defaultRouting = validateOptionalRouting(req.body.defaultRouting);
  if (!defaultRouting.ok) {
    return res.status(400).json({ message: L(req, 'Invalid defaultRouting chain — each stage needs a unique id, a valid role, action ("grade"/"approve"/"notify"), and a rejectTo ("student" or another stage\'s id).', 'שרשרת defaultRouting לא תקינה — לכל שלב צריך id ייחודי, role תקין, action ("grade"/"approve"/"notify"), ו-rejectTo ("student" או מזהה שלב אחר).') });
  }
  // Who signs off on examiner invitations before they go out — any
  // ChainRole, or 'none' to skip the second tier entirely. Valid for every
  // process type now (not msc_thesis-only — see workflowTemplates.ts's
  // WorkflowTemplateDoc doc comment for the legacy-default fallback when
  // this is omitted).
  let examinerSignoffRole: ChainRole | 'none' | undefined;
  if (req.body.examinerSignoffRole !== undefined) {
    if (req.body.examinerSignoffRole !== 'none' && !SIGNOFF_ROLES.includes(req.body.examinerSignoffRole)) {
      return res.status(400).json({ message: L(req, `Invalid examinerSignoffRole: ${req.body.examinerSignoffRole}`, `תפקיד אישור הבוחנים אינו תקין: ${req.body.examinerSignoffRole}`) });
    }
    examinerSignoffRole = req.body.examinerSignoffRole;
  }
  // Who signs off on a defense milestone's already-computed final grade — any
  // ChainRole (no 'none' option, unlike examinerSignoffRole — this is the
  // terminal gate before Michlol transfer, always required).
  let finalGradeSignoffRole: ChainRole | undefined;
  if (req.body.finalGradeSignoffRole !== undefined) {
    if (!SIGNOFF_ROLES.includes(req.body.finalGradeSignoffRole)) {
      return res.status(400).json({ message: L(req, `Invalid finalGradeSignoffRole: ${req.body.finalGradeSignoffRole}`, `תפקיד אישור הציון הסופי אינו תקין: ${req.body.finalGradeSignoffRole}`) });
    }
    finalGradeSignoffRole = req.body.finalGradeSignoffRole;
  }
  // What a student with no active project sees first for this subject —
  // see WorkflowTemplateDoc.firstStepMode/resolveFirstStepMode.
  const finalReportSignatureRoles = validateSignatureRoles(req.body.finalReportSignatureRoles);
  if (finalReportSignatureRoles === null) {
    return res.status(400).json({ message: L(req, 'Invalid finalReportSignatureRoles — a non-empty list of distinct sign-off roles.', 'תפקידי החתימה בדוח הסופי אינם תקינים — יש לבחור לפחות תפקיד אחד, ללא כפילויות.') });
  }
  let firstStepMode: 'browse_projects' | 'choose_supervisor' | undefined;
  if (req.body.firstStepMode !== undefined) {
    if (req.body.firstStepMode !== 'browse_projects' && req.body.firstStepMode !== 'choose_supervisor') {
      return res.status(400).json({ message: L(req, `Invalid firstStepMode: ${req.body.firstStepMode}`, `firstStepMode אינו תקין: ${req.body.firstStepMode}`) });
    }
    firstStepMode = req.body.firstStepMode;
  }
  let supervisorSelectionRequiresApproval: boolean | undefined;
  if (req.body.supervisorSelectionRequiresApproval !== undefined) {
    if (typeof req.body.supervisorSelectionRequiresApproval !== 'boolean') {
      return res.status(400).json({ message: L(req, 'supervisorSelectionRequiresApproval must be a boolean.', 'supervisorSelectionRequiresApproval חייב להיות ערך בוליאני.') });
    }
    supervisorSelectionRequiresApproval = req.body.supervisorSelectionRequiresApproval;
  }

  try {
    const result = await proposeWorkflowTemplate({
      facultyId: facultyId!, processType, major, milestones, createdBy: uid, note: note ?? null, applyMode,
      ...(defaultRouting.value ? { defaultRouting: defaultRouting.value } : {}),
      ...(examinerSignoffRole !== undefined ? { examinerSignoffRole } : {}),
      ...(finalGradeSignoffRole !== undefined ? { finalGradeSignoffRole } : {}),
      ...(finalReportSignatureRoles !== undefined ? { finalReportSignatureRoles } : {}),
      ...(firstStepMode !== undefined ? { firstStepMode } : {}),
      ...(supervisorSelectionRequiresApproval !== undefined ? { supervisorSelectionRequiresApproval } : {}),
    });
    return res.status(201).json({ success: true, id: result.id, status: 'pending_approval' });
  } catch (error: any) {
    console.error('createWorkflowTemplateProposal error:', error);
    return res.status(500).json({ message: L(req, 'Failed to propose workflow template.', 'הצעת תבנית התהליך נכשלה.') });
  }
};

// ─── PUT /api/workflow-templates/:id ───────────────────────────────────────────
// Edits a still-pending proposal IN PLACE — same doc, same version, stays
// 'pending_approval' — instead of createWorkflowTemplateProposal's
// always-create-a-new-version behavior. Uses the SAME permission tier as
// createWorkflowTemplateProposal (PROPOSER_ROLES + the doc's own
// facultyId/major), not canApprove — editing your own not-yet-decided
// proposal is a maker action, same as creating one, not an approver action
// (unlike delete/approve/reject on this same doc).
export const updateWorkflowTemplateProposalController = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = matchedRole(req.user, PROPOSER_ROLES);
  if (!role) {
    return res.status(403).json({ message: L(req, 'You do not have permission to edit workflow template proposals.', 'אין לך הרשאה לערוך הצעות לתבניות תהליך.') });
  }

  const { id } = req.params;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing template id.', 'חסר מזהה תבנית.') });

  try {
    const snap = await db.collection('workflowTemplates').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Template not found.', 'התבנית לא נמצאה.') });
    const data = snap.data()!;

    if (role === 'administrative_secretary') {
      const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: data.facultyId, major: data.major ?? null });
      if (!scope) return res.status(403).json({ message: L(req, 'You may only edit proposals for a subject assigned to you.', 'ניתן לערוך הצעות רק עבור נושא שהוקצה לך.') });
    } else if (!CROSS_FACULTY_PROPOSER_ROLES.includes(role) && data.facultyId !== req.user?.facultyId) {
      return res.status(403).json({ message: L(req, 'You may only edit proposals for your own faculty.', 'ניתן לערוך הצעות רק עבור הפקולטה שלך.') });
    }

    const { note, applyMode } = req.body;
    if (applyMode !== 'now' && applyMode !== 'from_now_on') {
      return res.status(400).json({ message: L(req, 'applyMode must be "now" or "from_now_on".', 'applyMode חייב להיות "now" או "from_now_on".') });
    }

    const milestoneProblem: MilestoneProblem = { he: 'שגיאה לא ידועה', en: 'unknown problem' };
    const milestones = validateMilestones(req.body.milestones, milestoneProblem);
    if (!milestones) {
      return res.status(400).json({ message: L(req, `Invalid milestones — ${milestoneProblem.en}`, `אבני דרך לא תקינות — ${milestoneProblem.he}`) });
    }

    const defaultRouting = validateOptionalRouting(req.body.defaultRouting);
    if (!defaultRouting.ok) {
      return res.status(400).json({ message: L(req, 'Invalid defaultRouting chain — each stage needs a unique id, a valid role, action ("grade"/"approve"/"notify"), and a rejectTo ("student" or another stage\'s id).', 'שרשרת defaultRouting לא תקינה — לכל שלב צריך id ייחודי, role תקין, action ("grade"/"approve"/"notify"), ו-rejectTo ("student" או מזהה שלב אחר).') });
    }
    let examinerSignoffRole: ChainRole | 'none' | undefined;
    if (req.body.examinerSignoffRole !== undefined) {
      if (req.body.examinerSignoffRole !== 'none' && !SIGNOFF_ROLES.includes(req.body.examinerSignoffRole)) {
        return res.status(400).json({ message: L(req, `Invalid examinerSignoffRole: ${req.body.examinerSignoffRole}`, `תפקיד אישור הבוחנים אינו תקין: ${req.body.examinerSignoffRole}`) });
      }
      examinerSignoffRole = req.body.examinerSignoffRole;
    }
    let finalGradeSignoffRole: ChainRole | undefined;
    if (req.body.finalGradeSignoffRole !== undefined) {
      if (!SIGNOFF_ROLES.includes(req.body.finalGradeSignoffRole)) {
        return res.status(400).json({ message: L(req, `Invalid finalGradeSignoffRole: ${req.body.finalGradeSignoffRole}`, `תפקיד אישור הציון הסופי אינו תקין: ${req.body.finalGradeSignoffRole}`) });
      }
      finalGradeSignoffRole = req.body.finalGradeSignoffRole;
    }
    const finalReportSignatureRoles = validateSignatureRoles(req.body.finalReportSignatureRoles);
    if (finalReportSignatureRoles === null) {
      return res.status(400).json({ message: L(req, 'Invalid finalReportSignatureRoles — a non-empty list of distinct sign-off roles.', 'תפקידי החתימה בדוח הסופי אינם תקינים — יש לבחור לפחות תפקיד אחד, ללא כפילויות.') });
    }
    let firstStepMode: 'browse_projects' | 'choose_supervisor' | undefined;
    if (req.body.firstStepMode !== undefined) {
      if (req.body.firstStepMode !== 'browse_projects' && req.body.firstStepMode !== 'choose_supervisor') {
        return res.status(400).json({ message: L(req, `Invalid firstStepMode: ${req.body.firstStepMode}`, `firstStepMode אינו תקין: ${req.body.firstStepMode}`) });
      }
      firstStepMode = req.body.firstStepMode;
    }
    let supervisorSelectionRequiresApproval: boolean | undefined;
    if (req.body.supervisorSelectionRequiresApproval !== undefined) {
      if (typeof req.body.supervisorSelectionRequiresApproval !== 'boolean') {
        return res.status(400).json({ message: L(req, 'supervisorSelectionRequiresApproval must be a boolean.', 'supervisorSelectionRequiresApproval חייב להיות ערך בוליאני.') });
      }
      supervisorSelectionRequiresApproval = req.body.supervisorSelectionRequiresApproval;
    }

    const beforeMilestoneCount = Array.isArray(data.milestones) ? data.milestones.length : 0;

    await updatePendingWorkflowTemplate(id, {
      milestones, note: note ?? null, applyMode,
      ...(defaultRouting.value ? { defaultRouting: defaultRouting.value } : {}),
      ...(examinerSignoffRole !== undefined ? { examinerSignoffRole } : {}),
      ...(finalGradeSignoffRole !== undefined ? { finalGradeSignoffRole } : {}),
      ...(finalReportSignatureRoles !== undefined ? { finalReportSignatureRoles } : {}),
      ...(firstStepMode !== undefined ? { firstStepMode } : {}),
      ...(supervisorSelectionRequiresApproval !== undefined ? { supervisorSelectionRequiresApproval } : {}),
    });

    await logAuditEvent({
      userId: uid,
      userRole: role,
      action: 'workflow_template_proposal_updated',
      entityType: 'workflowTemplate',
      entityId: id,
      oldValue: { milestoneCount: beforeMilestoneCount },
      newValue: { milestoneCount: milestones.length },
    });

    return res.status(200).json({ success: true, message: 'Proposal updated.' });
  } catch (error: any) {
    console.error('updateWorkflowTemplateProposalController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to update the workflow template proposal.', 'עדכון הצעת תבנית התהליך נכשל.') });
  }
};

// ─── POST /api/workflow-templates/:id/approve ─────────────────────────────────
export const approveWorkflowTemplateController = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { id } = req.params;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing template id.', 'חסר מזהה תבנית.') });

  try {
    const snap = await db.collection('workflowTemplates').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Template not found.', 'התבנית לא נמצאה.') });
    const data = snap.data()!;
    const processType = data.processType as ProcessType;

    if (!canApprove(processType, req.user, data) && !hasActionGrant(req.user, 'approve_templates', templateResourceScope({ facultyId: data.facultyId, major: data.major, processType }))) {
      return res.status(403).json({
        message: isMastersProcess(processType)
          ? L(req, 'Only the grad school head can approve this process type.', 'רק ראש בית הספר ללימודי מוסמכים יכול לאשר סוג תהליך זה.')
          : L(req, 'Only the faculty admin/coordinator can approve this process type.', 'רק מנהל הפקולטה/רכז הפקולטה יכול לאשר סוג תהליך זה.'),
      });
    }
    // administrative_secretary may only act within her own assigned
    // subject(s) — "keep a separation between degrees" applies to
    // approve/reject/delete, not just proposing/viewing.
    if (hasAnyRole(req.user, ['administrative_secretary'])) {
      const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: data.facultyId, major: data.major ?? null });
      if (!scope) return res.status(403).json({ message: L(req, 'You may only approve templates for a subject assigned to you.', 'ניתן לאשר תבניות רק עבור נושא שהוקצה לך.') });
    }

    const updated = await approveWorkflowTemplate(id, uid);

    await logAuditEvent({
      userId: uid,
      userRole: req.user.role,
      action: 'workflow_template_approved',
      entityType: 'workflowTemplate',
      entityId: id,
      oldValue: { status: 'pending_approval' },
      newValue: { status: 'approved', version: updated.version },
    });

    // Retroactive apply — only when the proposer chose "now" at proposal
    // time. Runs after approval commits so a failure here never blocks the
    // approval itself; the caller can still retry via the preview+approve
    // flow (approve() is idempotent-safe against re-running since the
    // affected-count is recorded, not re-derived).
    let retroactive: { affectedCount: number } | undefined;
    if (data.applyMode === 'now') {
      retroactive = await applyTemplateRetroactively(
        data.facultyId, processType, data.major ?? null, updated.milestones, uid, req.user.role, updated.defaultRouting,
      );
      await db.collection('workflowTemplates').doc(id).update({
        retroactiveAppliedAt: new Date().toISOString(),
        retroactiveAffectedCount: retroactive.affectedCount,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Workflow template approved.',
      retroactiveAffectedCount: retroactive?.affectedCount,
    });
  } catch (error: any) {
    console.error('approveWorkflowTemplateController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to approve workflow template.', 'אישור תבנית התהליך נכשל.') });
  }
};

// ─── GET /api/workflow-templates/:id/review ────────────────────────────────────
// Read-only review before approving (services/workflowTemplateReview.ts):
// diff vs. the version in force, warnings, a step-by-step walkthrough with
// who would act (staff display names), and per-project impact for "apply
// now". Stricter than the template list: only roles that can propose or
// approve templates, and only for the template's own faculty/subject —
// the walkthrough names staff, and the impact names students.
export const getWorkflowTemplateReviewController = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { id } = req.params;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing template id.', 'חסר מזהה תבנית.') });

  try {
    const snap = await db.collection('workflowTemplates').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Template not found.', 'התבנית לא נמצאה.') });
    const data = snap.data()!;
    const processType = data.processType as ProcessType;
    const scope = templateResourceScope({ facultyId: data.facultyId, major: data.major ?? null, processType });

    const hasGrant = hasActionGrant(req.user, 'approve_templates', scope);
    if (!matchedRole(req.user, PROPOSER_ROLES) && !canApprove(processType, req.user, data) && !hasGrant) {
      return res.status(403).json({ message: L(req, 'Only template proposers and approvers can review a template.', 'רק מי שמציע או מאשר תבניות יכול לסקור תבנית.') });
    }
    if (!hasGrant) {
      if (hasAnyRole(req.user, ['administrative_secretary']) && !hasAnyRole(req.user, GRAD_SCHOOL_APPROVER_ROLES)) {
        if (!resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: data.facultyId, major: data.major ?? null })) {
          return res.status(403).json({ message: L(req, 'You may only review templates for a subject assigned to you.', 'ניתן לסקור תבניות רק עבור נושא שהוקצה לך.') });
        }
      } else if (!hasAnyRole(req.user, GRAD_SCHOOL_APPROVER_ROLES) && data.facultyId !== req.user.facultyId) {
        return res.status(403).json({ message: L(req, 'You may only review templates for your own faculty.', 'ניתן לסקור תבניות של הפקולטה שלך בלבד.') });
      }
    }

    const review = await buildTemplateReview({ id: snap.id, ...data } as WorkflowTemplateDoc);
    return res.status(200).json(review);
  } catch (error: any) {
    console.error('getWorkflowTemplateReviewController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to build the template review.', 'בניית סקירת התבנית נכשלה.') });
  }
};

// ─── GET /api/workflow-templates/retroactive-preview?facultyId=&major=&processType= ──
// Read-only — no mutation. Used both when the proposer picks "now"
// (informational) and again right before the approver confirms.
export const getRetroactivePreviewController = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const processType = req.query.processType as ProcessType;
  if (!PROCESS_TYPES.includes(processType)) {
    return res.status(400).json({ message: L(req, `Invalid processType: ${processType}`, `סוג התהליך אינו תקין: ${processType}`) });
  }
  const requestedMajor = req.query.major === 'all' ? null : (req.query.major as string | undefined) ?? null;
  const requestedFacultyId = req.query.facultyId as string | undefined;

  let facultyId: string | undefined;
  let major = requestedMajor;
  const isCrossFaculty = hasAnyRole(req.user, CROSS_FACULTY_PROPOSER_ROLES);

  if (hasAnyRole(req.user, ['administrative_secretary'])) {
    const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: requestedFacultyId, major: requestedMajor });
    if (!scope) return res.status(403).json({ message: L(req, 'You may only preview a subject assigned to you.', 'ניתן לצפות בתצוגה המקדימה רק עבור נושא שהוקצה לך.') });
    facultyId = scope.facultyId;
    major = scope.major;
  } else if (isCrossFaculty) {
    facultyId = requestedFacultyId ?? req.user?.facultyId;
  } else {
    // Non-cross-faculty roles (coordinator/faculty_admin/program_head) may
    // only preview their own faculty — a client-supplied facultyId for
    // another faculty must never be trusted, same fix as
    // createWorkflowTemplateProposal/getWorkflowTemplates already enforce.
    if (requestedFacultyId && requestedFacultyId !== req.user?.facultyId) {
      return res.status(403).json({ message: L(req, 'You may only preview a subject for your own faculty.', 'ניתן לצפות בתצוגה המקדימה רק עבור הפקולטה שלך.') });
    }
    facultyId = req.user?.facultyId;
  }
  if (!facultyId || facultyId === 'all') {
    return res.status(400).json({ message: L(req, 'A specific facultyId is required.', 'יש לבחור פקולטה מסוימת.') });
  }

  try {
    const preview = await previewRetroactiveImpact(facultyId, processType, major);
    return res.status(200).json(preview);
  } catch (error: any) {
    console.error('getRetroactivePreviewController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to compute the retroactive-impact preview.', 'חישוב תצוגת ההשפעה הרטרואקטיבית נכשל.') });
  }
};

// ─── POST /api/workflow-templates/duplicate ────────────────────────────────────
// Body: { sourceFacultyId, sourceMajor?, processType, targetFacultyId?, targetMajor? }
// Lets a coordinator (or any PROPOSER_ROLE) reuse ANOTHER faculty's currently
// APPROVED template as the starting point for a proposal in their own
// faculty — e.g. a coordinator who only holds that role in the engineering
// faculty (not data_science) can still pull in data_science's approved
// msc_thesis template instead of building one from scratch. Resolved by
// facultyId+processType+major (findApprovedTemplateId), not by a specific
// doc id — the caller has no way to know a foreign faculty's internal
// template ids, and doesn't need to.
//
// Read side: any PROPOSER_ROLE may read ANY faculty's currently-approved
// template for this purpose — an approved template is published process
// configuration, not sensitive data (unlike a pending/rejected draft, which
// stays outside this endpoint's reach entirely since findApprovedTemplateId
// only ever resolves 'approved' docs).
//
// Write side stays exactly as scoped as an ordinary proposal
// (createWorkflowTemplateProposal): coordinator/faculty_admin/program_head
// can only ever target their OWN faculty — any client-supplied
// targetFacultyId is ignored for them; administrative_secretary is limited
// to her own coordinatorScopes; only grad_school_head/system_admin may name
// an arbitrary target faculty. The copy is created as a fresh version-1
// pending_approval proposal for the target subject and goes through the
// target faculty's normal approval chain like any other proposal — never
// auto-approved, and always applyMode 'from_now_on' (retroactively touching
// the target's in-progress projects isn't implied by "reuse this template").
export const duplicateWorkflowTemplateController = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });
  const role = matchedRole(req.user, PROPOSER_ROLES);
  if (!role) {
    return res.status(403).json({ message: L(req, 'You do not have permission to duplicate workflow templates.', 'אין לך הרשאה לשכפל תבניות תהליך.') });
  }

  const processType = req.body.processType;
  if (!PROCESS_TYPES.includes(processType)) {
    return res.status(400).json({ message: L(req, `Invalid processType: ${processType}`, `סוג התהליך אינו תקין: ${processType}`) });
  }
  const sourceFacultyId = req.body.sourceFacultyId;
  if (typeof sourceFacultyId !== 'string' || majorsForFaculty(sourceFacultyId).length === 0) {
    return res.status(400).json({ message: L(req, 'A valid sourceFacultyId is required.', 'יש לציין פקולטת מקור תקינה.') });
  }
  const sourceMajor: string | null = req.body.sourceMajor ? req.body.sourceMajor : null;

  let targetFacultyId: string;
  let targetMajor: string | null;
  if (role === 'administrative_secretary') {
    const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: req.body.targetFacultyId, major: req.body.targetMajor });
    if (!scope) {
      return res.status(403).json({
        message: (effectiveCoordinatorScopes(req.user)).length === 0
          ? L(req, 'No subject has been assigned to your account yet — ask your system_admin to assign one.', 'לא הוקצה לך עדיין נושא — יש לבקש ממנהל המערכת להקצות נושא.')
          : L(req, 'You may only duplicate into a subject assigned to you.', 'ניתן לשכפל רק לתוך נושא שהוקצה לך.'),
      });
    }
    targetFacultyId = scope.facultyId;
    targetMajor = scope.major;
  } else if (GRAD_SCHOOL_APPROVER_ROLES.includes(role)) {
    targetFacultyId = req.body.targetFacultyId ?? req.user?.facultyId;
    if (!targetFacultyId || majorsForFaculty(targetFacultyId).length === 0) {
      return res.status(400).json({ message: L(req, 'A valid targetFacultyId is required.', 'יש לציין פקולטת יעד תקינה.') });
    }
    targetMajor = req.body.targetMajor ? req.body.targetMajor : null;
  } else {
    // coordinator / faculty_admin / program_head — always their own faculty;
    // any client-supplied targetFacultyId is ignored, matching
    // createWorkflowTemplateProposal's own-faculty enforcement for these
    // roles. They can pull FROM anywhere (see the read-side note above) but
    // only ever write INTO the one faculty they actually manage.
    targetFacultyId = req.user?.facultyId!;
    if (!targetFacultyId || targetFacultyId === 'all') {
      return res.status(400).json({ message: L(req, 'facultyId could not be resolved.', 'לא ניתן לאתר את מזהה הפקולטה.') });
    }
    targetMajor = req.body.targetMajor ? req.body.targetMajor : null;
  }
  if (targetMajor && !majorsForFaculty(targetFacultyId).includes(targetMajor)) {
    return res.status(400).json({ message: L(req, `Invalid major "${targetMajor}" for faculty "${targetFacultyId}".`, `החוג "${targetMajor}" אינו תקין עבור הפקולטה "${targetFacultyId}".`) });
  }
  if (targetFacultyId === sourceFacultyId && targetMajor === sourceMajor) {
    return res.status(400).json({ message: L(req, 'Choose a different faculty or major to duplicate into — this is the same subject the template already belongs to.', 'יש לבחור פקולטה או חוג אחרים לשכפול — זה אותו נושא שאליו התבנית כבר משתייכת.') });
  }

  try {
    const source = await findApprovedTemplateId(sourceFacultyId, processType, sourceMajor);
    if (!source) {
      return res.status(404).json({ message: L(req, 'No approved template found for that faculty/major/process type.', 'לא נמצאה תבנית מאושרת עבור הפקולטה/חוג/סוג התהליך שצוינו.') });
    }

    // A 'committee' routing stage's committeeId (if set) names a SPECIFIC
    // committee record belonging to the source faculty/major — meaningless
    // (and a cross-faculty data leak) once copied elsewhere, so it's
    // stripped here; target staff pick their own committee when they edit
    // the proposal, same as any committee-role stage on a brand-new template.
    const stripCommitteeIds = (chain: MilestoneRoutingSpec): MilestoneRoutingSpec =>
      chain.map((stage) => {
        if (stage.role !== 'committee' || !stage.committeeId) return stage;
        const { committeeId, ...rest } = stage;
        return rest as ChainStage;
      });
    const duplicatedMilestones = source.milestones.map((m) => ({
      ...m,
      ...(m.routing ? { routing: stripCommitteeIds(m.routing) } : {}),
    }));
    const duplicatedDefaultRouting = source.defaultRouting ? stripCommitteeIds(source.defaultRouting) : undefined;

    const sourceLabel = `${sourceFacultyId}${sourceMajor ? '/' + sourceMajor : ''}`;
    const result = await proposeWorkflowTemplate({
      facultyId: targetFacultyId,
      processType,
      major: targetMajor,
      milestones: duplicatedMilestones,
      createdBy: uid,
      note: `Duplicated from ${sourceLabel}`,
      applyMode: 'from_now_on',
      ...(duplicatedDefaultRouting ? { defaultRouting: duplicatedDefaultRouting } : {}),
      ...(source.examinerSignoffRole ? { examinerSignoffRole: source.examinerSignoffRole } : {}),
      ...(source.finalGradeSignoffRole ? { finalGradeSignoffRole: source.finalGradeSignoffRole } : {}),
      ...(source.finalReportSignatureRoles?.length ? { finalReportSignatureRoles: source.finalReportSignatureRoles } : {}),
      ...(source.firstStepMode ? { firstStepMode: source.firstStepMode } : {}),
      ...(source.supervisorSelectionRequiresApproval !== undefined ? { supervisorSelectionRequiresApproval: source.supervisorSelectionRequiresApproval } : {}),
    });

    await logAuditEvent({
      userId: uid,
      userRole: role,
      action: 'workflow_template_duplicated',
      entityType: 'workflowTemplate',
      entityId: result.id,
      oldValue: { sourceTemplateId: source.id, sourceFacultyId, sourceMajor },
      newValue: { facultyId: targetFacultyId, major: targetMajor, processType },
    });

    return res.status(201).json({ success: true, id: result.id, status: 'pending_approval', facultyId: targetFacultyId, major: targetMajor });
  } catch (error: any) {
    console.error('duplicateWorkflowTemplateController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to duplicate workflow template.', 'שכפול תבנית התהליך נכשל.') });
  }
};

// ─── DELETE /api/workflow-templates/:id ────────────────────────────────────────
// Same role gate as approve/reject; blocked while the template is the
// currently-active one (status === 'approved') — it must be replaced by
// approving a new version first, never leaving a subject with no active
// template.
export const deleteWorkflowTemplateController = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { id } = req.params;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing template id.', 'חסר מזהה תבנית.') });

  try {
    const snap = await db.collection('workflowTemplates').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Template not found.', 'התבנית לא נמצאה.') });
    const data = snap.data()!;
    const processType = data.processType as ProcessType;

    if (!canApprove(processType, req.user, data) && !hasActionGrant(req.user, 'approve_templates', templateResourceScope({ facultyId: data.facultyId, major: data.major, processType }))) {
      return res.status(403).json({
        message: isMastersProcess(processType)
          ? L(req, 'Only the grad school head can delete this process type\'s templates.', 'רק ראש בית הספר ללימודי מוסמכים יכול למחוק תבניות מסוג תהליך זה.')
          : L(req, 'Only the faculty admin/coordinator can delete this process type\'s templates.', 'רק מנהל הפקולטה/רכז הפקולטה יכול למחוק תבניות מסוג תהליך זה.'),
      });
    }
    if (hasAnyRole(req.user, ['administrative_secretary'])) {
      const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: data.facultyId, major: data.major ?? null });
      if (!scope) return res.status(403).json({ message: L(req, 'You may only delete templates for a subject assigned to you.', 'ניתן למחוק תבניות רק עבור נושא שהוקצה לך.') });
    }

    await deleteWorkflowTemplate(id);

    await logAuditEvent({
      userId: uid,
      userRole: req.user.role,
      action: 'workflow_template_deleted',
      entityType: 'workflowTemplate',
      entityId: id,
      oldValue: { status: data.status, version: data.version },
    });

    return res.status(200).json({ success: true, message: 'Workflow template deleted.' });
  } catch (error: any) {
    console.error('deleteWorkflowTemplateController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to delete workflow template.', 'מחיקת תבנית התהליך נכשלה.') });
  }
};

// ─── POST /api/workflow-templates/:id/reject ──────────────────────────────────
// Body: { reason: string }
export const rejectWorkflowTemplateController = async (req: AuthenticatedRequest, res: Response) => {
  const uid = req.user?.uid;
  if (!uid || !req.user) return res.status(401).json({ message: L(req, 'Unauthorized.', 'אין הרשאה.') });

  const { id } = req.params;
  const { reason } = req.body;
  if (!id || typeof id !== 'string') return res.status(400).json({ message: L(req, 'Missing template id.', 'חסר מזהה תבנית.') });
  if (!reason || typeof reason !== 'string') {
    return res.status(400).json({ message: L(req, 'A rejection reason is required.', 'יש לציין נימוק לדחייה.') });
  }

  try {
    const snap = await db.collection('workflowTemplates').doc(id).get();
    if (!snap.exists) return res.status(404).json({ message: L(req, 'Template not found.', 'התבנית לא נמצאה.') });
    const data = snap.data()!;
    const processType = data.processType as ProcessType;

    if (!canApprove(processType, req.user, data) && !hasActionGrant(req.user, 'approve_templates', templateResourceScope({ facultyId: data.facultyId, major: data.major, processType }))) {
      return res.status(403).json({
        message: isMastersProcess(processType)
          ? L(req, 'Only the grad school head can reject this process type.', 'רק ראש בית הספר ללימודי מוסמכים יכול לדחות סוג תהליך זה.')
          : L(req, 'Only the faculty admin/coordinator can reject this process type.', 'רק מנהל הפקולטה/רכז הפקולטה יכול לדחות סוג תהליך זה.'),
      });
    }
    if (hasAnyRole(req.user, ['administrative_secretary'])) {
      const scope = resolveCoordinatorScope(effectiveCoordinatorScopes(req.user), { facultyId: data.facultyId, major: data.major ?? null });
      if (!scope) return res.status(403).json({ message: L(req, 'You may only reject templates for a subject assigned to you.', 'ניתן לדחות תבניות רק עבור נושא שהוקצה לך.') });
    }

    await rejectWorkflowTemplate(id, uid, reason);

    await logAuditEvent({
      userId: uid,
      userRole: req.user.role,
      action: 'workflow_template_rejected',
      entityType: 'workflowTemplate',
      entityId: id,
      oldValue: { status: 'pending_approval' },
      newValue: { status: 'rejected' },
      explanation: reason,
    });

    return res.status(200).json({ success: true, message: 'Workflow template rejected.' });
  } catch (error: any) {
    console.error('rejectWorkflowTemplateController error:', error);
    return res.status(500).json({ message: L(req, 'Failed to reject workflow template.', 'דחיית תבנית התהליך נכשלה.') });
  }
};
