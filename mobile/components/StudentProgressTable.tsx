// components/StudentProgressTable.tsx
// The student table on the landing screen of the graduate school head and the
// administrative coordinator — the same table for both, over the same server
// rows (GET /api/project-coordinator/student-table). Tap a header to sort; the
// "Filter by" chips filter by that column's values (the same window as in
// Reports). Mirrors web's components/students/StudentProgressTable.tsx.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { apiClient } from '../src/api/apiClient';
import { ap } from '../constants/theme';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { compareByLastName, contactMatches, nameMatches } from '../utils/personName';
import { facultyLabel, type FacultyId, type Lang } from './i18n';
import ColumnFilterModal from './reports/ColumnFilterModal';
import {
  cellText, visibleRows, type ColumnFilters, type ReportColumn, type ReportRow, type ReportSort,
} from './reports/reportTable';
import DataTable, { Cell } from './ui/DataTable';

type StudentTableStatus = 'active' | 'stuck' | 'overdue' | 'completed' | 'no_project' | 'applied' | 'left';

/** One student (server services/studentTable.ts). */
export interface StudentTableRow {
  /** Null only for a project with no student enrolled. */
  studentId: string | null;
  studentName: string;
  email: string;
  projectId: string | null;
  projectTitleHe: string | null;
  projectTitleEn: string | null;
  facultyId: string;
  degreeType: string | null;
  track: 'thesis' | 'project' | null;
  supervisorId: string | null;
  supervisorName: string | null;
  milestoneHe: string | null;
  milestoneEn: string | null;
  milestoneOrder: number | null;
  daysInStage: number | null;
  daysInProject: number | null;
  status: StudentTableStatus[];
}

export type StatusFilter = 'all' | 'active' | 'stuck' | 'overdue' | 'completed' | 'no_project';
const STATUS_FILTERS: StatusFilter[] = ['all', 'active', 'stuck', 'overdue', 'completed', 'no_project'];
const STATUS_FILTER_LABEL: Record<StatusFilter, { he: string; en: string }> = {
  all: { he: 'סה"כ', en: 'Total' },
  active: { he: 'פעילים', en: 'Active' },
  stuck: { he: 'תקועים', en: 'Stuck' },
  overdue: { he: 'באיחור', en: 'Overdue' },
  completed: { he: 'סיימו', en: 'Done' },
  no_project: { he: 'ללא פרויקט', en: 'No project' },
};
const STATUS_COLOR: Partial<Record<StatusFilter, string>> = {
  active: '#2E86FF', stuck: '#EF4444', overdue: '#B45309', completed: '#0B8A5F',
};
const countStatus = (rows: StudentTableRow[], status: StatusFilter) =>
  status === 'all' ? rows.length : rows.filter((r) => r.status.includes(status)).length;

const STATUS_LABEL: Record<StudentTableStatus, { he: string; en: string }> = {
  active: { he: 'פעיל', en: 'Active' },
  stuck: { he: 'תקוע', en: 'Stuck' },
  overdue: { he: 'באיחור', en: 'Overdue' },
  completed: { he: 'הסתיים', en: 'Completed' },
  no_project: { he: 'ללא פרויקט', en: 'No project' },
  applied: { he: 'הגיש/ה בקשה', en: 'Applied' },
  left: { he: 'פרש/ה או הפסיק/ה לימודים', en: 'Withdrew or stopped studies' },
};

const NO_GROUP = { he: '', en: '' };
const both = (he: string, en: string) => ({ he: [he], en: [en] });
const COLUMNS: (ReportColumn & { width: number })[] = [
  { key: 'studentName', width: 150, he: 'שם הסטודנט', en: 'Student', type: 'text', group: NO_GROUP },
  { key: 'facultyId', width: 120, he: 'פקולטה', en: 'Faculty', type: 'text', group: NO_GROUP },
  { key: 'degreeType', width: 80, he: 'תואר', en: 'Degree', type: 'text', group: NO_GROUP, labels: { bachelors: { he: 'ראשון', en: "Bachelor's" }, masters: { he: 'שני', en: "Master's" } } },
  { key: 'track', width: 105, he: 'פרויקט/תזה', en: 'Project/Thesis', type: 'text', group: NO_GROUP, labels: { thesis: { he: 'Thesis', en: 'Thesis' }, project: { he: 'Final project', en: 'Final project' } } },
  { key: 'projectTitle', width: 190, he: 'נושא', en: 'Topic', type: 'text', group: NO_GROUP, sources: both('projectTitleHe', 'projectTitleEn') },
  { key: 'supervisorName', width: 125, he: 'מנחה', en: 'Supervisor', type: 'text', group: NO_GROUP },
  { key: 'milestone', width: 130, he: 'שלב נוכחי', en: 'Current stage', type: 'text', group: NO_GROUP, sources: both('milestoneHe', 'milestoneEn'), sortBy: 'milestoneOrder' },
  { key: 'status', width: 120, he: 'מצב', en: 'Status', type: 'list', group: NO_GROUP, labels: STATUS_LABEL },
  { key: 'daysInStage', width: 100, he: 'ימים בשלב', en: 'Days in stage', type: 'number', group: NO_GROUP },
  { key: 'daysInProject', width: 120, he: 'ימים בתזה/פרויקט', en: 'Days in thesis/project', type: 'number', group: NO_GROUP },
];
// Shown only when the list really mixes them (one faculty = no faculty column).
const ONLY_WHEN_MIXED = ['facultyId', 'degreeType'];

/** The rows for the role the viewer is acting in; refreshed by live events. */
export function useStudentTable(role: 'grad_school_head' | 'administrative_secretary', enabled: boolean) {
  const [rows, setRows] = useState<StudentTableRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const call = ++latest.current;
    try {
      const res = await apiClient.get('/api/project-coordinator/student-table', { params: { role } });
      if (call !== latest.current) return;
      setRows(res.data?.students ?? []);
      setFailed(false);
    } catch {
      if (call === latest.current) setFailed(true);
    }
  }, [enabled, role]);

  useEffect(() => { reload(); }, [reload]);
  useLiveRefresh(reload);
  return { rows, failed, reload };
}

/** Students per faculty and state; tapping a number narrows the table below. */
export function FacultyCountsTable({ rows, lang, selected, onSelect }: {
  rows: StudentTableRow[];
  lang: Lang;
  selected: string | null;
  onSelect: (facultyId: string, status: StatusFilter) => void;
}) {
  const isRtl = lang === 'he';
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'faculty', dir: 'asc' });
  const nameOf = (id: string) => facultyLabel(id as FacultyId, lang);
  const sign = sort.dir === 'asc' ? 1 : -1;
  const faculties = [...new Set(rows.map((r) => r.facultyId))]
    .map((id) => ({ id, rows: rows.filter((r) => r.facultyId === id) }))
    .sort((a, b) => (sort.key === 'faculty' ? 0 : sign * (countStatus(a.rows, sort.key as StatusFilter) - countStatus(b.rows, sort.key as StatusFilter)))
      || (sort.key === 'faculty' ? sign : 1) * nameOf(a.id).localeCompare(nameOf(b.id), lang));

  return (
    <DataTable<(typeof faculties)[number]>
      isRtl={isRtl}
      rows={faculties}
      keyOf={(f) => f.id}
      isRowSelected={(f) => f.id === selected}
      emptyText={isRtl ? 'אין נתוני פקולטות' : 'No faculty data'}
      // Numbers open largest first, names from the start of the alphabet.
      sort={{ ...sort, onPress: (key) => setSort((p) => ({ key, dir: p.key === key ? (p.dir === 'asc' ? 'desc' : 'asc') : key === 'faculty' ? 'asc' : 'desc' })) }}
      columns={[
        {
          key: 'faculty', title: isRtl ? 'פקולטה' : 'Faculty', width: 150, sortable: true,
          render: (f) => (
            <Pressable onPress={() => onSelect(f.id, 'all')} accessibilityRole="link" hitSlop={6}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: ap.primary, textAlign: isRtl ? 'right' : 'left' }}>{nameOf(f.id)}</Text>
            </Pressable>
          ),
        },
        ...STATUS_FILTERS.map((c) => ({
          key: c, title: STATUS_FILTER_LABEL[c][lang], width: c === 'no_project' ? 105 : 85, sortable: true,
          render: (f: (typeof faculties)[number]) => {
            const value = countStatus(f.rows, c);
            return (
              <Pressable onPress={() => onSelect(f.id, c)} accessibilityRole="button" accessibilityLabel={`${nameOf(f.id)}, ${STATUS_FILTER_LABEL[c][lang]}: ${value}`} hitSlop={6}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: STATUS_COLOR[c] ?? '#111', textAlign: isRtl ? 'right' : 'left' }}>{value}</Text>
              </Pressable>
            );
          },
        })),
      ]}
    />
  );
}

export default function StudentProgressTable({ rows, lang, status, onStatusChange, onOpenStudent, onOpenProject }: {
  rows: StudentTableRow[];
  lang: Lang;
  status: StatusFilter;
  onStatusChange: (status: StatusFilter) => void;
  onOpenStudent: (studentId: string) => void;
  /** Makes the topic open the project's record. */
  onOpenProject?: (projectId: string) => void;
}) {
  const isRtl = lang === 'he';
  const row = isRtl ? 'row-reverse' : 'row';
  const align = isRtl ? 'right' : 'left';
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<ColumnFilters>({});
  // Null = the default order: last name, or longest waiting first in the
  // stuck and overdue lists.
  const [sort, setSort] = useState<ReportSort | null>(null);
  const [filtering, setFiltering] = useState<ReportColumn | null>(null);

  const columns = useMemo(() => COLUMNS
    .filter((c) => !ONLY_WHEN_MIXED.includes(c.key) || filters[c.key] || new Set(rows.map((r) => r[c.key as 'facultyId' | 'degreeType'])).size > 1)
    .map((c) => (c.key !== 'facultyId' ? c : {
      ...c,
      labels: Object.fromEntries([...new Set(rows.map((r) => r.facultyId))]
        .map((id) => [id, { he: facultyLabel(id as FacultyId, 'he'), en: facultyLabel(id as FacultyId, 'en') }])),
    })), [rows, filters]);

  const defaultKey = status === 'stuck' || status === 'overdue' ? 'daysInStage' : 'studentName';
  const sortKey = sort?.key ?? defaultKey;
  const sortDir = sort?.dir ?? (defaultKey === 'daysInStage' ? 'desc' : 'asc');

  const shown = useMemo(() => {
    const q = search.trim();
    const byName = (sign: number) => (a: StudentTableRow, b: StudentTableRow) =>
      // A project with no student goes last either way.
      Number(!a.studentName) - Number(!b.studentName) || sign * compareByLastName(a.studentName, b.studentName);
    const found = rows
      .filter((r) => status === 'all' || r.status.includes(status))
      .filter((r) => !q || nameMatches(r.studentName, q) || contactMatches(q, r.email) || nameMatches(r.supervisorName, q)
        || nameMatches(r.projectTitleHe, q) || nameMatches(r.projectTitleEn, q))
      .sort(byName(sortKey === 'studentName' && sortDir === 'desc' ? -1 : 1));
    return visibleRows(
      found as unknown as ReportRow[], columns,
      { search: '', filters, sort: sortKey === 'studentName' ? null : { key: sortKey, dir: sortDir } }, lang,
    ) as unknown as StudentTableRow[];
  }, [rows, columns, search, status, filters, sortKey, sortDir, lang]);

  const chip = (on: boolean) => ({
    borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6,
    borderColor: on ? ap.primary : ap.outlineVariant, backgroundColor: on ? ap.primary : 'transparent',
  });
  const chipText = (on: boolean) => ({ fontSize: 12, fontWeight: '600' as const, color: on ? '#fff' : ap.onSurface });
  const placeholder = isRtl ? 'חיפוש סטודנט, מנחה או נושא...' : 'Search student, supervisor or topic...';

  const renderCell = (c: ReportColumn, r: StudentTableRow) => {
    const text = cellText(c, r as unknown as ReportRow, lang);
    if (c.key === 'studentName') {
      return r.studentId
        ? <Text style={{ fontSize: 12, fontWeight: '700', color: ap.primary, textAlign: align }}>{r.studentName || '—'}</Text>
        : <Cell isRtl={isRtl} muted>{isRtl ? 'אין סטודנטים רשומים' : 'No enrolled students'}</Cell>;
    }
    if (c.key === 'projectTitle' && onOpenProject && r.projectId) {
      return (
        <Pressable onPress={() => onOpenProject(r.projectId!)} accessibilityRole="link" hitSlop={4}>
          <Text style={{ fontSize: 12, color: '#111', textDecorationLine: 'underline', textAlign: align }}>{text}</Text>
        </Pressable>
      );
    }
    if (c.key === 'status') {
      // "Active" says nothing next to stuck or overdue.
      const shownStatuses = r.status.length > 1 ? r.status.filter((x) => x !== 'active') : r.status;
      return <Cell isRtl={isRtl}>{shownStatuses.map((x) => STATUS_LABEL[x][lang]).join(' · ') || '—'}</Cell>;
    }
    return <Cell isRtl={isRtl} muted={c.type !== 'number'}>{text}</Cell>;
  };

  return (
    <View>
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={ap.onSurfaceVariant}
        value={search}
        onChangeText={setSearch}
        textAlign={align}
        style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, color: '#111', backgroundColor: '#fff', marginBottom: 10 }}
      />
      <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
        {STATUS_FILTERS.map((x) => (
          <Pressable key={x} onPress={() => onStatusChange(x)} style={chip(status === x)} accessibilityRole="button" accessibilityState={{ selected: status === x }}>
            <Text style={chipText(status === x)}>{STATUS_FILTER_LABEL[x][lang]} · {countStatus(rows, x)}</Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: row, flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 10 }}>
        <Text style={{ fontSize: 12, fontWeight: '700', color: ap.onSurface }}>{isRtl ? 'סינון לפי:' : 'Filter by:'}</Text>
        {columns.map((c) => (
          <Pressable
            key={c.key}
            onPress={() => setFiltering(c)}
            style={chip(!!filters[c.key])}
            accessibilityRole="button"
            accessibilityState={{ selected: !!filters[c.key] }}
            accessibilityLabel={isRtl ? `סינון: ${c.he}` : `Filter: ${c.en}`}
          >
            <Text style={chipText(!!filters[c.key])}>{c[lang]}</Text>
          </Pressable>
        ))}
        {Object.keys(filters).length > 0 && (
          <Pressable onPress={() => setFilters({})} accessibilityRole="button" hitSlop={6}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: ap.primary }}>{isRtl ? 'נקה סינון' : 'Clear filters'}</Text>
          </Pressable>
        )}
      </View>
      <Text style={{ fontSize: 12, color: ap.onSurfaceVariant, textAlign: align, marginBottom: 6 }}>
        {isRtl ? `מוצגים ${shown.length} מתוך ${rows.length}` : `Showing ${shown.length} of ${rows.length}`}
      </Text>
      <DataTable<StudentTableRow>
        isRtl={isRtl}
        rows={shown}
        keyOf={(r) => `${r.projectId ?? ''}:${r.studentId ?? ''}`}
        onRowPress={(r) => { if (r.studentId) onOpenStudent(r.studentId); else if (r.projectId) onOpenProject?.(r.projectId); }}
        emptyText={isRtl ? '📭 אין סטודנטים שמתאימים לסינון' : '📭 No students match the filters'}
        sort={{ key: sortKey, dir: sortDir, onPress: (key) => setSort({ key, dir: sortKey === key && sortDir === 'asc' ? 'desc' : 'asc' }) }}
        columns={columns.map((c) => ({ key: c.key, title: c[lang], width: c.width, sortable: true, render: (r: StudentTableRow) => renderCell(c, r) }))}
      />
      {filtering && (
        <ColumnFilterModal
          key={filtering.key}
          lang={lang}
          column={filtering}
          rows={rows as unknown as ReportRow[]}
          current={filters[filtering.key]}
          onApply={(filter) => {
            setFilters((prev) => {
              const next = { ...prev };
              if (filter) next[filtering.key] = filter; else delete next[filtering.key];
              return next;
            });
            setFiltering(null);
          }}
          onClose={() => setFiltering(null)}
        />
      )}
    </View>
  );
}
