import { inspectUserWebp, readImageBody, UserImageError } from '../services/userImages.js';
import { InstanceRequestError } from './freshAuth.js';
import { readBoundedJson } from './httpSecurity.js';

const avatarId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const resourceRoute = /^\/api\/account\/images\/([a-f0-9-]{36})$/u;
const draftLifetime = 24 * 60 * 60_000;
const slotKey = accountId => `account.avatar.slot.${accountId}`;
const startOfImageKeys = accountId => `account.avatar.image.${accountId}.`;
const endOfImageKeys = accountId => `account.avatar.image.${accountId}/`;
const recordKey = (accountId, id) => startOfImageKeys(accountId) + id;
const objectKey = (accountId, id) => `users/${encodeURIComponent(accountId)}/avatars/${id}.webp`;
const urlFor = id => id ? `/api/account/images/${id}` : null;
const dto = (imageId, revision) => ({ imageId, url: urlFor(imageId), revision });

const liveSession = `EXISTS (SELECT 1 FROM account_sessions s
  JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND s.account_id = ? AND s.mode = 'normal' AND s.revoked_at IS NULL
    AND s.expires_at > ? AND a.status = 'active' AND c.must_change_password = 0)`;
const guard = ({ session, accountId }, time) => [session.tokenHash, accountId, time];
const unselected = `NOT EXISTS (SELECT 1 FROM instance_settings WHERE key = ? AND value_json = ?)`;
const storedSlot = `SELECT CASE WHEN json_type(value_json) = 'text' THEN json_extract(value_json, '$') END AS image_id,
  revision FROM instance_settings WHERE key = ?`;
const missing = () => new InstanceRequestError('image_not_found', 404, 'Image not found');
const unavailable = () => new InstanceRequestError('image_storage_unavailable', 503, 'Image storage unavailable');
const conflict = () => new InstanceRequestError('revision_conflict', 409, 'Avatar changed');

export async function readFreshAvatarSlot(db, accountId) {
  const row = await db.prepare(storedSlot).bind(slotKey(accountId)).first();
  return dto(avatarId.test(row?.image_id ?? '') ? row.image_id : null, row?.revision ?? 0);
}

// Claim the tombstone before touching R2. Slot writes can only bind a ready image.
async function removeUnselected(db, bucket, accountId, id, eligibility = 'ready', cutoff = '', context = null) {
  if (!bucket?.delete) throw unavailable();
  const key = recordKey(accountId, id);
  const authority = context ? guard(context, new Date().toISOString()) : [];
  const claim = await db.prepare(`UPDATE instance_settings SET value_json = '"deleting"' WHERE key = ?
    AND ${unselected} AND (value_json IN ('"ready"', '"deleting"')
      OR (? = 'upload' AND value_json = '"pending"')
      OR (? = 'expired' AND value_json = '"pending"' AND updated_at < ?))
    ${context ? `AND ${liveSession}` : ''} RETURNING key`)
    .bind(key, slotKey(accountId), JSON.stringify(id), eligibility, eligibility, cutoff, ...authority).first();
  if (!claim) return false;
  try {
    await bucket.delete(objectKey(accountId, id));
    await db.prepare(`DELETE FROM instance_settings WHERE key = ? AND value_json = '"deleting"'`).bind(key).run();
  } catch {
    throw new InstanceRequestError('image_delete_failed', 503, 'Avatar deletion failed');
  }
  return true;
}

async function cleanupDrafts({ db, env, accountId }, now) {
  if (!env.MEDIA_BUCKET?.delete) return;
  try {
    const start = startOfImageKeys(accountId);
    const cutoff = new Date(now - draftLifetime).toISOString();
    const { results } = await db.prepare(`SELECT drafts.key FROM instance_settings drafts
      WHERE drafts.key >= ? AND drafts.key < ?
        AND (drafts.value_json = '"deleting"' OR drafts.updated_at < ?)
        AND NOT EXISTS (SELECT 1 FROM instance_settings slots WHERE slots.key = ?
          AND drafts.key = ? || json_extract(slots.value_json, '$'))
      ORDER BY drafts.updated_at LIMIT 10`).bind(start, endOfImageKeys(accountId), cutoff, slotKey(accountId), start).all();
    for (const { key } of results) {
      const id = key.slice(start.length);
      if (avatarId.test(id)) await removeUnselected(db, env.MEDIA_BUCKET, accountId, id, 'expired', cutoff).catch(() => {});
    }
  } catch { /* Retry old drafts on a later upload. */ }
}

async function uploadAvatar(request, context) {
  const { db, env, accountId } = context;
  const bucket = env.MEDIA_BUCKET;
  if (!bucket?.put) throw unavailable();
  const bytes = await readImageBody(request);
  const dimensions = inspectUserWebp(bytes, 'avatar');
  const now = Date.now();
  const time = new Date(now).toISOString();
  await cleanupDrafts(context, now);
  const id = crypto.randomUUID();
  const key = recordKey(accountId, id);
  const start = startOfImageKeys(accountId);
  const reserved = await db.prepare(`INSERT INTO instance_settings (key, value_json, updated_at, updated_by)
    SELECT ?, '"pending"', ?, ? WHERE ${liveSession}
      AND (SELECT count(*) FROM instance_settings drafts WHERE drafts.key >= ? AND drafts.key < ?
        AND NOT EXISTS (SELECT 1 FROM instance_settings slots WHERE slots.key = ?
          AND drafts.key = ? || json_extract(slots.value_json, '$'))) < 16 RETURNING key`)
    .bind(key, time, accountId, ...guard(context, time), start, endOfImageKeys(accountId), slotKey(accountId), start).first();
  if (!reserved) throw new InstanceRequestError('image_upload_limit', 429, 'Too many unsaved avatars');
  try {
    const stored = await bucket.put(objectKey(accountId, id), bytes, {
      onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'image/webp', cacheControl: 'private, no-store' },
    });
    if (!stored) throw unavailable();
    const readyAt = new Date().toISOString();
    const ready = await db.prepare(`UPDATE instance_settings SET value_json = '"ready"', updated_at = ?
      WHERE key = ? AND value_json = '"pending"' AND ${liveSession} RETURNING key`)
      .bind(readyAt, key, ...guard(context, readyAt)).first();
    if (!ready) throw unavailable();
  } catch {
    await removeUnselected(db, bucket, accountId, id, 'upload').catch(() => {});
    throw new InstanceRequestError('image_upload_failed', 503, 'Avatar upload failed');
  }
  return { id, url: urlFor(id), ...dimensions };
}

async function setAvatar(request, context) {
  const { db, env, accountId } = context;
  const body = await readBoundedJson(request);
  const { imageId, revision } = body;
  if (Object.keys(body).length !== 2 || !Number.isSafeInteger(revision) || revision < 0
    || (imageId !== null && (typeof imageId !== 'string' || !avatarId.test(imageId)))) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid avatar or revision');
  }
  const previous = await readFreshAvatarSlot(db, accountId);
  if (previous.revision !== revision) throw conflict();
  const imageKey = imageId && recordKey(accountId, imageId);
  if (imageId && !await db.prepare(`SELECT 1 FROM instance_settings WHERE key = ? AND value_json = '"ready"'`).bind(imageKey).first()) {
    throw missing();
  }
  const key = slotKey(accountId);
  const time = new Date().toISOString();
  const row = await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT ?, ?, 1, ?, ? WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) = ?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM instance_settings WHERE key = ? AND value_json = '"ready"'))
      AND ${liveSession}
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by RETURNING revision`)
    .bind(key, JSON.stringify(imageId), time, accountId, key, revision, imageKey, imageKey, ...guard(context, time)).first();
  if (!row) throw conflict();
  if (previous.imageId && previous.imageId !== imageId) {
    await removeUnselected(db, env.MEDIA_BUCKET, accountId, previous.imageId).catch(() => {});
  }
  return dto(imageId, row.revision);
}

async function serveAvatar({ db, env, accountId }, id, method) {
  const row = await db.prepare(`SELECT 1 FROM instance_settings WHERE key = ? AND value_json = '"ready"'`)
    .bind(recordKey(accountId, id)).first();
  if (!row) throw missing();
  if (!env.MEDIA_BUCKET?.get) throw unavailable();
  const key = objectKey(accountId, id);
  const object = method === 'HEAD' && env.MEDIA_BUCKET.head ? await env.MEDIA_BUCKET.head(key) : await env.MEDIA_BUCKET.get(key);
  if (!object) throw missing();
  return new Response(method === 'HEAD' ? null : object.body, { headers: {
    'Content-Type': 'image/webp', 'Content-Disposition': 'inline', 'Content-Length': String(object.size),
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
}

export async function handleFreshAccountAvatar(request, url, context, success) {
  const path = url.pathname;
  const method = request.method;
  const upload = path === '/api/account/images/upload/avatar' && method === 'POST';
  const slot = path === '/api/account/images/slots/avatar/avatar' && ['GET', 'PUT'].includes(method);
  const id = resourceRoute.exec(path)?.[1];
  const resource = id && avatarId.test(id) && ['GET', 'HEAD', 'DELETE'].includes(method);
  if (!upload && !slot && !resource) return null;
  const { db, env, accountId, session } = context;
  if (!accountId || session?.mode !== 'normal' || session.account?.accountId !== accountId) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'Sign in first');
  }
  try {
    if (upload) return success(await uploadAvatar(request, context), 201);
    if (slot) return success(await (method === 'PUT' ? setAvatar(request, context) : readFreshAvatarSlot(db, accountId)));
    if (method !== 'DELETE') return await serveAvatar(context, id, method);
    if (!await removeUnselected(db, env.MEDIA_BUCKET, accountId, id, 'ready', '', context)) {
      if ((await readFreshAvatarSlot(db, accountId)).imageId === id) {
        throw new InstanceRequestError('image_in_use', 409, 'Image is in use');
      }
      throw missing();
    }
    return success({});
  } catch (error) {
    if (error instanceof UserImageError) throw new InstanceRequestError(error.code, error.status, 'Invalid avatar image');
    throw error;
  }
}
