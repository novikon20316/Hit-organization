// utils/confirmChanges.ts
// The two questions asked around editing — same wording as web's
// lib/unsavedChanges.tsx. Nothing happens on "No".
import { Alert } from 'react-native';

type Lang = 'he' | 'en';

export function confirmSave(lang: Lang, onYes: () => void, details?: string) {
  const he = lang === 'he';
  Alert.alert(
    he ? 'שמירת שינויים' : 'Save changes',
    `${he ? 'האם לשמור את השינויים?' : 'Are you sure you want to save the changes?'}${details ? `\n${details}` : ''}`,
    [
      { text: he ? 'לא' : 'No', style: 'cancel' },
      { text: he ? 'כן' : 'Yes', onPress: onYes },
    ],
  );
}

export function confirmDiscard(lang: Lang, onYes: () => void) {
  const he = lang === 'he';
  Alert.alert(
    he ? 'יש שינויים שלא נשמרו' : 'You have unsaved changes',
    he ? 'למחוק את השינויים שביצעת?' : 'Are you sure you want to delete the changes you made?',
    [
      { text: he ? 'לא' : 'No', style: 'cancel' },
      { text: he ? 'כן' : 'Yes', style: 'destructive', onPress: onYes },
    ],
  );
}
