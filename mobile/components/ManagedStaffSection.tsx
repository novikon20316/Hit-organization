// components/ManagedStaffSection.tsx
//
// Shared "Staff" tab body for faculty_admin/program_head/grad_school_head's
// own dashboards — a table + search, "+ New Staff", per-row Edit
// (role/faculty/permissions) and active-toggle. Reuses the exact same
// modals system_admin's own panel already has (components/modals/
// NewUserModal, EditUserModal — both now accept optional scope-narrowing
// props) and the same adminPanelStyles system_admin's panel already uses,
// rather than forking a parallel set of components/styles. See
// server/src/config/permissionScopes.ts's DELEGATE_ADMIN_ROLES for the
// three roles this powers, and server/src/controllers/adminController.ts's
// createAdminUser/updateUserRoleAdmin for the matching server-side scope
// enforcement.

import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, Switch, Alert } from 'react-native';
import { apiClient } from '../src/api/apiClient';
import { ROLE_LABELS } from '../constants';
import { FACULTY_COLORS } from './shared';
import { facultyLabel, type FacultyId } from './i18n';
import { adminPanelStyles } from '../constants/styles';
import DataTable, { Cell } from './ui/DataTable';
import NewUserModal from './modals/NewUserModal';
import EditUserModal from './modals/EditUserModal';
import { staffFacultyMajorLabel, type ScopeRule, type CoordinatorScope, type ActionType } from '../constants/permissions';
import { nameMatches, contactMatches } from '@/utils/personName';

export interface ManagedStaffScope {
  selectableRoles: string[];
  /** Omit for grad_school_head — cross-faculty, so staff can be created in
   *  (and edited into) any faculty. Set for faculty_admin/program_head. */
  lockedFacultyId?: string;
  restrictedActions?: ActionType[];
}

export interface ManagedStaffRecord {
  id: string;
  displayName: string;
  email: string;
  role: string;
  roles?: string[];
  facultyId: string;
  isActive: boolean;
  assignedMajors?: string[];
  permissionRules?: ScopeRule[];
  coordinatorScopes?: CoordinatorScope[];
  primaryStatus?: string | null;
  secondaryStatus?: string | null;
}

interface Props {
  staff: ManagedStaffRecord[];
  onRefresh: () => void;
  scope: ManagedStaffScope;
  lang: 'he' | 'en';
  isRtl: boolean;
}

const s = adminPanelStyles;

export default function ManagedStaffSection({ staff, onRefresh, scope, lang, isRtl }: Props) {
  const [search, setSearch] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // ── New staff ──────────────────────────────────────────────────────────
  const [showNew, setShowNew] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPhone, setNewUserPhone] = useState('');
  const [newUserRole, setNewUserRole] = useState(scope.selectableRoles[0] ?? 'coordinator');
  const [newUserFaculty, setNewUserFaculty] = useState(scope.lockedFacultyId ?? '');
  const [newUserAssignedMajors, setNewUserAssignedMajors] = useState<string[]>([]);
  const [newUserTempPassword, setNewUserTempPassword] = useState('');
  const [creating, setCreating] = useState(false);

  const resetNewUserForm = () => {
    setNewUserName('');
    setNewUserEmail('');
    setNewUserPhone('');
    setNewUserRole(scope.selectableRoles[0] ?? 'coordinator');
    setNewUserFaculty(scope.lockedFacultyId ?? '');
    setNewUserAssignedMajors([]);
    setNewUserTempPassword('');
  };

  const handleCreate = async () => {
    if (!newUserName.trim() || !newUserEmail.trim()) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', lang === 'he' ? 'יש למלא שם ואימייל' : 'Name and email are required');
      return;
    }
    setCreating(true);
    try {
      await apiClient.post('/api/admin/users/create', {
        displayName: newUserName.trim(),
        email: newUserEmail.trim().toLowerCase(),
        phoneNumber: newUserPhone.trim() || null,
        role: newUserRole,
        facultyId: scope.lockedFacultyId ?? newUserFaculty,
        assignedMajors: newUserAssignedMajors,
        tempPassword: newUserTempPassword.trim() || undefined,
      });
      setShowNew(false);
      resetNewUserForm();
      onRefresh();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.response?.data?.message || e.message || (lang === 'he' ? 'יצירת המשתמש נכשלה' : 'Failed to create user'));
    } finally {
      setCreating(false);
    }
  };

  // ── Edit staff ─────────────────────────────────────────────────────────
  const [editUser, setEditUser] = useState<ManagedStaffRecord | null>(null);
  const [editRole, setEditRole] = useState('');
  const [editRoles, setEditRoles] = useState<string[]>([]);
  const [editFaculty, setEditFaculty] = useState('');
  const [editAssignedMajors, setEditAssignedMajors] = useState<string[]>([]);
  const [editPermissionRules, setEditPermissionRules] = useState<ScopeRule[]>([]);
  const [editCoordinatorScopes, setEditCoordinatorScopes] = useState<CoordinatorScope[]>([]);
  const [editPrimaryStatus, setEditPrimaryStatus] = useState<string | null>(null);
  const [editSecondaryStatus, setEditSecondaryStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const openEdit = (u: ManagedStaffRecord) => {
    setEditUser(u);
    setEditRole(u.role);
    setEditRoles(u.roles?.length ? u.roles : [u.role]);
    setEditFaculty(u.facultyId);
    setEditAssignedMajors(u.assignedMajors ?? []);
    setEditPermissionRules(u.permissionRules ?? []);
    setEditCoordinatorScopes(u.coordinatorScopes ?? []);
    setEditPrimaryStatus(u.primaryStatus ?? null);
    setEditSecondaryStatus(u.secondaryStatus ?? null);
  };

  const handleSaveEdit = async () => {
    if (!editUser) return;
    setSaving(true);
    try {
      await apiClient.post(`/api/admin/users/${editUser.id}/role-update`, {
        role: editRole,
        roles: editRoles,
        facultyId: scope.lockedFacultyId ?? editFaculty,
        assignedMajors: editAssignedMajors,
        permissionRules: editPermissionRules,
        coordinatorScopes: editCoordinatorScopes,
      });
      if (editRole === 'student' || editRoles.includes('student')) {
        await apiClient.post(`/api/admin/users/${editUser.id}/status`, {
          primaryStatus: editPrimaryStatus,
          secondaryStatus: editSecondaryStatus,
        });
      }
      setEditUser(null);
      onRefresh();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.response?.data?.message || e.message || (lang === 'he' ? 'העדכון נכשל' : 'Update failed'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u: ManagedStaffRecord) => {
    setTogglingId(u.id);
    try {
      await apiClient.post(`/api/admin/users/${u.id}/toggle-active`, { isActive: !u.isActive });
      onRefresh();
    } catch (e: any) {
      Alert.alert(lang === 'he' ? 'שגיאה' : 'Error', e.response?.data?.message || e.message || (lang === 'he' ? 'הפעולה נכשלה' : 'Action failed'));
    } finally {
      setTogglingId(null);
    }
  };

  // Always includes the target's current role even if it's outside the
  // delegate's manageable set (e.g. opening this on a student whose only
  // actual reason to be here is the primary/secondary status fields) —
  // never silently offer every role to a delegate.
  const editRoleLabels: Record<string, Record<string, string>> = editUser
    ? Object.fromEntries(Object.entries(ROLE_LABELS).filter(([r]) => r === editUser.role || scope.selectableRoles.includes(r)))
    : {};

  const filtered = staff.filter((u) => {
    const q = search.trim().toLowerCase();
    return !q || nameMatches(u.displayName, q) || contactMatches(q, u.email);
  });

  // Same reasoning as StudentsListSection.tsx: this list has no scrolling
  // viewport of its own (nested in the dashboard's outer ScrollView), so cap
  // the rendered slice instead of mounting every staff card up front.
  const PAGE_SIZE = 30;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [search]);
  const visible = filtered.slice(0, visibleCount);

  return (
    <View>
      <View style={s.searchBox}>
        <TextInput accessibilityLabel={lang === 'he' ? 'חפש איש סגל...' : 'Search staff...'}
          placeholder={lang === 'he' ? 'חפש איש סגל...' : 'Search staff...'}
          value={search}
          onChangeText={setSearch}
          style={s.searchInput}
        />
      </View>

      <Pressable style={[s.submitBtn, { marginBottom: 12 }]} onPress={() => setShowNew(true)} accessibilityRole="button">
        <Text style={s.submitBtnText}>+ {lang === 'he' ? 'איש סגל חדש' : 'New Staff'}</Text>
      </Pressable>

      <ScrollView>
        <DataTable<ManagedStaffRecord>
          isRtl={isRtl}
          rows={visible}
          keyOf={(u) => u.id}
          columns={[
            { key: 'name', title: lang === 'he' ? 'שם' : 'Name', width: 140, render: (u) => <Cell isRtl={isRtl} bold>{u.displayName}</Cell> },
            { key: 'email', title: lang === 'he' ? 'אימייל' : 'Email', width: 190, render: (u) => <Cell isRtl={isRtl} muted>{u.email}</Cell> },
            {
              key: 'role', title: lang === 'he' ? 'תפקיד' : 'Role', width: 150,
              render: (u) => (
                <Cell isRtl={isRtl}>
                  {[...new Set([u.role, ...(u.roles ?? [])].filter(Boolean))]
                    .map((r) => (ROLE_LABELS as Record<string, { he: string; en: string }>)[r]?.[lang] ?? r).join(', ')}
                </Cell>
              ),
            },
            {
              key: 'faculty', title: lang === 'he' ? 'פקולטה / חוג' : 'Faculty / Major', width: 150,
              render: (u) => (
                <Cell isRtl={isRtl} muted>
                  {u.role !== 'system_admin' ? staffFacultyMajorLabel(u.facultyId, u.assignedMajors, lang, (id) => facultyLabel(id as FacultyId, lang)) : '—'}
                </Cell>
              ),
            },
            {
              key: 'active', title: lang === 'he' ? 'פעיל' : 'Active', width: 70,
              render: (u) => (
                <Switch
                  value={u.isActive}
                  onValueChange={() => handleToggleActive(u)}
                  disabled={togglingId === u.id}
                  accessibilityLabel={`${lang === 'he' ? 'פעיל' : 'Active'}: ${u.displayName}`}
                />
              ),
            },
            {
              key: 'edit', title: '', width: 80,
              render: (u) => (
                <Pressable onPress={() => openEdit(u)} accessibilityRole="button" accessibilityLabel={`${lang === 'he' ? 'ערוך' : 'Edit'}: ${u.displayName}`}
                  style={{ borderWidth: 1, borderColor: '#D0DEFF', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, alignItems: 'center' }}>
                  <Text style={{ fontSize: 12, color: '#2E86FF', fontWeight: '600' }}>✏️ {lang === 'he' ? 'ערוך' : 'Edit'}</Text>
                </Pressable>
              ),
            },
          ]}
        />
        {filtered.length === 0 && <Text style={s.projectMeta}>{lang === 'he' ? 'לא נמצא סגל' : 'No staff found'}</Text>}
        {filtered.length > visibleCount && (
          <Pressable
            onPress={() => setVisibleCount((c) => c + PAGE_SIZE)}
            style={{ paddingVertical: 12, alignItems: 'center' }}
            accessibilityRole="button"
          >
            <Text style={{ color: '#2E86FF', fontWeight: '600', fontSize: 13 }}>
              {lang === 'he'
                ? `טען עוד (${filtered.length - visibleCount} נוספים)`
                : `Load more (${filtered.length - visibleCount} more)`}
            </Text>
          </Pressable>
        )}
      </ScrollView>

      <NewUserModal
        visible={showNew}
        lang={lang}
        isRtl={isRtl}
        styles={s}
        newUserName={newUserName}
        newUserEmail={newUserEmail}
        newUserPhone={newUserPhone}
        newUserRole={newUserRole}
        newUserFaculty={newUserFaculty}
        newUserDegree=""
        newUserYear="1"
        newUserMajor=""
        newUserStudentId=""
        newUserTempPassword={newUserTempPassword}
        newUserAssignedMajors={newUserAssignedMajors}
        setVisible={(v) => { setShowNew(v); if (!v) resetNewUserForm(); }}
        setNewUserName={setNewUserName}
        setNewUserEmail={setNewUserEmail}
        setNewUserPhone={setNewUserPhone}
        setNewUserRole={setNewUserRole}
        setNewUserFaculty={setNewUserFaculty}
        setNewUserDegree={() => {}}
        setNewUserYear={() => {}}
        setNewUserMajor={() => {}}
        setNewUserStudentId={() => {}}
        setNewUserTempPassword={setNewUserTempPassword}
        setNewUserAssignedMajors={setNewUserAssignedMajors}
        onCreate={handleCreate}
        creating={creating}
        selectableRoles={scope.selectableRoles}
        lockedFacultyId={scope.lockedFacultyId}
      />

      {editUser && (
        <EditUserModal
          visible={!!editUser}
          setVisible={(v) => { if (!v) setEditUser(null); }}
          lang={lang}
          role={editRole}
          setRole={setEditRole}
          roles={editRoles}
          setRoles={setEditRoles}
          faculty={editFaculty}
          setFaculty={setEditFaculty}
          roleLabels={editRoleLabels}
          facultyColors={FACULTY_COLORS}
          onSave={handleSaveEdit}
          saving={saving}
          permissionRules={editPermissionRules}
          setPermissionRules={setEditPermissionRules}
          coordinatorScopes={editCoordinatorScopes}
          setCoordinatorScopes={setEditCoordinatorScopes}
          assignedMajors={editAssignedMajors}
          setAssignedMajors={setEditAssignedMajors}
          primaryStatus={editPrimaryStatus}
          setPrimaryStatus={setEditPrimaryStatus}
          secondaryStatus={editSecondaryStatus}
          setSecondaryStatus={setEditSecondaryStatus}
          lockedFacultyId={scope.lockedFacultyId}
          restrictedActions={scope.restrictedActions}
          styles={s}
        />
      )}
    </View>
  );
}
