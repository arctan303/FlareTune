import { listeningSchemaReady } from '../instance/listeningSchema.js';
import { mediaPrefix } from './adminMusicMedia.js';
import { resolveMediaObjectKey } from '../utils/mediaObjectKey.js';

export const strongAudioVersion = value => typeof value === 'string' && /^"[!#-~]{1,128}"$/.test(value);

// Catalog audio can use legacy relative paths or /media URLs. Only the
// instance's private media namespace is supported. Reject external URLs,
// mailbox paths and cover assets even when they occur in an audio_url field.
export function ownedAudioPath(value) {
  if (typeof value !== 'string' || !value || /[?#\\]/.test(value) || /^[/]*[a-z][a-z\d+.-]*:/i.test(value)) return null;
  const path = value.startsWith('/media/') ? value : value.startsWith('/') ? null : `/media/${value}`;
  return path && !path.startsWith('/media/cover/') ? path : null;
}

export function audioPropertiesDto(row) {
  if (!row) return {};
  return {
    audioVersion: row.audio_version,
    audioSizeBytes: row.size_bytes,
    ...(row.analysis_state === 'complete' ? { trackGainDb: row.track_gain_db, trackPeak: row.track_peak } : {}),
  };
}

export async function registerAudioObject(db, objectKey, object, now = Date.now()) {
  if (!strongAudioVersion(object?.httpEtag) || !Number.isSafeInteger(object.size) || object.size < 1) return false;
  await db.prepare(`INSERT INTO Song_Audio_Properties(object_key, audio_version, size_bytes, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(object_key) DO UPDATE SET
      audio_version = excluded.audio_version, size_bytes = excluded.size_bytes, updated_at = excluded.updated_at,
      analysis_state = 'pending', track_gain_db = NULL, track_peak = NULL, failure_reason = NULL
    WHERE audio_version <> excluded.audio_version OR size_bytes <> excluded.size_bytes`)
    .bind(objectKey, object.httpEtag, object.size, now).run();
  return true;
}

export async function queueOwnedSongAudio(db, env, value) {
  if (!env.MEDIA_BUCKET?.head) return;
  const path = ownedAudioPath(value);
  const key = path && resolveMediaObjectKey(path, env);
  if (!key) return;
  try {
    if (!await listeningSchemaReady(db)) return;
    // Uploads have already enrolled their accepted version at this point.
    const previous = await db.prepare('SELECT 1 AS enrolled FROM Song_Audio_Properties WHERE object_key = ?').bind(key).first();
    if (!previous) {
      const object = await env.MEDIA_BUCKET.head(key);
      if (object?.httpMetadata?.contentType?.startsWith('audio/')) await registerAudioObject(db, key, object);
    }
  } catch { /* A missed queue write is repairable by the catalog backfill. */ }
}

async function readResponseAudioProperties(response, env) {
  if (!response?.ok || !env.MEDIA_BUCKET || !mediaPrefix(env) || !await listeningSchemaReady(env.DB)) return response;
  const payload = await response.clone().json();
  const records = new Map();
  function collect(value) {
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const path = typeof value.id === 'string' && value.source !== 'youtube' && ownedAudioPath(value.audio_url);
    const key = path && resolveMediaObjectKey(path, env);
    if (key) {
      const references = records.get(key) || [];
      references.push(value);
      records.set(key, references);
    }
    Object.values(value).forEach(collect);
  }
  collect(payload);
  if (!records.size) return response;
  const keys = [...records.keys()];
  for (let start = 0; start < keys.length; start += 90) {
    const group = keys.slice(start, start + 90);
    const result = await env.DB.prepare(`SELECT object_key, audio_version, size_bytes, analysis_state, track_gain_db, track_peak
      FROM Song_Audio_Properties WHERE object_key IN (${group.map(() => '?').join(',')})`).bind(...group).all();
    for (const row of result.results || []) {
      for (const track of records.get(row.object_key)) Object.assign(track, audioPropertiesDto(row));
    }
  }
  return new Response(JSON.stringify(payload), { status: response.status, headers: response.headers });
}

export function withAudioProperties(response, env) {
  return readResponseAudioProperties(response, env).catch(() => response);
}
