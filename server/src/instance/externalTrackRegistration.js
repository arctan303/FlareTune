import { buildTrackSearchFields } from '../sources/normalize.js';
import { TRACK_ID_PREFIX, YOUTUBE_SOURCE_ID } from '../sources/youtube/core.js';
import { assertExtensionReady } from '../sources/youtube/extension-store.js';
import { assertPublicVideo } from '../sources/youtube/public-visibility.js';
import { isValidSongLanguage } from '../utils/songLanguage.js';
import { InstanceRequestError } from './freshAuth.js';

const maxColdTracks = 6;
const noPlan = Object.freeze({ snapshots: null });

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

function toSnapshot(track, id, sourceId, epoch) {
  const title = text(track?.title, 1024);
  if (!title || track.id !== id || track.source !== YOUTUBE_SOURCE_ID || track.sourceId !== sourceId
    || track.mediaType !== 'audio' || track.availability?.status !== 'available') return null;
  const artist = text(track.artist, 1024);
  const album = text(track.album, 1024);
  const coverRef = text(track.coverUrl, 4096);
  const duration = Number.isFinite(track.duration) && track.duration >= 0 ? track.duration : null;
  return { id, sourceId, epoch, title, artist, album, duration, recordingVersion: text(track.recordingVersion, 256),
    coverRef: coverRef.startsWith('/media/covers/youtube?') ? coverRef : null,
    language: isValidSongLanguage(track.language) ? track.language : null,
    search: buildTrackSearchFields({ title, artist, album }),
  };
}

export async function prepareExternalRegistration(db, accountId, ids, sourceContext, { requireAll = false } = {}) {
  const wanted = [...new Set(ids.filter(isColdSourceId))];
  if (!wanted.length || !sourceContext?.youtube) return noPlan;
  const { results: owned = [] } = await db.prepare(`SELECT r.track_id FROM json_each(?) j
    JOIN account_track_registrations r ON r.account_id = ? AND r.track_id = j.value`)
    .bind(JSON.stringify(wanted), accountId).all();
  const known = new Set(owned.map(row => row.track_id));
  const missing = wanted.filter(id => !known.has(id));
  if (!missing.length) return noPlan;
  if (requireAll && missing.length > maxColdTracks) {
    throw new InstanceRequestError('EXTERNAL_TRACK_BATCH_LIMIT', 422, `Save at most ${maxColdTracks} new external tracks at a time`);
  }

  let state;
  try { state = await assertExtensionReady(sourceContext, { requireCredentials: true }); }
  catch (error) {
    if (!requireAll) return noPlan;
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
    const track = await sourceContext.youtube.getTrack(sourceContext, id, { signal });
    return toSnapshot(track, id, sourceId, state.epoch);
  }));
  const snapshots = lookups.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  if (requireAll && snapshots.length !== missing.length) {
    if (lookups.some(item => item.status === 'rejected' && item.reason?.status !== 404)) throw unavailable();
    throw notFound();
  }
  return snapshots.length ? { snapshots: JSON.stringify(snapshots), epoch: state.epoch } : noPlan;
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

export function trackReferenceScope(accountId, encodedIds, plan = noPlan) {
  const fallback = plan.snapshots
    ? `AND NOT EXISTS (SELECT 1 FROM (${proofs}) proof WHERE proof.track_id = requested.value
      AND ${currentSource} AND ${compatibleIdentity})` : '';
  return { predicate: `NOT EXISTS (SELECT 1 FROM json_each(?) requested
    WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = requested.value
      AND (t.source = 'local' OR EXISTS (SELECT 1 FROM account_track_registrations r
        WHERE r.account_id = ? AND r.track_id = t.id))) ${fallback})`,
  bindings: plan.snapshots ? [encodedIds, accountId, plan.snapshots] : [encodedIds, accountId] };
}

export function registrationStatements(db, plan, accountId, via, time, operation) {
  if (!plan.snapshots) return [];
  const guard = `${currentSource} AND ${compatibleIdentity} AND (${operation.predicate})`;
  const statements = [
    db.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, artist_display, album_display,
      duration_sec, language, media_ref, cover_ref, capabilities_json,
      title_norm, artist_norm, album_norm, romanized_norm, search_grams, created_at, updated_at)
      SELECT proof.track_id, 'youtube', proof.source_id, json_extract(payload, '$.recordingVersion'),
        json_extract(payload, '$.title'), json_extract(payload, '$.artist'), json_extract(payload, '$.album'),
        json_extract(payload, '$.duration'), json_extract(payload, '$.language'), proof.source_id, json_extract(payload, '$.coverRef'),
        '{"stream":true,"seek":true,"cacheable":false,"offline":false}',
        json_extract(payload, '$.search.title_norm'), json_extract(payload, '$.search.artist_norm'),
        json_extract(payload, '$.search.album_norm'), json_extract(payload, '$.search.romanized_norm'),
        json_extract(payload, '$.search.search_grams'), ?, ?
      FROM (${proofs}) proof WHERE ${guard} ON CONFLICT DO NOTHING`)
      .bind(time, time, plan.snapshots, ...operation.bindings),
    db.prepare(`INSERT INTO account_track_registrations (account_id, track_id, registered_via, created_at)
      SELECT ?, proof.track_id, ?, ? FROM (${proofs}) proof
      JOIN tracks t ON t.id = proof.track_id AND t.source = 'youtube' AND t.source_id = proof.source_id
      WHERE ${guard} ON CONFLICT DO NOTHING`)
      .bind(accountId, via, time, plan.snapshots, ...operation.bindings),
  ];
  return statements;
}
