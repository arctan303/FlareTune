// Shared identifiers, validation guards, and structured errors for the
// built-in YouTube Music source provider.
import { parseAudioQuality } from '../../../../shared/audioQuality.js';

export const YOUTUBE_SOURCE_ID = 'youtube';
export const TRACK_ID_PREFIX = 'trk_youtube_';
export const ARTIST_ID_PREFIX = 'art_youtube_';
export const ALBUM_ID_PREFIX = 'alb_youtube_';

const ALLOWED_IMAGE_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'i.ytimg.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
]);

export class YouTubeError extends Error {
  constructor(code, status = 502, message = code, details = undefined) {
    super(message || code);
    this.name = 'YouTubeError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }

  toJSON() {
    return {
      ok: false,
      error: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function resolveCtx(ctx) {
  const raw = ctx && typeof ctx === 'object' ? ctx : {};
  const env = raw.env && typeof raw.env === 'object'
    ? raw.env
    : (raw.DB || raw.SETUP_SECRET || raw.YTM_KV ? raw : {});
  const db = raw.db || env.DB || null;
  const executionContext = raw.executionContext || raw.ctx || (typeof raw.waitUntil === 'function' ? raw : null);
  const actorId = raw.actorId
    || raw.account?.accountId
    || raw.session?.account?.accountId
    || raw.identity?.accountId
    || null;
  const services = raw.services && typeof raw.services === 'object' ? raw.services : {};
  return { env, db, executionContext, actorId, services };
}

export function videoOf(value) {
  if (!/^[\w-]{11}$/.test(value || '')) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube video ID');
  }
  return value;
}

export function extractVideoId(trackRowOrRef) {
  if (typeof trackRowOrRef === 'string') {
    const raw = trackRowOrRef.startsWith(TRACK_ID_PREFIX)
      ? trackRowOrRef.slice(TRACK_ID_PREFIX.length)
      : trackRowOrRef.startsWith('yt:')
        ? trackRowOrRef.slice(3)
        : trackRowOrRef;
    return videoOf(raw);
  }
  if (trackRowOrRef && typeof trackRowOrRef === 'object') {
    if (trackRowOrRef.source && trackRowOrRef.source !== YOUTUBE_SOURCE_ID) {
      throw new YouTubeError('INVALID_REQUEST', 400, 'Track does not belong to youtube source');
    }
    const candidate = trackRowOrRef.sourceId
      || trackRowOrRef.source_id
      || trackRowOrRef.media_ref
      || trackRowOrRef.mediaRef
      || trackRowOrRef.id;
    if (typeof candidate === 'string') return extractVideoId(candidate);
  }
  throw new YouTubeError('INVALID_REQUEST', 400, 'Missing YouTube video reference');
}

export function browseOf(value, kind) {
  const pattern = kind === 'artist' ? /^UC[\w-]{1,126}$/ : /^MPREb_[\w-]{1,122}$/;
  if (!pattern.test(value || '')) {
    throw new YouTubeError('INVALID_REQUEST', 400, `Invalid YouTube ${kind} ID`);
  }
  return value;
}

export function extractBrowseId(value, kind) {
  if (typeof value !== 'string') {
    throw new YouTubeError('INVALID_REQUEST', 400, `Invalid YouTube ${kind} ID`);
  }
  const prefix = kind === 'artist' ? ARTIST_ID_PREFIX : ALBUM_ID_PREFIX;
  const legacyPrefix = kind === 'artist' ? 'yt:artist:' : 'yt:album:';
  const raw = value.startsWith(prefix)
    ? value.slice(prefix.length)
    : value.startsWith(legacyPrefix)
      ? value.slice(legacyPrefix.length)
      : value;
  return browseOf(raw, kind);
}

export function localeOf(hl = 'en', gl = 'US') {
  if (typeof hl !== 'string' || !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z]{2,4})?$/.test(hl)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube language tag');
  }
  if (typeof gl !== 'string' || !/^[A-Z]{2}$/u.test(gl)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube region code');
  }
  return { lang: hl, location: gl };
}

export function imageTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube image URL');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !ALLOWED_IMAGE_HOSTS.has(url.hostname)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Disallowed YouTube image host');
  }
  return url.href;
}

export function streamTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Invalid YouTube stream URL');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !url.hostname.endsWith('.googlevideo.com')) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Disallowed YouTube stream host');
  }
  return url.href;
}

export function safeText(value) {
  const result = value == null ? '' : typeof value === 'string' ? value : value.toString?.() || '';
  return result === '[object Object]' ? '' : String(result);
}

const AUDIO_QUALITY_ITAG_CHAINS = Object.freeze({
  standard: Object.freeze([251, 140]),
  high: Object.freeze([774, 141, 251, 140]),
  lossless: Object.freeze([774, 141, 251, 140]),
});

export function chooseAudio(formats, { itag, codec = 'opus', quality = 'high' } = {}) {
  const candidates = formats.filter(
    f => f.has_audio && !f.has_video && f.url && !f.drm_families?.length
      && !f.drm_track_type && !f.fair_play_key_uri && !f.signature_cipher && !f.cipher,
  );
  let ranked;
  if (itag) {
    ranked = candidates.filter(f => Number(f.itag) === Number(itag));
    ranked.sort((a, b) => (b.average_bitrate || b.bitrate || 0) - (a.average_bitrate || a.bitrate || 0));
  } else {
    const byCodec = candidates.filter(f => (
      codec === 'aac' ? /audio\/mp4/i.test(f.mime_type) : /opus/i.test(f.mime_type)
    ));
    const tier = parseAudioQuality(quality) ?? 'high';
    const chain = AUDIO_QUALITY_ITAG_CHAINS[tier];
    const order = new Map(chain.map((value, index) => [value, index]));
    const chained = byCodec.filter(f => order.has(Number(f.itag)));
    if (chained.length > 0) {
      ranked = chained;
      ranked.sort((a, b) => {
        const preference = order.get(Number(a.itag)) - order.get(Number(b.itag));
        if (preference !== 0) return preference;
        return (b.average_bitrate || b.bitrate || 0) - (a.average_bitrate || a.bitrate || 0);
      });
    } else {
      // Preferred itags are absent: fall back to remaining same-codec formats
      // ordered by bitrate, while standard never upgrades to 256k formats.
      ranked = byCodec.filter(f => tier !== 'standard' || ![774, 141].includes(Number(f.itag)));
      ranked.sort((a, b) => (b.average_bitrate || b.bitrate || 0) - (a.average_bitrate || a.bitrate || 0));
    }
  }
  if (!ranked[0]) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 422, 'No compatible YouTube audio format available');
  }
  streamTarget(ranked[0].url);
  return ranked[0];
}

export async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

export function publicError(error) {
  if (error instanceof YouTubeError) return error.toJSON();
  return { ok: false, error: 'SOURCE_UNAVAILABLE', message: 'YouTube Music upstream is unavailable' };
}

export function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
