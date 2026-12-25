import { KUGOU_ANDROID_UA, KugouError, resolvePlayUrl } from './client.js';
import { assertKugouReady, resolveKugouCtx } from './extension-store.js';
import { AUDIO_QUALITY_HEADER, parseAudioQuality } from '../../../../shared/audioQuality.js';

export const ALLOWED_KUGOU_COVER_HOSTS = new Set([
  'imge.kugou.com',
  'imgessl.kugou.com',
  'img.kugou.com',
  'singerimg.kugou.com',
]);

const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);
const MAX_COVER_REDIRECTS = 2;

const URL_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_URL_CACHE_ENTRIES = 256;

export function createPlayUrlCache() {
  return new Map();
}

const KUGOU_TIER_QUALITY = Object.freeze({
  standard: '128',
  high: '320',
  lossless: 'flac',
});

export function resolveRequestedQuality(requestUrl) {
  const url = new URL(requestUrl);
  const raw = url.searchParams.get('quality');
  const tier = parseAudioQuality(raw);
  if (!tier) {
    throw new KugouError('INVALID_REQUEST', `Unsupported quality parameter: ${raw}`, 400);
  }
  return KUGOU_TIER_QUALITY[tier];
}

export function normalizeKugouCoverTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 4096) {
    throw new KugouError('INVALID_REQUEST', 'Invalid KuGou cover URL', 400);
  }
  const replaced = rawUrl
    .trim()
    .replace(/\{size\}/giu, '400')
    .replace(/%7Bsize%7D/giu, '400');
  let parsed;
  try {
    parsed = new URL(replaced.startsWith('http://') ? `https://${replaced.slice(7)}` : replaced);
  } catch {
    throw new KugouError('INVALID_REQUEST', 'Invalid KuGou cover URL', 400);
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.port
    || parsed.username
    || parsed.password
    || !ALLOWED_KUGOU_COVER_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    throw new KugouError('INVALID_REQUEST', 'Disallowed KuGou cover host', 400);
  }
  return parsed.href;
}

function getCachedPlayUrl(cache, key, now) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedPlayUrl(cache, key, value, now) {
  if (cache.size >= MAX_URL_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { value, expiresAt: now + URL_CACHE_TTL_MS });
}

// Hot path: ZERO D1 writes. Only reads extension state and track metadata.
export async function streamKugouMedia(ctx, request, trackMeta, options = {}) {
  if (!request || typeof request.method !== 'string') {
    throw new KugouError('INVALID_REQUEST', 'Missing Request object', 400);
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new KugouError('INVALID_REQUEST', 'Method not allowed', 405);
  }
  request.signal?.throwIfAborted?.();

  const { services } = resolveKugouCtx(ctx);
  const fetcher = options.fetcher || services.kugouFetch || services.fetch || fetch;
  const mediaFetcher = options.mediaFetcher || services.kugouMediaFetch || fetcher;
  const state = options.state || await assertKugouReady(ctx, { requireCredentials: true });
  const quality = resolveRequestedQuality(request.url);
  const urlCache = options.urlCache || createPlayUrlCache();
  const cacheKey = `${state.epoch}:${trackMeta.sourceId}:${quality}`;
  const now = Date.now();

  const forwardHeaders = new Headers({
    'User-Agent': KUGOU_ANDROID_UA,
    Referer: 'https://www.kugou.com/',
  });
  for (const name of ['Range', 'If-Range']) {
    const value = request.headers.get(name);
    if (value && value.length > 2048) {
      throw new KugouError('INVALID_REQUEST', 'Range header too large', 400);
    }
    if (value) forwardHeaders.set(name, value);
  }

  let resolved = getCachedPlayUrl(urlCache, cacheKey, now);
  if (!resolved) {
    resolved = await resolvePlayUrl(trackMeta, state.credentials, quality, {
      fetcher,
      signal: request.signal,
    });
    setCachedPlayUrl(urlCache, cacheKey, resolved, now);
  }

  let upstreamResponse;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    request.signal?.throwIfAborted?.();
    try {
      upstreamResponse = await mediaFetcher(resolved.url, {
        method: request.method,
        headers: forwardHeaders,
        redirect: 'follow',
        signal: request.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new KugouError('SOURCE_UNAVAILABLE', 'Failed to fetch KuGou media stream', 502);
    }

    if (![403, 404, 410].includes(upstreamResponse.status) || attempt === 1) break;
    await upstreamResponse.body?.cancel?.().catch(() => {});
    urlCache.delete(cacheKey);
    resolved = await resolvePlayUrl(trackMeta, state.credentials, quality, {
      fetcher,
      signal: request.signal,
    });
    setCachedPlayUrl(urlCache, cacheKey, resolved, Date.now());
  }

  if (![200, 206, 416].includes(upstreamResponse.status)) {
    await upstreamResponse.body?.cancel?.().catch(() => {});
    throw new KugouError('SOURCE_UNAVAILABLE', `KuGou media upstream returned HTTP ${upstreamResponse.status}`, 502);
  }

  const outgoing = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    [AUDIO_QUALITY_HEADER]: String(resolved.quality || quality),
  });
  for (const name of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
    if (upstreamResponse.headers.has(name)) {
      outgoing.set(name, upstreamResponse.headers.get(name));
    }
  }
  const upstreamContentType = (outgoing.get('Content-Type') || '').trim();
  if (
    upstreamResponse.status !== 416
    && (!upstreamContentType || /^application\/octet-stream(?:\s*;|$)/iu.test(upstreamContentType))
  ) {
    outgoing.set('Content-Type', resolved.contentType || 'audio/mpeg');
  }
  if (request.method === 'HEAD') {
    await upstreamResponse.body?.cancel?.().catch(() => {});
  }
  return new Response(request.method === 'HEAD' ? null : upstreamResponse.body, {
    status: upstreamResponse.status,
    headers: outgoing,
  });
}

export async function proxyKugouCoverImage(ctx, request, { fetcher: customFetcher } = {}) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new KugouError('INVALID_REQUEST', 'Method not allowed', 405);
  }
  request.signal?.throwIfAborted?.();
  const { services } = resolveKugouCtx(ctx);
  const fetcher = customFetcher || services.kugouArtworkFetch || services.fetchImage || services.fetch || fetch;
  const rawUrl = new URL(request.url).searchParams.get('url');
  let currentTarget = normalizeKugouCoverTarget(rawUrl);
  let response;
  for (let hop = 0; hop <= MAX_COVER_REDIRECTS; hop += 1) {
    request.signal?.throwIfAborted?.();
    try {
      response = await fetcher(currentTarget, {
        method: request.method,
        redirect: 'manual',
        signal: request.signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new KugouError('SOURCE_UNAVAILABLE', 'Failed to fetch KuGou cover image', 502);
    }
    if (!REDIRECT_STATUSES.has(response.status)) break;
    const location = response.headers.get('Location');
    await response.body?.cancel?.().catch(() => {});
    if (!location || hop === MAX_COVER_REDIRECTS) {
      throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou cover image unavailable', 502);
    }
    let nextUrl;
    try {
      nextUrl = new URL(location, currentTarget).href;
      currentTarget = normalizeKugouCoverTarget(nextUrl);
    } catch {
      throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou cover image redirected to disallowed host', 502);
    }
  }
  if (!response.ok || !/^image\//iu.test(response.headers.get('Content-Type') || '')) {
    await response.body?.cancel?.().catch(() => {});
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou cover image unavailable', 502);
  }
  if (request.method === 'HEAD') {
    await response.body?.cancel?.().catch(() => {});
  }

  const headers = new Headers({
    'Content-Type': response.headers.get('Content-Type'),
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  });
  for (const name of ['ETag', 'Last-Modified', 'Content-Length']) {
    if (response.headers.has(name)) headers.set(name, response.headers.get(name));
  }
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    headers,
  });
}
