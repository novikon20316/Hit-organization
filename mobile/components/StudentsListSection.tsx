// components/StudentsListSection.tsx
//
// "Students List" tab body for faculty_admin and grad_school_head — mirrors
// components/ManagedStaffSection.tsx's shell (search + card list) but
// self-fetches from GET /api/admin/students-list (see
// server/src/controllers/studentsListController.ts for the server-side
// scoping: faculty_admin sees every student in their faculty regardless of
// major/degree, grad_school_head sees masters students only, narrowed to
// whichever majors their coordinatorScopes name, or the whole faculty if
// none are set). Read-only for faculty_admin; grad_school_head additionally
// gets Add/Delete Student (`canManageStudents`) — reuses components/modals/
// AddStudentModal + DeleteStudentButton, scoped server-side by
// scopeAuthorization.ts's isStudentWithinStaffScope, the same predicate this
// roster is filtered by.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, ScrollView, ActivityIndicator, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { apiClient } from '../src/api/apiClient';
import DataTable, { Cell } from './ui/DataTable';
import { useUsersLiveRefresh } from '../hooks/useUsersLiveRefresh';
import { facultyLabel, type FacultyId } from './i18n';
import { majorsForFaculty } from '../constants/permissions';
import { adminPanelStyles } from '../constants/styles';
import { getDegreeTypeAccent, getTrackAccent } from './shared';
import AddStudentModal from './modals/AddStudentModal';
import DeleteStudentButton from './DeleteStudentButton';
import { lastNameSortKey } from '../utils/personName';

interface StudentRecord {
  id: string;
  displayName: string;
  email: string;
  studentId: string;
  facultyId: string;
  degreeType: 'bachelors' | 'masters' | null;
  major: string | null;
  yearOfStudy: number | null;
  track: 'thesis' | 'project' | null;
  hasActiveProject: boolean;
  isActive: boolean;
  /** When the student started (server reports.ts's studentStart) — ISO. */
  startDate?: string | null;
  /** Counted from startDate when yearOfStudy isn't stored. */
  derivedYearOfStudy?: number | null;
}

// Sorting — by default start year (oldest first), then name, as the grad
// school head asked. Tapping a table header sorts by it; again reverses.
type SortKey = 'start' | 'name' | 'sid' | 'email' | 'major' | 'track' | 'year' | 'active';
const startYearOf = (u: StudentRecord): number | null => (u.startDate ? new Date(u.startDate).getFullYear() : null);
function sortValue(u: StudentRecord, key: SortKey): string | number | null {
  switch (key) {
    case 'start': return startYearOf(u);
    case 'name': return u.displayName ? lastNameSortKey(u.displayName) : null;
    case 'sid': return u.studentId || null;
    case 'email': return u.email || null;
    case 'major': return u.major;
    case 'track': return u.track;
    case 'year': return u.yearOfStudy ?? u.derivedYearOfStudy ?? null;
    case 'active': return u.hasActiveProject ? 1 : 0;
  }
}
function compareValues(a: string | number | null, b: string | number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // empty values last either way
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'he', { numeric: true, sensitivity: 'base' });
}
function sortStudents(list: StudentRecord[], key: SortKey, dir: 'asc' | 'desc'): StudentRecord[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    const c = va === null || vb === null ? compareValues(va, vb) : compareValues(va, vb) * sign;
    if (c !== 0) return c;
    if (key !== 'name') {
      const n = compareValues(a.displayName ? lastNameSortKey(a.displayName) : null, b.displayName ? lastNameSortKey(b.displayName) : null);
      if (n !== 0) return n;
    }
    return compareValues(startYearOf(a), startYearOf(b));
  });
}

interface Props {
  lang: 'he' | 'en';
  isRtl: boolean;
  /** Surfaces "+ Add Student" and a per-card "Delete student" action —
   *  grad_school_head, whose scope is enforced server-side the same way this
   *  section's own roster is already scoped (see server/src/services/
   *  scopeAuthorization.ts's isStudentWithinStaffScope). Omitted for
   *  faculty_admin, who also renders this section but doesn't get this
   *  feature per the current rollout. */
  canManageStudents?: boolean;
  /** 'table' shows one row per student instead of cards, and each name
   *  opens the shared student detail page (app/administrative_coordinator/
   *  students/[studentId].tsx) — grad_school_head asked for both. */
  layout?: 'cards' | 'table';
}

const s = adminPanelStyles;

function majorLabel(facultyId: string, major: string | null, lang: 'he' | 'en'): string | null {
  if (!major) return null;
  const match = majorsForFaculty(facultyId).find((m) => m.slug === major);
  return match?.label[lang] ?? major;
}

export default function StudentsListSection({ lang, isRtl, canManageStudents = false, layout = 'cards' }: Props) {
  const router = useRouter();
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const fetchStudents = useCallback((opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    return apiClient
      .get('/api/admin/students-list')
      .then((res: any) => setStudents(res.data?.students ?? []))
      .catch((e: unknown) => {
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchStudents();
  }, [fetchStudents]);

  // A student added/edited/removed anywhere — refresh in place.
  useUsersLiveRefresh(() => fetchStudents({ silent: true }));

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter(
      (u) =>
        !q ||
        u.displayName?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.studentId?.toLowerCase().includes(q)
    );
  }, [students, search]);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'start', dir: 'asc' });
  const sorted = useMemo(() => sortStudents(filtered, sort.key, sort.dir), [filtered, sort]);
  const onSort = (key: string) => setSort((prev) => (prev.key === key ? { key: key as SortKey, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key: key as SortKey, dir: 'asc' }));

  // This list sits inside the dashboard's own outer ScrollView (no scrolling
  // viewport of its own to virtualize against), so a faculty_admin's
  // whole-faculty roster — potentially hundreds of students, no major
  // restriction — would otherwise mount every card up front. Cap the
  // rendered slice instead, growing on "Load more"; reset on a new search so
  // a narrowed result set doesn't start pre-scrolled past a bunch of hidden
  // pagination it no longer needs.
  const PAGE_SIZE = 30;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [search]);
  const visible = sorted.slice(0, visibleCount);

  if (loading) {
    return (
      <View style={{ padding: 20 }}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  return (
    <View>
      <View style={s.searchBox}>
        <TextInput accessibilityLabel={lang === 'he' ? 'חפש סטודנט...' : 'Search students...'}
          placeholder={lang === 'he' ? 'חפש סטודנט...' : 'Search students...'}
          value={search}
          onChangeText={setSearch}
          style={s.searchInput}
        />
      </View>

      {canManageStudents && (
        <View style={{ marginBottom: 12 }}>
          <AddStudentModal
            lang={lang}
            isRtl={isRtl}
            // grad_school_head — the only role that reaches this prop today —
            // can only ever manage masters students (isStudentWithinStaffScope).
            lockedDegreeType="masters"
            onCreated={() => fetchStudents({ silent: true })}
          />
        </View>
      )}

      {layout === 'table' ? (
        <View>
          <DataTable<StudentRecord>
            isRtl={isRtl}
            rows={visible}
            keyOf={(u) => u.id}
            sort={{ ...sort, onPress: onSort }}
            onRowPress={(u) => router.push(`/administrative_coordinator/students/${u.id}` as any)}
            emptyText={lang === 'he' ? 'לא נמצאו סטודנטים' : 'No students found'}
            columns={[
              {
                key: 'name', title: lang === 'he' ? 'שם הסטודנט' : 'Student name', width: 150, sortable: true,
                render: (u) => (
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#2E86FF', textDecorationLine: 'underline', textAlign: isRtl ? 'right' : 'left' }}>{u.displayName}</Text>
                ),
              },
              { key: 'start', sortable: true, title: lang === 'he' ? 'שנת התחלה' : 'Start year', width: 80, render: (u) => <Cell isRtl={isRtl} muted>{startYearOf(u) ?? '—'}</Cell> },
              { key: 'sid', sortable: true, title: lang === 'he' ? 'מס׳ סטודנט' : 'Student no.', width: 100, render: (u) => <Cell isRtl={isRtl} muted>{u.studentId || '—'}</Cell> },
              { key: 'email', sortable: true, title: lang === 'he' ? 'אימייל' : 'Email', width: 190, render: (u) => <Cell isRtl={isRtl} muted>{u.email}</Cell> },
              { key: 'major', sortable: true, title: lang === 'he' ? 'חוג' : 'Major', width: 130, render: (u) => <Cell isRtl={isRtl} muted>{majorLabel(u.facultyId, u.major, lang) ?? facultyLabel(u.facultyId as FacultyId, lang)}</Cell> },
              { key: 'track', sortable: true, title: lang === 'he' ? 'מסלול' : 'Track', width: 80, render: (u) => <Cell isRtl={isRtl} muted>{getTrackAccent(u.track)?.label[lang] ?? '—'}</Cell> },
              { key: 'year', sortable: true, title: lang === 'he' ? 'שנה' : 'Year', width: 55, render: (u) => <Cell isRtl={isRtl} muted>{u.yearOfStudy ?? u.derivedYearOfStudy ?? '—'}</Cell> },
              { key: 'active', sortable: true, title: lang === 'he' ? 'פרויקט פעיל' : 'Active project', width: 90, render: (u) => <Cell isRtl={isRtl} muted>{u.hasActiveProject ? (lang === 'he' ? 'כן' : 'Yes') : (lang === 'he' ? 'לא' : 'No')}</Cell> },
              ...(canManageStudents ? [{
                key: 'delete', title: lang === 'he' ? 'פעולות' : 'Actions', width: 110,
                render: (u: StudentRecord) => (
                  <DeleteStudentButton
                    lang={lang}
                    studentId={u.id}
                    studentName={u.displayName}
                    onDeleted={() => fetchStudents({ silent: true })}
                    textStyle={{ fontSize: 12, fontWeight: '600', color: '#EF4444' }}
                  />
                ),
              }] : []),
            ]}
          />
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
        </View>
      ) : (
      <ScrollView>
        {visible.map((u) => (
          <View key={u.id} style={s.projectMilestoneCard}>
            <Text style={s.projectTitle}>{u.displayName}</Text>
            <Text style={s.projectMeta}>{u.email}</Text>
            <Text style={s.projectMeta}>
              {facultyLabel(u.facultyId as FacultyId, lang)}
              {majorLabel(u.facultyId, u.major, lang) ? ` · ${majorLabel(u.facultyId, u.major, lang)}` : ''}
              {u.yearOfStudy != null ? ` · ${lang === 'he' ? `שנה ${u.yearOfStudy}` : `Year ${u.yearOfStudy}`}` : ''}
            </Text>
            {(() => {
              // Degree type (bachelors/masters) + track (thesis/project) as
              // colored badges — a second color dimension alongside the
              // faculty/major line above, same palette as web's
              // StudentsListTab (see lib/facultyColors.ts there,
              // components/shared.tsx's DEGREE_TYPE_ACCENT/TRACK_ACCENT here).
              const degreeAccent = getDegreeTypeAccent(u.degreeType);
              const trackAccent = getTrackAccent(u.track);
              if (!degreeAccent && !trackAccent) return null;
              return (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  {degreeAccent && (
                    <View style={{ backgroundColor: degreeAccent.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                      <Text style={{ fontSize: 11, fontWeight: '600', color: degreeAccent.text }}>
                        🎓 {degreeAccent.label[lang]}
                      </Text>
                    </View>
                  )}
                  {trackAccent && (
                    <View style={{ backgroundColor: trackAccent.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                      <Text style={{ fontSize: 11, fontWeight: '600', color: trackAccent.text }}>
                        📘 {trackAccent.label[lang]}
                      </Text>
                    </View>
                  )}
                </View>
              );
            })()}
            {u.hasActiveProject && (
              <Text style={[s.projectMeta, { marginTop: 4 }]}>
                {lang === 'he' ? '✅ פרויקט פעיל' : '✅ Active project'}
              </Text>
            )}
            {canManageStudents && (
              <DeleteStudentButton
                lang={lang}
                studentId={u.id}
                studentName={u.displayName}
                onDeleted={() => fetchStudents({ silent: true })}
                style={{ marginTop: 8, alignSelf: isRtl ? 'flex-end' : 'flex-start' }}
                textStyle={{ fontSize: 12, fontWeight: '600', color: '#EF4444' }}
              />
            )}
          </View>
        ))}
        {filtered.length === 0 && (
          <Text style={s.projectMeta}>{lang === 'he' ? 'לא נמצאו סטודנטים' : 'No students found'}</Text>
        )}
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
      )}
    </View>
  );
}
