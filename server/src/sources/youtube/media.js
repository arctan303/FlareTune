import { chooseAudio, imageTarget, streamTarget, YouTubeError } from './core.js';
import { mediaFetch } from './upstream.js';
import { SAMSUNG_UA } from './tv-profile.js';
import { COVER_IMAGE_SIZE, highResolutionImageTarget } from './normalize.js';
import { AUDIO_QUALITY_HEADER, parseAudioQuality } from '../../../../shared/audioQuality.js';

export const MEDIA_RUNTIME_ORIGIN = 'https://youtube-media.internal';
export const MEDIA_EPOCH_HEADER = 'X-FlareTune-YouTube-Epoch';
export const MEDIA_ERROR_HEADER = 'X-FlareTune-YouTube-Error';

export async function streamThroughRuntime(namespace, request, videoId, epoch) {
  const { codec, itag, quality } = streamOptions(request);
  const target = new URL('/audio/' + videoId, MEDIA_RUNTIME_ORIGIN);
  target.searchParams.set('codec', codec);
  target.searchParams.set('quality', quality);
  if (itag) target.searchParams.set('itag', itag);
  const headers = new Headers({ [MEDIA_EPOCH_HEADER]: epoch });
  for (const name of ['Range', 'If-Range']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const actor = namespace.get(namespace.idFromName(epoch));
  request.signal?.throwIfAborted?.();
  const response = await actor.fetch(target, { method: request.method, headers, signal: request.signal });
  if ([200, 206, 416].includes(response.status)) return response;
  await response.body?.cancel().catch(() => {});
  const code = response.headers.get(MEDIA_ERROR_HEADER);
  if (code && /^[A-Z0-9_]{1,60}$/u.test(code)) {
    throw new YouTubeError(code, response.status, 'YouTube Music playback is unavailable');
  }
  throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube Music media runtime is unavailable');
}

export async function fetchMedia(input, init = {}, fetcher = mediaFetch) {
  let target = streamTarget(String(input));
  const incomingHeaders = new Headers(init.headers);
  // Construct clean upstream headers; never forward browser Cookie/Authorization/host headers.
  const headers = new Headers({
    'User-Agent': SAMSUNG_UA,
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com/',
  });
  for (const name of ['Range', 'If-Range']) {
    const value = incomingHeaders.get(name);
    if (value) headers.set(name, value);
  }
  for (let hop = 0; hop < 3; hop++) {
    const response = await fetcher(target, {
      method: init.method || 'GET',
      headers,
      redirect: 'manual',
      signal: init.signal,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('Location');
    await response.body?.cancel().catch(() => {});
    if (!location || hop === 2) throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'YouTube media redirect limit exceeded');
    target = streamTarget(new URL(location, target).href);
  }
  throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'YouTube media redirect limit exceeded');
}

export function streamOptions(request) {
  const url = new URL(request.url);
  const userAgent = request.headers.get('User-Agent') || '';
  const safari = /iP(?:hone|ad|od)/i.test(userAgent)
    || (/Safari/i.test(userAgent) && !/(?:Chrome|Chromium|Edg|OPR|Android)/i.test(userAgent));
  const codec = url.searchParams.get('codec') || (safari ? 'aac' : 'opus');
  const itag = url.searchParams.get('itag');
  if (!['opus', 'aac'].includes(codec) || (itag && !['774', '141', '251', '140'].includes(itag))) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Unsupported audio codec or itag');
  }
  const quality = parseAudioQuality(url.searchParams.get('quality'));
  if (!quality) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Unsupported audio quality');
  }
  return { codec, itag, quality };
}

export async function streamResponse(request, videoId, player, fetcher = fetchMedia) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new YouTubeError('INVALID_REQUEST', 405, 'Method not allowed');
  }
  const options = streamOptions(request);
  let selected = chooseAudio((await player.resolve(videoId)).formats, options);
  const itag = selected.itag;

  const headers = new Headers();
  for (const name of ['Range', 'If-Range']) {
    const value = request.headers.get(name);
    if (value && value.length > 2048) throw new YouTubeError('INVALID_REQUEST', 400, 'Range header too large');
    if (value) headers.set(name, value);
  }

  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    request.signal?.throwIfAborted?.();
    response = await fetcher(streamTarget(selected.url), {
      method: request.method,
      headers,
      signal: request.signal,
    });
    if (response.status !== 403 || attempt === 1) break;
    await response.body?.cancel().catch(() => {});
    selected = chooseAudio((await player.resolve(videoId, { force: true })).formats, { ...options, itag });
  }

  if (![200, 206, 416].includes(response.status)) {
    await response.body?.cancel().catch(() => {});
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, `Upstream media returned HTTP ${response.status}`);
  }
  if (response.status !== 416 && !/^(?:audio\/|video\/mp4|application\/octet-stream)/i.test(response.headers.get('Content-Type') || '')) {
    await response.body?.cancel().catch(() => {});
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Unexpected media Content-Type from upstream');
  }

  const outgoing = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    [AUDIO_QUALITY_HEADER]: String(itag),
  });
  for (const name of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
    if (response.headers.has(name)) outgoing.set(name, response.headers.get(name));
  }
  if (request.method === 'HEAD') await response.body?.cancel().catch(() => {});
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    headers: outgoing,
  });
}

export async function imageResponse(request, rawUrl, fetcher = mediaFetch) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new YouTubeError('INVALID_REQUEST', 405, 'Method not allowed');
  }
  const original = imageTarget(rawUrl);
  const sizes = new URL(request.url).searchParams.getAll('size');
  if (sizes.length > 1 || (sizes.length && sizes[0] !== String(COVER_IMAGE_SIZE))) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid cover image size parameter');
  }
  const preferred = sizes.length ? highResolutionImageTarget(original) : original;
  const targets = preferred === original ? [original] : [preferred, original];

  let response;
  for (const target of targets) {
    try {
      response = await fetcher(target, { method: request.method, redirect: 'manual', signal: request.signal });
    } catch {
      if (target !== original && !request.signal?.aborted) continue;
      throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Failed to fetch cover image');
    }
    if (response.ok && /^image\//i.test(response.headers.get('Content-Type') || '')) break;
    await response.body?.cancel().catch(() => {});
    response = null;
  }
  if (!response) throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'YouTube cover image unavailable');
  if (request.method === 'HEAD') await response.body?.cancel().catch(() => {});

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
