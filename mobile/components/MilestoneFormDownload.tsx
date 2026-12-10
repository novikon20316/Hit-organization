// components/MilestoneFormDownload.tsx
//
// A milestone's blank form (server/src/services/workflowTemplates.ts's
// studentFormTemplate): the instructions and a download link. Mirrors
// web/components/MilestoneFormDownload.tsx. The server only accepts the
// submission when it holds this form, filled in — see
// server/src/services/studentFormCheck.ts.
import React from 'react';
import { View, Text, Pressable, Linking } from 'react-native';

export interface MilestoneFormTemplate {
  mode?: 'filled_form' | 'example' | 'cover_page';
  fileUrl: string;
  fileName: string;
  instructionsHe?: string;
  instructionsEn?: string;
}

export default function MilestoneFormDownload({ form, lang }: { form: MilestoneFormTemplate; lang: 'he' | 'en' }) {
  const isRtl = lang === 'he';
  const instructions = (lang === 'he' ? form.instructionsHe : form.instructionsEn) || form.instructionsHe || form.instructionsEn;
  return (
    <View style={{ marginVertical: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#D6DCE4', backgroundColor: '#F5F7FA' }}>
      {!!instructions && (
        <Text style={{ fontSize: 13, color: '#1F2937', textAlign: isRtl ? 'right' : 'left', writingDirection: isRtl ? 'rtl' : 'ltr' }}>
          {instructions}
        </Text>
      )}
      <Pressable
        onPress={() => { void Linking.openURL(form.fileUrl); }}
        accessibilityRole="link"
        accessibilityLabel={`${form.mode === 'example' || form.mode === 'cover_page' ? (lang === 'he' ? 'הורדת הדוגמה' : 'Download the example') : (lang === 'he' ? 'הורדת הטופס' : 'Download the form')} ${form.fileName}`}
        style={{ marginTop: 8 }}
      >
        <Text style={{ fontSize: 13, fontWeight: '600', color: '#1D4ED8', textDecorationLine: 'underline', textAlign: isRtl ? 'right' : 'left' }}>
          ⬇️ {form.mode === 'example' || form.mode === 'cover_page' ? (lang === 'he' ? 'הורדת הדוגמה' : 'Download the example') : (lang === 'he' ? 'הורדת הטופס' : 'Download the form')}: {form.fileName}
        </Text>
      </Pressable>
    </View>
  );
}
