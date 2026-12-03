import { inspectUserWebp, readImageBody, UserImageError } from '../services/userImages.js';
import { InstanceRequestError } from './freshAuth.js';
import { readBoundedJson } from './httpSecurity.js';

const imageIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const resourceRoute = /^\/api\/account\/images\/([a-f0-9-]{36})$/u;
const playlistSlotRoute = /^\/api\/account\/images\/slots\/playlist\/([A-Za-z0-9_-]{1,160})$/u;
const draftLifetime = 24 * 60 * 60_000;
const avatarSlotKey = accountId => `account.avatar.slot.${accountId}`;
export const playlistCoverSlotPrefix = 'account.playlist.slot.';
const startOfImageKeys = (accountId, purpose) => `account.${purpose}.image.${accountId}.`;
const endOfImageKeys = (accountId, purpose) => `account.${purpose}.image.${accountId}/`;
const recordKey = (accountId, purpose, id) => startOfImageKeys(accountId, purpose) + id;
const objectKey = (accountId, purpose, id) =>
  `users/${encodeURIComponent(accountId)}/${purpose === 'avatar' ? 'avatars' : 'playlist-covers'}/${id}.webp`;
export const freshAccountImageUrl = id => imageIdPattern.test(id ?? '') ? `/api/account/images/${id}` : null;
const dto = (imageId, revision) => ({ imageId, url: freshAccountImageUrl(imageId), revision });

const liveSession = `EXISTS (SELECT 1 FROM account_sessions s
  JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND s.account_id = ? AND s.mode = 'normal' AND s.revoked_at IS NULL
    AND s.expires_at > ? AND a.status = 'active' AND c.must_change_password = 0)`;
const guard = ({ session, accountId }, time) => [session.tokenHash, accountId, time];
const storedSlot = `SELECT CASE WHEN json_type(value_json) = 'text' THEN json_extract(value_json, '$') END AS image_id,
  revision FROM instance_settings WHERE key = ?`;
const ownPlaylist = `SELECT 1 FROM member_playlists WHERE id = ? AND account_id = ? AND kind = 'regular'`;
const selectedImages = `SELECT ? || json_extract(value_json, '$') AS image_key FROM instance_settings WHERE key = ?
  UNION ALL SELECT ? || json_extract(slots.value_json, '$') FROM member_playlists p
  JOIN instance_settings slots ON slots.key = '${playlistCoverSlotPrefix}' || p.id AND slots.updated_by = p.account_id
  WHERE p.account_id = ? AND p.kind = 'regular'`;
const selectedBindings = accountId => [startOfImageKeys(accountId, 'avatar'), avatarSlotKey(accountId),
  startOfImageKeys(accountId, 'playlist'), accountId];
const unselected = `NOT EXISTS (SELECT 1 FROM (${selectedImages}) WHERE image_key = drafts.key)`;
const ownDrafts = `((drafts.key >= ? AND drafts.key < ?) OR (drafts.key >= ? AND drafts.key < ?)) AND ${unselected}`;
const draftBindings = accountId => ['avatar', 'playlist'].flatMap(purpose =>
  [startOfImageKeys(accountId, purpose), endOfImageKeys(accountId, purpose)]).concat(selectedBindings(accountId));
const missing = () => new InstanceRequestError('image_not_found', 404, 'Image not found');
const unavailable = () => new InstanceRequestError('image_storage_unavailable', 503, 'Image storage unavailable');
const conflict = () => new InstanceRequestError('revision_conflict', 409, 'Image slot changed');

function slotDto(row) {
  return dto(imageIdPattern.test(row?.image_id ?? '') ? row.image_id : null, row?.revision ?? 0);
}

export async function readFreshAvatarSlot(db, accountId) {
  return slotDto(await db.prepare(storedSlot).bind(avatarSlotKey(accountId)).first());
}

async function readPlaylistCoverSlot(db, accountId, targetId) {
  const row = await db.prepare(`${storedSlot} AND updated_by = ? AND EXISTS (${ownPlaylist})`)
    .bind(playlistCoverSlotPrefix + targetId, accountId, targetId, accountId).first();
  return slotDto(row);
}

// Claim the tombstone before touching R2. Slot writes can only bind a ready image.
async function removeUnselected(db, bucket, accountId, purpose, id, eligibility = 'ready', cutoff = '', context = null) {
  if (!bucket?.delete) throw unavailable();
  const key = recordKey(accountId, purpose, id);
  const authority = context ? guard(context, new Date().toISOString()) : [];
  const claim = await db.prepare(`UPDATE instance_settings AS drafts SET value_json = '"deleting"' WHERE key = ?
    AND ${unselected} AND (value_json IN ('"ready"', '"deleting"')
      OR (? = 'upload' AND value_json = '"pending"')
      OR (? = 'expired' AND value_json = '"pending"' AND updated_at < ?))
    ${context ? `AND ${liveSession}` : ''} RETURNING key`)
    .bind(key, ...selectedBindings(accountId), eligibility, eligibility, cutoff, ...authority).first();
  if (!claim) return false;
  try {
    await bucket.delete(objectKey(accountId, purpose, id));
    await db.prepare(`DELETE FROM instance_settings WHERE key = ? AND value_json = '"deleting"'`).bind(key).run();
  } catch {
    throw new InstanceRequestError('image_delete_failed', 503, 'Image deletion failed');
  }
  return true;
}

async function cleanupDrafts({ db, env, accountId }, now) {
  if (!env.MEDIA_BUCKET?.delete) return;
  try {
    const cutoff = new Date(now - draftLifetime).toISOString();
    const { results } = await db.prepare(`SELECT drafts.key FROM instance_settings drafts
      WHERE ${ownDrafts} AND (drafts.value_json = '"deleting"' OR drafts.updated_at < ?)
      ORDER BY drafts.updated_at LIMIT 10`).bind(...draftBindings(accountId), cutoff).all();
    for (const { key } of results) {
      const purpose = key.startsWith(startOfImageKeys(accountId, 'avatar')) ? 'avatar' : 'playlist';
      const id = key.slice(startOfImageKeys(accountId, purpose).length);
      if (imageIdPattern.test(id)) await removeUnselected(db, env.MEDIA_BUCKET, accountId, purpose, id, 'expired', cutoff).catch(() => {});
    }
  } catch { /* Retry old drafts on a later upload. */ }
}

async function uploadImage(request, context, purpose) {
  const { db, env, accountId } = context;
  const bucket = env.MEDIA_BUCKET;
  if (!bucket?.put) throw unavailable();
  const bytes = await readImageBody(request);
  const dimensions = inspectUserWebp(bytes, purpose);
  const now = Date.now();
  const time = new Date(now).toISOString();
  await cleanupDrafts(context, now);
  const id = crypto.randomUUID();
  const key = recordKey(accountId, purpose, id);
  const reserved = await db.prepare(`INSERT INTO instance_settings (key, value_json, updated_at, updated_by)
    SELECT ?, '"pending"', ?, ? WHERE ${liveSession}
      AND (SELECT count(*) FROM instance_settings drafts WHERE ${ownDrafts}) < 16 RETURNING key`)
    .bind(key, time, accountId, ...guard(context, time), ...draftBindings(accountId)).first();
  if (!reserved) throw new InstanceRequestError('image_upload_limit', 429, 'Too many unsaved images');
  try {
    const stored = await bucket.put(objectKey(accountId, purpose, id), bytes, {
      onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'image/webp', cacheControl: 'private, no-store' },
    });
    if (!stored) throw unavailable();
    const readyAt = new Date().toISOString();
    const ready = await db.prepare(`UPDATE instance_settings SET value_json = '"ready"', updated_at = ?
      WHERE key = ? AND value_json = '"pending"' AND ${liveSession} RETURNING key`)
      .bind(readyAt, key, ...guard(context, readyAt)).first();
    if (!ready) throw unavailable();
  } catch {
    await removeUnselected(db, bucket, accountId, purpose, id, 'upload').catch(() => {});
    throw new InstanceRequestError('image_upload_failed', 503, 'Image upload failed');
  }
  return { id, url: freshAccountImageUrl(id), ...dimensions };
}

async function setImageSlot(request, context, purpose, targetId) {
  const { db, env, accountId } = context;
  const body = await readBoundedJson(request);
  const { imageId, revision } = body;
  if (Object.keys(body).length !== 2 || !Number.isSafeInteger(revision) || revision < 0
    || (imageId !== null && (typeof imageId !== 'string' || !imageIdPattern.test(imageId)))) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid image or revision');
  }
  const playlist = purpose === 'playlist';
  if (playlist && !await db.prepare(ownPlaylist).bind(targetId, accountId).first()) {
    throw new InstanceRequestError('playlist_not_found', 404, 'Playlist not found');
  }
  const previous = await (playlist ? readPlaylistCoverSlot(db, accountId, targetId) : readFreshAvatarSlot(db, accountId));
  if (previous.revision !== revision) throw conflict();
  const imageKey = imageId && recordKey(accountId, purpose, imageId);
  if (imageId && !await db.prepare(`SELECT 1 FROM instance_settings WHERE key = ? AND value_json = '"ready"'`).bind(imageKey).first()) {
    throw missing();
  }
  const key = playlist ? playlistCoverSlotPrefix + targetId : avatarSlotKey(accountId);
  const time = new Date().toISOString();
  const row = await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT ?, ?, 1, ?, ? WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) = ?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM instance_settings WHERE key = ? AND value_json = '"ready"'))
      AND ${liveSession} ${playlist ? `AND EXISTS (${ownPlaylist})` : ''}
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by RETURNING revision`)
    .bind(key, JSON.stringify(imageId), time, accountId, key, revision, imageKey, imageKey, ...guard(context, time),
      ...(playlist ? [targetId, accountId] : [])).first();
  if (!row) throw conflict();
  if (previous.imageId && previous.imageId !== imageId) {
    await removeUnselected(db, env.MEDIA_BUCKET, accountId, purpose, previous.imageId).catch(() => {});
  }
  return dto(imageId, row.revision);
}

async function imagePurpose(db, accountId, id, deleting) {
  const avatar = recordKey(accountId, 'avatar', id);
  const row = await db.prepare(`SELECT key FROM instance_settings WHERE key IN (?, ?)
    AND (value_json = '"ready"' OR (? = 1 AND value_json = '"deleting"'))`)
    .bind(avatar, recordKey(accountId, 'playlist', id), Number(deleting)).first();
  if (!row) throw missing();
  return row.key === avatar ? 'avatar' : 'playlist';
}

async function serveImage(bucket, accountId, purpose, id, method) {
  if (!bucket?.get) throw unavailable();
  const key = objectKey(accountId, purpose, id);
  const object = method === 'HEAD' && bucket.head ? await bucket.head(key) : await bucket.get(key);
  if (!object) throw missing();
  return new Response(method === 'HEAD' ? null : object.body, { headers: {
    'Content-Type': 'image/webp', 'Content-Disposition': 'inline', 'Content-Length': String(object.size),
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
}

export async function handleFreshAccountAvatar(request, url, context, success) {
  const path = url.pathname;
  const method = request.method;
  const upload = method === 'POST' && /^\/api\/account\/images\/upload\/(avatar|playlist)$/u.exec(path)?.[1];
  const avatarSlot = path === '/api/account/images/slots/avatar/avatar';
  const playlistId = playlistSlotRoute.exec(path)?.[1];
  const slot = (avatarSlot || playlistId) && ['GET', 'PUT'].includes(method);
  const id = resourceRoute.exec(path)?.[1];
  const resource = id && imageIdPattern.test(id) && ['GET', 'HEAD', 'DELETE'].includes(method);
  if (!upload && !slot && !resource) return null;
  const { db, env, accountId, session } = context;
  if (!accountId || session?.mode !== 'normal' || session.account?.accountId !== accountId) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'Sign in first');
  }
  try {
    if (upload) return success(await uploadImage(request, context, upload), 201);
    if (slot) {
      if (method === 'PUT') return success(await setImageSlot(request, context, avatarSlot ? 'avatar' : 'playlist', playlistId));
      return success(await (avatarSlot ? readFreshAvatarSlot(db, accountId) : readPlaylistCoverSlot(db, accountId, playlistId)));
    }
    const purpose = await imagePurpose(db, accountId, id, method === 'DELETE');
    if (method !== 'DELETE') return await serveImage(env.MEDIA_BUCKET, accountId, purpose, id, method);
    if (!await removeUnselected(db, env.MEDIA_BUCKET, accountId, purpose, id, 'ready', '', context)) {
      const inUse = await db.prepare(`SELECT 1 FROM (${selectedImages}) WHERE image_key = ?`)
        .bind(...selectedBindings(accountId), recordKey(accountId, purpose, id)).first();
      if (inUse) {
        throw new InstanceRequestError('image_in_use', 409, 'Image is in use');
      }
      throw missing();
    }
    return success({});
  } catch (error) {
    if (error instanceof UserImageError) throw new InstanceRequestError(error.code, error.status, 'Invalid image');
    throw error;
  }
}
