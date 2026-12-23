const editableFields = ['artist', 'album', 'duration', 'language', 'cover_url'];
const textOrNull = (value) => String(value ?? '').trim() || null;

export function catalogSongBody(draft, creating) {
  const result = { title: draft.title.trim() };
  if (creating) {
    result.id = draft.id;
    result.audio_url = draft.audio_url;
  }
  for (const key of editableFields) {
    result[key] = key === 'duration'
      ? (draft.duration === '' ? null : Number(draft.duration))
      : textOrNull(draft[key]);
  }
  // Parsed audio tags travel to the server so album grouping can use the
  // album artist; a blank value stays unsent and keeps the current grouping.
  const albumArtist = String(draft.albumArtist ?? '').trim();
  if (albumArtist) result.albumArtist = albumArtist;
  const year = Number(draft.year);
  if (Number.isInteger(year) && year >= 1000 && year <= 9999) result.year = year;
  return result;
}
