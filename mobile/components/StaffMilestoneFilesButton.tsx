// components/StaffMilestoneFilesButton.tsx
// Mobile port of web's components/StaffMilestoneFilesButton.tsx — "Add
// earlier submitted files" on one milestone, for the project's supervisor
// and a coordinator in scope, so files a student handed in before they were
// in the system (e.g. a roster in-progress import) land on the right
// milestone. Stored with the milestone's submitted files (POST
// /api/milestones/:id/staff-files), so they show wherever submission files
// already show. The server re-checks who may.
import React, { useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { apiClient } from '../src/api/apiClient';
import type { Lang } from './i18n';

// Same types the server's milestone upload accepts (milestoneController.ts).
const MIME_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'image/png',
  'image/jpeg',
];

interface Props {
  milestoneId: string;
  lang: Lang;
  isRtl?: boolean;
  onUploaded?: () => void;
}

export default function StaffMilestoneFilesButton({ milestoneId, lang, isRtl = lang === 'he', onUploaded }: Props) {
  const he = lang === 'he';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const pickAndUpload = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: MIME_TYPES, multiple: true, copyToCacheDirectory: true });
    if (result.canceled || !result.assets?.length) return;
    setBusy(true);
    setMessage(null);
    try {
      const formData = new FormData();
      result.assets.forEach((a) => {
        formData.append('files', { uri: a.uri, type: a.mimeType || 'application/octet-stream', name: a.name } as any);
      });
      await apiClient.post(`/api/milestones/${encodeURIComponent(milestoneId)}/staff-files`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        transformRequest: (data: any) => data,
        timeout: 60000,
      });
      const n = result.assets.length;
      setMessage({
        ok: true,
        text: he
          ? `${n === 1 ? 'הקובץ נוסף' : `${n} קבצים נוספו`} לקבצים שהוגשו באבן הדרך`
          : `${n === 1 ? 'File added' : `${n} files added`} to this milestone's submitted files`,
      });
      onUploaded?.();
    } catch (err: any) {
      setMessage({ ok: false, text: err?.response?.data?.message || (he ? 'ההעלאה נכשלה' : 'Upload failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 6, alignItems: isRtl ? 'flex-end' : 'flex-start' }}>
      <Pressable
        onPress={pickAndUpload}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={he ? 'הוספת קבצים שהוגשו בעבר' : 'Add earlier submitted files'}
        hitSlop={6}
        style={{ opacity: busy ? 0.6 : 1 }}
      >
        <Text style={{ fontSize: 12, fontWeight: '600', color: '#00236f' }}>
          📤 {busy ? (he ? 'מעלה…' : 'Uploading…') : (he ? 'הוספת קבצים שהוגשו בעבר' : 'Add earlier submitted files')}
        </Text>
      </Pressable>
      {message && (
        <Text style={{ marginTop: 2, fontSize: 11, color: message.ok ? '#10B981' : '#EF4444', textAlign: isRtl ? 'right' : 'left' }}>
          {message.text}
        </Text>
      )}
    </View>
  );
}
