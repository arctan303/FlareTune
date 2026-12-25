export const ARTIST_PHOTO_ARTIST_ID = /^[A-Za-z0-9_-]{1,160}$/u;
export const ARTIST_PHOTO_FIXED_REF = 'current';

export function readArtistPhotoState(metadata) {
  let parsed = metadata;
  if (typeof metadata === 'string') {
    try { parsed = JSON.parse(metadata); } catch { parsed = null; }
  }
  const state = parsed && typeof parsed === 'object' ? parsed.artistPhotos : null;
  if (state && Number.isSafeInteger(state.revision) && state.revision >= 0) return state;
  return { revision: 0, photo: null, retryAfter: 0 };
}

export function artistPhotoPath(id, ref, revision) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '') || ref !== ARTIST_PHOTO_FIXED_REF) return null;
  const base = `/media/artist-photos/${id}`;
  return Number.isSafeInteger(revision) && revision >= 0 ? `${base}?v=${revision}` : base;
}

export function artistPhotoFromState(id, state) {
  const url = artistPhotoPath(id, state?.photo?.ref, state?.revision);
  if (!url) return null;
  const { ref, albumRef, remoteRef, type, ...details } = state.photo;
  return { ...details, url };
}

export function publicArtistPhoto(id, metadata) {
  return artistPhotoFromState(id, readArtistPhotoState(metadata));
}
