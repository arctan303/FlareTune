import { normalizeStrongEtag, resolveLocalMediaKey, streamLocalMedia } from '../../sources/local/mediaStream.js';
import { publicArtistPhoto } from '../../utils/artistPhotoPath.js';
import { mediaPrefix } from '../../utils/mediaObjectKey.js';
import { reject, required } from '../../subsonic/response.js';
import { isGroupArtistId } from '../artistGroups.js';
import { isAccountImageId } from '../freshAccountAvatar.js';
import { resolveRegistry } from '../sourceContext.js';
import { findPlayableTrack, isUsableCoverRef, parseMetadata, suffixOf } from './scope.js';

const COVER_CACHE_CONTROL = 'private, max-age=86400';

export function mapSubsonicQuality(params) {
  if (params.has('maxBitRate')) {
    const raw = params.get('maxBitRate');
    if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw))) {
      reject(10, 'Invalid maxBitRate');
    }
    const rate = Number(raw);
    if (params.get('format')?.toLowerCase() === 'flac') return 'lossless';
    if (rate === 0) return 'high';
    if (rate <= 192) return 'standard';
    if (rate <= 320) return 'high';
    return 'lossless';
  }
  if (params.get('format')?.toLowerCase() === 'flac') return 'lossless';
  return 'high';
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const clean = tag => tag.trim().replace(/^W\//u, '');
  const target = clean(etag);
  return trimmed.split(',').some(candidate => clean(candidate) === target);
}

async function serveR2Object(bucket, key, request, fallbackType = 'application/octet-stream') {
  if (!bucket) reject(0, 'Media storage unavailable');
  const isHead = request.method === 'HEAD';
  const object = isHead && typeof bucket.head === 'function' ? await bucket.head(key) : await bucket.get(key);
  if (!object) reject(70, 'Media was not found');
  if (isHead && typeof bucket.head !== 'function') {
    await object.body?.cancel?.().catch(() => {});
  }
  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType || fallbackType,
    'Cache-Control': COVER_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  const etag = object.httpEtag || normalizeStrongEtag(object);
  if (etag) headers.set('ETag', etag);
  if (Number.isFinite(Number(object.size))) headers.set('Content-Length', String(object.size));
  if (etag && etagMatches(request.headers.get('If-None-Match'), etag)) {
    if (!isHead) await object.body?.cancel?.().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  return new Response(isHead ? null : object.body, { status: 200, headers });
}

function isCoverRefAllowedInScope(coverRef, scope) {
  if (!isUsableCoverRef(coverRef)) return false;
  const trimmed = coverRef.trim();
  if (trimmed.startsWith('/media/covers/') && trimmed.includes('?')) {
    const match = /^\/media\/covers\/([a-z0-9_-]+)\?/u.exec(trimmed);
    return Boolean(match && scope.readyExternalSources.includes(match[1]));
  }
  return true;
}

async function proxyExternalCover(context, coverRef, request, scope) {
  const match = /^\/media\/covers\/([a-z0-9_-]+)\?/u.exec(coverRef);
  if (!match || !scope.readyExternalSources.includes(match[1])) reject(70, 'Media was not found');
  const provider = resolveRegistry(context).get(match[1]);
  if (!provider?.isExternal || typeof provider.proxyCoverImage !== 'function') {
    reject(70, 'Media was not found');
  }
  const proxyUrl = new URL(coverRef, 'https://subsonic-cover.internal');
  const headers = new Headers();
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (ifNoneMatch) headers.set('If-None-Match', ifNoneMatch);
  const proxyRequest = new Request(proxyUrl, { method: request.method, headers, signal: request.signal });
  const response = await provider.proxyCoverImage(context, proxyRequest);
  const outHeaders = new Headers(response.headers);
  outHeaders.set('Referrer-Policy', 'no-referrer');
  if (!outHeaders.has('Cache-Control')) outHeaders.set('Cache-Control', COVER_CACHE_CONTROL);
  if (response.status === 200 && etagMatches(ifNoneMatch, outHeaders.get('ETag'))) {
    await response.body?.cancel?.().catch(() => {});
    outHeaders.delete('Content-Length');
    return new Response(null, { status: 304, headers: outHeaders });
  }
  return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: outHeaders });
}

async function serveCoverRef(context, coverRef, request, scope) {
  if (!isUsableCoverRef(coverRef)) reject(70, 'Media was not found');
  const trimmed = coverRef.trim();
  if (trimmed.startsWith('/media/covers/') && trimmed.includes('?')) {
    return proxyExternalCover(context, trimmed, request, scope);
  }
  const key = resolveLocalMediaKey(trimmed, context);
  if (key?.split('/').at(-2) !== 'cover') reject(70, 'Media was not found');
  const ext = suffixOf(trimmed);
  const fallbackType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return serveR2Object(context.env.MEDIA_BUCKET, key, request, fallbackType);
}

async function serveArtistCover(context, artistId, request, scope) {
  const prefix = mediaPrefix(context.env);
  if (!prefix) reject(0, 'Media storage unavailable');
  const allowedSource = source => source === 'local' || scope.readyExternalSources.includes(source);
  if (isGroupArtistId(artistId)) {
    const group = await context.db.prepare('SELECT id, metadata_json FROM artist_groups WHERE id = ?').bind(artistId).first();
    if (!group) reject(70, 'Media was not found');
    const ownPhoto = publicArtistPhoto(artistId, parseMetadata(group.metadata_json));
    if (ownPhoto) {
      return serveR2Object(context.env.MEDIA_BUCKET, `${prefix}/artist-photos/${artistId}`, request, 'image/jpeg');
    }
    const { results: members = [] } = await context.db.prepare(`
      SELECT a.id, a.source, a.cover_ref, a.metadata_json
      FROM artist_group_members m JOIN artists a ON a.id = m.artist_id
      WHERE m.group_id = ? ORDER BY m.position, a.id
    `).bind(artistId).all();
    for (const member of members) {
      if (publicArtistPhoto(member.id, parseMetadata(member.metadata_json))) {
        return serveR2Object(context.env.MEDIA_BUCKET, `${prefix}/artist-photos/${member.id}`, request, 'image/jpeg');
      }
    }
    for (const member of members) {
      if (allowedSource(member.source) && isCoverRefAllowedInScope(member.cover_ref, scope)) {
        return serveCoverRef(context, member.cover_ref, request, scope);
      }
    }
    reject(70, 'Media was not found');
  }
  const artist = await context.db.prepare('SELECT id, source, cover_ref, metadata_json FROM artists WHERE id = ?')
    .bind(artistId).first();
  if (!artist || !allowedSource(artist.source)) reject(70, 'Media was not found');
  if (publicArtistPhoto(artistId, parseMetadata(artist.metadata_json))) {
    return serveR2Object(context.env.MEDIA_BUCKET, `${prefix}/artist-photos/${artistId}`, request, 'image/jpeg');
  }
  if (isCoverRefAllowedInScope(artist.cover_ref, scope)) {
    return serveCoverRef(context, artist.cover_ref, request, scope);
  }
  reject(70, 'Media was not found');
}

async function serveCoverArt(params, request, context, viewContext) {
  const { scope } = viewContext;
  const id = required(params, 'id');
  if (id.startsWith('pl-')) {
    const playlistId = id.slice(3);
    const row = await context.db.prepare('SELECT cover_ref FROM member_playlists WHERE id = ? AND account_id = ?')
      .bind(playlistId, context.accountId).first();
    if (!row || !isAccountImageId(row.cover_ref)) reject(70, 'Media was not found');
    const key = `users/${encodeURIComponent(context.accountId)}/playlist-covers/${row.cover_ref}.webp`;
    return serveR2Object(context.env.MEDIA_BUCKET, key, request, 'image/webp');
  }
  if (id.startsWith('ar-')) return serveArtistCover(context, id.slice(3), request, scope);
  if (id.startsWith('al-')) {
    const album = await context.db.prepare(`SELECT a.cover_ref FROM albums a
      WHERE a.id = ? AND ${scope.albumHasPlayableSql('a')}`)
      .bind(id.slice(3), ...scope.trackBindings).first();
    if (!album || !isCoverRefAllowedInScope(album.cover_ref, scope)) reject(70, 'Media was not found');
    return serveCoverRef(context, album.cover_ref, request, scope);
  }
  const trackId = id.startsWith('cover_') ? id.slice(6) : id;
  const track = await findPlayableTrack(context.db, scope, trackId);
  if (isCoverRefAllowedInScope(track.cover_ref, scope)) return serveCoverRef(context, track.cover_ref, request, scope);
  if (track.album_id) {
    const album = await context.db.prepare('SELECT cover_ref FROM albums WHERE id = ?').bind(track.album_id).first();
    if (album && isCoverRefAllowedInScope(album.cover_ref, scope)) {
      return serveCoverRef(context, album.cover_ref, request, scope);
    }
  }
  reject(70, 'Media was not found');
}

function mapProviderError(error) {
  const status = error?.status;
  if (status === 404 || error?.code === 'NOT_FOUND') reject(70, 'Media was not found');
  if (status === 401 || status === 403 || error?.code === 'SOURCE_AUTH_EXPIRED') reject(50, 'Access denied');
  if (status === 400 || error?.code === 'INVALID_REQUEST') reject(10, 'Invalid request parameters');
  throw error;
}

export async function readMedia(method, params, request, context, viewContext, account) {
  if (method === 'getAvatar') {
    if (params.has('username') && params.get('username') !== account.username) {
      reject(50, 'Cross-user access is not allowed');
    }
    const row = await context.db.prepare('SELECT avatar_ref FROM accounts WHERE account_id = ?')
      .bind(account.accountId).first();
    if (!row || !isAccountImageId(row.avatar_ref)) reject(70, 'Avatar was not found');
    const key = `users/${encodeURIComponent(account.accountId)}/avatars/${row.avatar_ref}.webp`;
    return serveR2Object(context.env.MEDIA_BUCKET, key, request, 'image/webp');
  }

  if (method === 'getCoverArt' || method === 'getCoverArt2') {
    try { return await serveCoverArt(params, request, context, viewContext); }
    catch (error) { mapProviderError(error); }
  }

  const id = required(params, 'id');
  if (params.has('estimateContentLength') && !['true', 'false'].includes(params.get('estimateContentLength'))) {
    reject(10, 'Invalid estimateContentLength');
  }
  if (params.has('timeOffset') && params.get('timeOffset') !== '0') {
    reject(0, 'Use HTTP Range to seek');
  }
  const quality = mapSubsonicQuality(params);
  const track = await findPlayableTrack(context.db, viewContext.scope, id);

  if (track.source === 'local') {
    const key = resolveLocalMediaKey(track.media_ref, context);
    if (key?.split('/').at(-2) !== 'audio') reject(70, 'Media was not found');
    if (params.has('format')) {
      const requested = params.get('format').toLowerCase();
      const suffix = suffixOf(track.media_ref, track.mime_type);
      if (requested !== 'raw' && requested !== suffix) reject(0, 'Transcoding is not supported');
    }
    const response = await streamLocalMedia(context, track, request);
    if (response.status === 404) reject(70, 'Media was not found');
    if (response.status >= 500) {
      throw Object.assign(new Error('Service unavailable'), { status: 503 });
    }
    const outHeaders = new Headers(response.headers);
    outHeaders.set('Referrer-Policy', 'no-referrer');
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers: outHeaders,
    });
  }

  if (method === 'download') {
    reject(50, 'External source tracks only support streaming');
  }

  const provider = resolveRegistry(context).get(track.source);
  if (!provider?.isExternal || typeof provider.streamMedia !== 'function') {
    reject(70, 'Media was not found');
  }
  const proxyUrl = new URL(`https://subsonic-stream.internal/media/tracks/${encodeURIComponent(track.id)}`);
  proxyUrl.searchParams.set('quality', quality);
  const headers = new Headers();
  for (const name of ['Range', 'If-Range', 'User-Agent']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const proxyRequest = new Request(proxyUrl, { method: request.method, headers, signal: request.signal });
    const response = await provider.streamMedia(context, track.id, proxyRequest);
    const outHeaders = new Headers(response.headers);
    outHeaders.set('Referrer-Policy', 'no-referrer');
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers: outHeaders,
    });
  } catch (error) {
    mapProviderError(error);
  }
}
