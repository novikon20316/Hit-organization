// lib/staffRank.ts
// Staff title and rank chosen at signup. Mirrors server/src/config/staffRank.ts
// (which enforces the thesis rule) and mobile/constants/staffRank.ts.

type Label = { he: string; en: string };

export type StaffTitle = 'doctor' | 'professor';
export type StaffRank = 'senior_lecturer' | 'lecturer' | 'teacher';

/** One supervisor on the Staff Ranks screen. */
export interface StaffRankRow {
  id: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  facultyId: string;
  academicTitle: StaffTitle | null;
  academicRank: StaffRank | null;
  canEdit: boolean;
}

export const STAFF_TITLE_LABELS: Record<StaffTitle, Label> = {
  doctor: { he: 'ד"ר', en: 'Doctor' },
  professor: { he: "פרופ'", en: 'Professor' },
};

export const STAFF_RANK_LABELS: Record<StaffRank, Label> = {
  senior_lecturer: { he: 'מרצה בכיר/ה', en: 'Senior Lecturer' },
  lecturer: { he: 'מרצה', en: 'Lecturer' },
  teacher: { he: 'מורה', en: 'Teacher' },
};

export const STAFF_EMAIL_DOMAIN = 'hit.ac.il';
export const isStaffEmail = (email: string) => /^[^\s@]+@hit\.ac\.il$/i.test(email.trim());

export const hasThesisRankRule = (facultyId: string | null) => facultyId === 'electrical';

export const THESIS_RANK_NOTE: Label = {
  he: 'שימו לב: בהנדסת חשמל רק מרצה בכיר/ה יכול/ה להנחות תזה.',
  en: 'Notice: in Electrical Engineering, only a Senior Lecturer can supervise a thesis.',
};
