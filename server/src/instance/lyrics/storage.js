import { createLyricArtifactStore, validateLyricArtifact } from '../../services/lyricArtifactStore.js';
import { InstanceRequestError } from '../freshAuth.js';

export const unavailable = () => new InstanceRequestError('LYRICS_UNAVAILABLE', 503, 'Saved lyrics are temporarily unavailable');
export const conflict = () => new InstanceRequestError('LYRIC_RESULT_CHANGED', 409, 'The saved lyrics or recording changed');
export const invalid = () => new InstanceRequestError('INVALID_LYRICS', 422, 'Invalid lyric document');
const cannotWrite = () => new InstanceRequestError('FORBIDDEN', 403, 'A normal session is required to save shared lyrics');
const noTrack = () => new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
const versionFile = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/u;
const readable = `t.availability <> 'deleted' AND (t.source = 'local' OR EXISTS (
  SELECT 1 FROM account_track_registrations r WHERE r.account_id = ? AND r.track_id = t.id))`;
const writableTrack = `EXISTS (SELECT 1 FROM tracks t WHERE t.id = ? AND t.recording_version = ? AND ${readable}
  AND t.media_type = 'audio' AND t.language IS NOT 'instrumental')`;
const publicationIsCurrent = `COALESCE((SELECT revision FROM lyric_records WHERE track_id = ?), 0) = ?
  AND (SELECT r2_etag FROM lyric_records WHERE track_id = ?) IS ?`;
const lookupLeaseIsCurrent = `EXISTS (SELECT 1 FROM lyric_records WHERE track_id = ?
  AND recording_version = ? AND status = 'not_found' AND retry_after = ? AND retry_after > ?)`;

function canWriteLyrics({ accountId, session, subsonicLyrics }, automatic) {
  return Boolean(accountId && (session?.mode === 'normal' && session.account?.accountId === accountId
    || automatic && subsonicLyrics === true));
}

function publicationGuard(context, record, options = {}) {
  const clauses = [writableTrack, publicationIsCurrent];
  const args = [record.id, record.current_recording_version, context.accountId, record.id, record.revision, record.id, record.r2_etag];
  if (options.lookupLease) {
    clauses.push(lookupLeaseIsCurrent);
    args.push(record.id, record.current_recording_version, record.retry_after, new Date().toISOString());
  }
  return { clause: clauses.join(' AND '), args };
}

export async function assertLyricDraftCurrent(context, record) {
  const guard = publicationGuard(context, record);
  const match = await context.db.prepare(`SELECT 1 AS allowed WHERE ${guard.clause}`).bind(...guard.args).first();
  if (!match) throw conflict();
}

export async function readLyricTrack({ db, accountId }, trackId) {
  const record = await db.prepare(`SELECT t.id, t.source, t.source_id AS sourceId, t.availability, t.title, t.artist_display AS artist, t.album_display AS album,
      t.duration_sec AS duration, t.language, t.media_type, t.recording_version AS current_recording_version,
      l.recording_version, l.status, l.r2_key, l.r2_etag, l.retry_after, COALESCE(l.revision, 0) AS revision
    FROM tracks t LEFT JOIN lyric_records l ON l.track_id = t.id
    WHERE t.id = ? AND ${readable}`).bind(trackId, accountId).first();
  if (!record) throw noTrack();
  return record;
}

export function lyricRevision(record) {
  return {
    recordingVersion: record.current_recording_version,
    revision: record.revision,
    etag: record.recording_version === record.current_recording_version && record.status === 'ready' ? record.r2_etag : null,
  };
}

export function isInstrumental(record) {
  return record.language === 'instrumental' || (record.status === 'instrumental'
    && record.recording_version === record.current_recording_version);
}

export function assertAudio(record) {
  if (record.media_type !== 'audio' || isInstrumental(record)) {
    throw new InstanceRequestError('LYRICS_UNSUPPORTED', 422, 'Lyrics are unavailable for this track');
  }
}

export async function readPublishedLyric(env, record) {
  if (isInstrumental(record) || record.recording_version !== record.current_recording_version || record.status !== 'ready') return null;
  const baseStore = createLyricArtifactStore(env);
  const baseKey = baseStore.key(record.id);
  const versionPrefix = `${baseKey.slice(0, -5)}/`;
  const key = record.r2_key;
  if (!record.r2_etag || typeof key !== 'string' || (key !== baseKey && (!key.startsWith(versionPrefix)
    || !versionFile.test(key.slice(versionPrefix.length))))) throw unavailable();
  // Reuse the artifact validator and size guard with the D1-selected file. The
  // binding only reads the verified private key for this track.
  const store = key === baseKey ? baseStore : createLyricArtifactStore({ MEDIA_PREFIX: env.MEDIA_PREFIX,
    MEDIA_BUCKET: { get: () => env.MEDIA_BUCKET.get(key) } });
  const saved = await store.get(record.id);
  if (saved.state !== 'found' || saved.etag !== record.r2_etag || saved.artifact?.status !== 'ready') throw unavailable();
  return saved.artifact;
}

export async function claimAutomaticLyrics(context, record) {
  const { db, accountId } = context;
  if (!canWriteLyrics(context, true)) return null;
  const now = Date.now();
  if (record.recording_version === record.current_recording_version && Date.parse(record.retry_after) > now) return null;
  const stamp = new Date(now).toISOString();
  const retryAfter = new Date(now + 10 * 60_000).toISOString();
  const claimed = await db.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, revision, retry_after, updated_at)
    SELECT ?, ?, 'not_found', ?, ?, ? WHERE ${writableTrack}
      AND COALESCE((SELECT revision FROM lyric_records WHERE track_id = ?), 0) = ?
    ON CONFLICT(track_id) DO UPDATE SET recording_version = excluded.recording_version,
      status = 'not_found', source = NULL, r2_key = NULL, r2_etag = NULL, has_translation = 0,
      retry_after = excluded.retry_after, updated_at = excluded.updated_at
    WHERE lyric_records.recording_version <> excluded.recording_version OR (lyric_records.status = 'not_found'
      AND (lyric_records.retry_after IS NULL OR lyric_records.retry_after <= ?))
    RETURNING recording_version, status, r2_key, r2_etag, retry_after, revision`)
    .bind(record.id, record.current_recording_version, record.revision || 1, retryAfter, stamp,
      record.id, record.current_recording_version, accountId,
      record.id, record.revision, stamp).first();
  return claimed ? { ...record, ...claimed } : null;
}

export async function releaseAutomaticLyricsClaim({ db }, record) {
  await db.prepare(`UPDATE lyric_records SET retry_after = NULL WHERE track_id = ? AND recording_version = ?
    AND revision = ? AND status = 'not_found' AND retry_after = ?`)
    .bind(record.id, record.current_recording_version, record.revision, record.retry_after).first();
}

export async function publishLyric(context, record, artifact, options) {
  const { db, env } = context;
  if (!canWriteLyrics(context, options?.automatic)) throw cannotWrite();
  const bucket = env.MEDIA_BUCKET;
  let key = null;
  let etag = null;
  if (artifact) {
    const checked = validateLyricArtifact(artifact, { expectedSongId: record.id });
    if (!checked.valid) throw invalid();
    artifact = checked.artifact;
    const baseKey = createLyricArtifactStore(env).key(record.id);
    key = `${baseKey.slice(0, -5)}/${crypto.randomUUID()}.json`;
    const staged = await bucket.put(key, JSON.stringify(artifact), {
      onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    if (!staged?.etag) throw unavailable();
    etag = staged.etag;
  }

  // The commit checks the recording and current lyric version. A
  // failed or interrupted save never overwrites the object readers already hold.
  const guard = publicationGuard(context, record, options);
  const next = await db.prepare(`INSERT INTO lyric_records (
      track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, updated_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE ${guard.clause}
    ON CONFLICT(track_id) DO UPDATE SET recording_version = excluded.recording_version, status = excluded.status,
      source = excluded.source, r2_key = excluded.r2_key, r2_etag = excluded.r2_etag, revision = excluded.revision,
      has_translation = excluded.has_translation, retry_after = NULL, updated_at = excluded.updated_at
    RETURNING revision`).bind(record.id, record.current_recording_version, artifact ? 'ready' : 'not_found',
    artifact?.original.source ?? null, key, etag, record.revision + 1, artifact?.translation ? 1 : 0,
    artifact?.updatedAt ?? new Date().toISOString(), ...guard.args).first();
  if (!next) {
    // It is safe to remove a unique staged file only after D1 confirms the CAS
    // changed no row. On an ambiguous storage failure leave it unreferenced.
    if (key) await bucket.delete(key).catch(() => {});
    throw conflict();
  }
  return { recordingVersion: record.current_recording_version, revision: next.revision, etag, artifact };
}
