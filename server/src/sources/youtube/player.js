import { Platform } from 'youtubei.js/cf-worker';
import { createYouTubeCache } from './cache.js';
import { streamTarget, videoOf, YouTubeError } from './core.js';
import { applySamsungProfile, SAMSUNG_UA } from './tv-profile.js';

import { originalAudioLanguage } from './audioLanguage.js';

export const PROFILE = 'TV_SAMSUNG_QJS';

const pending = new Map();
const scripts = new Map();
const MAX_PLAYER_BYTES = 2097152;
const PLAYER_CACHE_SECONDS = 86400;

function rememberPlayer(key, value) {
  if (!(value instanceof ArrayBuffer) || !value.byteLength || value.byteLength > MAX_PLAYER_BYTES) return false;
  if (!scripts.has(key) && scripts.size >= 4) scripts.delete(scripts.keys().next().value);
  scripts.set(key, value);
  return true;
}

function createPlayerScriptCache(kv, ctx) {
  // The SDK only uses this cache for data extracted from public YouTube player scripts.
  // Session caching is disabled and media URLs and OAuth tokens use a separate cache.
  const prefix = 'yt:public-player:';
  const publicId = key => typeof key === 'string' && /^[a-f0-9]{8}$/u.test(key);
  return {
    async get(key) {
      if (!publicId(key)) return undefined;
      const local = scripts.get(key);
      if (local || !kv?.get) return local;
      try {
        const value = await kv.get(prefix + key, 'arrayBuffer');
        return rememberPlayer(key, value) ? value : undefined;
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      if (!publicId(key) || !rememberPlayer(key, value) || !kv?.put) return;
      const write = Promise.resolve()
        .then(() => kv.put(prefix + key, value, { expirationTtl: PLAYER_CACHE_SECONDS }))
        .catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(write);
      else await write;
    },
    async remove(key) {
      if (!publicId(key)) return;
      scripts.delete(key);
      if (!kv?.delete) return;
      try {
        await kv.delete(prefix + key);
      } catch {
        // Player script caching is best effort.
      }
    },
  };
}

// No host eval/new Function: the only interpreter is a bounded QuickJS VM.
Platform.shim.eval = async data => (await import('./worker-evaluator.js')).evaluatePlayer(data);

function plainFormat(raw, resolved) {
  return {
    itag: raw.itag,
    url: streamTarget(resolved),
    mime_type: raw.mime_type,
    bitrate: raw.bitrate,
    average_bitrate: raw.average_bitrate,
    content_length: raw.content_length,
    audio_quality: raw.audio_quality,
    has_audio: true,
    has_video: false,
  };
}

function validCached(value, id) {
  if (
    !value
    || value.id !== id
    || !Array.isArray(value.formats)
    || !Number.isFinite(value.expiresAt)
    || value.expiresAt <= Date.now() + 120000
  ) {
    return false;
  }
  try {
    return value.formats.length > 0 && value.formats.length <= 4 && value.formats.every(f => streamTarget(f.url));
  } catch {
    return false;
  }
}

export function createPlayer({ env, manager, ctx, cache = createYouTubeCache(env) }) {
  const keyFor = async id => `yt:stream:${await manager.scope()}:${PROFILE}:${videoOf(id)}`;

  const sdkCache = createPlayerScriptCache(env?.YTM_KV, ctx);

  const resolve = async (id, { force = false, hl = 'en' } = {}) => {
    const key = await keyFor(id);
    if (!force) {
      const cached = await cache.get(key);
      if (validCached(cached, id)) return cached;
    } else {
      await cache.delete(key);
    }

    const pendingKey = key + ':' + (force ? 'fresh' : 'normal');
    if (pending.has(pendingKey)) return pending.get(pendingKey);

    const work = (async () => {
      const yt = await manager.tv(hl, {
        cache: sdkCache,
        retrieve_player: true,
        client_type: 'TVHTML5',
        user_agent: SAMSUNG_UA,
      });
      applySamsungProfile(yt.session);
      const info = await yt.getBasicInfo(id);
      const upstream = [...(info.streaming_data?.adaptive_formats || []), ...(info.streaming_data?.formats || [])];
      const formats = [];
      const nsigCache = new Map();

      for (const itag of [774, 141, 251, 140]) {
        const raw = upstream.find(
          f => f.itag === itag && f.has_audio && !f.has_video
            && !f.drm_families?.length && !f.drm_track_type && !f.fair_play_key_uri,
        );
        if (!raw) continue;
        try {
          const resolvedUrl = await yt.session.player.decipher(raw.url, raw.signature_cipher, raw.cipher, nsigCache);
          formats.push(plainFormat(raw, resolvedUrl));
        } catch {
          // Try remaining non-DRM formats if one decipher attempt fails.
        }
      }

      if (!formats.length) throw new YouTubeError('YOUTUBE_NO_AUDIO_FORMAT', 422);

      const expirations = formats
        .map(f => Number(new URL(f.url).searchParams.get('expire')) * 1000)
        .filter(v => Number.isFinite(v) && v > Date.now());
      const upstreamExpiry = new Date(info.streaming_data?.expires).getTime();
      if (Number.isFinite(upstreamExpiry) && upstreamExpiry > Date.now()) expirations.push(upstreamExpiry);

      const expiresAt = expirations.length ? Math.min(...expirations) : Date.now() + 60000;
      const audioLanguage = originalAudioLanguage(info);
      const value = { id, formats, expiresAt, ...(audioLanguage && { audioLanguage }) };
      const ttl = Math.min(12600, Math.floor((expiresAt - Date.now()) / 1000) - 120);
      if (ttl >= 60) {
        await cache.set(key, value, ttl, ctx);
      }
      return value;
    })().finally(() => pending.delete(pendingKey));

    pending.set(pendingKey, work);
    return work;
  };

  // Only called on verified registration/backfill, never on a search page.
  async function cachedAudioLanguage(id) {
    const value = await cache.get(await keyFor(id));
    return validCached(value, id) ? value.audioLanguage ?? null : null;
  }
  return { resolve, keyFor, cachedAudioLanguage };
}
