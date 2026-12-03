import { listeningConcurrencyReady, listeningSchemaReady } from '../instance/listeningSchema.js';
import { mediaPrefix } from './adminMusicMedia.js';
import { resolveMediaObjectKey } from '../utils/mediaObjectKey.js';

export const strongAudioVersion = value => typeof value === 'string' && /^"[!#-~]{1,128}"$/.test(value);
export const supportedAudioPath = path => /\.(mp3|flac|wav|ogg|m4a|aac|wma)$/i.test(path);

// Catalog audio can use legacy relative paths or /media URLs. Only the
// instance's private media namespace is supported. Reject external URLs,
// mailbox paths and cover assets even when they occur in an audio_url field.
export function ownedAudioPath(value) {
  if (typeof value !== 'string' || !value || /[?#\\]/.test(value) || /^[/]*[a-z][a-z\d+.-]*:/i.test(value)) return null;
  const path = value.startsWith('/media/') ? value : value.startsWith('/') ? null : `/media/${value}`;
  return path && !path.startsWith('/media/cover/') ? path : null;
}

export function audioPropertiesDto(row) {
  if (!row || row.object_missing) return {};
  return {
    audioVersion: row.audio_version,
    audioSizeBytes: row.size_bytes,
    ...(row.analysis_state === 'complete' ? { trackGainDb: row.track_gain_db, trackPeak: row.track_peak } : {}),
  };
}

export const readAudioRow = (db, key) => db.prepare('SELECT * FROM Song_Audio_Properties WHERE object_key = ?').bind(key).first();

// R2 HEAD is authoritative when processed. Guard against an older observation
// returning after another request has already registered a replacement/deletion.
export async function inspectAudioObject(db, bucket, key, { recordMissing = false } = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const previous = await readAudioRow(db, key);
    const object = await bucket.head(key);
    if (object && (!strongAudioVersion(object.httpEtag) || !Number.isSafeInteger(object.size) || object.size < 1)) return null;
    if (!object && !previous && !recordMissing) return null;
    const missing = object ? 0 : 1;
    const storageVersion = object?.version || '';
    const version = object?.httpEtag || '';
    const size = object?.size || 1;
    const generation = crypto.randomUUID();
    if (!previous) {
      const enrolled = await db.prepare(`INSERT INTO Song_Audio_Properties
        (object_key, audio_version, size_bytes, updated_at, object_generation, storage_version, object_missing)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(object_key) DO NOTHING RETURNING *`)
        .bind(key, version, size, Date.now(), generation, storageVersion, missing).first();
      if (enrolled) return missing ? null : enrolled;
      continue;
    }
    const unchanged = previous.object_missing === missing && previous.audio_version === version && previous.size_bytes === size
      && (!previous.storage_version || previous.storage_version === storageVersion);
    if (unchanged) {
      if (previous.storage_version === storageVersion) {
        const current = await readAudioRow(db, key);
        if (current?.object_generation === previous.object_generation && current.storage_version === storageVersion) {
          return missing ? null : current;
        }
        continue;
      }
      const current = await db.prepare(`UPDATE Song_Audio_Properties SET storage_version = ?
        WHERE object_key = ? AND object_generation = ? AND storage_version = ? RETURNING *`)
        .bind(storageVersion, key, previous.object_generation, previous.storage_version).first();
      if (current) return missing ? null : current;
      continue;
    }
    const updated = await db.prepare(`UPDATE Song_Audio_Properties SET
      audio_version = ?, size_bytes = ?, updated_at = ?, object_generation = ?, storage_version = ?, object_missing = ?,
      analysis_state = 'pending', track_gain_db = NULL, track_peak = NULL, failure_reason = NULL, lease_token = NULL, lease_until = 0
      WHERE object_key = ? AND object_generation = ? AND storage_version = ? RETURNING *`)
      .bind(version, size, Date.now(), generation, storageVersion, missing, key,
        previous.object_generation, previous.storage_version).first();
    if (updated) return missing ? null : updated;
  }
  throw new Error('Concurrent audio object changes');
}

export async function queueOwnedSongAudio(db, env, value) {
  if (!env.MEDIA_BUCKET?.head) return;
  const path = ownedAudioPath(value);
  const key = path && resolveMediaObjectKey(path, env);
  if (!key || !supportedAudioPath(path)) return;
  try {
    if (!await listeningConcurrencyReady(db)) return;
    // Uploads have already enrolled their accepted version at this point.
    const previous = await readAudioRow(db, key);
    if (!previous || previous.object_missing) await inspectAudioObject(db, env.MEDIA_BUCKET, key);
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
    const result = await env.DB.prepare(`SELECT *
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
