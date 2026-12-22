// components/StudentPersonalDetails.tsx
// A student's personal details. They are shown and edited in the students
// lists (StudentListDetails + StudentEditModal); the student's own page
// (app/administrative_coordinator/students/[studentId].tsx) shows
// PersonalDetailsCard only to staff who don't have that list. Mirrors web's
// PersonalDetailsCard.tsx, StudentEditModal.tsx and studentCells.ts.

import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '@/src/api/apiClient';
import { facultyLabel, type FacultyId } from '@/components/i18n';
import { HIT_FACULTIES } from '@/constants/faculties';
import { majorsForFaculty } from '@/constants/permissions';
import { specializationLabel, SPECIALIZATION_LABELS } from '@/constants/specialization';
import { profileFieldLabel } from '@/constants/profileFields';
import { confirmDiscard, confirmSave } from '@/utils/confirmChanges';
import { ap } from '@/constants/theme';
import { nameMatches, contactMatches } from '@/utils/personName';

export interface StudentPerson {
  id: string;
  name: string;
  displayNameHe?: string;
  displayNameEn?: string;
  studentIdNumber?: string;
  facultyId: string | null;
  major: string | null;
  degreeType: 'bachelors' | 'masters' | null;
  specialization?: string | null;
  specializationOptions?: string[];
  gender?: 'male' | 'female' | null;
  /** fall / spring / summer — the semester the studies started. */
  startSemester?: string | null;
  /** Nothing recorded — the default (fall) is shown. */
  startSemesterIsDefault?: boolean;
  email: string;
  phoneNumber: string | null;
  yearOfStudy: number | null;
}

/** The personal details on every students-report row. */
export interface StudentListPerson {
  id: string;
  name: string;
  studentIdNumber?: string;
  gender?: 'male' | 'female' | null;
  email?: string;
  phoneNumber?: string | null;
  /** null = not decided yet. */
  track?: 'project' | 'thesis' | null;
}

function trackText(track: 'project' | 'thesis' | null | undefined, lang: 'he' | 'en'): string {
  if (track === 'thesis') return lang === 'he' ? 'תזה' : 'Thesis';
  if (track === 'project') return lang === 'he' ? 'פרויקט' : 'Project';
  return lang === 'he' ? 'טרם הוחלט' : 'Not decided yet';
}

/** Whether a students-list search matches this student. */
export function studentMatchesSearch(row: StudentListPerson, search: string): boolean {
  const q = search.trim().toLowerCase();
  return !q || nameMatches(row.name, q) || contactMatches(q, row.email, row.studentIdNumber, row.phoneNumber);
}

// Mirrors web's StudentsReportTab.tsx majorCellText — only worth showing for
// a faculty that actually splits into more than one major.
export function majorLabel(facultyId: string | null, major: string | null, degreeType: string | null, lang: 'he' | 'en', specialization?: string | null): string {
  const spec = specializationLabel(specialization, lang);
  if (spec) return spec;
  if (!facultyId) return '—';
  const majors = majorsForFaculty(facultyId);
  if (majors.length <= 1) return '—';
  const faculty = HIT_FACULTIES.find((f) => f.key === facultyId);
  const program =
    faculty?.programs.find((p: any) => p.slug === major && p.level === degreeType) ??
    faculty?.programs.find((p: any) => p.slug === major);
  if (program) return program.label[lang];
  const match = majors.find((m) => m.slug === major);
  return match ? match.label[lang] : '—';
}

/** Tells the screen whether this card holds unsaved edits (and that it
 *  doesn't, once it unmounts). */
export function useReportDirty(card: string, dirty: boolean, onDirtyChange: (card: string, dirty: boolean) => void) {
  useEffect(() => {
    onDirtyChange(card, dirty);
    return () => onDirtyChange(card, false);
  }, [card, dirty, onDirtyChange]);
}

const EDIT_FIELDS = ['displayNameHe', 'displayNameEn', 'studentId', 'phoneNumber', 'gender', 'startSemester', 'specialization'] as const;
type EditField = (typeof EDIT_FIELDS)[number];

/** The student's personal details, with an edit mode — mirrors web's
 *  PersonalDetailsCard. Only what changed is sent, all in one save
 *  (profileFieldsController.ts's updateStudentDetailsByStaff). Email, faculty,
 *  degree, major and year are set by the system administrator only. */
export function PersonalDetailsCard({ student, lang, isRtl, onSaved, onDirtyChange, onClose }: {
  student: StudentPerson;
  lang: 'he' | 'en';
  isRtl: boolean;
  onSaved: () => Promise<void> | undefined;
  onDirtyChange: (card: string, dirty: boolean) => void;
  /** Given by StudentEditModal: opens straight in edit mode, and saving or
   *  cancelling closes it. */
  onClose?: () => void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (isRtl ? 'right' : 'left') as 'right' | 'left' };
  const [editing, setEditing] = useState(!!onClose);
  const [edits, setEdits] = useState<Partial<Record<EditField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  const saved: Record<EditField, string> = {
    displayNameHe: student.displayNameHe ?? '',
    displayNameEn: student.displayNameEn ?? '',
    studentId: student.studentIdNumber ?? '',
    phoneNumber: student.phoneNumber ?? '',
    gender: student.gender ?? '',
    specialization: student.specialization ?? '',
    startSemester: student.startSemester ?? '',
  };
  const value = (f: EditField) => edits[f] ?? saved[f];
  const changed = EDIT_FIELDS.filter((f) => value(f).trim() !== saved[f].trim());
  const dirty = changed.length > 0;
  useReportDirty('personal', dirty, onDirtyChange);

  const options: Partial<Record<EditField, Array<[string, string]>>> = {
    gender: [['male', he ? 'זכר' : 'Male'], ['female', he ? 'נקבה' : 'Female']],
    specialization: (student.specializationOptions ?? []).map((key) => [key, SPECIALIZATION_LABELS[key]?.[lang] ?? key]),
    startSemester: [['fall', he ? 'סתיו' : 'Fall'], ['spring', he ? 'אביב' : 'Spring'], ['summer', he ? 'קיץ' : 'Summer']],
  };
  const label = (f: EditField) => (f === 'specialization' ? (he ? 'תחום התמחות' : 'Specialization') : f === 'startSemester' ? (he ? 'סמסטר תחילת לימודים' : 'Start semester') : profileFieldLabel(f, lang));
  const shown = (f: EditField) => (options[f]?.find(([key]) => key === saved[f])?.[1] ?? (saved[f] || '—')) + (f === 'startSemester' && student.startSemesterIsDefault ? (he ? ' (ברירת מחדל)' : ' (default)') : '');
  const fields = EDIT_FIELDS.filter((f) => f !== 'specialization' || (student.specializationOptions?.length ?? 0) > 0);
  const setField = (f: EditField, v: string) => setEdits((prev) => ({ ...prev, [f]: v }));

  const close = () => {
    setEdits({});
    setError('');
    if (onClose) onClose();
    else setEditing(false);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const body: Record<string, string | null> = {};
      for (const f of changed) body[f] = f === 'specialization' || f === 'startSemester' ? value(f) || null : value(f).trim();
      await apiClient.put(`/api/project-coordinator/students/${student.id}/personal-details`, body);
      await onSaved();
      close();
      setSavedMsg(he ? 'הפרטים נשמרו' : 'Details saved');
    } catch (err: any) {
      setError(err?.response?.data?.message || (he ? 'השמירה נכשלה' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={[styles.cardTitle, align, { flex: 1 }]}>👤 {student.name}</Text>
        {!editing && (
          <Pressable
            onPress={() => { setSavedMsg(''); setEditing(true); }}
            style={{ borderWidth: 1, borderColor: ap.primary, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
            accessibilityRole="button"
          >
            <Text style={{ color: ap.primary, fontWeight: '700', fontSize: 13 }}>✏️ {he ? 'עריכת פרטים' : 'Edit details'}</Text>
          </Pressable>
        )}
      </View>

      {fields.map((f) => {
        if (!editing) return <Text key={f} style={[styles.cardSub, align]}>{label(f)}: {shown(f)}</Text>;
        return (
          <View key={f} style={{ marginTop: 10 }}>
            <Text style={[styles.cardSub, align, { fontSize: 12, fontWeight: '600', marginBottom: 4 }]}>{label(f)}</Text>
            {options[f] ? (
              <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6 }}>
                {options[f]!.map(([key, text]) => {
                  const selected = value(f) === key;
                  return (
                    <Pressable
                      key={key}
                      disabled={saving}
                      // Tapping the chosen specialization again clears it; a gender or semester can only be corrected.
                      onPress={() => setField(f, selected && f === 'specialization' ? '' : key)}
                      style={{ borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, borderColor: selected ? ap.primary : ap.outlineVariant, backgroundColor: selected ? 'rgba(0,35,111,0.08)' : 'transparent' }}
                      accessibilityRole="button"
                      accessibilityState={{ selected, disabled: saving }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: selected ? '700' : '500', color: ap.onSurface }}>{selected ? '✓ ' : ''}{text}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <TextInput
                value={value(f)}
                onChangeText={(v) => setField(f, v)}
                editable={!saving}
                accessibilityLabel={label(f)}
                keyboardType={f === 'phoneNumber' ? 'phone-pad' : f === 'studentId' ? 'number-pad' : 'default'}
                autoCorrect={false}
                style={{ borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, padding: 10, fontSize: 14, color: ap.onSurface, textAlign: f === 'displayNameHe' ? 'right' : 'left' }}
              />
            )}
          </View>
        );
      })}

      <View style={{ borderTopWidth: 1, borderTopColor: ap.outlineVariant, marginTop: 12, paddingTop: 8 }}>
        <Text style={[styles.cardSub, align]}>
          🏛️ {he ? 'פקולטה:' : 'Faculty:'} {student.facultyId ? facultyLabel(student.facultyId as FacultyId, lang) : '—'}
        </Text>
        <Text style={[styles.cardSub, align]}>
          🎓 {he ? 'תואר:' : 'Degree:'} {student.degreeType ? (student.degreeType === 'masters' ? (he ? 'תואר שני' : "Master's") : (he ? 'תואר ראשון' : "Bachelor's")) : '—'}
        </Text>
        <Text style={[styles.cardSub, align]}>
          📚 {he ? 'מגמה:' : 'Major:'} {majorLabel(student.facultyId, student.major, student.degreeType, lang, student.specialization)}
        </Text>
        <Text style={[styles.cardSub, align]}>📆 {he ? 'שנה בתואר:' : 'Year in program:'} {student.yearOfStudy ?? '—'}</Text>
      </View>

      {!!error && (
        <View style={{ backgroundColor: '#FEF2F2', borderRadius: 8, padding: 8, marginTop: 8 }}>
          <Text style={[align, { color: '#EF4444', fontSize: 12 }]} accessibilityRole="alert">{error}</Text>
        </View>
      )}
      {!!savedMsg && !editing && <Text style={[styles.cardSub, align, { color: '#047857', marginTop: 8 }]} accessibilityLiveRegion="polite">✅ {savedMsg}</Text>}

      {editing && (
        <View style={{ flexDirection: isRtl ? 'row-reverse' : 'row', gap: 8, marginTop: 12 }}>
          <Pressable
            disabled={saving || !dirty}
            onPress={() => confirmSave(lang, save, changed.map(label).join(', '))}
            style={{ flex: 1, backgroundColor: ap.primary, borderRadius: 8, paddingVertical: 10, alignItems: 'center', opacity: saving || !dirty ? 0.5 : 1 }}
            accessibilityRole="button"
            accessibilityState={{ disabled: saving || !dirty }}
          >
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{saving ? '…' : he ? 'שמור שינויים' : 'Save changes'}</Text>
          </Pressable>
          <Pressable
            disabled={saving}
            onPress={() => (dirty ? confirmDiscard(lang, close) : close())}
            style={{ flex: 1, borderWidth: 1, borderColor: ap.outlineVariant, borderRadius: 8, paddingVertical: 10, alignItems: 'center' }}
            accessibilityRole="button"
          >
            <Text style={{ color: ap.onSurface, fontWeight: '600', fontSize: 13 }}>{he ? 'ביטול' : 'Cancel'}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** Track, gender, phone, email and the edit button on a students-list card. */
export function StudentListDetails({ row, lang, onSaved }: {
  row: StudentListPerson;
  lang: 'he' | 'en';
  onSaved: () => Promise<void> | void;
}) {
  const he = lang === 'he';
  const [editing, setEditing] = useState(false);
  const align = { textAlign: (he ? 'right' : 'left') as 'right' | 'left' };
  const link = { color: ap.primary, fontWeight: '600' as const };
  return (
    <View style={{ marginTop: 6 }}>
      {!!row.studentIdNumber && <Text style={[styles.cardSub, align]}>🪪 {row.studentIdNumber}</Text>}
      <Text style={[styles.cardSub, align]}>🧭 {he ? 'מסלול:' : 'Track:'} {trackText(row.track, lang)}</Text>
      <Text style={[styles.cardSub, align]}>👤 {he ? 'מגדר:' : 'Gender:'} {row.gender === 'male' ? (he ? 'זכר' : 'Male') : row.gender === 'female' ? (he ? 'נקבה' : 'Female') : '—'}</Text>
      {row.phoneNumber ? (
        <Pressable onPress={() => Linking.openURL(`tel:${row.phoneNumber}`)} accessibilityRole="link" style={{ alignSelf: he ? 'flex-end' : 'flex-start' }}>
          <Text style={[styles.cardSub, link]}>📞 {row.phoneNumber}</Text>
        </Pressable>
      ) : (
        <Text style={[styles.cardSub, align]}>📞 —</Text>
      )}
      {row.email ? (
        <Pressable onPress={() => Linking.openURL(`mailto:${row.email}`)} accessibilityRole="link" style={{ alignSelf: he ? 'flex-end' : 'flex-start' }}>
          <Text style={[styles.cardSub, link]}>✉️ {row.email}</Text>
        </Pressable>
      ) : (
        <Text style={[styles.cardSub, align]}>✉️ —</Text>
      )}
      <Pressable
        onPress={() => setEditing(true)}
        style={{ marginTop: 8, alignSelf: he ? 'flex-end' : 'flex-start', borderWidth: 1, borderColor: ap.primary, borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10 }}
        accessibilityRole="button"
        accessibilityLabel={he ? `עריכת הפרטים של ${row.name}` : `Edit ${row.name}'s details`}
      >
        <Text style={{ fontSize: 12, fontWeight: '600', color: ap.primary }}>✏️ {he ? 'עריכת פרטים' : 'Edit details'}</Text>
      </Pressable>
      {editing && <StudentEditModal row={row} lang={lang} onSaved={onSaved} onClose={() => setEditing(false)} />}
    </View>
  );
}

function StudentEditModal({ row, lang, onSaved, onClose }: {
  row: StudentListPerson;
  lang: 'he' | 'en';
  onSaved: () => Promise<void> | void;
  onClose: () => void;
}) {
  const he = lang === 'he';
  const align = { textAlign: (he ? 'right' : 'left') as 'right' | 'left' };
  const [student, setStudent] = useState<StudentPerson | null>(null);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const reportDirty = useCallback((_card: string, d: boolean) => setDirty(d), []);
  const requestClose = () => (dirty ? confirmDiscard(lang, onClose) : onClose());

  useEffect(() => {
    let cancelled = false;
    apiClient.get(`/api/project-coordinator/students/${row.id}/detail`)
      .then((res: any) => { if (!cancelled) setStudent(res.data.student); })
      .catch(() => { if (!cancelled) setError(he ? 'טעינת נתוני הסטודנט נכשלה' : 'Failed to load student data'); });
    return () => { cancelled = true; };
  }, [row.id, he]);

  return (
    <Modal visible animationType="slide" onRequestClose={requestClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: ap.surface }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: he ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: ap.onSurface }}>{he ? 'עריכת פרטי סטודנט' : 'Edit student details'}</Text>
              <Pressable onPress={requestClose} hitSlop={12} accessibilityRole="button" accessibilityLabel={he ? 'סגור' : 'Close'}>
                <Text style={{ fontSize: 18, color: ap.onSurfaceVariant }}>✕</Text>
              </Pressable>
            </View>
            {error ? (
              <Text style={[align, { color: '#EF4444', fontSize: 13 }]} accessibilityRole="alert">{error}</Text>
            ) : !student ? (
              <ActivityIndicator style={{ marginTop: 24 }} />
            ) : (
              <>
                <PersonalDetailsCard student={student} lang={lang} isRtl={he} onSaved={async () => { await onSaved(); }} onDirtyChange={reportDirty} onClose={onClose} />
                <Text style={[styles.cardSub, align, { fontSize: 12, marginTop: 12 }]}>
                  ✉️ {student.email || '—'}{'\n'}{he ? 'האימייל משמש לכניסה למערכת, ולכן רק מנהל המערכת יכול לשנות אותו.' : 'The email is used to sign in, so only the system administrator can change it.'}
                </Text>
                <Text style={[styles.cardSub, align, { fontSize: 12, marginTop: 6 }]}>
                  🧭 {he ? 'מסלול:' : 'Track:'} {trackText(row.track, lang)}{'\n'}{he ? 'המסלול נקבע לפי הפרויקט/התזה והזכאות, ולא נערך כאן.' : 'The track is set by the project/thesis and eligibility, not edited here.'}
                </Text>
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = {
  card: {
    backgroundColor: ap.surfaceContainerLowest,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: ap.outlineVariant,
  },
  cardTitle: { fontSize: 16, fontWeight: '700' as const, color: ap.onSurface, marginBottom: 6 },
  sectionTitle: { fontSize: 14, fontWeight: '700' as const, color: ap.onSurface, marginBottom: 6 },
  cardSub: { fontSize: 13, color: ap.onSurfaceVariant, marginTop: 2 },
};
