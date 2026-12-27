// src/services/applicationFiles.ts
//
// Withdrawing an application also deletes the gradesheet and CV uploaded for
// it, unless another of the student's applications still uses them (the apply
// form offers the last uploaded files again).
//
// Only protected files in the student's own applications/{uid}/ folder are
// ever deleted. Files from before protected uploads are public URLs with no
// owner in them, so they are left alone.

import { v2 as cloudinary } from 'cloudinary';
import { db } from '../config/firebase.js';
import { authenticatedPathOf } from './protectedFiles.js';

interface ApplicationFiles { transcriptUrl?: unknown; cvUrl?: unknown }

const pathsOf = (a: ApplicationFiles) =>
  [a.transcriptUrl, a.cvUrl].map(authenticatedPathOf).filter((p): p is string => p !== null);

/** The Cloudinary public_ids to delete after `withdrawn` is gone. */
export function unusedFilesOf(withdrawn: ApplicationFiles, studentId: string, others: ApplicationFiles[]): string[] {
  const inUse = new Set(others.flatMap(pathsOf));
  return [...new Set(pathsOf(withdrawn))].filter((p) => p.startsWith(`applications/${studentId}/`) && !p.includes('..') && !inUse.has(p));
}

/** Call after the application document is deleted. Never throws: the
 *  withdrawal itself has already happened. */
export async function deleteUnusedApplicationFiles(withdrawn: ApplicationFiles, studentId: string): Promise<void> {
  try {
    const others = await db.collection('applications').where('studentId', '==', studentId).get();
    const files = unusedFilesOf(withdrawn, studentId, others.docs.map((d) => d.data()));
    await Promise.all(files.map(async (publicId) => {
      const { result } = await cloudinary.uploader.destroy(publicId, { resource_type: 'raw', type: 'authenticated', invalidate: true });
      if (result !== 'ok' && result !== 'not found') throw new Error(`Cloudinary answered "${result}"`);
    }));
  } catch (error) {
    console.error(`Deleting the files of a withdrawn application failed for student ${studentId}:`, error);
  }
}
