// Opens an application's CV/transcript in a new tab. L8: new uploads are
// stored privately on Cloudinary, so the link is fetched on click from the
// API (which checks the viewer may see it) instead of opening the stored URL.
// The tab is opened first, synchronously, so popup blockers allow it — same
// as ChatConversation.tsx's openFile.
import { apiClient } from './apiClient';

export async function openApplicationDocument(applicationId: string, kind: 'cv' | 'transcript'): Promise<boolean> {
  const tab = window.open('about:blank', '_blank');
  try {
    const { url } = await apiClient.getApplicationDocumentUrl(applicationId, kind);
    // The opened page is Cloudinary's own file delivery, never user content.
    if (tab) tab.location.replace(url);
    else window.location.assign(url);
    return true;
  } catch {
    tab?.close();
    return false;
  }
}
