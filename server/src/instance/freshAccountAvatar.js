import { inspectUserWebp, readImageBody, UserImageError } from '../services/userImages.js';
import { InstanceRequestError } from './freshAuth.js';

const imageIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const resourceRoute = /^\/api\/account\/images\/([a-f0-9-]{36})$/u;
const playlistCoverRoute = /^\/api\/account\/playlists\/([A-Za-z0-9_-]{1,160})\/cover$/u;
const objectKey = (accountId, purpose, id) =>
  `users/${encodeURIComponent(accountId)}/${purpose === 'avatar' ? 'avatars' : 'playlist-covers'}/${id}.webp`;

export const isAccountImageId = value => imageIdPattern.test(value ?? '');

export function freshAccountImageUrl(id, revision) {
  if (!imageIdPattern.test(id ?? '')) return null;
  const base = `/api/account/images/${id}`;
  return Number.isSafeInteger(revision) && revision > 0 ? `${base}?v=${revision}` : base;
}

const dto = (imageId, revision) => ({
  imageId: imageIdPattern.test(imageId ?? '') ? imageId : null,
  url: freshAccountImageUrl(imageId, revision),
  revision: revision ?? 0,
});

const missing = () => new InstanceRequestError('image_not_found', 404, 'Image not found');
const unavailable = () => new InstanceRequestError('image_storage_unavailable', 503, 'Image storage unavailable');
const revisionOf = updatedAt => {
  const ms = Date.parse(updatedAt);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 0;
};

export async function readFreshAvatarSlot(db, accountId) {
  const row = await db.prepare('SELECT avatar_ref, updated_at FROM accounts WHERE account_id = ?')
    .bind(accountId).first();
  if (!row || !isAccountImageId(row.avatar_ref)) return dto(null, 0);
  return dto(row.avatar_ref, revisionOf(row.updated_at));
}

async function replaceAvatar(request, { db, env, accountId }, clear) {
  const bucket = env.MEDIA_BUCKET;
  const current = await db.prepare('SELECT avatar_ref, updated_at FROM accounts WHERE account_id = ?')
    .bind(accountId).first();
  if (!current) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Sign in first');
  const now = new Date(Math.max(Date.now(), revisionOf(current.updated_at) + 1)).toISOString();
  const nextId = clear ? null : crypto.randomUUID();
  if (!clear) {
    if (!bucket?.put) throw unavailable();
    const bytes = await readImageBody(request);
    inspectUserWebp(bytes, 'avatar');
    const stored = await bucket.put(objectKey(accountId, 'avatar', nextId), bytes, {
      httpMetadata: { contentType: 'image/webp', cacheControl: 'private, max-age=86400, immutable' },
    });
    if (!stored) throw unavailable();
  }
  const updated = await db.prepare('UPDATE accounts SET avatar_ref = ?, updated_at = ? WHERE account_id = ?')
    .bind(nextId, now, accountId).run();
  if (!(Number(updated?.meta?.changes) >= 1)) {
    if (!clear && bucket?.delete) await bucket.delete(objectKey(accountId, 'avatar', nextId)).catch(() => {});
    throw missing();
  }
  if (isAccountImageId(current.avatar_ref) && current.avatar_ref !== nextId && bucket?.delete) {
    await bucket.delete(objectKey(accountId, 'avatar', current.avatar_ref)).catch(() => {});
  }
  return clear ? dto(null, 0) : dto(nextId, revisionOf(now));
}

async function replacePlaylistCover(request, { db, env, accountId }, playlistId, clear) {
  const bucket = env.MEDIA_BUCKET;
  const current = await db.prepare(`SELECT cover_ref, updated_at FROM member_playlists
    WHERE id = ? AND account_id = ? AND kind = 'regular'`).bind(playlistId, accountId).first();
  if (!current) throw new InstanceRequestError('playlist_not_found', 404, 'Playlist not found');
  const now = new Date(Math.max(Date.now(), revisionOf(current.updated_at) + 1)).toISOString();
  const nextId = clear ? null : crypto.randomUUID();
  if (!clear) {
    if (!bucket?.put) throw unavailable();
    const bytes = await readImageBody(request);
    inspectUserWebp(bytes, 'playlist');
    const stored = await bucket.put(objectKey(accountId, 'playlist', nextId), bytes, {
      httpMetadata: { contentType: 'image/webp', cacheControl: 'private, max-age=86400, immutable' },
    });
    if (!stored) throw unavailable();
  }
  const updated = await db.prepare(`UPDATE member_playlists SET cover_ref = ?, updated_at = ?
    WHERE id = ? AND account_id = ? AND kind = 'regular'`).bind(nextId, now, playlistId, accountId).run();
  // D1 meta.changes includes trigger updates (trg_library_sync_playlist_update).
  if (!(Number(updated?.meta?.changes) >= 1)) {
    if (!clear && bucket?.delete) await bucket.delete(objectKey(accountId, 'playlist', nextId)).catch(() => {});
    throw new InstanceRequestError('playlist_not_found', 404, 'Playlist not found');
  }
  if (isAccountImageId(current.cover_ref) && current.cover_ref !== nextId && bucket?.delete) {
    await bucket.delete(objectKey(accountId, 'playlist', current.cover_ref)).catch(() => {});
  }
  return clear ? dto(null, 0) : dto(nextId, revisionOf(now));
}

async function imagePurpose(db, accountId, id) {
  const avatar = await db.prepare('SELECT 1 AS hit FROM accounts WHERE account_id = ? AND avatar_ref = ?')
    .bind(accountId, id).first();
  if (avatar?.hit) return 'avatar';
  const playlist = await db.prepare(`SELECT 1 AS hit FROM member_playlists
    WHERE account_id = ? AND kind = 'regular' AND cover_ref = ?`).bind(accountId, id).first();
  if (playlist?.hit) return 'playlist';
  throw missing();
}

async function serveImage(bucket, accountId, purpose, id, request) {
  if (!bucket?.get) throw unavailable();
  const method = request.method;
  const key = objectKey(accountId, purpose, id);
  const object = method === 'HEAD' && bucket.head ? await bucket.head(key) : await bucket.get(key);
  if (!object) throw missing();
  const versionParam = new URL(request.url).searchParams.get('v');
  const cacheControl = /^\d+$/u.test(versionParam || '')
    ? 'private, max-age=86400, immutable'
    : 'private, no-cache';
  const headers = {
    'Content-Type': 'image/webp', 'Content-Disposition': 'inline', 'Content-Length': String(object.size),
    'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
  if (object.httpEtag) headers.ETag = object.httpEtag;
  if (object.httpEtag && request.headers.get('If-None-Match') === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(method === 'HEAD' ? null : object.body, { headers });
}

export async function handleFreshAccountAvatar(request, url, context, success) {
  const path = url.pathname;
  const method = request.method;
  const isAvatar = path === '/api/account/avatar' && (method === 'PUT' || method === 'DELETE');
  const playlistId = playlistCoverRoute.exec(path)?.[1];
  const isPlaylistCover = Boolean(playlistId) && (method === 'PUT' || method === 'DELETE');
  const id = resourceRoute.exec(path)?.[1];
  const isResource = Boolean(id && imageIdPattern.test(id)) && (method === 'GET' || method === 'HEAD');
  if (!isAvatar && !isPlaylistCover && !isResource) return null;
  const { db, env, accountId, session } = context;
  if (!accountId || session?.mode !== 'normal' || session.account?.accountId !== accountId) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'Sign in first');
  }
  try {
    if (isAvatar) return success(await replaceAvatar(request, context, method === 'DELETE'));
    if (isPlaylistCover) return success(await replacePlaylistCover(request, context, playlistId, method === 'DELETE'));
    const purpose = await imagePurpose(db, accountId, id);
    return await serveImage(env.MEDIA_BUCKET, accountId, purpose, id, request);
  } catch (error) {
    if (error instanceof UserImageError) throw new InstanceRequestError(error.code, error.status, 'Invalid image');
    throw error;
  }
}
