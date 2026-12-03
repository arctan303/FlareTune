import { normalizeStrongEtag, parseByteRange, resolveLocalMediaKey } from '../../sources/local/mediaStream.js';
import {
  LIVE_SESSION_FILTER, LIVE_SESSION_TABLES, fail, liveSessionParams, opaqueId, openTicket,
  owner, readRecordValue, sealTicket, validId,
} from './store.js';

const TRACK_FIELDS = 't.id, t.source, t.media_type, t.media_ref, t.mime_type, t.availability, t.recording_version, t.duration_sec';
const MEDIA_PATH = '/speaker-media/audio.mp3';

function mp3Key(track, env) {
  if (track.source !== 'local' || track.media_type !== 'audio' || track.availability !== 'available'
    || !/^audio\/(?:mpeg|mp3)$/i.test(track.mime_type ?? '') || !track.recording_version) return null;
  const key = resolveLocalMediaKey(track.media_ref, { env });
  return /\/audio\/[^/]+\.mp3$/i.test(key ?? '') ? key : null;
}

export async function createTicket({ db, env, session }, record, binding, device, songId, origin) {
  if (typeof songId !== 'string' || !songId || songId.length > 256) fail('INVALID_REQUEST');
  let url;
  try { url = new URL(env.SPEAKER_MEDIA_ORIGIN || origin); }
  catch { fail('SERVICE_UNAVAILABLE', 503); }
  if (url.protocol !== 'https:') fail('SPEAKER_HTTPS_REQUIRED', 409);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) fail('SERVICE_UNAVAILABLE', 503);
  const track = await db.prepare(`SELECT ${TRACK_FIELDS} FROM tracks t WHERE t.id = ?`).bind(songId).first();
  if (!track) fail('SPEAKER_SONG_NOT_FOUND', 404);
  const key = mp3Key(track, env);
  if (!key) fail('SPEAKER_MP3_REQUIRED', 415);
  if (typeof env.MEDIA_BUCKET?.head !== 'function') fail('SERVICE_UNAVAILABLE', 503);
  const object = await env.MEDIA_BUCKET.head(key);
  if (!object || normalizeStrongEtag(object) !== track.recording_version) fail('SPEAKER_SONG_NOT_FOUND', 404);
  if (!Number.isSafeInteger(object.size) || object.size <= 0) fail('SERVICE_UNAVAILABLE', 503);
  const durationSeconds = Number(track.duration_sec);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 85500) fail('SPEAKER_DURATION_UNSUPPORTED', 415);
  const expiresAt = Date.now() + Math.max(3600, durationSeconds + 900) * 1000;
  if (!Number.isFinite(record.expiresAt) || record.expiresAt < expiresAt) fail('SPEAKER_SESSION_EXPIRING', 409);
  const ticket = { id: opaqueId(), songId, mediaRef: track.media_ref, etag: track.recording_version,
    expiresAt, sessionHash: session.tokenHash, durationSeconds };
  const token = await sealTicket(env, url.origin, { accountId: owner(session), bindingId: binding.id,
    speakerId: device.id, ticketId: ticket.id, songId, sessionHash: session.tokenHash });
  const mediaUrl = new URL(MEDIA_PATH, url);
  mediaUrl.searchParams.set('ticket', token);
  return { ticket, audioUrl: mediaUrl.href };
}

function validGrant(grant) {
  return grant && [grant.accountId, grant.bindingId, grant.speakerId, grant.ticketId, grant.sessionHash].every(validId)
    && typeof grant.songId === 'string' && grant.songId.length > 0 && grant.songId.length <= 256;
}

function readGrantRow({ db }, grant) {
  return db.prepare(`SELECT x.updated_at, x.credentials_iv, x.credentials_enc, x.status, ${TRACK_FIELDS}
    ${LIVE_SESSION_TABLES} JOIN xiaomi_connections x ON x.account_id = s.account_id
    JOIN tracks t ON t.id = ? WHERE ${LIVE_SESSION_FILTER}`)
    .bind(grant.songId, ...liveSessionParams(grant.accountId, grant.sessionHash)).first();
}

async function currentTicket(env, row, grant) {
  const { binding } = await readRecordValue(env, grant.accountId, row);
  const ticket = binding?.tickets?.[grant.speakerId];
  if (binding?.id !== grant.bindingId || !binding.account || binding.needsReconnect
    || ticket?.id !== grant.ticketId || ticket.songId !== grant.songId || ticket.sessionHash !== grant.sessionHash
    || !Number.isSafeInteger(ticket.expiresAt) || ticket.expiresAt <= Date.now()
    || !binding.devices.some(device => device.id === grant.speakerId && device.supported && device.hardware === 'L05B')) return null;
  return ticket;
}

function reject(status, headers = {}, body = null) {
  return new Response(body, { status, headers: { 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers } });
}

async function cancelBody(object) {
  await object?.body?.cancel().catch(() => {});
}

export async function serveMedia(request, context) {
  const url = new URL(request.url);
  if (url.pathname !== MEDIA_PATH) return null;
  const { method } = request;
  if (method !== 'GET' && method !== 'HEAD') return reject(405, { Allow: 'GET, HEAD' });
  if (url.protocol !== 'https:' || url.searchParams.getAll('ticket').length !== 1) return reject(403);
  const grant = await openTicket(context.env, url.origin, url.searchParams.get('ticket'));
  if (!validGrant(grant)) return reject(403);

  let object;
  try {
    const row = await readGrantRow(context, grant);
    if (!row) return reject(403);
    const ticket = await currentTicket(context.env, row, grant);
    if (!ticket) return reject(403);
    const key = mp3Key(row, context.env);
    if (!key || row.media_ref !== ticket.mediaRef || row.recording_version !== ticket.etag) return reject(404);

    const bucket = context.env.MEDIA_BUCKET;
    if (typeof bucket?.head !== 'function' || typeof bucket.get !== 'function') return reject(503);
    const head = await bucket.head(key);
    if (!head || normalizeStrongEtag(head) !== ticket.etag) return reject(404);
    const size = head.size;
    if (!Number.isSafeInteger(size) || size < 1) return reject(503);

    const rangeHeader = method === 'GET' ? request.headers.get('Range') : null;
    const range = rangeHeader !== null ? parseByteRange(rangeHeader, size) : null;
    const invalidRange = rangeHeader !== null && (!range || range.unsatisfiable);
    if (method === 'GET' && !invalidRange) {
      object = await bucket.get(key, { onlyIf: new Headers({ 'If-Match': ticket.etag }), ...(range ? { range } : {}) });
      if (!object?.body || normalizeStrongEtag(object) !== ticket.etag || object.size !== size) {
        await cancelBody(object);
        return reject(404);
      }
    }

    // The grant may have been revoked while awaiting the object. Compare its
    // identity, not the row revision, because volume/command transitions can
    // change that revision without revoking the still-playing device's grant.
    let current = await readGrantRow(context, grant);
    if (!current || ticket.expiresAt <= Date.now()) {
      await cancelBody(object);
      return reject(403);
    }
    if (current.updated_at !== row.updated_at) {
      const active = await currentTicket(context.env, current, grant);
      if (!active || active.mediaRef !== ticket.mediaRef || active.etag !== ticket.etag) {
        await cancelBody(object);
        return reject(403);
      }
      // The current grant was decrypted after the D1 read. Confirm its row
      // still exists with that version immediately before exposing bytes.
      const verified = await readGrantRow(context, grant);
      if (verified?.updated_at !== current.updated_at || ticket.expiresAt <= Date.now()) {
        await cancelBody(object);
        return reject(403);
      }
      current = verified;
    }
    if (current.media_ref !== ticket.mediaRef || current.recording_version !== ticket.etag || mp3Key(current, context.env) !== key) {
      await cancelBody(object);
      return reject(404);
    }

    if (invalidRange) return reject(416, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` });
    const headers = { 'Content-Type': 'audio/mpeg', 'Content-Length': String(range?.length ?? size),
      'Accept-Ranges': 'bytes', ETag: ticket.etag };
    if (range) headers['Content-Range'] = `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`;
    return reject(range ? 206 : 200, headers, object?.body ?? null);
  } catch {
    await cancelBody(object);
    return reject(503);
  }
}
