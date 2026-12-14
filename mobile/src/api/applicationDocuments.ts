// L8: new application CVs/transcripts are stored privately on Cloudinary — the
// URL saved on the application doc doesn't open on its own. The openable link
// comes from the API, which checks the viewer may see that application (a
// legacy public file's URL is returned unchanged).
import { Linking } from 'react-native';
import { apiClient } from './apiClient';

export async function openApplicationDocument(applicationId: string, kind: 'cv' | 'transcript'): Promise<void> {
  const res = await apiClient.get<{ url: string }>(
    `/api/applications/${encodeURIComponent(applicationId)}/document-url?kind=${kind}`,
  );
  await Linking.openURL(res.data.url);
}
