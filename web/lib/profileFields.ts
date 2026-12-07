// lib/profileFields.ts
// Missing profile details — types + labels. Rules live on the server
// (server/src/services/profileFields.ts); mirrored in mobile/constants/profileFields.ts.

export type SelfEditableField = 'displayNameHe' | 'displayNameEn' | 'phoneNumber' | 'gender';
export type AdminOnlyField = 'studentId' | 'facultyId' | 'major' | 'degreeType' | 'yearOfStudy';
export type ProfileField = SelfEditableField | AdminOnlyField;

export interface ProfileFieldValues {
  displayNameHe: string;
  displayNameEn: string;
  phoneNumber: string;
  gender: 'male' | 'female' | null;
}

export interface MyProfileFieldsResponse {
  values: ProfileFieldValues;
  missing: ProfileField[];
  /** Fields the user may change themself right now (names are fill-only). */
  editable: SelfEditableField[];
  isStudent?: boolean;
}

export const SELF_EDITABLE_FIELDS: SelfEditableField[] = ['displayNameHe', 'displayNameEn', 'phoneNumber', 'gender'];

const LABELS: Record<ProfileField, { he: string; en: string }> = {
  displayNameHe: { he: 'שם בעברית', en: 'Hebrew name' },
  displayNameEn: { he: 'שם באנגלית', en: 'English name' },
  phoneNumber: { he: 'טלפון', en: 'Phone' },
  gender: { he: 'מגדר', en: 'Gender' },
  studentId: { he: 'תעודת זהות', en: 'Student ID' },
  facultyId: { he: 'פקולטה', en: 'Faculty' },
  major: { he: 'מגמה', en: 'Major' },
  degreeType: { he: 'סוג תואר', en: 'Degree' },
  yearOfStudy: { he: 'שנת לימודים', en: 'Year of study' },
};

export function profileFieldLabel(field: ProfileField, lang: 'he' | 'en'): string {
  return LABELS[field]?.[lang] ?? field;
}

export function isSelfEditableField(field: ProfileField): field is SelfEditableField {
  return (SELF_EDITABLE_FIELDS as string[]).includes(field);
}
