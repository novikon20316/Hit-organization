// L8: a milestone's grade files, evaluation records and staff records are
// stored privately on Cloudinary (new uploads) — the stored URL doesn't open
// on its own. The openable link comes from the API, which checks the viewer
// may see that milestone's file; a legacy public URL comes back unchanged.
import { apiClient } from './apiClient';

/** Opens the file in a new tab. The tab is opened first, synchronously, so
 *  popup blockers allow it — same as openApplicationDocument.ts. */
export async function openMilestoneFile(milestoneId: string, storedUrl: string): Promise<boolean> {
  const tab = window.open('about:blank', '_blank');
  try {
    const { url } = await apiClient.getMilestoneFileUrl(milestoneId, storedUrl);
    // The opened page is Cloudinary's own file delivery, never user content.
    if (tab) tab.location.replace(url);
    else window.location.assign(url);
    return true;
  } catch {
    tab?.close();
    return false;
  }
}

/** The signed link itself, for callers that fetch the file (e.g. a
 *  blob download) instead of opening it. */
export async function milestoneFileUrl(milestoneId: string, storedUrl: string): Promise<string> {
  const { url } = await apiClient.getMilestoneFileUrl(milestoneId, storedUrl);
  return url;
}
