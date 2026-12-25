import { buildSearchGrams, normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatCoverUrl } from '../sources/registry.js';
import { storeCatalogArtwork } from './freshCatalogArtwork.js';
import { artworkFetcherForSource, resolveRegistry } from './sourceContext.js';

const artworkRetryMs = 300_000;
const currentSource = `EXISTS (SELECT 1 FROM extensions WHERE id = ? AND kind = 'source'
  AND enabled = 1 AND status = 'ready' AND epoch = ?)`;

export async function registerVisitedExternalArtist(context, artist, epoch) {
  if (!epoch || !artist?.source || artist.source === 'local'
    || typeof artist.name !== 'string' || !artist.name.trim()) return;
  const registry = resolveRegistry(context);
  const resolved = registry.resolveById(artist.id, 'artist');
  if (!resolved?.provider?.isExternal || resolved.provider.id !== artist.source || resolved.sourceId !== artist.sourceId) return;
  const sourceId = resolved.provider.id;
  const { db } = context;
  const name = artist.name.trim().slice(0, 500);
  const stamp = new Date().toISOString();
  await db.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm,
    search_grams, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE ${currentSource} ON CONFLICT DO NOTHING`)
    .bind(artist.id, sourceId, artist.sourceId, name, normalizeSearchText(name), romanizeKana(name),
      buildSearchGrams(name), stamp, stamp, sourceId, epoch).run();

  if (!artist.coverUrl || !context.env?.MEDIA_BUCKET?.put) return;
  const now = Date.now();
  const claim = now + artworkRetryMs;
  const row = await db.prepare(`UPDATE artists SET metadata_json = json_set(metadata_json, '$.artworkRetryAfter', ?)
    WHERE id = ? AND source = ? AND source_id = ? AND cover_ref IS NULL
    AND COALESCE(json_extract(metadata_json, '$.artworkRetryAfter'), 0) <= ? AND ${currentSource}
    RETURNING id`).bind(claim, artist.id, sourceId, artist.sourceId, now, sourceId, epoch).first();
  if (!row) return;
  const coverRef = await storeCatalogArtwork(context, artist.coverUrl, {
    signal: AbortSignal.timeout(6500), fetcher: artworkFetcherForSource(context, sourceId), source: sourceId,
  });
  if (coverRef) await db.prepare(`UPDATE artists SET cover_ref = ?, updated_at = ?,
    metadata_json = json_remove(metadata_json, '$.artworkRetryAfter')
    WHERE id = ? AND source = ? AND source_id = ? AND cover_ref IS NULL
    AND json_extract(metadata_json, '$.artworkRetryAfter') = ? AND ${currentSource}`)
    .bind(coverRef, new Date().toISOString(), artist.id, sourceId, artist.sourceId, claim, sourceId, epoch).run();
}

export async function withStoredExternalArtwork(db, data) {
  const artists = new Set();
  const albums = new Set();
  function collect(item) {
    if (!item || typeof item !== 'object') return;
    if (item.source && item.source !== 'local') {
      if (item.id?.startsWith('art_')) artists.add(item.id);
      if (item.id?.startsWith('alb_')) albums.add(item.id);
      if (item.albumId?.startsWith('alb_')) albums.add(item.albumId);
    }
    for (const key of ['tracks', 'artists', 'albums', 'sections', 'items']) {
      if (Array.isArray(item[key])) item[key].forEach(collect);
    }
  }
  collect(data);
  if (!artists.size && !albums.size) return data;

  const kinds = [[artists, 'artists'], [albums, 'albums']].filter(([ids]) => ids.size);
  const rows = await db.batch(kinds.map(([ids, table]) => db.prepare(`SELECT id, cover_ref FROM ${table}
    WHERE source <> 'local' AND cover_ref IS NOT NULL AND id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...ids]))));
  const stored = new Map(rows.flatMap(result => result.results.map(row => [row.id, formatCoverUrl(row.cover_ref)])));
  if (!stored.size) return data;
  function project(item) {
    if (!item || typeof item !== 'object') return item;
    const coverUrl = item.source && item.source !== 'local' && !item.members && !item.merged
      && (stored.get(item.id) || stored.get(item.albumId));
    const result = coverUrl ? { ...item, coverUrl } : { ...item };
    for (const key of ['tracks', 'artists', 'albums', 'sections', 'items']) {
      if (Array.isArray(item[key])) result[key] = item[key].map(project);
    }
    return result;
  }
  return project(data);
}

export const registerVisitedYouTubeArtist = registerVisitedExternalArtist;
export const withStoredYouTubeArtwork = withStoredExternalArtwork;
