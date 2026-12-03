import { buildSearchGrams, normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatCoverUrl } from '../sources/registry.js';
import { ALBUM_ID_PREFIX, ARTIST_ID_PREFIX } from '../sources/youtube/core.js';
import { storeYouTubeCatalogArtwork } from './freshCatalogArtwork.js';

const artworkRetryMs = 300_000;
const currentSource = `EXISTS (SELECT 1 FROM extensions WHERE id = 'youtube' AND kind = 'source'
  AND enabled = 1 AND status = 'ready' AND epoch = ?)`;

export async function registerVisitedYouTubeArtist(context, artist, epoch) {
  if (!epoch || artist.source !== 'youtube' || artist.id !== ARTIST_ID_PREFIX + artist.sourceId
    || typeof artist.name !== 'string' || !artist.name.trim()) return;
  const { db } = context;
  const name = artist.name.trim().slice(0, 500);
  const stamp = new Date().toISOString();
  await db.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm,
    search_grams, created_at, updated_at) SELECT ?, 'youtube', ?, ?, ?, ?, ?, ?, ?
    WHERE ${currentSource} ON CONFLICT DO NOTHING`)
    .bind(artist.id, artist.sourceId, name, normalizeSearchText(name), romanizeKana(name), buildSearchGrams(name), stamp, stamp, epoch).run();

  if (!artist.coverUrl || !context.env.MEDIA_BUCKET?.put) return;
  const now = Date.now();
  const claim = now + artworkRetryMs;
  const row = await db.prepare(`UPDATE artists SET metadata_json = json_set(metadata_json, '$.artworkRetryAfter', ?)
    WHERE id = ? AND source = 'youtube' AND source_id = ? AND cover_ref IS NULL
    AND COALESCE(json_extract(metadata_json, '$.artworkRetryAfter'), 0) <= ? AND ${currentSource}
    RETURNING id`).bind(claim, artist.id, artist.sourceId, now, epoch).first();
  if (!row) return;
  const coverRef = await storeYouTubeCatalogArtwork(context, artist.coverUrl, {
    signal: AbortSignal.timeout(6500), fetcher: context.services?.youtubeArtworkFetch,
  });
  if (coverRef) await db.prepare(`UPDATE artists SET cover_ref = ?, updated_at = ?,
    metadata_json = json_remove(metadata_json, '$.artworkRetryAfter')
    WHERE id = ? AND source = 'youtube' AND source_id = ? AND cover_ref IS NULL
    AND json_extract(metadata_json, '$.artworkRetryAfter') = ? AND ${currentSource}`)
    .bind(coverRef, new Date().toISOString(), artist.id, artist.sourceId, claim, epoch).run();
}

export async function withStoredYouTubeArtwork(db, data) {
  const artists = new Set();
  const albums = new Set();
  function collect(item) {
    if (!item || typeof item !== 'object') return;
    if (item.source === 'youtube') {
      if (item.id?.startsWith(ARTIST_ID_PREFIX)) artists.add(item.id);
      if (item.id?.startsWith(ALBUM_ID_PREFIX)) albums.add(item.id);
      if (item.albumId?.startsWith(ALBUM_ID_PREFIX)) albums.add(item.albumId);
    }
    for (const key of ['tracks', 'artists', 'albums', 'sections', 'items']) {
      if (Array.isArray(item[key])) item[key].forEach(collect);
    }
  }
  collect(data);
  if (!artists.size && !albums.size) return data;

  const kinds = [[artists, 'artists'], [albums, 'albums']].filter(([ids]) => ids.size);
  const rows = await db.batch(kinds.map(([ids, table]) => db.prepare(`SELECT id, cover_ref FROM ${table}
    WHERE source = 'youtube' AND cover_ref IS NOT NULL AND id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...ids]))));
  const stored = new Map(rows.flatMap(result => result.results.map(row => [row.id, formatCoverUrl(row.cover_ref)])));
  if (!stored.size) return data;
  function project(item) {
    if (!item || typeof item !== 'object') return item;
    const coverUrl = item.source === 'youtube' && !item.artistAliases && (stored.get(item.id) || stored.get(item.albumId));
    const result = coverUrl ? { ...item, coverUrl } : { ...item };
    for (const key of ['tracks', 'artists', 'albums', 'sections', 'items']) {
      if (Array.isArray(item[key])) result[key] = item[key].map(project);
    }
    return result;
  }
  return project(data);
}
