/**
 * Honor asset uploads (`POST /admin/honors-catalog/assets`) land under this
 * prefix, relative to each honors bucket's key prefix. Uploading and saving
 * the honor are separate steps, so a file that was uploaded and never saved
 * stays here until the cleanup script removes it.
 */
export const HONOR_ASSET_UPLOAD_PREFIX = 'admin-uploads/';

/**
 * Uploads younger than this are kept: the admin may still be filling in the
 * form that will save them.
 */
export const HONOR_ASSET_ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

export type StoredObject = {
  key: string;
  lastModified: Date | null;
  size: number;
};

/**
 * Name of an admin upload inside a stored URL or object key, or null when the
 * value is not an admin upload. The host is ignored on purpose: stored URLs may
 * still carry a previous public domain (r2.dev, CDN), and reading those as
 * unreferenced would delete files in use. Names are UUIDs, so they never clash.
 */
function honorUploadName(value: string): string | null {
  const path = value.split(/[?#]/)[0];
  const start = path.lastIndexOf(HONOR_ASSET_UPLOAD_PREFIX);
  if (start === -1) return null;
  return path.slice(start + HONOR_ASSET_UPLOAD_PREFIX.length) || null;
}

/**
 * Objects no honor references and that are older than `minAgeMs`. An object
 * without a modification date is kept, since its age cannot be told.
 * `storedUrls` are the raw `honor_image` / `material_url` values.
 */
export function findOrphanHonorAssets(
  objects: readonly StoredObject[],
  storedUrls: readonly (string | null)[],
  now: Date,
  minAgeMs: number = HONOR_ASSET_ORPHAN_MIN_AGE_MS,
): StoredObject[] {
  const cutoff = now.getTime() - minAgeMs;
  const referenced = new Set(
    storedUrls.map((url) => (url ? honorUploadName(url) : null)),
  );
  return objects.filter((object) => {
    const name = honorUploadName(object.key);
    return (
      name !== null &&
      !referenced.has(name) &&
      object.lastModified !== null &&
      object.lastModified.getTime() < cutoff
    );
  });
}
