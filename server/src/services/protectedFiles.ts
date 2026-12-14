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
// NOTE: links come from expiringAuthenticatedUrl below, which really expires.
// The Node SDK does not put `expires_at` into a delivery URL (it isn't one of
// its URL options), so the signed link itself does not expire — what's
// protected is that the stored/denormalized value alone no longer opens the
// file. True expiry needs Cloudinary token auth or private_download_url.

import { v2 as cloudinary } from 'cloudinary';

// https://res.cloudinary.com/<cloud>/raw/authenticated/[s--sig--/][v123/]<path>
/** How long a signed file link works. Short: the link is fetched right
 *  after the access check that issued it. */
export const FILE_LINK_TTL_SECONDS = 5 * 60;

/**
 * A link to an `authenticated` Cloudinary asset that really stops working
 * after `ttlSeconds`. cloudinary.url(..., { sign_url, expires_at }) — what
 * chat files, examiner documents, student photos and CVs used — silently
 * drops `expires_at`: tested live 2026-12-14, a link "expired" 10 minutes
 * earlier still returned 200, so any leaked link worked forever.
 * private_download_url signs expires_at into an API download link that
 * Cloudinary refuses (401) once it passes, and serves inline with the real
 * content type. Raw public_ids already include their extension.
 */
export function expiringAuthenticatedUrl(
  publicId: string,
  opts: { resourceType: 'raw' | 'image' | 'video'; format?: string; ttlSeconds?: number },
): string {
  return cloudinary.utils.private_download_url(publicId, opts.format ?? '', {
    resource_type: opts.resourceType,
    type: 'authenticated',
    expires_at: Math.floor(Date.now() / 1000) + (opts.ttlSeconds ?? FILE_LINK_TTL_SECONDS),
  });
}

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
  return expiringAuthenticatedUrl(decodeURIComponent(m[2]!), { resourceType: 'raw' });
}

/** The upload response's secure_url can already carry a `s--sig--/`
 *  segment for an authenticated asset — that would make the STORED value
 *  openable forever on its own. Strip it so only the identifier is stored. */
export function unsignedStoredUrl(secureUrl: string): string {
  return secureUrl.replace(/(\/raw\/authenticated\/)s--[^/]+--\//, '$1');
}
