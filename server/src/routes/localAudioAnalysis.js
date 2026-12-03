import { AUTH_REQUEST_HEADER, AUTH_REQUEST_VALUE, readBoundedJson } from '../instance/httpSecurity.js';
import { listeningConcurrencyReady } from '../instance/listeningSchema.js';
import {
  audioPropertiesDto, inspectAudioObject, ownedAudioPath, readAudioRow, strongAudioVersion, supportedAudioPath,
} from '../services/songAudioProperties.js';
import { mediaPrefix } from '../services/adminMusicMedia.js';
import { resolveMediaObjectKey } from '../utils/mediaObjectKey.js';

const PREFIX = '/api/admin/catalog/audio-analysis';
const failureReasons = new Set(['invalid_audio', 'no_loudness', 'analysis_timeout', 'size_limit']);
const LEASE_MS = 12 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const output = (data, status = 200) => Response.json(
  status < 400 ? { ok: true, data } : { ok: false, error: data }, {
    status, headers: { 'Cache-Control': 'private, no-store' },
  },
);
const keyFor = (path, env) => typeof path === 'string' && path.startsWith('/media/') && supportedAudioPath(path)
  && ownedAudioPath(path) === path && resolveMediaObjectKey(path, env);
const itemFor = (path, row) => ({
  path, ...audioPropertiesDto(row), state: row.analysis_state, ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
});
async function deferClaim(db, key, token, now) {
  return db.prepare(`UPDATE Song_Audio_Properties SET lease_token = NULL, lease_until = ?, updated_at = ?
    WHERE object_key = ? AND lease_token = ? AND lease_until > ? RETURNING *`)
    .bind(now + RETRY_MS, now, key, token, now).first();
}

async function pendingAudio(db, env) {
  const prefix = `${mediaPrefix(env)}/`;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const now = Date.now();
    const token = crypto.randomUUID();
    // Check readiness and reserve exactly one key in a single D1 write.
    const row = await db.prepare(`UPDATE Song_Audio_Properties SET lease_token = ?, lease_until = ?
      WHERE object_key = (SELECT object_key FROM Song_Audio_Properties
        WHERE analysis_state = 'pending' AND object_missing = 0 AND lease_until <= ?
          AND substr(object_key, 1, ?) = ?
          AND (lower(substr(object_key, -4)) IN ('.mp3', '.wav', '.ogg', '.m4a', '.aac', '.wma')
            OR lower(substr(object_key, -5)) = '.flac')
        ORDER BY updated_at, object_key LIMIT 1) RETURNING *`)
      .bind(token, now + LEASE_MS, now, prefix.length, prefix).first();
    if (!row) return null;
    const path = '/media/' + row.object_key.slice(prefix.length).split('/').map(encodeURIComponent).join('/');
    if (keyFor(path, env) === row.object_key) {
      try {
        const current = await inspectAudioObject(db, env.MEDIA_BUCKET, row.object_key);
        if (current?.analysis_state === 'pending' && current.lease_token === token && current.lease_until > Date.now()) {
          return { ...itemFor(path, current), leaseToken: token };
        }
      } catch { /* A transient HEAD failure delays only this key. */ }
    } else {
      await db.prepare(`UPDATE Song_Audio_Properties SET analysis_state = 'failed', failure_reason = 'invalid_audio',
        lease_token = NULL, lease_until = 0, updated_at = ? WHERE object_key = ? AND lease_token = ?`)
        .bind(now, row.object_key, token).run();
    }
    await deferClaim(db, row.object_key, token, Date.now());
  }
  return null;
}

export async function handleLocalAudioAnalysisRoute(request, url, db, session, env) {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + '/')) return null;
  if (session?.mode !== 'normal' || session?.account?.role !== 'admin') return output('FORBIDDEN', 403);
  if (!env.MEDIA_BUCKET?.head || !mediaPrefix(env) || !await listeningConcurrencyReady(db)) {
    return output('AUDIO_ANALYSIS_UNAVAILABLE', 503);
  }
  if (['GET', 'POST'].includes(request.method) && url.pathname === PREFIX + '/pending') {
    // Existing CLI pollers use GET with this non-simple request header.
    if (request.method === 'GET' && (request.headers.get(AUTH_REQUEST_HEADER) !== AUTH_REQUEST_VALUE
      || (request.headers.has('Origin') && request.headers.get('Origin') !== url.origin))) return output('FORBIDDEN', 403);
    return output({ item: await pendingAudio(db, env) });
  }
  if (request.method === 'GET' && url.pathname === PREFIX + '/catalog') {
    const after = url.searchParams.get('after') || '';
    if (after.length > 256) return output('INVALID_QUERY', 400);
    const result = await db.prepare(`SELECT id, audio_url FROM Songs WHERE id > ? AND audio_url IS NOT NULL
      ORDER BY id LIMIT 100`).bind(after).all();
    const rows = result.results || [];
    const items = rows.flatMap(song => {
      const path = ownedAudioPath(song.audio_url);
      return keyFor(path, env) ? [{ id: song.id, path }] : [];
    });
    return output({ items, next: rows.length === 100 ? rows.at(-1).id : null });
  }
  if (url.pathname !== PREFIX || !['POST', 'PUT'].includes(request.method)) return output('NOT_FOUND', 404);
  const value = await readBoundedJson(request, 4096);
  const key = keyFor(value.path, env);
  if (!key) return output('INVALID_AUDIO_PATH', 400);
  if (request.method === 'POST') {
    const row = await inspectAudioObject(db, env.MEDIA_BUCKET, key);
    return row ? output({ item: itemFor(value.path, row) }) : output('AUDIO_NOT_FOUND', 404);
  }
  const { audioVersion, audioSizeBytes, trackGainDb, trackPeak, failureReason, leaseToken, retryLater } = value;
  const leaseValid = typeof leaseToken === 'string' && /^[0-9a-f-]{36}$/.test(leaseToken);
  const failed = failureReasons.has(failureReason) && trackGainDb === undefined && trackPeak === undefined;
  const complete = failureReason === undefined && Number.isFinite(trackGainDb) && Math.abs(trackGainDb) <= 100
    && Number.isFinite(trackPeak) && trackPeak > 0 && trackPeak <= 16;
  const deferred = retryLater === true && leaseValid && trackGainDb === undefined && trackPeak === undefined && failureReason === undefined;
  if (!strongAudioVersion(audioVersion) || !Number.isSafeInteger(audioSizeBytes) || audioSizeBytes < 1
    || (leaseToken !== undefined && !leaseValid) || (retryLater !== undefined ? !deferred : !failed && !complete)) {
    return output('INVALID_AUDIO_ANALYSIS', 400);
  }
  if (deferred) {
    const row = await readAudioRow(db, key);
    if (row?.audio_version !== audioVersion || row.size_bytes !== audioSizeBytes) return output('AUDIO_VERSION_CHANGED', 409);
    const retry = await deferClaim(db, key, leaseToken, Date.now());
    return retry ? output({ item: itemFor(value.path, retry) }) : output('AUDIO_ANALYSIS_LEASE_LOST', 409);
  }
  const current = await inspectAudioObject(db, env.MEDIA_BUCKET, key);
  if (current?.audio_version !== audioVersion || current.size_bytes !== audioSizeBytes) {
    return output('AUDIO_VERSION_CHANGED', 409);
  }
  if (current.analysis_state === 'complete') return output({ item: itemFor(value.path, current) });
  const now = Date.now();
  // A concurrent failed report can never replace a completed measurement.
  const updated = await db.prepare(`UPDATE Song_Audio_Properties
    SET analysis_state = ?, track_gain_db = ?, track_peak = ?, failure_reason = ?, updated_at = ?, lease_token = NULL, lease_until = 0
    WHERE object_key = ? AND object_generation = ? AND object_missing = 0 AND analysis_state <> 'complete'
      AND (? IS NULL OR (lease_token = ? AND lease_until > ?)) RETURNING *`)
    .bind(complete ? 'complete' : 'failed', trackGainDb ?? null, trackPeak ?? null,
      failureReason ?? null, now, key, current.object_generation, leaseToken ?? null, leaseToken ?? null, now).first();
  if (updated) return output({ item: itemFor(value.path, updated) });
  const latest = await readAudioRow(db, key);
  if (latest?.object_generation !== current.object_generation) return output('AUDIO_VERSION_CHANGED', 409);
  if (latest.analysis_state === 'complete') return output({ item: itemFor(value.path, latest) });
  return output('AUDIO_ANALYSIS_LEASE_LOST', 409);
}
