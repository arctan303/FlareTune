import { buildTrackSearchFields } from '../sources/normalize.js';
import { ALBUM_ID_PREFIX, extractBrowseId } from '../sources/youtube/core.js';
import { readExtensionRow } from '../sources/youtube/extension-store.js';
import { isColdSourceId } from './externalTrackRegistration.js';
import { storeYouTubeCatalogArtwork } from './freshCatalogArtwork.js';

const currentSource = `EXISTS (SELECT 1 FROM extensions WHERE id = 'youtube' AND kind = 'source'
  AND enabled = 1 AND status = 'ready' AND epoch = ?)`;

function albumSourceId(id) {
  if (typeof id !== 'string' || !id.startsWith(ALBUM_ID_PREFIX)) return null;
  try { return extractBrowseId(id, 'album'); } catch { return null; }
}

async function getPlayedAlbumId(context, row, signal) {
  if (row.album_id) return albumSourceId(row.album_id) ? row.album_id : null;
  if (albumSourceId(row.provider_album_id)) return row.provider_album_id;
  const track = await context.youtube.getTrack(context, row.id, { signal });
  if (track?.id !== row.id || track.source !== 'youtube' || track.sourceId !== row.source_id
    || track.mediaType !== 'audio' || track.availability?.status !== 'available') return null;
  return albumSourceId(track.albumId) ? track.albumId : null;
}

async function registerPlayedAlbum(context, id, epoch, signal) {
  const sourceId = albumSourceId(id);
  const { db } = context;
  const existing = await db.prepare(`SELECT cover_ref FROM albums
    WHERE id = ? AND source = 'youtube' AND source_id = ? AND ${currentSource}`)
    .bind(id, sourceId, epoch).first();
  if (existing?.cover_ref || signal.aborted) return;

  const release = await context.youtube.getAlbum(context, id, { signal });
  const title = typeof release?.title === 'string' ? release.title.trim().slice(0, 1024) : '';
  if (!title || release.id !== id || release.source !== 'youtube' || release.sourceId !== sourceId || signal.aborted) return;
  const artist = typeof release.artist === 'string' ? release.artist.trim().slice(0, 1024) : '';
  const year = Number.isInteger(release.year) && release.year >= 1000 && release.year <= 9999 ? release.year : null;
  const fields = buildTrackSearchFields({ title });
  let coverRef = null;
  const active = await db.prepare(`SELECT ${currentSource} AS active`).bind(epoch).first();
  if (!active?.active || signal.aborted) return;
  try {
    coverRef = await storeYouTubeCatalogArtwork(context, release.coverUrl, {
      signal, fetcher: context.services?.youtubeArtworkFetch,
    });
  } catch { /* A temporary image failure still permits the verified album metadata to be used. */ }
  const time = new Date().toISOString();
  await db.prepare(`INSERT INTO albums
      (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, created_at, updated_at)
    SELECT ?, 'youtube', ?, ?, ?, ?, ?, ?,
      (SELECT id FROM artists WHERE id = ? AND source = 'youtube' AND id = 'art_youtube_' || source_id),
      ?, ?, ?, ? WHERE ${currentSource}
      AND NOT EXISTS (SELECT 1 FROM albums WHERE source = 'youtube' AND source_id = ? AND id <> ?)
    ON CONFLICT(id) DO UPDATE SET cover_ref = excluded.cover_ref, updated_at = excluded.updated_at
    WHERE albums.source = excluded.source AND albums.source_id = excluded.source_id
      AND albums.cover_ref IS NULL AND excluded.cover_ref IS NOT NULL`)
    .bind(id, sourceId, title, fields.title_norm, fields.romanized_norm, fields.search_grams, artist, release.artistId ?? null, year, coverRef,
      time, time, epoch, sourceId, id).run();
}

async function linkPlayedTrack(context, track, albumId, epoch) {
  await context.db.prepare(`WITH release AS (
      SELECT id, title, title_norm, cover_ref FROM albums WHERE id = ? AND source = 'youtube' AND source_id = ?
    )
    UPDATE tracks SET album_id = ?,
      album_norm = CASE WHEN album_display = '' THEN (SELECT title_norm FROM release) ELSE album_norm END,
      album_display = CASE WHEN album_display = '' THEN (SELECT title FROM release) ELSE album_display END,
      cover_ref = CASE WHEN cover_ref IS NULL OR cover_ref LIKE '/media/covers/youtube?%'
        THEN COALESCE((SELECT cover_ref FROM release), cover_ref) ELSE cover_ref END, updated_at = ?
    WHERE id = ? AND source = 'youtube' AND source_id = ? AND availability <> 'deleted'
      AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL
      AND json_type(metadata_json, '$.catalogOriginal.album') IS NULL
      AND (album_id IS NULL OR (album_id = ? AND (cover_ref IS NULL OR cover_ref LIKE '/media/covers/youtube?%')
        AND (SELECT cover_ref FROM release) IS NOT NULL))
      AND EXISTS (SELECT 1 FROM release) AND ${currentSource}
      AND EXISTS (SELECT 1 FROM member_play_events WHERE account_id = ? AND track_id = tracks.id)`)
    .bind(albumId, albumSourceId(albumId), albumId, new Date().toISOString(), track.id, track.source_id, albumId,
      epoch, context.accountId).run();
}

export async function archivePlayedYouTubeAlbums(context, trackIds) {
  const ids = [...new Set(trackIds.filter(isColdSourceId))].slice(0, 25);
  if (!context.youtube || !context.accountId || !ids.length) return;
  const { db } = context;
  const source = await readExtensionRow(db);
  if (!source.enabled || source.status !== 'ready' || !source.epoch) return;

  const { results = [] } = await db.prepare(`SELECT t.id, t.source_id, t.album_id,
      json_extract(t.metadata_json, '$.youtubeAlbumId') AS provider_album_id
    FROM json_each(?) requested
    CROSS JOIN tracks t ON t.id = requested.value AND t.source = 'youtube' AND t.id = 'trk_youtube_' || t.source_id
    LEFT JOIN albums a ON a.id = t.album_id AND a.source = 'youtube'
    WHERE t.availability <> 'deleted' AND t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL
      AND json_type(t.metadata_json, '$.catalogOriginal.album') IS NULL
      AND (a.cover_ref IS NULL OR t.cover_ref IS NULL OR t.cover_ref LIKE '/media/covers/youtube?%')
      AND EXISTS (SELECT 1 FROM member_play_events WHERE account_id = ? AND track_id = t.id)`)
    .bind(JSON.stringify(ids), context.accountId).all();
  const signal = AbortSignal.timeout(22_000);
  const pending = results.values();
  const releases = new Map();
  async function processTracks() {
    for (const track of pending) {
      if (signal.aborted) return;
      try {
        const albumId = await getPlayedAlbumId(context, track, signal);
        if (!albumId || signal.aborted) continue;
        if (!releases.has(albumId)) releases.set(albumId, registerPlayedAlbum(context, albumId, source.epoch, signal));
        await releases.get(albumId);
        await linkPlayedTrack(context, track, albumId, source.epoch);
      } catch { /* A later accepted play can retry independently of the current playback receipt. */ }
    }
  }
  await Promise.all([processTracks(), processTracks()]);
}
