import { isLocalCatalogSong, parseEntitySource } from './musicSource.js';

const editableFields = ['title', 'artist', 'album', 'language'];

const fieldValue = (key, value) => key === 'title'
  ? String(value || '').trim()
  : String(value || '').trim() || null;

// A displayed artist can be a merged identity. An edit must preserve its original credit.
export function songAssignmentDraft(song) {
  const credits = song.creditedArtists ?? song.artists;
  const sourceOf = id => parseEntitySource(id) || song.source || 'local';
  const creditedArtists = Array.isArray(credits) ? credits.map((artist, index) =>
    artist.id ? artist : { ...artist, keepIndex: index })
    : song.artistId ? [{ id: song.artistId, name: song.artist, source: song.artistSource || sourceOf(song.artistId) }] : [];
  const release = song.albumId ? { id: song.albumId, title: song.album, source: song.albumSource || sourceOf(song.albumId) } : null;
  return { creditedArtists, release };
}

export function createQuickSongPatch(song, draft, coverUrl) {
  const patch = {};
  const local = isLocalCatalogSong(song);
  const editable = local || song?.cataloged === true;
  const before = editable ? songAssignmentDraft(song) : null;
  for (const key of editableFields) {
    if (!editable && (key === 'artist' || key === 'album')) continue;
    if (key === 'artist' && draft.creditedArtists) {
      const credits = draft.creditedArtists;
      const keyOf = item => item.id ?? item.keepIndex;
      if (credits.length !== before.creditedArtists.length
        || credits.some((item, index) => keyOf(item) !== keyOf(before.creditedArtists[index]))) {
        // Keep unidentified guests by their position in this revision, never by a guessed name.
        if (credits.some(item => !item.id)) {
          patch.artistCredits = credits.map(({ id, keepIndex }) => id ? { id } : { keepIndex });
        } else patch.artistIds = credits.map(item => item.id);
      }
    } else if (key === 'album' && Object.hasOwn(draft, 'release')) {
      const id = draft.release?.id ?? null;
      if (id !== (song.albumId ?? null)) patch.albumId = id;
    } else if (Object.hasOwn(draft, key) && fieldValue(key, draft[key]) !== fieldValue(key, song[key])) {
      patch[key] = fieldValue(key, draft[key]);
    }
  }
  if (local && Object.hasOwn(draft, 'duration')) {
    const duration = draft.duration === '' ? null : Number(draft.duration);
    if (duration !== (song.duration == null ? null : Number(song.duration))) patch.duration = duration;
  }
  if (local && draft.audio_url?.startsWith('audio/') && draft.audio_url !== song.audio_url) patch.audio_url = draft.audio_url;
  const cover = coverUrl ?? draft.cover_url;
  if (cover !== undefined && (cover || null) !== (song.cover_url || null)) patch.cover_url = cover || null;
  return patch;
}

export function publishSongUpdate(song) {
  const fields = ['id', 'title', 'artist', 'artistId', 'artists', 'album', 'albumId', 'albumSource', 'language', 'cover_url', 'originalArtist', 'originalAlbum', 'cataloged'];
  window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', {
    detail: Object.fromEntries(fields.filter(key => Object.hasOwn(song, key)).map(key => [key, song[key]])),
  }));
}
