// src/services/protectedFiles.ts
//
// L8 (2026-12-13 audit): sensitive uploads (today: application CVs and
// transcripts) are stored as Cloudinary `type: 'authenticated'` raw
// resources, the same convention chatController.ts's chat files and
// examinerFinancial.ts's tax/evaluation documents already use — a plain
// delivery URL to them 401s. Unlike those two, the application flow stores
// and passes around a URL string (applications/{id}.cvUrl, reused by
// "use my last file", checked by isPdfUrl, fetched by the AI screening
// services), so the stored value stays Cloudinary's own unsigned
// `…/raw/authenticated/v123/<public_id>.pdf` delivery URL. It works as an
// identifier only; a viewer gets a signed link from the API after an
// access check (applicationController.ts's getApplicationDocumentUrl).
//
// Files uploaded before this change are public `…/raw/upload/…` URLs and are
// returned unchanged everywhere — nothing here migrates them.
//
// NOTE: like chat files, this uses cloudinary.url(..., { sign_url: true }).
// The Node SDK does not put `expires_at` into a delivery URL (it isn't one of
// its URL options), so the signed link itself does not expire — what's
// protected is that the stored/denormalized value alone no longer opens the
// file. True expiry needs Cloudinary token auth or private_download_url.

import { v2 as cloudinary } from 'cloudinary';

// https://res.cloudinary.com/<cloud>/raw/authenticated/[s--sig--/][v123/]<path>
const AUTHENTICATED_RAW_RE = /^https:\/\/res\.cloudinary\.com\/[^/]+\/raw\/authenticated\/(?:s--[^/]+--\/)?(?:v(\d+)\/)?(.+)$/;

export function isAuthenticatedCloudinaryUrl(url: unknown): url is string {
  return typeof url === 'string' && AUTHENTICATED_RAW_RE.test(url.split('?')[0] ?? '');
}

/** The public_id path (with extension, as Cloudinary delivers raw files) of
 *  an authenticated raw URL, or null for anything else. */
export function authenticatedPathOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const m = AUTHENTICATED_RAW_RE.exec(url.split('?')[0] ?? '');
  return m ? decodeURIComponent(m[2]!) : null;
}

/** A signed delivery URL for a stored authenticated raw URL. Any other URL
 *  (legacy public uploads) is returned as-is, so callers can pass whatever
 *  is stored without branching. */
export function signedUrlForStoredFile(url: string): string {
  const m = AUTHENTICATED_RAW_RE.exec(url.split('?')[0] ?? '');
  if (!m) return url;
  return cloudinary.url(decodeURIComponent(m[2]!), {
    resource_type: 'raw',
    type: 'authenticated',
    sign_url: true,
    secure: true,
    ...(m[1] ? { version: m[1] } : {}),
  });
}

/** The upload response's secure_url can already carry a `s--sig--/`
 *  segment for an authenticated asset — that would make the STORED value
 *  openable forever on its own. Strip it so only the identifier is stored. */
export function unsignedStoredUrl(secureUrl: string): string {
  return secureUrl.replace(/(\/raw\/authenticated\/)s--[^/]+--\//, '$1');
}
