// L8: a milestone's grade files, evaluation records and staff records are
// stored privately on Cloudinary (new uploads) — the URL saved on the
// milestone doesn't open on its own. The openable link comes from the API,
// which checks the viewer may see that milestone's file (a legacy public
// file's URL is returned unchanged).
import { Linking } from 'react-native';
import { apiClient } from './apiClient';

export async function openMilestoneFile(milestoneId: string, storedUrl: string): Promise<void> {
  const res = await apiClient.post<{ url: string }>(
    `/api/milestones/${encodeURIComponent(milestoneId)}/file-url`,
    { url: storedUrl },
  );
  await Linking.openURL(res.data.url);
}
