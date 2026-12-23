import { decodeCursor, encodeCursor } from '../sources/cursor.js';
import { buildFtsMatchQuery } from '../sources/normalize.js';
import { joinedTrackColumns } from '../sources/catalogRows.js';
import { formatUnifiedTrack } from '../sources/registry.js';
import { InstanceRequestError, liveAdmin } from './freshAuth.js';
import { archived, changeArchived } from './catalogArchiveEdits.js';
import { lookupCatalog, matchedTrackIds } from './catalogSearch.js';
import { isColdSourceId, toSnapshot } from './externalTrackRegistration.js';
import { readPublishedLyric, sungLanguage } from './lyrics/storage.js';
import { readBoundedJson } from './httpSecurity.js';
import { resolveRegistry, resolveUnavailableStates } from './sourceContext.js';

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
  const unavailableMap = await resolveUnavailableStates(context, [row.source]);
  return catalog(formatUnifiedTrack(row, unavailableMap.get(row.source)));
}

const local = "t.source = 'local' AND t.availability <> 'deleted'";
const addedAt = "CASE WHEN t.source = 'local' THEN t.created_at ELSE t.cataloged_at END";

// Each source has an index beginning with (source, availability, date, id).
// Merge only the keys for the requested page before loading track metadata.
// A single ORDER BY CASE over all sources scans the entire library.
function browsePage(source) {
  const parts = [];
  const bindings = [];
  function append(scope, date, scopeArgs = []) {
    for (const status of ["= 'available'", "IN ('source_disabled','auth_expired','temporarily_unavailable')"]) {
      parts.push(`SELECT t.id, t.${date} AS added FROM tracks t WHERE ${scope} AND t.availability ${status}`);
      bindings.push(...scopeArgs);
    }
  }
  if (source === 'local' || source === 'all') append(local, 'created_at');
  if (source === 'all') append(archived, 'cataloged_at');
  else if (source !== 'local') append(`${archived} AND t.source = ?`, 'cataloged_at', [source]);
  return {
    sql: `WITH page AS MATERIALIZED (${parts.join(' UNION ALL ')} ORDER BY added DESC, id LIMIT ? OFFSET ?)
      SELECT ${joinedTrackColumns} FROM page CROSS JOIN tracks t ON t.id = page.id ORDER BY page.added DESC, t.id`,
    bindings,
  };
}

async function listCatalog(context, params, source) {
  const { db } = context;
  const q = params.get('q')?.trim();
  if (q?.length > 250) throw invalid();
  const limit = Number(params.get('limit') ?? 50);
  const offset = params.get('cursor') ? decodeCursor(params.get('cursor'))?.offset : 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid();
  const scope = source === 'local' ? { sql: local, bindings: [] }
    : source === 'all' ? { sql: `((${local}) OR (${archived}))`, bindings: [] }
      : { sql: `(${archived} AND t.source = ?)`, bindings: [source] };
  const fts = q && buildFtsMatchQuery(q);
  const { matches } = q ? await lookupCatalog(db, { query: q, source, type: 'tracks' }) : {};
  const ids = [];
  if (matches) ids.push(matchedTrackIds);
  if (fts) ids.push('SELECT s.id FROM tracks_fts CROSS JOIN tracks s ON s.rowid = tracks_fts.rowid WHERE tracks_fts MATCH ?');
  if (q && !ids.length) return { tracks: [], nextCursor: null, ...(params.get('includeTotal') === '1' && { total: 0 }) };
  const args = [...(matches?.bindings ?? []), ...(fts ? [fts] : [])];
  const prefix = ids.length ? `${matches ? matches.sql + ',' : 'WITH'} hits(id) AS MATERIALIZED (${ids.join(' UNION ')})` : '';
  const from = ids.length ? 'FROM hits CROSS JOIN tracks t ON t.id = hits.id' : 'FROM tracks t';
  const browse = ids.length ? null : browsePage(source);
  const pageSql = ids.length ? `${prefix} SELECT ${joinedTrackColumns} ${from} WHERE ${scope.sql}
    ORDER BY ${addedAt} DESC, t.id LIMIT ? OFFSET ?` : browse.sql;
  const pageArgs = ids.length ? [...args, ...scope.bindings] : browse.bindings;
  const [{ results }, count] = await Promise.all([
    db.prepare(pageSql).bind(...pageArgs, limit + 1, offset).all(),
    params.get('includeTotal') === '1' ? db.prepare(`${prefix} SELECT COUNT(*) AS n ${from} WHERE ${scope.sql}`)
      .bind(...args, ...scope.bindings).first() : null,
  ]);
  const pageRows = results.slice(0, limit);
  const externalSources = [...new Set(pageRows.filter(t => t.source !== 'local').map(t => t.source))];
  const unavailableMap = externalSources.length ? await resolveUnavailableStates(context, externalSources) : new Map();
  return {
    tracks: pageRows.map(t => formatUnifiedTrack(t, t.source === 'local' ? undefined : unavailableMap.get(t.source))),
    nextCursor: results.length > limit ? encodeCursor({ offset: offset + limit }) : null,
    ...(count && { total: count.n }),
  };
}

// Keyset batches run only on an administrator's explicit maintenance request.
// The recording, prior data, provider epoch and session are checked again at
// commit. No registration of new recordings, no AI jobs, no client metadata.
export async function reconcileCatalog(context, input = {}) {
  const { db } = context;
  const registry = resolveRegistry(context);
  const { after = '', limit = 6, recoverSource = false } = input;
  if (Object.keys(input).some(k => !['after', 'limit', 'recoverSource'].includes(k))
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 6 || typeof recoverSource !== 'boolean'
    || typeof after !== 'string' || !/^[\w-]{0,256}$/u.test(after)) throw invalid();
  const { results } = await db.prepare(`SELECT t.id, t.source, t.source_id, t.recording_version AS current_recording_version,
      t.language, t.title, t.artist_id, t.album_id, t.updated_at,
      json_extract(t.metadata_json, '$.languageSource') AS language_source,
      json_type(t.metadata_json, '$.catalogOriginal.artist') AS manual_artist,
      json_type(t.metadata_json, '$.catalogOriginal.album') AS manual_album,
      COALESCE(json_extract(t.metadata_json, '$.providerAlbumId'), json_extract(t.metadata_json, '$.youtubeAlbumId')) AS remote_album,
      l.recording_version, l.status, l.r2_key, l.r2_etag
    FROM tracks t LEFT JOIN lyric_records l ON l.track_id = t.id
    WHERE t.id > ? AND t.availability <> 'deleted' AND (t.source = 'local' OR (${archived}))
      AND ((NULLIF(trim(t.language), '') IS NULL AND json_extract(t.metadata_json, '$.languageSource') IS NOT 'manual'
        AND l.status = 'ready' AND l.recording_version = t.recording_version)
        OR (t.source <> 'local' AND ((t.artist_id IS NULL AND manual_artist IS NULL)
          OR (t.album_id IS NULL AND manual_album IS NULL)
          OR (t.language IS NULL AND language_source IS NOT 'manual')) AND ?))
    ORDER BY t.id LIMIT ?`).bind(after, Number(recoverSource), limit + 1).all();
  const page = results.slice(0, limit);
  const summary = { inspected: page.length, changed: 0, unresolved: 0, deferred: 0,
    next: results.length > limit ? page.at(-1).id : null };
  const sourceStates = new Map();
  if (recoverSource) {
    const externalSources = [...new Set(page.filter(t => t.source !== 'local').map(t => t.source))];
    await Promise.all(externalSources.map(async sourceId => {
      const provider = registry.get(sourceId);
      if (provider?.isExternal) {
        sourceStates.set(sourceId, await provider.getStatus(context));
      }
    }));
  }
  const signal = context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
  const pending = page.values();
  const consume = async () => {
    for (const row of pending) {
      let snapshot, fromLyrics;
      const fillLanguage = !row.language && row.language_source !== 'manual';
      let deferred = false;
      const provider = row.source !== 'local' ? registry.get(row.source) : null;
      const state = sourceStates.get(row.source);
      if (state?.enabled && state.status === 'ready' && provider?.isExternal && isColdSourceId(row.id, registry)
        && (!row.artist_id && !row.manual_artist || !row.album_id && !row.manual_album && !row.remote_album || fillLanguage)) {
        try {
          const track = await provider.getTrack(context, row.id, { signal, creditEvidence: true, bypassStored: true });
          if (!row.current_recording_version || row.current_recording_version === track?.recordingVersion) {
            snapshot = toSnapshot(track, row.id, row.source_id, state.epoch, provider);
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
      const providerArtists = !row.artist_id && !row.manual_artist && snapshot?.metadata.providerArtists?.length
        ? snapshot.metadata.providerArtists : null;
      if (providerArtists) {
        metadata.providerArtists = providerArtists;
        if (snapshot.metadata.providerArtistLine) metadata.providerArtistLine = snapshot.metadata.providerArtistLine;
      }
      if (!row.album_id && !row.manual_album && !row.remote_album && snapshot?.metadata.providerAlbumId) {
        metadata.providerAlbumId = snapshot.metadata.providerAlbumId;
      }
      const album = row.remote_album || metadata.providerAlbumId;
      const link = album && !row.album_id && !row.manual_album;
      if (!Object.keys(metadata).length && !link) { summary[deferred ? 'deferred' : 'unresolved']++; continue; }
      const sourceGuard = snapshot ? ` AND EXISTS (SELECT 1 FROM extensions WHERE id = ? AND kind = 'source'
        AND enabled = 1 AND status = 'ready' AND epoch = ?)` : '';
      const lyricGuard = fromLyrics ? ` AND EXISTS (SELECT 1 FROM lyric_records WHERE track_id = tracks.id
        AND recording_version = tracks.recording_version AND r2_key = ? AND r2_etag = ? AND status = 'ready')` : '';
      const guard = `${liveAdmin}${sourceGuard}${lyricGuard}`;
      const guardArgs = [...live(context), ...(snapshot ? [row.source, state.epoch] : []),
        ...(fromLyrics ? [row.r2_key, row.r2_etag] : [])];
      const now = new Date(Math.max(Date.now(), (Date.parse(row.updated_at) || 0) + 1)).toISOString();
      const statements = [];
      if (providerArtists) {
        // Artists are now registered explicitly by the maintenance transaction
        // instead of the retired 0009 SQLite admission triggers.
        statements.push(db.prepare(`INSERT INTO artists
          (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
          SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
            json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'), ?, ?
          FROM json_each(?) WHERE ${liveAdmin}${sourceGuard} ON CONFLICT DO NOTHING`)
          .bind(row.source, now, now, JSON.stringify(providerArtists), ...live(context),
            ...(snapshot ? [row.source, state.epoch] : [])));
      }
      const updateIndex = statements.length;
      statements.push(db.prepare(`UPDATE tracks SET
        metadata_json = json_patch(metadata_json, ?), language = COALESCE(?, language), updated_at = ?,
        artist_id = COALESCE(artist_id, ?),
        album_id = COALESCE(album_id, (SELECT id FROM albums WHERE id = ? AND source = ? AND id = 'alb_' || source || '_' || source_id))
        WHERE id = ? AND updated_at = ? AND recording_version = ? AND availability <> 'deleted'
          AND (? OR EXISTS (SELECT 1 FROM albums WHERE id = ? AND source = ? AND id = 'alb_' || source || '_' || source_id))
          AND ${guard} RETURNING id`)
        .bind(JSON.stringify(metadata), language || null, now, providerArtists?.[0]?.id ?? null,
          link ? album : null, row.source, row.id, row.updated_at, row.current_recording_version,
          Number(Boolean(Object.keys(metadata).length)), link ? album : null, row.source, ...guardArgs));
      if (providerArtists?.length > 1) {
        statements.push(db.prepare(`INSERT INTO track_contributors (track_id, position, artist_id)
          SELECT ?, CAST(j.key AS INTEGER), json_extract(j.value, '$.id')
          FROM json_each(?) j
          WHERE CAST(j.key AS INTEGER) BETWEEN 1 AND 31
            AND EXISTS (SELECT 1 FROM artists a WHERE a.id = json_extract(j.value, '$.id')
              AND a.source = ? AND a.source_id = json_extract(j.value, '$.sourceId'))
            AND EXISTS (SELECT 1 FROM tracks t WHERE t.id = ? AND t.updated_at = ? AND t.artist_id = ?)
            AND ${guard}
          ON CONFLICT DO NOTHING`)
          .bind(row.id, JSON.stringify(providerArtists), row.source, row.id, now, providerArtists[0].id,
            ...guardArgs));
      }
      const updated = (await db.batch(statements))[updateIndex]?.results?.[0];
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
  const registry = resolveRegistry(context);
  if (path === '/api/admin/catalog/reconcile' && request.method === 'POST') {
    return success(await reconcileCatalog(context, await readBoundedJson(request, 4096)));
  }
  if (path === '/api/admin/catalog/tracks' && request.method === 'GET' && searchParams.has('source')) {
    const source = searchParams.get('source');
    const validSources = new Set(['all', ...registry.validSourceIds()]);
    if (!validSources.has(source)) throw invalid();
    if (source !== 'local' || searchParams.get('q')?.trim()) return catalog(await listCatalog(context, searchParams, source));
  }
  const id = /^\/api\/admin\/catalog\/tracks\/(trk_[A-Za-z0-9_-]+)$/u.exec(path)?.[1];
  return id && registry.isColdExternalTrackId(id) ? manageArchived(context, request, id, catalog, success) : null;
}
