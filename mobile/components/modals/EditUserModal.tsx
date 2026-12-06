import React, { useState, useEffect } from "react";
import {
  Modal,
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  Switch,
} from "react-native";
import { Picker } from "@react-native-picker/picker";
import { FACULTY_COLORS, getRoleAccent } from '../../components/shared';
import { EditUserModalExtraStyles } from '../../constants/styles';
import PermissionsEditorModal from './PermissionsEditorModal';
import CoordinatorScopesModal from './CoordinatorScopesModal';
import { majorsForFaculty, degreeLevelsForFaculty } from '../../constants/permissions';
import type { ScopeRule, CoordinatorScope, ActionType, DegreeLevel } from '../../constants/permissions';
import { getFilteredPrograms } from '../../constants/faculties';
import { apiClient } from '../../src/api/apiClient';
import type { StatusOption } from '@/types';
import { ROLE_FACULTY_PICKER_FIELD, type RoleFacultyField } from '../../constants/roleFacultyPicker';

type RoleLabels = Record<string, Record<string, string>>;
type FacultyColors = Record<string, { primary: string; light?: string; label: Record<string, string> }>;

// Roles that can be added as additional (secondary) roles — restricted to
// values other code actually treats as additive (checked via a `roles`
// array-contains query or getEffectiveRoles()-style union), per
// accountDeletion.ts, examinerController.getList, userImportExportController.ts.
// Primary-only roles like 'student', 'program_head', 'grad_school_head', and
// 'system_admin' are excluded — no code treats them as grantable on top of
// another role.
const ADDITIONAL_ROLE_OPTIONS = [
  'supervisor',
  'secondary_supervisor',
  'coordinator',
  'faculty_admin',
  'administrative_secretary',
  'internal_examiner',
];

type Props = {
  visible:    boolean;
  setVisible: (v: boolean) => void;
  lang:       "he" | "en";

  role:    string;
  setRole: (r: string) => void;

  // Additional roles beyond the primary one
  roles:    string[];
  setRoles: (r: string[]) => void;

  faculty:    string;
  setFaculty: (f: string) => void;

  roleLabels:    RoleLabels;
  facultyColors: FacultyColors;

  onSave:   () => void;
  saving?:  boolean;

  // Granular permissions (system_admin only) — optional so callers that
  // don't wire this up (e.g. faculty_admin/dashboard.tsx's own Edit User
  // flow) simply don't get the button. See constants/permissions.ts.
  permissionRules?:    ScopeRule[];
  setPermissionRules?: (rules: ScopeRule[]) => void;

  // Coordinator's own operational scope (system_admin only) — same
  // optional-prop pattern as permissionRules above; only shown when the
  // user being edited actually holds the coordinator role.
  coordinatorScopes?:    CoordinatorScope[];
  setCoordinatorScopes?: (scopes: CoordinatorScope[]) => void;

  // Majors restriction for supervisor/secondary_supervisor roles — optional
  // so callers that don't wire this up (e.g. faculty_admin/dashboard.tsx's
  // own Edit User flow) simply don't get the field. Unlike permissionRules/
  // coordinatorScopes above, this one IS sent to the server for real — see
  // adminController.ts's updateUserRoleAdmin.
  assignedMajors?:    string[];
  setAssignedMajors?: (majors: string[]) => void;

  // Student-only department (major) + degree level — optional, same pattern
  // as assignedMajors above. IS persisted server-side (see
  // adminController.ts's updateUserRoleAdmin), shown/edited whenever the user
  // holds the student role, primary or additional (see showDepartment).
  major?:          string;
  setMajor?:       (major: string) => void;
  degreeType?:     DegreeLevel;
  setDegreeType?:  (degree: DegreeLevel) => void;
  // Year of study — null = not set yet (e.g. staff just given the student
  // role); the student home treats that as "not eligible".
  yearOfStudy?:    number | null;
  setYearOfStudy?: (year: number) => void;

  // Extra faculties this user holds a given role in, beyond their own
  // faculty — independently per role (a restriction for a cross-faculty
  // 'all' account, an addition for a normal single-faculty one), keyed by
  // field name (see constants/roleFacultyPicker.ts's ROLE_FACULTY_PICKER_FIELD).
  // Optional so callers that don't wire this up simply don't get the field,
  // same pattern as assignedMajors above. See
  // server/src/controllers/adminController.ts's updateUserRoleAdmin.
  facultyIdsByField?:    Record<RoleFacultyField, string[]>;
  setFacultyIdsByField?: (map: Record<RoleFacultyField, string[]>) => void;

  // Student Primary/Secondary status (system_admin any student, faculty_admin
  // own-faculty students only — enforced server-side) — optional so callers
  // that don't wire this up simply don't get the fields, same pattern as
  // assignedMajors above. Only ever shown when the user being edited has
  // role === 'student'. See server/src/controllers/studentStatusController.ts.
  primaryStatus?:      string | null;
  setPrimaryStatus?:   (v: string | null) => void;
  secondaryStatus?:    string | null;
  setSecondaryStatus?: (v: string | null) => void;

  // The only way to discard this specific user from an active 2FA-
  // enforcement policy (see server/src/services/twoFactorEnforcement.ts) —
  // system_admin only, so optional the same way permissionRules is above:
  // callers that don't wire this up (faculty_admin/supervisor dashboards)
  // simply don't get the checkbox.
  twoFactorExempt?:    boolean;
  setTwoFactorExempt?: (v: boolean) => void;

  // Narrows this modal for a delegate (faculty_admin/program_head/
  // grad_school_head) instead of system_admin: hides the Faculty section
  // entirely (state stays fixed at whatever the caller initialized `faculty`
  // to) and hides delete_users/all_actions from the permissions editor.
  // Enforced for real server-side either way — see adminController.ts's
  // updateUserRoleAdmin and DELEGATE_RESTRICTED_ACTIONS.
  lockedFacultyId?: string;
  restrictedActions?: ActionType[];

  styles: any;
};

export default function EditUserModal({
  visible, setVisible,
  lang,
  role,    setRole,
  roles,   setRoles,
  faculty, setFaculty,
  roleLabels, facultyColors,
  onSave, saving,
  permissionRules, setPermissionRules,
  coordinatorScopes, setCoordinatorScopes,
  assignedMajors, setAssignedMajors,
  major, setMajor,
  degreeType, setDegreeType,
  yearOfStudy, setYearOfStudy,
  facultyIdsByField, setFacultyIdsByField,
  primaryStatus, setPrimaryStatus,
  secondaryStatus, setSecondaryStatus,
  twoFactorExempt, setTwoFactorExempt,
  lockedFacultyId,
  restrictedActions,
  styles,
}: Props) {
  const [permissionsModalVisible, setPermissionsModalVisible] = useState(false);
  const [scopesModalVisible, setScopesModalVisible] = useState(false);
  // An account whose ONLY role is student — holding any additional role
  // still gets the normal staff layout (permissions/role-ordering remain
  // meaningful for them). Drives two layout differences below: Granular
  // Permissions is hidden, and Additional Roles moves to the very bottom.
  const isOnlyStudent = role === 'student' && roles.every((r) => r === role);
  // Degree/Department appears for ANY account holding the student role — a
  // staff member who is also a student in another project/thesis needs them
  // too, or the student browse list filters every project out.
  const isStudent = role === 'student' || roles.includes('student');
  const showPermissions = permissionRules !== undefined && !!setPermissionRules && !isOnlyStudent;
  const showTwoFactorExempt = twoFactorExempt !== undefined && !!setTwoFactorExempt;
  const showDepartment =
    major !== undefined && !!setMajor && degreeType !== undefined && !!setDegreeType && isStudent;
  // Same generic scope field also used to assign an administrative coordinator
  // to one or more specific subjects (facultyId+major) — "keep a separation
  // between degrees" for the workflow-templates screen. See
  // resolveCoordinatorScope in server/src/controllers/workflowTemplateController.ts.
  // Also doubles as grad_school_head's optional major narrowing for the
  // Students List tab — no scopes set means the whole (masters-only) faculty,
  // see studentsListController.ts's majorAllowed.
  const showCoordinatorScopes =
    coordinatorScopes !== undefined && !!setCoordinatorScopes &&
    (role === 'coordinator' || roles.includes('coordinator') ||
      role === 'administrative_secretary' || roles.includes('administrative_secretary') ||
      role === 'grad_school_head' || roles.includes('grad_school_head') ||
      // Unlike grad_school_head above, school_head's coordinatorScopes major
      // entries aren't optional narrowing — they're this role's ENTIRE
      // scope (see server/src/services/scopeAuthorization.ts's
      // isStudentWithinStaffScope: empty means no access at all here).
      role === 'school_head' || roles.includes('school_head'));
  const showAssignedMajors =
    assignedMajors !== undefined && !!setAssignedMajors &&
    (role === 'supervisor' || role === 'secondary_supervisor' ||
      roles.includes('supervisor') || roles.includes('secondary_supervisor'));
  // Every role currently assigned (primary + additional) that has a matching
  // entry in ROLE_FACULTY_PICKER_FIELD — one "additional faculties" block
  // gets rendered per entry, so adding/removing a role adds/removes its
  // block automatically instead of needing a new hardcoded section.
  const pickerRoles = facultyIdsByField && setFacultyIdsByField
    ? Array.from(new Set([role, ...roles])).filter((r) => ROLE_FACULTY_PICKER_FIELD[r])
    : [];
  const showPrimaryStatus = primaryStatus !== undefined && !!setPrimaryStatus && isStudent;
  const showSecondaryStatus = secondaryStatus !== undefined && !!setSecondaryStatus && isStudent;
  const showStudentStatus = showPrimaryStatus || showSecondaryStatus;

  // Degree levels this faculty actually offers (e.g. data_science is
  // master's-only) — same idea as NewUserModal's availableDegreeLevels.
  const availableDegreeLevels: DegreeLevel[] = degreeLevelsForFaculty(faculty);
  // Department options narrowed to the selected degree level — a faculty's
  // majors don't all offer both levels (e.g. Sciences' Applied Math is
  // bachelor's-only), which is the whole reason degree is picked first.
  const departmentOptions = showDepartment ? getFilteredPrograms(faculty, degreeType ?? 'bachelors') : [];

  // Keep degreeType/major valid as faculty changes.
  useEffect(() => {
    if (!showDepartment) return;
    if (!availableDegreeLevels.includes(degreeType!)) {
      setDegreeType!(availableDegreeLevels[0] ?? 'bachelors');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDepartment, faculty]);

  useEffect(() => {
    if (!showDepartment) return;
    if (major && !departmentOptions.some((p) => p.slug === major)) {
      setMajor!(departmentOptions.length === 1 ? departmentOptions[0]!.slug : '');
    } else if (!major && departmentOptions.length === 1) {
      setMajor!(departmentOptions[0]!.slug);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDepartment, faculty, degreeType]);

  // ── Student status option lists (Primary/Secondary) — fetched once when
  // the modal opens, not per-field. Any authenticated user can read them
  // (see GET /api/student-statuses); only relevant to display/edit when the
  // user being edited is a student.
  const [statusOptions, setStatusOptions] = useState<{ primary: StatusOption[]; secondary: StatusOption[] }>({ primary: [], secondary: [] });
  const [statusOptionsLoaded, setStatusOptionsLoaded] = useState(false);

  useEffect(() => {
    if (!visible || statusOptionsLoaded) return;
    (async () => {
      try {
        const res = await apiClient.get('/api/student-statuses');
        setStatusOptions({ primary: res.data?.primary ?? [], secondary: res.data?.secondary ?? [] });
      } catch {} finally {
        setStatusOptionsLoaded(true);
      }
    })();
  }, [visible, statusOptionsLoaded]);

  const toggleAdditionalRole = (r: string) => {
    if (r === role) return; // can't remove the primary role this way
    if (roles.includes(r)) {
      setRoles(roles.filter((x) => x !== r));
    } else {
      setRoles([...roles, r]);
    }
  };

  // Additional roles = everything except the primary role
  const additionalRoles = roles.filter((r) => r !== role);

  // Rendered in one of two spots depending on isOnlyStudent — right after
  // Primary Role for a staff account (its usual spot), or pushed to the very
  // bottom of the form (after Coordinator Scope) for a student-only account,
  // where it's the least relevant field.
  const additionalRolesSection = (
    <>
      <View style={editStyles.sectionHeader}>
        <Text style={styles.fieldLabel}>
          {lang === "he" ? "תפקידים נוספים" : "Additional Roles"}
        </Text>
        {additionalRoles.length > 0 && (
          <Pressable onPress={() => setRoles([role])} accessibilityRole="button">
            <Text style={editStyles.clearAllText}>
              {lang === "he" ? "נקה הכל" : "Clear all"}
            </Text>
          </Pressable>
        )}
      </View>

      <Text style={editStyles.hint}>
        {lang === "he"
          ? "ניתן להוסיף מספר תפקידים נוספים לאותו משתמש"
          : "A user can hold multiple roles simultaneously"}
      </Text>

      {ADDITIONAL_ROLE_OPTIONS
        .filter((r) => r !== role) // hide if it's already the primary role
        .map((r) => {
          const isActive = roles.includes(r);
          const label    = roleLabels[r]?.[lang] ?? r;
          return (
            <Pressable
              key={r}
              style={[editStyles.additionalRoleBtn, isActive && editStyles.additionalRoleBtnActive]}
              onPress={() => toggleAdditionalRole(r)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isActive }}
            >
              <View style={[editStyles.checkbox, isActive && editStyles.checkboxActive]}>
                {isActive && <Text style={editStyles.checkmark}>✓</Text>}
              </View>
              <Text style={[editStyles.additionalRoleText, isActive && editStyles.additionalRoleTextActive]}>
                {label}
              </Text>
            </Pressable>
          );
        })}

      {/* Active additional roles summary */}
      {additionalRoles.length > 0 && (
        <View style={editStyles.summaryBox}>
          <Text style={editStyles.summaryLabel}>
            {lang === "he" ? "תפקידים פעילים:" : "Active roles:"}
          </Text>
          <View style={editStyles.summaryChips}>
            {[role, ...additionalRoles].map((r) => (
              <View key={r} style={editStyles.chip}>
                <Text style={editStyles.chipText}>
                  {roleLabels[r]?.[lang] ?? r}
                </Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </>
  );

  return (
    <Modal visible={visible} animationType="slide">
      <View style={styles.modalRoot}>
        <ScrollView contentContainerStyle={styles.modalContent}>

          {/* ── Header ── */}
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>
              {lang === "he" ? "עריכת משתמש" : "Edit User"}
            </Text>
            <Pressable
              onPress={() => setVisible(false)}
              accessibilityRole="button"
              accessibilityLabel={lang === "he" ? "סגור" : "Close"}
            >
              <Text style={styles.close}>✕</Text>
            </Pressable>
          </View>

          {/* ── Primary Role ── */}
          <Text style={styles.fieldLabel}>
            {lang === "he" ? "תפקיד ראשי" : "Primary Role"}
          </Text>

          {Object.entries(roleLabels).map(([r, label]) => {
            const accent = getRoleAccent(r);
            const isActive = role === r;
            return (
              <Pressable
                key={r}
                style={[
                  styles.roleOption,
                  editStyles.roleOptionRow,
                  isActive && { backgroundColor: accent.bg, borderWidth: 1.5, borderColor: accent.text },
                ]}
                onPress={() => {
                  setRole(r);
                  // Keep primary in roles array, remove old primary
                  setRoles([r, ...roles.filter((x) => x !== role && x !== r)]);
                }}
                accessibilityRole="radio"
                accessibilityState={{ checked: isActive }}
              >
                <View style={[editStyles.roleDot, { backgroundColor: accent.text }]} />
                <Text style={[styles.roleOptionText, isActive && { color: accent.text }]}>
                  {label[lang]}
                </Text>
              </Pressable>
            );
          })}

          {/* ── Additional Roles (moved to the bottom for a student-only
                account — see additionalRolesSection) ── */}
          {!isOnlyStudent && additionalRolesSection}

          {/* ── Faculty (hidden entirely when locked to a delegate's own faculty) ── */}
          {!lockedFacultyId && (
            <>
              <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                {lang === "he" ? "פקולטה" : "Faculty"}
              </Text>

              {Object.entries(facultyColors ?? FACULTY_COLORS)
                .filter(([k]) => k !== "default")
                .map(([fid, fc]) => (
                  <Pressable
                    key={fid}
                    style={[styles.facultyOption, faculty === fid && styles.facultyOptionActive]}
                    onPress={() => { setFaculty(fid); setAssignedMajors?.([]); }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: faculty === fid }}
                  >
                    <View style={[styles.facultyDot, { backgroundColor: fc.primary }]} />
                    <Text>{fc.label[lang]}</Text>
                  </Pressable>
                ))}
            </>
          )}

          {/* ── Degree + Department (any account holding the student role) — degree comes
                first since it narrows which departments are even valid (e.g.
                Sciences' Applied Math only exists at the bachelor's level). ── */}
          {showDepartment && (
            <>
              <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                {lang === "he" ? "תואר" : "Degree"}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {availableDegreeLevels.map((d) => (
                  <Pressable
                    key={d}
                    style={[editStyles.additionalRoleBtn, { flex: 1 }, degreeType === d && editStyles.additionalRoleBtnActive]}
                    onPress={() => { if (availableDegreeLevels.length > 1) setDegreeType!(d); }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: degreeType === d }}
                  >
                    <View style={[editStyles.checkbox, degreeType === d && editStyles.checkboxActive]}>
                      {degreeType === d && <Text style={editStyles.checkmark}>✓</Text>}
                    </View>
                    <Text style={[editStyles.additionalRoleText, degreeType === d && editStyles.additionalRoleTextActive]}>
                      {d === 'bachelors'
                        ? (lang === 'he' ? 'תואר ראשון' : "Bachelor's")
                        : (lang === 'he' ? 'תואר שני' : "Master's")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {availableDegreeLevels.length === 1 && (
                <Text style={editStyles.hint}>
                  {lang === 'he' ? 'לפקולטה זו יש רק תואר אחד' : 'This faculty only offers one degree level'}
                </Text>
              )}

              <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                {lang === "he" ? "מגמה" : "Department"}
              </Text>
              {departmentOptions.map((program) => (
                <Pressable
                  key={program.slug}
                  style={[editStyles.additionalRoleBtn, major === program.slug && editStyles.additionalRoleBtnActive]}
                  onPress={() => { if (departmentOptions.length > 1) setMajor!(program.slug); }}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: major === program.slug }}
                >
                  <View style={[editStyles.checkbox, major === program.slug && editStyles.checkboxActive]}>
                    {major === program.slug && <Text style={editStyles.checkmark}>✓</Text>}
                  </View>
                  <Text style={[editStyles.additionalRoleText, major === program.slug && editStyles.additionalRoleTextActive]}>
                    {program.label[lang]}
                  </Text>
                </Pressable>
              ))}
              {departmentOptions.length === 0 && (
                <Text style={editStyles.hint}>
                  {lang === 'he' ? 'אין מגמות לפקולטה ולתואר שנבחרו' : 'No departments for this faculty/degree combination'}
                </Text>
              )}

              {setYearOfStudy && (
                <>
                  <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                    {lang === "he" ? "שנת לימודים" : "Year of Study"}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {[1, 2, 3, 4, 5, 6, 7].map((y) => (
                      <Pressable
                        key={y}
                        style={[editStyles.additionalRoleBtn, yearOfStudy === y && editStyles.additionalRoleBtnActive]}
                        onPress={() => setYearOfStudy(y)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: yearOfStudy === y }}
                        accessibilityLabel={lang === 'he' ? `שנה ${y}` : `Year ${y}`}
                      >
                        <Text style={[editStyles.additionalRoleText, yearOfStudy === y && editStyles.additionalRoleTextActive]}>
                          {y}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              )}
            </>
          )}

          {/* ── Assigned Majors (supervisor / secondary_supervisor only) ── */}
          {showAssignedMajors && (
            <>
              <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                {lang === "he" ? "מגמות משויכות (אופציונלי)" : "Assigned Majors (optional)"}
              </Text>
              <Text style={editStyles.hint}>
                {lang === "he"
                  ? "השאר ריק כדי לאפשר גישה לכל המגמות בפקולטה"
                  : "Leave empty to allow all majors in the faculty"}
              </Text>
              {majorsForFaculty(faculty).map((m) => {
                const isSelected = assignedMajors!.includes(m.slug);
                return (
                  <Pressable
                    key={m.slug}
                    style={[editStyles.additionalRoleBtn, isSelected && editStyles.additionalRoleBtnActive]}
                    onPress={() =>
                      setAssignedMajors!(
                        isSelected
                          ? assignedMajors!.filter((s) => s !== m.slug)
                          : [...assignedMajors!, m.slug]
                      )
                    }
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                  >
                    <View style={[editStyles.checkbox, isSelected && editStyles.checkboxActive]}>
                      {isSelected && <Text style={editStyles.checkmark}>✓</Text>}
                    </View>
                    <Text style={[editStyles.additionalRoleText, isSelected && editStyles.additionalRoleTextActive]}>
                      {m.label[lang]}
                    </Text>
                  </Pressable>
                );
              })}
              {majorsForFaculty(faculty).length === 0 && (
                <Text style={editStyles.hint}>
                  {lang === "he" ? "בחר פקולטה תחילה" : "Select a faculty first"}
                </Text>
              )}
            </>
          )}

          {/* ── Also <role> in additional faculties (optional) — one block per
                currently-assigned role that supports it (see
                ROLE_FACULTY_PICKER_FIELD), only shown once that role has been
                added. ── */}
          {pickerRoles.map((r) => {
            const field = ROLE_FACULTY_PICKER_FIELD[r]!;
            const label = roleLabels[r]?.[lang] ?? r;
            const ids = facultyIdsByField![field];
            return (
              <React.Fragment key={field}>
                <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                  {lang === "he" ? `${label} גם בפקולטות נוספות (אופציונלי)` : `Also ${label} in additional faculties (optional)`}
                </Text>
                <Text style={editStyles.hint}>
                  {faculty === 'all'
                    ? (lang === "he"
                      ? "ללא בחירה — זמין ככל בכל הפקולטות. סמן פקולטות ספציפיות כדי להגביל."
                      : "Leave empty — available in every faculty. Check specific faculties to restrict.")
                    : (lang === "he"
                      ? `בנוסף לפקולטה שלו, ניתן לסמן פקולטות נוספות בהן יוצע גם כ${label}.`
                      : `On top of their own faculty, check additional faculties where they should also be offered as ${label}.`)}
                </Text>
                {Object.keys(facultyColors ?? FACULTY_COLORS)
                  .filter((fid) => fid !== 'default' && fid !== 'all' && fid !== faculty)
                  .map((fid) => {
                    const isSelected = ids.includes(fid);
                    const fc = (facultyColors ?? FACULTY_COLORS)[fid];
                    return (
                      <Pressable
                        key={fid}
                        style={[editStyles.additionalRoleBtn, isSelected && editStyles.additionalRoleBtnActive]}
                        onPress={() =>
                          setFacultyIdsByField!({
                            ...facultyIdsByField!,
                            [field]: isSelected ? ids.filter((f) => f !== fid) : [...ids, fid],
                          })
                        }
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: isSelected }}
                      >
                        <View style={[editStyles.checkbox, isSelected && editStyles.checkboxActive]}>
                          {isSelected && <Text style={editStyles.checkmark}>✓</Text>}
                        </View>
                        <Text style={[editStyles.additionalRoleText, isSelected && editStyles.additionalRoleTextActive]}>
                          {fc?.label?.[lang] ?? fid}
                        </Text>
                      </Pressable>
                    );
                  })}
              </React.Fragment>
            );
          })}

          {/* ── Student Status (Primary / Secondary — student accounts only) ── */}
          {showStudentStatus && (
            <>
              <Text style={[styles.fieldLabel, { marginTop: 16 }]}>
                {lang === "he" ? "סטטוס סטודנט" : "Student Status"}
              </Text>

              {showPrimaryStatus && (
                <>
                  <Text style={editStyles.hint}>
                    {lang === "he" ? "סטטוס ראשי" : "Primary Status"}
                  </Text>
                  <View style={editStyles.pickerWrap}>
                    <Picker
                      selectedValue={primaryStatus ?? ''}
                      onValueChange={(v) => setPrimaryStatus!(v === '' ? null : String(v))}
                      style={editStyles.picker}
                    >
                      <Picker.Item label={lang === "he" ? "— ללא —" : "— none —"} value="" />
                      {statusOptions.primary.map((o) => (
                        <Picker.Item key={o.key} label={lang === "he" ? o.labelHe : o.labelEn} value={o.key} />
                      ))}
                    </Picker>
                  </View>
                </>
              )}

              {showSecondaryStatus && (
                <>
                  <Text style={editStyles.hint}>
                    {lang === "he" ? "סטטוס משני" : "Secondary Status"}
                  </Text>
                  <View style={editStyles.pickerWrap}>
                    <Picker
                      selectedValue={secondaryStatus ?? ''}
                      onValueChange={(v) => setSecondaryStatus!(v === '' ? null : String(v))}
                      style={editStyles.picker}
                    >
                      <Picker.Item label={lang === "he" ? "— ללא —" : "— none —"} value="" />
                      {statusOptions.secondary.map((o) => (
                        <Picker.Item key={o.key} label={lang === "he" ? o.labelHe : o.labelEn} value={o.key} />
                      ))}
                    </Picker>
                  </View>
                </>
              )}
            </>
          )}

          {/* ── Granular Permissions (system_admin only) ── */}
          {showPermissions && (
            <Pressable
              style={[editStyles.additionalRoleBtn, { marginTop: 16, justifyContent: 'space-between' }]}
              onPress={() => setPermissionsModalVisible(true)}
              accessibilityRole="button"
            >
              <Text style={editStyles.additionalRoleText}>
                🔐 {lang === "he" ? "הרשאות מפורטות" : "Granular Permissions"}
              </Text>
              <Text style={editStyles.clearAllText}>
                {(permissionRules ?? []).length > 0
                  ? (lang === "he" ? `${permissionRules!.length} כללים ›` : `${permissionRules!.length} rules ›`)
                  : '›'}
              </Text>
            </Pressable>
          )}

          {showTwoFactorExempt && (
            <View style={[editStyles.additionalRoleBtn, { marginTop: 12, justifyContent: 'space-between', alignItems: 'center' }]}>
              <View style={{ flex: 1, marginEnd: 12 }}>
                <Text style={editStyles.additionalRoleText}>
                  🚫 {lang === 'he' ? 'פטור מחובת אימות דו-שלבי (2FA)' : 'Exempt from 2FA enforcement'}
                </Text>
                <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 2 }}>
                  {lang === 'he'
                    ? 'המשתמש לא יחסם גם אם המערכת מחייבת 2FA לכולם. ניתן לבטל בכל עת.'
                    : "This user won't be blocked even while system-wide 2FA enforcement is active. Reversible any time."}
                </Text>
              </View>
              <Switch value={!!twoFactorExempt} onValueChange={setTwoFactorExempt} />
            </View>
          )}

          {/* ── Coordinator Scope / Subject Responsibility — coordinator or
                administrative coordinator; same underlying field either way,
                just a role-appropriate label. ── */}
          {showCoordinatorScopes && (
            <Pressable
              style={[editStyles.additionalRoleBtn, { marginTop: 12, justifyContent: 'space-between' }]}
              onPress={() => setScopesModalVisible(true)}
              accessibilityRole="button"
            >
              <Text style={editStyles.additionalRoleText}>
                📋{' '}
                {role === 'administrative_secretary' || roles.includes('administrative_secretary')
                  ? lang === 'he' ? 'תחום אחריות (רכזת)' : 'Subject Responsibility'
                  : lang === "he" ? "היקף אחריות רכז" : "Coordinator Scope"}
              </Text>
              <Text style={editStyles.clearAllText}>
                {(coordinatorScopes ?? []).length > 0
                  ? (lang === "he" ? `${coordinatorScopes!.length} תחומים ›` : `${coordinatorScopes!.length} scopes ›`)
                  : '›'}
              </Text>
            </Pressable>
          )}

          {/* ── Additional Roles, pushed down here for a student-only
                account (see additionalRolesSection) ── */}
          {isOnlyStudent && (
            <View style={{ marginTop: 16 }}>
              {additionalRolesSection}
            </View>
          )}

          {/* ── Save ── */}
          <Pressable style={[styles.submitBtn, { marginTop: 24 }]} onPress={onSave} accessibilityRole="button">
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.submitBtnText}>
                  {lang === "he" ? "שמור" : "Save"}
                </Text>
            }
          </Pressable>

        </ScrollView>

        {showPermissions && (
          <PermissionsEditorModal
            visible={permissionsModalVisible}
            onClose={() => setPermissionsModalVisible(false)}
            lang={lang}
            rules={permissionRules ?? []}
            onChange={setPermissionRules!}
            restrictedActions={restrictedActions}
          />
        )}

        {showCoordinatorScopes && (
          <CoordinatorScopesModal
            visible={scopesModalVisible}
            onClose={() => setScopesModalVisible(false)}
            lang={lang}
            scopes={coordinatorScopes ?? []}
            onChange={setCoordinatorScopes!}
          />
        )}
      </View>
    </Modal>
  );
}

const editStyles = EditUserModalExtraStyles;