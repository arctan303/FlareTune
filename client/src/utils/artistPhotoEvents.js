export const ARTIST_PHOTO_UPDATED_EVENT = 'flaretune:artist-photo';

// Detail views and management dialogs share one lightweight refresh signal.
// The server entity remains the source of truth for coverUrl/photo.
export function publishArtistPhotoUpdate(artistId, photo = null) {
  if (!artistId || typeof globalThis.window?.dispatchEvent !== 'function') return;
  globalThis.window.dispatchEvent(new CustomEvent(ARTIST_PHOTO_UPDATED_EVENT, {
    detail: { artistId, photo: photo || null },
  }));
}
