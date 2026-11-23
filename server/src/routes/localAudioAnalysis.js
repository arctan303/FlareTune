import { readBoundedJson } from '../instance/httpSecurity.js';
import { listeningSchemaReady } from '../instance/listeningSchema.js';
import { audioPropertiesDto, ownedAudioPath, registerAudioObject, strongAudioVersion } from '../services/songAudioProperties.js';
import { mediaPrefix } from '../services/adminMusicMedia.js';
import { resolveMediaObjectKey } from '../utils/mediaObjectKey.js';

const PREFIX = '/api/admin/catalog/audio-analysis';
const formats = /\.(mp3|flac|wav|ogg|m4a|aac|wma)$/i;
const failureReasons = new Set(['invalid_audio', 'no_loudness', 'analysis_timeout', 'size_limit']);
const output = (data, status = 200) => Response.json(
  status < 400 ? { ok: true, data } : { ok: false, error: data }, {
    status, headers: { 'Cache-Control': 'private, no-store' },
  },
);
const keyFor = (path, env) => typeof path === 'string' && path.startsWith('/media/') && formats.test(path)
  && ownedAudioPath(path) === path && resolveMediaObjectKey(path, env);
const itemFor = (path, row) => ({
  path, ...audioPropertiesDto(row), state: row.analysis_state, ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
});
const readRow = (db, key) => db.prepare('SELECT * FROM Song_Audio_Properties WHERE object_key = ?').bind(key).first();

async function inspectAudio(db, env, path, key) {
  const object = await env.MEDIA_BUCKET.head(key);
  if (!object) {
    await db.prepare('DELETE FROM Song_Audio_Properties WHERE object_key = ?').bind(key).run();
    return null;
  }
  if (!await registerAudioObject(db, key, object)) return null;
  return itemFor(path, await readRow(db, key));
}

async function pendingAudio(db, env) {
  const result = await db.prepare(`SELECT object_key, audio_version FROM Song_Audio_Properties
    WHERE analysis_state = 'pending' ORDER BY updated_at, object_key LIMIT 10`).all();
  const prefix = `${mediaPrefix(env)}/`;
  for (const row of result.results || []) {
    if (!row.object_key.startsWith(prefix)) continue;
    const path = '/media/' + row.object_key.slice(prefix.length).split('/').map(encodeURIComponent).join('/');
    const candidate = keyFor(path, env) && await inspectAudio(db, env, path, row.object_key);
    if (candidate?.state === 'pending') return candidate;
  }
  return null;
}

export async function handleLocalAudioAnalysisRoute(request, url, db, session, env) {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + '/')) return null;
  if (session?.mode !== 'normal' || session?.account?.role !== 'admin') return output('FORBIDDEN', 403);
  if (!env.MEDIA_BUCKET?.head || !mediaPrefix(env) || !await listeningSchemaReady(db)) {
    return output('AUDIO_ANALYSIS_UNAVAILABLE', 503);
  }
  if (request.method === 'GET' && url.pathname === PREFIX + '/pending') {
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
    const item = await inspectAudio(db, env, value.path, key);
    return item ? output({ item }) : output('AUDIO_NOT_FOUND', 404);
  }
  const { audioVersion, audioSizeBytes, trackGainDb, trackPeak, failureReason } = value;
  const failed = failureReasons.has(failureReason) && trackGainDb === undefined && trackPeak === undefined;
  const complete = failureReason === undefined && Number.isFinite(trackGainDb) && Math.abs(trackGainDb) <= 100
    && Number.isFinite(trackPeak) && trackPeak > 0 && trackPeak <= 16;
  if (!strongAudioVersion(audioVersion) || !Number.isSafeInteger(audioSizeBytes) || audioSizeBytes < 1 || (!failed && !complete)) {
    return output('INVALID_AUDIO_ANALYSIS', 400);
  }
  const current = await inspectAudio(db, env, value.path, key);
  if (!current || current.audioVersion !== audioVersion || current.audioSizeBytes !== audioSizeBytes) {
    return output('AUDIO_VERSION_CHANGED', 409);
  }
  // A concurrent failed report can never replace a completed measurement.
  const result = await db.prepare(`UPDATE Song_Audio_Properties
    SET analysis_state = ?, track_gain_db = ?, track_peak = ?, failure_reason = ?, updated_at = ?
    WHERE object_key = ? AND audio_version = ? AND size_bytes = ? AND analysis_state <> 'complete'`)
    .bind(complete ? 'complete' : 'failed', trackGainDb ?? null, trackPeak ?? null,
      failureReason ?? null, Date.now(), key, audioVersion, audioSizeBytes).run();
  if (!result.meta?.changes) {
    const latest = await readRow(db, key);
    if (latest?.audio_version !== audioVersion || latest.size_bytes !== audioSizeBytes) return output('AUDIO_VERSION_CHANGED', 409);
  }
  return output({ item: itemFor(value.path, await readRow(db, key)) });
}
