import { videoOf, YouTubeError } from './core.js';

const MAX_RESPONSE_BYTES = 16384;
const visibleUntil = new Map();
const unavailable = () => new YouTubeError('YOUTUBE_VISIBILITY_UNAVAILABLE', 503);

async function readProof(response) {
  if (!/^application\/json(?:;|$)/iu.test(response.headers.get('Content-Type') || '')
    || !response.body || Number(response.headers.get('Content-Length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content = '', total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw unavailable();
      content += decoder.decode(value, { stream: true });
    }
    return JSON.parse(content + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function assertPublicVideo(id, signal) {
  videoOf(id);
  signal?.throwIfAborted();
  if (visibleUntil.get(id) > Date.now()) return;
  visibleUntil.delete(id);

  // Match the old development site's anonymous check before using the shared OAuth account.
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', 'https://www.youtube.com/watch?v=' + id);
  url.searchParams.set('format', 'json');
  const deadline = AbortSignal.timeout(8000);
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      if ([401, 403, 404, 410].includes(response.status)) throw new YouTubeError('YOUTUBE_VIDEO_NOT_PUBLIC', 404);
      throw unavailable();
    }
    const proof = await readProof(response);
    const embed = typeof proof?.html === 'string'
      ? /\bsrc=["'](https:\/\/www\.youtube\.com\/embed\/[\w-]{11}(?:\?[^"']*)?)["']/iu.exec(proof.html)?.[1]
      : null;
    if (proof?.type !== 'video' || proof.version !== '1.0' || proof.provider_name !== 'YouTube'
      || proof.provider_url !== 'https://www.youtube.com/' || !embed || new URL(embed).pathname !== '/embed/' + id) {
      throw unavailable();
    }
    signal?.throwIfAborted();
    if (visibleUntil.size >= 256) visibleUntil.delete(visibleUntil.keys().next().value);
    visibleUntil.set(id, Date.now() + 30000);
  } catch (error) {
    if (error instanceof YouTubeError || signal?.aborted) throw error;
    throw unavailable();
  }
}
