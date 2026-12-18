import { decodeCursor, encodeCursor } from '../sources/cursor.js';
import { buildFtsMatchQuery } from '../sources/normalize.js';
import { joinedTrackColumns } from '../sources/catalogRows.js';
import { formatUnifiedTrack } from '../sources/registry.js';
import { unavailableYouTubeTrackState } from '../sources/youtube/extension-store.js';
import { InstanceRequestError, liveAdmin } from './freshAuth.js';
import { archived, changeArchived } from './catalogArchiveEdits.js';
import { lookupCatalog, matchedTrackIds } from './catalogSearch.js';
import { isColdSourceId, toSnapshot } from './externalTrackRegistration.js';
import { readPublishedLyric, sungLanguage } from './lyrics/storage.js';
import { readBoundedJson } from './httpSecurity.js';

const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid catalog change');
const live = context => [context.session.tokenHash, context.accountId, new Date().toISOString()];
const missing = () => new InstanceRequestError('NOT_FOUND', 404, 'Unknown catalog recording');

async function manageArchived(context, request, id, catalog, success) {
  const { db } = context;
  let row = await db.prepare(`SELECT t.* FROM tracks t WHERE t.id = ? AND ${archived}`).bind(id).first();
  if (!row) throw missing();
  const remove = request.method === 'DELETE';
  if (request.method === 'PUT' || remove) {
    row = await changeArchived(context, row, await readBoundedJson(request, 32 * 1024), remove);
    if (remove) return success({ id, removed: true });
  } else if (request.method !== 'GET') throw invalid();
  return catalog(formatUnifiedTrack(row, await unavailableYouTubeTrackState(context)));
}

const local = "t.source = 'local' AND t.availability <> 'deleted'";
const addedAt = "CASE WHEN t.source = 'local' THEN t.created_at ELSE t.cataloged_at END";

// Each source has an index beginning with (source, availability, date, id).
// Merge only the keys for the requested page before loading track metadata.
// A single ORDER BY CASE over all sources scans the entire library.
function browsePage(source) {
  const parts = [];
  function append(scope, date) {
    for (const status of ["= 'available'", "IN ('source_disabled','auth_expired','temporarily_unavailable')"]) {
      parts.push(`SELECT t.id, t.${date} AS added FROM tracks t WHERE ${scope} AND t.availability ${status}`);
    }
  }
  if (source !== 'youtube') append(local, 'created_at');
  if (source !== 'local') append(archived, 'cataloged_at');
  return `WITH page AS MATERIALIZED (${parts.join(' UNION ALL ')} ORDER BY added DESC, id LIMIT ? OFFSET ?)
    SELECT ${joinedTrackColumns} FROM page CROSS JOIN tracks t ON t.id = page.id ORDER BY page.added DESC, t.id`;
}

async function listCatalog(context, params, source) {
  const { db } = context;
  const q = params.get('q')?.trim();
  if (q?.length > 250) throw invalid();
  const limit = Number(params.get('limit') ?? 50);
  const offset = params.get('cursor') ? decodeCursor(params.get('cursor'))?.offset : 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid();
  const scope = source === 'local' ? local : source === 'youtube' ? archived : `((${local}) OR (${archived}))`;
  const fts = q && buildFtsMatchQuery(q);
  const { matches } = q ? await lookupCatalog(db, { query: q, source, type: 'tracks' }) : {};
  const ids = [];
  if (matches) ids.push(matchedTrackIds);
  if (fts) ids.push('SELECT s.id FROM tracks_fts CROSS JOIN tracks s ON s.rowid = tracks_fts.rowid WHERE tracks_fts MATCH ?');
  if (q && !ids.length) return { tracks: [], nextCursor: null, ...(params.get('includeTotal') === '1' && { total: 0 }) };
  const args = [...(matches?.bindings ?? []), ...(fts ? [fts] : [])];
  const prefix = ids.length ? `${matches ? matches.sql + ',' : 'WITH'} hits(id) AS MATERIALIZED (${ids.join(' UNION ')})` : '';
  const from = ids.length ? 'FROM hits CROSS JOIN tracks t ON t.id = hits.id' : 'FROM tracks t';
  const page = ids.length ? `${prefix} SELECT ${joinedTrackColumns} ${from} WHERE ${scope}
    ORDER BY ${addedAt} DESC, t.id LIMIT ? OFFSET ?` : browsePage(source);
  const [{ results }, count, state] = await Promise.all([
    db.prepare(page).bind(...args, limit + 1, offset).all(),
    params.get('includeTotal') === '1' ? db.prepare(`${prefix} SELECT COUNT(*) AS n ${from} WHERE ${scope}`)
      .bind(...args).first() : null,
    source === 'local' ? null : unavailableYouTubeTrackState(context),
  ]);
  return { tracks: results.slice(0, limit).map(t => formatUnifiedTrack(t, t.source === 'local' ? undefined : state)),
    nextCursor: results.length > limit ? encodeCursor({ offset: offset + limit }) : null,
    ...(count && { total: count.n }) };
}

// Keyset batches run only on an administrator's explicit maintenance request.
// The recording, prior data, provider epoch and session are checked again at
// commit. No registration of new recordings, no AI jobs, no client metadata.
export async function reconcileCatalog(context, input = {}) {
  const { db } = context;
  const { after = '', limit = 6, recoverSource = false } = input;
  if (Object.keys(input).some(k => !['after', 'limit', 'recoverSource'].includes(k))
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 6 || typeof recoverSource !== 'boolean'
    || typeof after !== 'string' || !/^[\w-]{0,256}$/u.test(after)) throw invalid();
  const { results } = await db.prepare(`SELECT t.id, t.source, t.source_id, t.recording_version AS current_recording_version,
      t.language, t.title, t.artist_id, t.album_id, t.updated_at,
      json_extract(t.metadata_json, '$.languageSource') AS language_source,
      json_type(t.metadata_json, '$.catalogOriginal.artist') AS manual_artist,
      json_type(t.metadata_json, '$.catalogOriginal.album') AS manual_album,
      json_extract(t.metadata_json, '$.youtubeAlbumId') AS remote_album,
      l.recording_version, l.status, l.r2_key, l.r2_etag
    FROM tracks t LEFT JOIN lyric_records l ON l.track_id = t.id
    WHERE t.id > ? AND t.availability <> 'deleted' AND (t.source = 'local' OR (${archived}))
      AND ((NULLIF(trim(t.language), '') IS NULL AND json_extract(t.metadata_json, '$.languageSource') IS NOT 'manual'
        AND l.status = 'ready' AND l.recording_version = t.recording_version)
        OR (t.source = 'youtube' AND ((t.artist_id IS NULL AND manual_artist IS NULL)
          OR (t.album_id IS NULL AND manual_album IS NULL)
          OR (t.language IS NULL AND language_source IS NOT 'manual')) AND ?))
    ORDER BY t.id LIMIT ?`).bind(after, Number(recoverSource), limit + 1).all();
  const page = results.slice(0, limit);
  const summary = { inspected: page.length, changed: 0, unresolved: 0, deferred: 0,
    next: results.length > limit ? page.at(-1).id : null };
  const source = recoverSource && page.some(t => t.source === 'youtube') && await context.youtube.getStatus(context);
  const signal = context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
  const pending = page.values();
  const consume = async () => {
    for (const row of pending) {
      let snapshot, fromLyrics;
      const fillLanguage = !row.language && row.language_source !== 'manual';
      let deferred = false;
      if (source?.enabled && source.status === 'ready' && isColdSourceId(row.id)
        && (!row.artist_id && !row.manual_artist || !row.album_id && !row.manual_album && !row.remote_album || fillLanguage)) {
        try {
          const track = await context.youtube.getTrack(context, row.id, { signal, creditEvidence: true });
          if (!row.current_recording_version || row.current_recording_version === track?.recordingVersion) {
            snapshot = toSnapshot(track, row.id, row.source_id, source.epoch);
          }
        } catch { deferred = true; }
      }
      if (fillLanguage && !snapshot?.language && row.status === 'ready' && row.recording_version === row.current_recording_version) {
        try { fromLyrics = sungLanguage(row, await readPublishedLyric(context.env, row)); }
        catch { deferred = true; }
      }
      const language = fillLanguage && (snapshot?.language || fromLyrics);
      const metadata = {};
      if (language) metadata.languageSource = fromLyrics ? 'lyrics' : 'provider';
      if (!row.artist_id && !row.manual_artist && snapshot?.metadata.youtubeArtists) metadata.youtubeArtists = snapshot.metadata.youtubeArtists;
      if (metadata.youtubeArtists && snapshot.metadata.youtubeArtistLine) metadata.youtubeArtistLine = snapshot.metadata.youtubeArtistLine;
      if (!row.album_id && !row.manual_album && !row.remote_album && snapshot?.metadata.youtubeAlbumId) metadata.youtubeAlbumId = snapshot.metadata.youtubeAlbumId;
      const album = row.remote_album || metadata.youtubeAlbumId;
      const link = album && !row.album_id && !row.manual_album;
      if (!Object.keys(metadata).length && !link) { summary[deferred ? 'deferred' : 'unresolved']++; continue; }
      const sourceGuard = snapshot ? ` AND EXISTS (SELECT 1 FROM extensions WHERE id = 'youtube' AND kind = 'source'
        AND enabled = 1 AND status = 'ready' AND epoch = ?)` : '';
      const lyricGuard = fromLyrics ? ` AND EXISTS (SELECT 1 FROM lyric_records WHERE track_id = tracks.id
        AND recording_version = tracks.recording_version AND r2_key = ? AND r2_etag = ? AND status = 'ready')` : '';
      const now = new Date(Math.max(Date.now(), (Date.parse(row.updated_at) || 0) + 1)).toISOString();
      const updated = await db.prepare(`UPDATE tracks SET
        metadata_json = json_patch(metadata_json, ?), language = COALESCE(?, language), updated_at = ?,
        album_id = COALESCE(album_id, (SELECT id FROM albums WHERE id = ? AND source = 'youtube' AND id = 'alb_youtube_' || source_id))
        WHERE id = ? AND updated_at = ? AND recording_version = ? AND availability <> 'deleted'
          AND (? OR EXISTS (SELECT 1 FROM albums WHERE id = ? AND source = 'youtube' AND id = 'alb_youtube_' || source_id))
          AND ${liveAdmin}${sourceGuard}${lyricGuard} RETURNING id`)
        .bind(JSON.stringify(metadata), language || null, now, link ? album : null, row.id, row.updated_at, row.current_recording_version,
          Number(Boolean(Object.keys(metadata).length)), link ? album : null, ...live(context),
          ...(snapshot ? [source.epoch] : []), ...(fromLyrics ? [row.r2_key, row.r2_etag] : [])).first();
      if (updated) summary.changed++;
      else summary[deferred || Object.keys(metadata).length ? 'deferred' : 'unresolved']++;
    }
  };
  await Promise.all([consume(), consume()]);
  return summary;
}

export async function handleArchiveAdmin(request, url, context, catalog, success) {
  const { pathname: path, searchParams } = url;
  if (context.session?.account?.role !== 'admin') throw new InstanceRequestError('FORBIDDEN', 403, 'Administrator required');
  if (path === '/api/admin/catalog/reconcile' && request.method === 'POST') {
    return success(await reconcileCatalog(context, await readBoundedJson(request, 4096)));
  }
  if (path === '/api/admin/catalog/tracks' && request.method === 'GET' && searchParams.has('source')) {
    const source = searchParams.get('source');
    if (!['local', 'all', 'youtube'].includes(source)) throw invalid();
    if (source !== 'local' || searchParams.get('q')?.trim()) return catalog(await listCatalog(context, searchParams, source));
  }
  const id = /^\/api\/admin\/catalog\/tracks\/(trk_youtube_[\w-]{11})$/u.exec(path)?.[1];
  return id ? manageArchived(context, request, id, catalog, success) : null;
}
