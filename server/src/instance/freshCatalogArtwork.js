import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { resolveLocalMediaKey } from '../sources/local/mediaStream.js';
import { imageTarget } from '../sources/youtube/core.js';
import { imageResponse } from '../sources/youtube/media.js';
import { COVER_IMAGE_SIZE } from '../sources/youtube/normalize.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';

const thumbnailOrigin = 'https://youtube-image.internal';
const thumbnailPath = '/media/covers/youtube';
const maxArtworkBytes = 8 * 1024 * 1024;
const mimeExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function parseCoverUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(thumbnailPath + '?') || value.length > 4096) return null;
  const url = new URL(value, thumbnailOrigin);
  const targets = url.searchParams.getAll('url');
  const sizes = url.searchParams.getAll('size');
  if (url.hash || targets.length !== 1 || url.searchParams.size !== 1 + sizes.length
    || sizes.length > 1 || (sizes.length && sizes[0] !== String(COVER_IMAGE_SIZE))) return null;
  try {
    return { url, target: imageTarget(targets[0]) };
  } catch {
    return null;
  }
}

async function readArtwork(response, signal) {
  const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const extension = Object.hasOwn(mimeExtensions, type) && mimeExtensions[type];
  const length = response.headers.get('Content-Length');
  if (!extension || !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxArtworkBytes))) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const validated = createValidatedMediaStream(response.body, { extension, maxBytes: maxArtworkBytes });
  let bytes;
  try {
    bytes = await new Response(validated.stream).arrayBuffer();
  } catch (error) {
    signal.throwIfAborted();
    if (validated.error()) return null;
    throw error;
  }
  if (length !== null && Number(length) !== bytes.byteLength) return null;
  const binary = new Uint8Array(bytes);
  if (extension === 'jpg' && (binary.at(-2) !== 0xff || binary.at(-1) !== 0xd9)) return null;
  const dimensions = artistPhotoDimensions(bytes, type);
  if (!dimensions?.width || !dimensions.height || dimensions.width > 6000
    || dimensions.height > 6000 || dimensions.width * dimensions.height > 20_000_000) return null;
  return { type, extension, bytes };
}

export async function storeYouTubeCatalogArtwork(context, coverUrl, { signal, fetcher } = {}) {
  const cover = parseCoverUrl(coverUrl);
  if (!cover) return null;
  const bucket = context.bucket || context.env?.MEDIA_BUCKET;
  if (!bucket?.put || !bucket?.head) throw new Error('Catalog artwork storage unavailable');

  const controller = new AbortController();
  const timeout = AbortSignal.timeout(8000);
  const signals = [controller.signal, timeout];
  if (signal) signals.push(signal);
  const artworkSignal = AbortSignal.any(signals);
  let artwork;
  try {
    artworkSignal.throwIfAborted();
    const request = new Request(cover.url, { signal: artworkSignal });
    const response = await imageResponse(request, cover.target, fetcher);
    artwork = await readArtwork(response, artworkSignal);
    artworkSignal.throwIfAborted();
  } finally {
    controller.abort();
  }
  if (!artwork) return null;

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', artwork.bytes));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const ref = `cover/${sha256.slice(0, 16)}.${artwork.extension}`;
  const key = resolveLocalMediaKey(ref, context);
  if (!key) throw new Error('Catalog artwork storage prefix is invalid');
  signal?.throwIfAborted();
  const stored = await bucket.put(key, artwork.bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: artwork.type },
    customMetadata: { sha256 },
  });
  if (!stored && (await bucket.head(key))?.customMetadata?.sha256 !== sha256) {
    throw new Error('Catalog artwork could not be stored at its content address');
  }
  return ref;
}
