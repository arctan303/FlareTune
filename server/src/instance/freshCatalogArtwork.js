import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { resolveLocalMediaKey } from '../sources/local/mediaStream.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';
import { resolveRegistry } from './sourceContext.js';

const maxArtworkBytes = 8 * 1024 * 1024;
const mimeExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function findArtworkProvider(context, coverUrl, source) {
  if (typeof coverUrl !== 'string' || !coverUrl || coverUrl.length > 4096) return null;
  const registry = resolveRegistry(context);
  if (source) {
    const provider = registry.get(source);
    if (!provider?.isExternal || typeof provider.fetchArtworkResponse !== 'function') return null;
    if (provider.coverProxyPrefix && !coverUrl.startsWith(provider.coverProxyPrefix + '?')) return null;
    return provider;
  }
  for (const provider of registry.externalProviders()) {
    if (typeof provider.fetchArtworkResponse !== 'function') continue;
    if (provider.coverProxyPrefix && coverUrl.startsWith(provider.coverProxyPrefix + '?')) {
      return provider;
    }
  }
  return null;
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

export async function storeCatalogArtwork(context, coverUrl, { signal, fetcher, source } = {}) {
  const provider = findArtworkProvider(context, coverUrl, source);
  if (!provider) return null;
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
    const response = await provider.fetchArtworkResponse(context, coverUrl, { signal: artworkSignal, fetcher });
    if (!response) return null;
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

export const storeYouTubeCatalogArtwork = storeCatalogArtwork;
