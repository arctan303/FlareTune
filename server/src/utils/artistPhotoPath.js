export const ARTIST_PHOTO_ARTIST_ID = /^[A-Za-z0-9_-]{1,160}$/u;
export const ARTIST_PHOTO_FIXED_REF = 'current';
export const ARTIST_PHOTO_LEGACY_REF = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:jpg|png|webp)$/u;
export const ARTIST_PHOTO_REF = ARTIST_PHOTO_LEGACY_REF;

export function artistPhotoPath(id, ref, revision) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '')) return null;
  if (ref === ARTIST_PHOTO_FIXED_REF) {
    const base = `/media/artist-photos/${id}`;
    return Number.isSafeInteger(revision) && revision >= 0 ? `${base}?v=${revision}` : base;
  }
  return ARTIST_PHOTO_LEGACY_REF.test(ref || '') ? `/media/artist-photos/${id}/${ref}` : null;
}
