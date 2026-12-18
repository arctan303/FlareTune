import { buildTrackSearchFields } from '../sources/normalize.js';
import { ALBUM_ID_PREFIX, ARTIST_ID_PREFIX, extractBrowseId, TRACK_ID_PREFIX, YOUTUBE_SOURCE_ID } from '../sources/youtube/core.js';
import { assertExtensionReady } from '../sources/youtube/extension-store.js';
import { assertPublicVideo } from '../sources/youtube/public-visibility.js';
import { isValidSongLanguage } from '../utils/songLanguage.js';
import { createRequestSingleFlight } from '../utils/sharedRequestTask.js';
import { InstanceRequestError } from './freshAuth.js';

const maxColdTracks = 6;
const noPlan = Object.freeze({ trackIds: null, snapshots: null });
const lyricTrackFlights = new WeakMap();

export const isColdSourceId = id => typeof id === 'string' && id.startsWith(TRACK_ID_PREFIX)
  && /^[A-Za-z0-9_-]{11}$/u.test(id.slice(TRACK_ID_PREFIX.length));

const notFound = () => new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
const unavailable = () => new InstanceRequestError('SOURCE_UNAVAILABLE', 503, 'Track source is unavailable');
const currentSource = `EXISTS (SELECT 1 FROM extensions e WHERE e.id = 'youtube' AND e.kind = 'source'
  AND e.enabled = 1 AND e.status = 'ready' AND e.epoch = proof.epoch)`;
const compatibleIdentity = `NOT EXISTS (SELECT 1 FROM tracks occupied
  WHERE (occupied.id = proof.track_id OR (occupied.source = 'youtube' AND occupied.source_id = proof.source_id))
  AND (occupied.id <> proof.track_id OR occupied.source <> 'youtube' OR occupied.source_id <> proof.source_id
    OR occupied.availability = 'deleted'))`;
const proofs = `SELECT value AS payload, json_extract(value, '$.id') AS track_id,
  json_extract(value, '$.sourceId') AS source_id, json_extract(value, '$.epoch') AS epoch FROM json_each(?)`;

const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function verifiedCredits(track, fallback) {
  const entries = track.artists?.length ? track.artists : [{ id: track.artistId, name: fallback }];
  const seen = new Set();
  const result = [];
  for (const item of entries.slice(0, 32)) {
    const name = text(item?.name, 500);
    const id = item?.id;
    if (!name || typeof id !== 'string' || !id.startsWith(ARTIST_ID_PREFIX) || seen.has(id)) continue;
    let sourceId;
    try { sourceId = extractBrowseId(id, 'artist'); } catch { continue; }
    if (item.sourceId && item.sourceId !== sourceId) continue;
    const fields = buildTrackSearchFields({ title: name });
    seen.add(id);
    result.push({ id, sourceId, name, normalized: fields.title_norm, romanized: fields.romanized_norm, grams: fields.search_grams });
  }
  return result.length ? result : undefined;
}

export function toSnapshot(track, id, sourceId, epoch) {
  const title = text(track?.title, 1024);
  if (!title || track.id !== id || track.source !== YOUTUBE_SOURCE_ID || track.sourceId !== sourceId
    || track.mediaType !== 'audio' || track.availability?.status !== 'available') return null;
  const artist = text(track.artist, 1024);
  const album = text(track.album, 1024);
  const coverRef = text(track.coverUrl, 4096);
  const duration = Number.isFinite(track.duration) && track.duration >= 0 ? track.duration : null;
  let youtubeAlbumId;
  if (typeof track.albumId === 'string' && track.albumId.startsWith(ALBUM_ID_PREFIX)) {
    try { youtubeAlbumId = ALBUM_ID_PREFIX + extractBrowseId(track.albumId, 'album'); }
    catch { /* Some recordings lack a usable album ID. */ }
  }
  const youtubeArtists = verifiedCredits(track, artist);
  const known = new Set(youtubeArtists?.map(a => a.id));
  const youtubeArtistLine = youtubeArtists && track.artists?.some(a => !known.has(a.id))
    ? track.artists.slice(0, 32).map(a => ({ id: known.has(a.id) ? a.id : null,
      name: text(a.name, 500), source: 'youtube' })).filter(a => a.name) : undefined;
  return { id, sourceId, epoch, title, artist, album, duration, recordingVersion: text(track.recordingVersion, 256),
    coverRef: coverRef.startsWith('/media/covers/youtube?') ? coverRef : null,
    metadata: { youtubeAlbumId, youtubeArtists, youtubeArtistLine,
      languageSource: isValidSongLanguage(track.language) ? 'provider' : undefined },
    language: isValidSongLanguage(track.language) ? track.language : null,
    search: buildTrackSearchFields({ title, artist, album }),
  };
}

export async function prepareExternalRegistration(db, ids, sourceContext, { requireAll = false } = {}) {
  const wanted = [...new Set(ids.filter(isColdSourceId))];
  if (!wanted.length || !sourceContext?.youtube) return noPlan;
  const trackIds = JSON.stringify(wanted);
  const { results = [] } = await db.prepare(`SELECT t.id FROM json_each(?) j CROSS JOIN tracks t ON t.id = j.value
    WHERE t.source = 'youtube' AND t.id = 'trk_youtube_' || t.source_id
      AND t.availability <> 'deleted' AND t.source_verified_at IS NOT NULL`).bind(trackIds).all();
  const known = new Set(results.map(row => row.id));
  const missing = wanted.filter(id => !known.has(id));
  if (!missing.length) return { trackIds, snapshots: null };
  if (requireAll && missing.length > maxColdTracks) {
    throw new InstanceRequestError('EXTERNAL_TRACK_BATCH_LIMIT', 422, `Save at most ${maxColdTracks} new external tracks at a time`);
  }

  let state;
  try { state = await assertExtensionReady(sourceContext, { requireCredentials: true }); }
  catch (error) {
    if (!requireAll) return { trackIds, snapshots: null };
    if (error?.code === 'SOURCE_DISABLED' || error?.code === 'SOURCE_AUTH_EXPIRED') {
      throw new InstanceRequestError(error.code, 503, 'The external track source is unavailable');
    }
    throw unavailable();
  }
  const deadline = AbortSignal.timeout(6000);
  const signal = sourceContext.signal ? AbortSignal.any([sourceContext.signal, deadline]) : deadline;
  const verifyPublic = sourceContext.assertPublicVideo ?? assertPublicVideo;
  // Sample independently of client retry intervals so unavailable early IDs
  // cannot pin every retry to the same slice.
  const start = missing.length > maxColdTracks ? crypto.getRandomValues(new Uint32Array(1))[0] % missing.length : 0;
  const batch = [...missing.slice(start), ...missing.slice(0, start)].slice(0, maxColdTracks);
  const lookups = await Promise.allSettled(batch.map(async id => {
    const sourceId = id.slice(TRACK_ID_PREFIX.length);
    await verifyPublic(sourceId, signal);
    const track = await sourceContext.youtube.getTrack(sourceContext, id, { signal, creditEvidence: true });
    return toSnapshot(track, id, sourceId, state.epoch);
  }));
  const snapshots = lookups.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  if (requireAll && snapshots.length !== missing.length) {
    if (lookups.some(item => item.status === 'rejected' && item.reason?.status !== 404)) throw unavailable();
    throw notFound();
  }
  return snapshots.length ? { trackIds, snapshots: JSON.stringify(snapshots), epoch: state.epoch }
    : { trackIds, snapshots: null };
}

export async function assertRegistrationSourceCurrent(db, plan) {
  if (!plan.epoch) return;
  const state = await db.prepare("SELECT enabled, status, epoch FROM extensions WHERE id = 'youtube' AND kind = 'source'").first();
  if (!state?.enabled || state.status === 'disabled') {
    throw new InstanceRequestError('SOURCE_DISABLED', 503, 'The external track source was disabled');
  }
  if (state.status === 'auth_expired') {
    throw new InstanceRequestError('SOURCE_AUTH_EXPIRED', 503, 'The external track source requires authorization');
  }
  if (state.status !== 'ready') throw unavailable();
  if (state.epoch !== plan.epoch) throw new InstanceRequestError('SOURCE_CHANGED', 409, 'The external track source changed');
}

export function trackReferenceScope(encodedIds, plan = noPlan) {
  const prospective = plan.trackIds ? `OR (t.source = 'youtube' AND t.id = 'trk_youtube_' || t.source_id
    AND t.source_verified_at IS NOT NULL AND t.id IN (SELECT value FROM json_each(?)))` : '';
  const fallback = plan.snapshots
    ? `AND NOT EXISTS (SELECT 1 FROM (${proofs}) proof WHERE proof.track_id = requested.value
      AND ${currentSource} AND ${compatibleIdentity})` : '';
  return { predicate: `NOT EXISTS (SELECT 1 FROM json_each(?) requested
    WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = requested.value
      AND t.availability <> 'deleted' AND (t.source = 'local'
        OR (t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL) ${prospective})) ${fallback})`,
  bindings: [encodedIds, ...(plan.trackIds ? [plan.trackIds] : []), ...(plan.snapshots ? [plan.snapshots] : [])] };
}

function storeVerifiedSnapshots(db, plan, time, catalogedAt, operation) {
  const guard = `${currentSource} AND ${compatibleIdentity} AND (${operation.predicate})`;
  return db.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, artist_display, album_display,
      duration_sec, language, media_ref, cover_ref, metadata_json, capabilities_json,
      title_norm, artist_norm, album_norm, romanized_norm, search_grams, source_verified_at, cataloged_at, created_at, updated_at)
      SELECT proof.track_id, 'youtube', proof.source_id, json_extract(payload, '$.recordingVersion'),
        json_extract(payload, '$.title'), json_extract(payload, '$.artist'), json_extract(payload, '$.album'),
        json_extract(payload, '$.duration'), json_extract(payload, '$.language'), proof.source_id, json_extract(payload, '$.coverRef'),
        json_extract(payload, '$.metadata'),
        '{"stream":true,"seek":true,"cacheable":false,"offline":false}',
        json_extract(payload, '$.search.title_norm'), json_extract(payload, '$.search.artist_norm'),
        json_extract(payload, '$.search.album_norm'), json_extract(payload, '$.search.romanized_norm'),
        json_extract(payload, '$.search.search_grams'), ?, ?, ?, ?
      FROM (${proofs}) proof WHERE ${guard}
      ON CONFLICT(id) DO UPDATE SET
        recording_version = COALESCE(NULLIF(excluded.recording_version, ''), tracks.recording_version),
        title = excluded.title, artist_display = excluded.artist_display, album_display = excluded.album_display,
        duration_sec = COALESCE(excluded.duration_sec, tracks.duration_sec),
        language = COALESCE(tracks.language, excluded.language), cover_ref = COALESCE(tracks.cover_ref, excluded.cover_ref),
        metadata_json = json_patch(tracks.metadata_json, excluded.metadata_json),
        title_norm = excluded.title_norm, artist_norm = excluded.artist_norm, album_norm = excluded.album_norm,
        romanized_norm = excluded.romanized_norm, search_grams = excluded.search_grams,
        source_verified_at = excluded.source_verified_at, cataloged_at = COALESCE(tracks.cataloged_at, excluded.cataloged_at),
        updated_at = excluded.updated_at
      WHERE tracks.source_verified_at IS NULL`)
    .bind(time, catalogedAt, time, time, plan.snapshots, ...operation.bindings);
}

export function registrationStatements(db, plan, time, operation) {
  if (!plan.trackIds) return [];
  const statements = [];
  if (plan.snapshots) statements.push(storeVerifiedSnapshots(db, plan, time, time, operation));
  // Select only the submitted primary keys inside the guarded transaction.
  // A top-level source predicate makes SQLite walk the entire channel.
  statements.push(db.prepare(`UPDATE tracks SET cataloged_at = ? WHERE rowid IN (
    SELECT t.rowid FROM (SELECT value AS track_id FROM json_each(?)) proof
      CROSS JOIN tracks t ON t.id = proof.track_id
      WHERE t.cataloged_at IS NULL AND t.source = 'youtube' AND t.id = 'trk_youtube_' || t.source_id
        AND t.availability <> 'deleted' AND t.source_verified_at IS NOT NULL AND (${operation.predicate})
    )`).bind(time, plan.trackIds, ...operation.bindings));
  return statements;
}

export function ensureExternalLyricTrack(context, trackId, { signal = context.signal } = {}) {
  if (!context.youtube || !isColdSourceId(trackId)) return false;
  let flight = lyricTrackFlights.get(context.db);
  if (!flight) {
    flight = createRequestSingleFlight();
    lyricTrackFlights.set(context.db, flight);
  }
  return flight(trackId, ({ signal: sharedSignal }) => establishLyricTrack({ ...context, signal: sharedSignal }, trackId),
    { signal, executionContext: context.executionContext });
}

async function establishLyricTrack(context, trackId) {
  const { db } = context;
  const plan = await prepareExternalRegistration(db, [trackId], context, { requireAll: true });
  if (!plan.snapshots) return Boolean(plan.trackIds);
  context.signal.throwIfAborted();
  const now = new Date().toISOString();
  const written = await storeVerifiedSnapshots(db, plan, now, null, { predicate: '1', bindings: [] }).run();
  if (written.meta?.changes) return true;
  const found = await db.prepare(`SELECT id FROM tracks WHERE id = ? AND source = 'youtube'
    AND id = 'trk_youtube_' || source_id AND availability <> 'deleted' AND source_verified_at IS NOT NULL`).bind(trackId).first();
  if (found) return true;
  await assertRegistrationSourceCurrent(db, plan);
  return false;
}
