// src/services/milestoneVisibility.ts
//
// Field-scoping for milestone docs returned to non-staff callers — first
// added for the data_science three-rubric/staff-record feature
// (workflowTemplates.ts's finalGradeComponents/staffRecordMode), whose new
// fields include content that must stay examiner-only (the manager's
// requirement: examiner-submitted forms are visible only to the examiner who
// filled them, never the student or supervisor). Before this, milestone docs
// were always returned to callers as a raw `{ id, ...data }` spread with no
// field filtering at all (see getMilestonesByQuery in milestoneController.ts)
// — harmless while the only scored fields were supervisor/examiner1/
// examiner2Score (all already visible to the student via finalGrade), but
// examinerEvaluations (full per-examiner rubric breakdowns) must not leak the
// same way.
//
// Extended for the generic chain-routing model (milestoneRouting.ts) —
// chain-driven milestones (e.g. the examiner-only 'poster' milestone) store
// per-stage grades under `stageScores`, keyed by stage id, not under
// `examinerEvaluations`. A stage whose configured role is 'examiner' gets the
// exact same treatment: visible only to whichever examiner actually graded
// that stage (`stageScores[id].gradedBy`), never to the student or
// supervisor. Stages for every other role (supervisor, coordinator, ...) stay
// fully visible to everyone, matching "forms tied to the supervisor are
// visible to the student and the supervisor too."

export const STAFF_ROLES_WITH_FULL_VISIBILITY = [
  'administrative_secretary',
  'grad_school_head',
  'program_head',
  'faculty_admin',
  'system_admin',
];

// Mirrors the client-side gate already used by web's ActiveDashboard.tsx
// ("Grades & Weights" tab) and mobile's student/milestones.tsx — a grade is
// only shown once the coordinator has signed off on it, not the instant a
// supervisor/examiner enters it. That gate was UI-only: the server always
// sent the raw fields, so a student could read an unreleased grade straight
// off the network response. This makes the same status check an actual
// server-side redaction. Not final — the plan is a future explicit
// release-to-student permission step; this status-based gate is the interim
// stand-in for it.
const GRADE_RELEASED_STATUSES = new Set(['coordinator_approved', 'completed']);
export function isGradeReleasedToStudent(status: string | null | undefined): boolean {
  return !!status && GRADE_RELEASED_STATUSES.has(status);
}

// Fields that carry a student's own grade/evaluation outcome for a
// milestone. Kept as a single list so the write side (whoever adds a new
// grade-bearing field) and this redaction stay easy to keep in sync — this
// list was found to already be incomplete once (missing supervisorCriteria,
// stageScores, supervisorGradeFileUrls, supervisorComment,
// examiner1Comments/examiner2Comments, finalGradeByStudent, and
// coordinatorComment — all confirmed as real write sites in
// projectController.ts/coordinatorController.ts and added here), which is
// exactly the failure mode a manually-maintained denylist invites. Whoever
// adds a new field to a milestone doc that carries a score, a grading
// comment, a per-student grade breakdown, or a file attached alongside a
// grade MUST add it here too, in the same commit.
const GRADE_BEARING_FIELDS = [
  'finalGrade',
  'finalGradeByStudent',
  'supervisorScore',
  'supervisorComment',
  'supervisorCriteria',
  'supervisorGradeFileUrls',
  'examiner1Score',
  'examiner1Comments',
  'examiner2Score',
  'examiner2Comments',
  'examinerScores',
  'autoCalculatedFinalGrade',
  'autoCalculatedFinalGradeByStudent',
  'supervisorEvaluation',
  'gradeOverride',
  'formSignatures',
  'stageScores',
  'coordinatorComment',
] as const;

/** Strips grade-bearing fields from a milestone doc when the viewer is the
 *  student it belongs to and the milestone hasn't reached a
 *  coordinator-approved/completed status yet. Staff and supervisor/examiner
 *  roles always see the real values — they're the ones producing or
 *  approving the grade, not the subject of it. */
export function redactUnreleasedGradeForStudent(
  data: Record<string, any>,
  viewerUid: string,
  viewerRoles: string[],
): Record<string, any> {
  // getMilestonesByQuery (the only caller) already branches any requester
  // whose roles include 'student' into a student-scoped query ahead of
  // every other role check, so treating 'student' here the same way —
  // regardless of what other roles the account also holds — matches how
  // this endpoint already scoped the query that produced `data`.
  if (!viewerRoles.includes('student')) return data;
  if (isGradeReleasedToStudent(data.status)) return narrowPerStudentFields(data, viewerUid);

  const result = { ...data };
  for (const field of GRADE_BEARING_FIELDS) {
    if (field in result) result[field] = null;
  }
  return result;
}

/** A team shares one milestone doc, but a per-student-graded milestone
 *  (finalGradeComponents.perStudent, or the individual-grade component —
 *  see gradeEngine.ts's computeFinalGradeByStudent) gives each teammate
 *  their own grade. A student viewer only gets their own entry of every
 *  per-student map, and `finalGrade` becomes their own grade, so every
 *  existing student screen that shows finalGrade shows the right number. */
function narrowPerStudentFields(data: Record<string, any>, viewerUid: string): Record<string, any> {
  const own = <T>(map: Record<string, T> | null | undefined) =>
    map && typeof map === 'object' && viewerUid in map ? { [viewerUid]: map[viewerUid] } : map ? {} : map;
  const result = { ...data };
  if (data.finalGradeByStudent) {
    result.finalGradeByStudent = own(data.finalGradeByStudent);
    if (data.finalGradeByStudent[viewerUid] != null) result.finalGrade = data.finalGradeByStudent[viewerUid];
  }
  if (data.autoCalculatedFinalGradeByStudent) {
    result.autoCalculatedFinalGradeByStudent = own(data.autoCalculatedFinalGradeByStudent);
    if (data.autoCalculatedFinalGradeByStudent[viewerUid] != null) result.autoCalculatedFinalGrade = data.autoCalculatedFinalGradeByStudent[viewerUid];
  }
  if (data.supervisorEvaluation?.byStudent) {
    const mine = data.supervisorEvaluation.byStudent[viewerUid];
    // The signature binds every student's scores — meaningless (and a leak
    // of nothing but a code) once narrowed to one student, so it's dropped.
    const { signature: _signature, ...rest } = data.supervisorEvaluation;
    result.supervisorEvaluation = { ...rest, byStudent: own(data.supervisorEvaluation.byStudent), ...(mine ? { total: mine.total } : {}) };
  }
  if (data.gradeOverride?.proposedGrades) {
    result.gradeOverride = { ...data.gradeOverride, proposedGrades: own(data.gradeOverride.proposedGrades) };
    if (data.gradeOverride.proposedGrades[viewerUid] != null) result.gradeOverride.proposedGrade = data.gradeOverride.proposedGrades[viewerUid];
  }
  return result;
}

/** Strips examiner-only content from a milestone doc unless the viewer is
 *  the examiner who actually submitted it, or a coordinator/admin-tier role
 *  (full visibility, per "all forms accessible to the coordinator"). Covers
 *  both the three-rubric defense's `examinerEvaluations` (co-examiners'
 *  entries redacted, keeping only the viewer's own) and any chain-driven
 *  milestone's `stageScores` for an examiner-role stage (redacted entirely
 *  from non-graders). Everyone else (the student, the supervisor) never sees
 *  either field's examiner-only content — matches "examiner forms are
 *  accessible only to the examiner who submits them." */
export function sanitizeMilestoneForViewer(
  data: Record<string, any>,
  viewerUid: string,
  viewerRoles: string[],
): Record<string, any> {
  if (viewerRoles.some((r) => STAFF_ROLES_WITH_FULL_VISIBILITY.includes(r))) {
    return data;
  }

  let result = data;

  if (result.examinerEvaluations) {
    const examinerIds: string[] = result.examinerIds ?? [];
    if (examinerIds.includes(viewerUid)) {
      result = { ...result, examinerEvaluations: { [viewerUid]: result.examinerEvaluations[viewerUid] } };
    } else {
      const { examinerEvaluations, ...rest } = result;
      result = rest;
    }
  }

  if (result.stageScores && Array.isArray(result.routing)) {
    const roleByStageId = new Map<string, string>(
      (result.routing as Array<{ id: string; role: string }>).map((stage) => [stage.id, stage.role])
    );
    const filteredStageScores: Record<string, any> = {};
    for (const [stageId, entry] of Object.entries(result.stageScores as Record<string, any>)) {
      const isExaminerStage = roleByStageId.get(stageId) === 'examiner';
      if (isExaminerStage && entry?.gradedBy !== viewerUid) continue;
      filteredStageScores[stageId] = entry;
    }
    result = { ...result, stageScores: filteredStageScores };
  }

  return result;
}
