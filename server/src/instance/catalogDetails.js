import { joinedTrackColumns, readSourceRows, trackColumns } from '../sources/catalogRows.js';
import { formatUnifiedAlbum, formatUnifiedArtist, formatUnifiedTrack } from '../sources/registry.js';
import { resolveUnavailableStates } from './sourceContext.js';
import { archived } from './catalogArchiveEdits.js';

// An unavailable channel must not hide an admitted recording or a local
// recording assigned to a registered identity. Never register a visit here.
export async function readStoredDetail(context, type, id, error) {
  const { db } = context;
  if (type === 'tracks') {
    const row = await db.prepare(`SELECT ${trackColumns} FROM tracks t WHERE t.id = ? AND ${archived}`).bind(id).first();
    if (!row) throw error;
    const state = (await resolveUnavailableStates(context, [row.source])).get(row.source);
    return formatUnifiedTrack(row, state ?? 'temporarily_unavailable');
  }
  const artist = type === 'artists';
  const row = await db.prepare(`SELECT * FROM ${artist ? 'artists' : 'albums'} WHERE id = ? AND source <> 'local'`)
    .bind(id).first();
  if (!row) throw error;
  return { ...(artist ? formatUnifiedArtist(row) : formatUnifiedAlbum(row)), tracks: [], ...(artist && { albums: [] }),
    sourceWarnings: [{ source: row.source, code: error.code }] };
}

// A provider cannot list recordings reassigned in FT. Add those exact
// credits once, alongside the first page, leaving provider cursors alone.
export async function withAssignedRecordings(context, data, options) {
  const artist = data.id.startsWith('art_');
  if ((!artist && !data.id.startsWith('alb_')) || options.cursor || options.limit === '1') return data;
  const { db } = context;
  const allIdentities = data.members?.length ? data.members : [data];
  const identities = options.source
    ? allIdentities.filter(identity => identity.source === options.source) : allIdentities;
  if (!identities.length) return data;
  const remote = identities.some(a => a.source && a.source !== 'local');
  const offlineSources = [...new Set((data.sourceWarnings ?? []).filter(w => w.source && w.source !== 'local').map(w => w.source))];
  const offlineJson = JSON.stringify(offlineSources);
  const hasOffline = offlineSources.length > 0;
  const ids = JSON.stringify(identities.map(a => a.id));
  const credits = artist
    ? `SELECT id FROM tracks WHERE artist_id IN (SELECT value FROM json_each(?))
       UNION SELECT track_id FROM track_contributors WHERE artist_id IN (SELECT value FROM json_each(?))`
    : 'SELECT id FROM tracks WHERE album_id = ?';
  const local = remote ? "t.source = 'local' OR" : '';
  const manual = hasOffline
    ? `AND (t.source IN (SELECT value FROM json_each(?)) OR json_type(t.metadata_json, '$.catalogOriginal.${artist ? 'artist' : 'album'}') IS NOT NULL)`
    : `AND json_type(t.metadata_json, '$.catalogOriginal.${artist ? 'artist' : 'album'}') IS NOT NULL`;
  const { tracks, albums = [] } = await readSourceRows(db, {
    tracks: db.prepare(`WITH linked(id) AS MATERIALIZED (${credits})
      SELECT ${joinedTrackColumns} FROM linked CROSS JOIN tracks t ON t.id = linked.id
      WHERE t.availability = 'available' AND (${local} (${archived} ${manual}))
      ORDER BY t.album_id, t.disc_number, t.track_number, t.id`)
      .bind(...(artist ? [ids, ids] : [data.id]), ...(hasOffline ? [offlineJson] : [])),
    albums: artist && db.prepare(`SELECT a.* FROM albums a JOIN artists p ON a.artist_id = p.id
      WHERE a.artist_id IN (SELECT value FROM json_each(?))
      AND (a.source <> p.source OR (a.source <> 'local' AND (a.source IN (SELECT value FROM json_each(?)) OR json_extract(a.metadata_json, '$.catalogEdits.artist') = 1)))
      ORDER BY a.year DESC, a.id`).bind(ids, offlineJson),
  });
  const existing = new Set(data.tracks?.map(t => t.id));
  const added = tracks.filter(row => !existing.has(row.id));
  const albumIds = new Set(data.albums?.map(a => a.id));
  const moreAlbums = albums.filter(row => !albumIds.has(row.id));
  if (!added.length && !moreAlbums.length) return data;
  const externalSources = [...new Set(added.filter(t => t.source !== 'local').map(t => t.source))];
  const unavailableMap = externalSources.length ? await resolveUnavailableStates(context, externalSources) : new Map();
  return { ...data,
    tracks: [...(data.tracks ?? []), ...added.map(t => formatUnifiedTrack(t, t.source === 'local' ? undefined : unavailableMap.get(t.source)))],
    ...(Number.isInteger(data.total) && { total: data.total + added.length }),
    ...(moreAlbums.length && { albums: [...(data.albums ?? []), ...moreAlbums.map(formatUnifiedAlbum)] }),
  };
}
