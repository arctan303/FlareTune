import { chineseScriptSql, targetLanguageSql } from './policy.js';
import { getCurrentLyricTranslationDecision } from '../../services/lyricTranslationPolicy.js';
import { createLyricArtifactStore, validateLyricArtifact } from '../../services/lyricArtifactStore.js';
import { resolveColdLyricTrack } from '../externalTrackRegistration.js';
import { InstanceRequestError, liveNormalSession } from '../freshAuth.js';
import { resolveRegistry } from '../sourceContext.js';

export const unavailable = () => new InstanceRequestError('LYRICS_UNAVAILABLE', 503, 'Saved lyrics are temporarily unavailable');
export const conflict = () => new InstanceRequestError('LYRIC_RESULT_CHANGED', 409, 'The saved lyrics or recording changed');
export const invalid = () => new InstanceRequestError('INVALID_LYRICS', 422, 'Invalid lyric document');
const cannotWrite = () => new InstanceRequestError('FORBIDDEN', 403, 'A normal session is required to save shared lyrics');
const noTrack = () => new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
const versionFile = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/u;
const verifiedTrack = `(t.source = 'local' OR t.source_verified_at IS NOT NULL)`;
const writableTrack = `EXISTS (SELECT 1 FROM tracks t WHERE t.id = ? AND t.recording_version = ? AND t.availability <> 'deleted'
  AND ${verifiedTrack} AND t.media_type = 'audio' AND t.language IS NOT 'instrumental')`;
const publicationIsCurrent = `COALESCE((SELECT revision FROM lyric_records WHERE track_id = ?), 0) = ?
  AND (SELECT r2_etag FROM lyric_records WHERE track_id = ?) IS ?`;
const lookupLeaseIsCurrent = `EXISTS (SELECT 1 FROM lyric_records WHERE track_id = ?
  AND recording_version = ? AND status = 'not_found' AND retry_after = ? AND retry_after > ?)`;

function canWriteLyrics({ accountId, session, subsonicLyrics }, automatic) {
  return Boolean(accountId && (session?.mode === 'normal' && session.account?.accountId === accountId
    || automatic && subsonicLyrics === true));
}

function lyricWriteAuthority({ session, accountId }, time) {
  return session?.mode === 'normal'
    ? { clause: liveNormalSession, args: [session.tokenHash, accountId, time] }
    : { clause: '1', args: [] };
}

// Saved lyrics belong to the track_id and remain writable on a withdrawn or
// cold external recording. An initial write for a recording with no lyric row
// still requires the exact verified source epoch captured during metadata
// resolution, so a disabled or rotated source cannot seed new lyrics.
function writableGuard(record) {
  if (record.tracks_backed) {
    return { clause: writableTrack, args: [record.id, record.current_recording_version] };
  }
  // Only a real publication (ready/instrumental) or an explicit manual entry
  // keeps a cold recording writable. An automatic negative cache must never
  // seed writes while its source is disabled or rotated.
  const saved = `EXISTS (SELECT 1 FROM lyric_records WHERE track_id = ? AND recording_version = ?
    AND (status IN ('ready', 'instrumental') OR source = 'manual'))`;
  const savedArgs = [record.id, record.current_recording_version];
  if (!record.source_epoch) return { clause: saved, args: savedArgs };
  const liveSource = `EXISTS (SELECT 1 FROM extensions e WHERE e.id = ? AND e.kind = 'source'
    AND e.enabled = 1 AND e.status = 'ready' AND e.epoch = ?)`;
  return { clause: `(${saved} OR ${liveSource})`, args: [...savedArgs, record.source, record.source_epoch] };
}

function publicationGuard(record, options = {}) {
  const writable = writableGuard(record);
  const clauses = [writable.clause, publicationIsCurrent];
  const args = [...writable.args, record.id, record.revision, record.id, record.r2_etag];
  if (options.lookupLease) {
    clauses.push(lookupLeaseIsCurrent);
    args.push(record.id, record.current_recording_version, record.retry_after, new Date().toISOString());
  }
  return { clause: clauses.join(' AND '), args };
}

export async function assertLyricDraftCurrent(context, record) {
  const guard = publicationGuard(record);
  const match = await context.db.prepare(`SELECT 1 AS allowed WHERE ${guard.clause}`).bind(...guard.args).first();
  if (!match) throw conflict();
}

async function readColdLyricPrefs(context) {
  const row = await context.db.prepare(`SELECT ${chineseScriptSql} AS chineseScript, ${targetLanguageSql} AS targetLanguage`).first();
  return { chineseScript: row?.chineseScript ?? null, targetLanguage: row?.targetLanguage ?? 'zh' };
}

function coldRecord(match, lyric, snapshot, sourceEpoch, prefs) {
  const lyricRow = lyric ?? {};
  return {
    id: snapshot?.id ?? `${match.provider.idPrefixes?.track ?? 'trk_' + match.provider.id + '_'}${match.sourceId}`,
    source: snapshot?.source ?? match.provider.id,
    sourceId: snapshot?.sourceId ?? match.sourceId,
    availability: 'available',
    title: snapshot?.title ?? '',
    artist: snapshot?.artist ?? '',
    album: snapshot?.album ?? '',
    duration: snapshot?.duration ?? null,
    language: snapshot?.language ?? null,
    media_type: 'audio',
    current_recording_version: snapshot?.recordingVersion ?? lyricRow.recording_version ?? '',
    recording_version: lyricRow.recording_version ?? null,
    status: lyricRow.status ?? null,
    lyric_source: lyricRow.source ?? null,
    r2_key: lyricRow.r2_key ?? null,
    r2_etag: lyricRow.r2_etag ?? null,
    retry_after: lyricRow.retry_after ?? null,
    revision: lyricRow.revision ?? 0,
    verified: 1,
    tracks_backed: false,
    source_epoch: sourceEpoch ?? null,
    ...(prefs !== undefined ? { chineseScript: prefs.chineseScript, targetLanguage: prefs.targetLanguage } : {}),
  };
}

export async function readLyricTrack(context, trackId, { signal = context.signal, resolveExternal = true,
  includeScript = false, requireMetadata = false } = {}) {
  const read = () => context.db.prepare(`SELECT t.id, t.source, t.source_id AS sourceId, t.availability, t.title, t.artist_display AS artist, t.album_display AS album,
      t.duration_sec AS duration, t.language, t.media_type, t.recording_version AS current_recording_version,
      l.recording_version, l.status, l.source AS lyric_source, l.r2_key, l.r2_etag, l.retry_after, COALESCE(l.revision, 0) AS revision,
      ${verifiedTrack} AS verified${includeScript ? `,
      ${chineseScriptSql} AS chineseScript,
      ${targetLanguageSql} AS targetLanguage` : ''}
    FROM tracks t LEFT JOIN lyric_records l ON l.track_id = t.id
    WHERE t.id = ?`).bind(trackId).first();
  const record = await read();
  if (record?.availability === 'deleted') throw noTrack();
  if (record?.verified) {
    record.tracks_backed = true;
    return record;
  }
  const registry = resolveRegistry(context);
  const match = registry.resolveById(trackId, 'track');
  if (!match || match.provider.id === 'local') throw noTrack();
  const lyric = await context.db.prepare(`SELECT recording_version, status, source, r2_key, r2_etag, retry_after, revision
    FROM lyric_records WHERE track_id = ?`).bind(trackId).first();
  if (lyric) {
    // An automatic negative cache is not content: when its source cannot be
    // resolved, surface the failure instead of quietly returning empty data.
    const negativeOnly = lyric.status === 'not_found' && lyric.source !== 'manual';
    let resolved = null;
    if (resolveExternal && (requireMetadata || lyric.status !== 'ready' || negativeOnly)) {
      try { resolved = await resolveColdLyricTrack(context, trackId, { signal }); }
      catch (error) {
        if (negativeOnly || (requireMetadata && lyric.status !== 'ready')) throw error;
        // A saved legal lyric stays readable when its source is offline.
      }
    }
    const prefs = includeScript ? await readColdLyricPrefs(context) : undefined;
    return coldRecord(match, lyric, resolved?.snapshot ?? null, resolved?.epoch ?? null, prefs);
  }
  if (!resolveExternal) throw noTrack();
  const resolved = await resolveColdLyricTrack(context, trackId, { signal });
  if (!resolved) throw noTrack();
  const prefs = includeScript ? await readColdLyricPrefs(context) : undefined;
  return coldRecord(match, null, resolved.snapshot ?? null, resolved.epoch ?? null, prefs);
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

export function isLyricManuallyCleared(record) {
  return record.recording_version === record.current_recording_version && record.status === 'not_found'
    && record.lyric_source === 'manual';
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
  const { db } = context;
  if (!canWriteLyrics(context, true)) return null;
  const now = Date.now();
  if (record.recording_version === record.current_recording_version && Date.parse(record.retry_after) > now) return null;
  const stamp = new Date(now).toISOString();
  const retryAfter = new Date(now + 10 * 60_000).toISOString();
  const authority = lyricWriteAuthority(context, stamp);
  const writable = writableGuard(record);
  const claimed = await db.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, revision, retry_after, updated_at)
    SELECT ?, ?, 'not_found', ?, ?, ? WHERE ${writable.clause}
      AND COALESCE((SELECT revision FROM lyric_records WHERE track_id = ?), 0) = ?
      AND ${authority.clause}
    ON CONFLICT(track_id) DO UPDATE SET recording_version = excluded.recording_version,
      status = 'not_found', source = NULL, r2_key = NULL, r2_etag = NULL, has_translation = 0,
      retry_after = excluded.retry_after, updated_at = excluded.updated_at
    WHERE lyric_records.recording_version <> excluded.recording_version OR (lyric_records.status = 'not_found'
      AND lyric_records.source IS NOT 'manual'
      AND (lyric_records.retry_after IS NULL OR lyric_records.retry_after <= ?))
    RETURNING recording_version, status, r2_key, r2_etag, retry_after, revision`)
    .bind(record.id, record.current_recording_version, record.revision || 1, retryAfter, stamp,
      ...writable.args, record.id, record.revision, ...authority.args, stamp).first();
  return claimed ? { ...record, ...claimed } : null;
}

export async function releaseAutomaticLyricsClaim({ db }, record) {
  await db.prepare(`UPDATE lyric_records SET retry_after = NULL WHERE track_id = ? AND recording_version = ?
    AND revision = ? AND status = 'not_found' AND retry_after = ?`)
    .bind(record.id, record.current_recording_version, record.revision, record.retry_after).first();
}

// Only a verified, saved decision for these exact lyrics and this recording
// qualifies. A UI preview, translation target or unsigned client tag never does.
export function sungLanguage(record, artifact) {
  if (record.language || artifact?.songId !== record.id || artifact.translationDecision?.basis !== 'ai') return null;
  const decision = getCurrentLyricTranslationDecision(artifact, record, {
    targetLanguage: artifact.translationDecision.targetLanguage,
  });
  return decision?.sourceLanguage ?? null;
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

  // A write without a file records an explicit clear, distinct from an automatic miss.
  const source = artifact ? artifact.original.source : 'manual';
  // The commit checks the session, recording and current lyric version. A
  // failed or interrupted save never overwrites the object readers already hold.
  const guard = publicationGuard(record, options);
  const authority = lyricWriteAuthority(context, new Date().toISOString());
  const commit = db.prepare(`INSERT INTO lyric_records (
      track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, updated_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE ${guard.clause} AND ${authority.clause}
    ON CONFLICT(track_id) DO UPDATE SET recording_version = excluded.recording_version, status = excluded.status,
      source = excluded.source, r2_key = excluded.r2_key, r2_etag = excluded.r2_etag, revision = excluded.revision,
      has_translation = excluded.has_translation, retry_after = NULL, updated_at = excluded.updated_at
    RETURNING revision`).bind(record.id, record.current_recording_version, artifact ? 'ready' : 'not_found',
    source, key, etag, record.revision + 1, artifact?.translation ? 1 : 0,
    artifact?.updatedAt ?? new Date().toISOString(), ...guard.args, ...authority.args);
  const language = sungLanguage(record, artifact);
  // Cold external recordings have no tracks row; the guarded UPDATE simply
  // matches no row while the lyric publication still commits independently.
  const updated = language ? await db.batch([
    commit,
    db.prepare(`UPDATE tracks SET language = ?, updated_at = ?,
      metadata_json = json_set(metadata_json, '$.languageSource', 'lyrics')
      WHERE id = ? AND recording_version = ? AND NULLIF(trim(language), '') IS NULL
        AND json_extract(metadata_json, '$.languageSource') IS NOT 'manual'
        AND EXISTS (SELECT 1 FROM lyric_records WHERE track_id = tracks.id
          AND recording_version = tracks.recording_version AND r2_key = ? AND r2_etag = ?) RETURNING language`)
      .bind(language, new Date().toISOString(), record.id, record.current_recording_version, key, etag),
  ]) : null;
  const next = updated ? updated[0].results?.[0] : await commit.first();
  if (updated?.[1]?.results?.[0]) record.language = updated[1].results[0].language;
  if (!next) {
    // It is safe to remove a unique staged file only after D1 confirms the CAS
    // changed no row. On an ambiguous storage failure leave it unreferenced.
    if (key) await bucket.delete(key).catch(() => {});
    throw conflict();
  }
  return { recordingVersion: record.current_recording_version, revision: next.revision, etag, artifact };
}
