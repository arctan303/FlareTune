export const ARTIST_PHOTO_ARTIST_ID = /^art_loc_[A-Za-z0-9_-]{1,120}$/u;
export const ARTIST_PHOTO_REF = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:jpg|png|webp)$/u;

export function artistPhotoPath(id, ref) {
  return ARTIST_PHOTO_ARTIST_ID.test(id || '') && ARTIST_PHOTO_REF.test(ref || '') ? `/media/artist-photos/${id}/${ref}` : null;
}
