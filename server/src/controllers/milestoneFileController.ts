import { Response } from 'express';
import { db } from '../config/firebase.js';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { L } from '../utils/localize.js';
import { signedUrlForStoredFile } from '../services/protectedFiles.js';
import { canOpenMilestoneFile, locateMilestoneFile } from '../services/milestoneFiles.js';

// ─── POST /api/milestones/:id/file-url  { url } ─────────────────────────────
// L8: the only way a viewer gets an openable link to a milestone's grade
// file / evaluation record / staff record (see services/milestoneFiles.ts).
// The url must be one the milestone actually stores in one of those fields,
// so this can't be used to sign arbitrary Cloudinary paths. A legacy public
// URL comes back unchanged, so old files keep opening the same way.
export const getMilestoneFileUrl = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?.uid) return res.status(401).json({ message: L(req, 'Unauthorized', 'אין הרשאה.') });
  const { id } = req.params;
  const url = req.body?.url;
  if (!id || typeof id !== 'string' || typeof url !== 'string' || !url || url.length > 2048) {
    return res.status(400).json({ message: L(req, 'Invalid request.', 'בקשה לא תקינה.') });
  }
  try {
    const snap = await db.collection('milestones').doc(id).get();
    const data = snap.data();
    const ref = data ? locateMilestoneFile(data, url) : null;
    if (!data || !ref) return res.status(404).json({ message: L(req, 'File not found.', 'הקובץ לא נמצא.') });
    if (!(await canOpenMilestoneFile(req.user, data, ref))) {
      return res.status(403).json({ message: L(req, 'Access denied.', 'הגישה נדחתה.') });
    }
    return res.status(200).json({ url: signedUrlForStoredFile(url) });
  } catch (error) {
    console.error('getMilestoneFileUrl error:', error);
    return res.status(500).json({ message: L(req, 'Failed to open the file.', 'פתיחת הקובץ נכשלה.') });
  }
};
