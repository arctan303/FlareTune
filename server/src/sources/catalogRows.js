// Only fetch fields consumed by formatUnifiedTrack. In particular, keep search
// grams, private media references and provider payloads out of D1 result sets.
const trackFields = [
  'id', 'media_type', 'source', 'recording_version', 'title', 'artist_display', 'album_display',
  'artist_id', 'album_id', 'track_number', 'disc_number', 'duration_sec', 'mime_type', 'file_size',
  'replaygain_track_db', 'replaygain_track_peak', 'updated_at', 'language', 'cover_ref',
  'capabilities_json', 'availability',
];

export const trackColumns = trackFields.join(', ');
export const joinedTrackColumns = trackFields.map(field => 't.' + field).join(', ');

// Combine independent SELECTs into a single D1 call. Omitted projections
// never run a query, and a single projection needs no batch envelope.
export async function readSourceRows(db, queries) {
  const keys = Object.keys(queries).filter(key => queries[key]);
  if (!keys.length) return {};
  const pages = keys.length === 1 ? [await queries[keys[0]].all()]
    : await db.batch(keys.map(key => queries[key]));
  return Object.fromEntries(keys.map((key, i) => [key, pages[i].results]));
}
