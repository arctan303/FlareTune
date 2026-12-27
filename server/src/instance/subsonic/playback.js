import { sha256Hex } from '../../sources/local/credits.js';
import { integer, reject, required } from '../../subsonic/response.js';
import { MAX_CHECKPOINT_POSITION_SEC, MAX_CHECKPOINT_QUEUE_TRACKS } from '../freshPlaybackCheckpoint.js';
import { subsonicActivePredicate } from './credentials.js';
import { enrichSubsonicSongs } from './scope.js';

export const playbackEndpoints = new Set([
  'scrobble', 'getPlayQueue', 'savePlayQueue', 'getPlayQueueByIndex', 'savePlayQueueByIndex',
]);

function parseBoundedMs(raw, field, maxMs) {
  if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw))) reject(10, `Invalid ${field}`);
  const value = Number(raw);
  return Math.min(value, maxMs);
}

async function verifiedTracks(db, scope, ids) {
  if (!ids.length) return new Map();
  if (ids.some(id => !/^[A-Za-z0-9_-]{1,256}$/u.test(id))) reject(10, 'Invalid song IDs');
  const uniqueIds = [...new Set(ids)];
  const { results = [] } = await db.prepare(`SELECT t.id, t.album_id FROM json_each(?) j
    JOIN tracks t ON t.id = j.value WHERE (${scope.trackSql})`)
    .bind(JSON.stringify(uniqueIds), ...scope.trackBindings).all();
  const map = new Map(results.map(row => [row.id, row]));
  if (map.size !== uniqueIds.length) reject(70, 'Song was not found');
  return map;
}

export async function handleScrobble(params, db, account, scope) {
  const ids = params.getAll('id');
  if (!ids.length) reject(10, 'Missing id');
  if (ids.length > 25) reject(10, 'Too many scrobble IDs');

  const submissionRaw = params.get('submission');
  if (submissionRaw !== null && !['true', 'false'].includes(submissionRaw)) {
    reject(10, 'Invalid submission');
  }
  // Now Playing updates (submission=false) perform zero D1 writes.
  if (submissionRaw === 'false') return {};

  const times = params.getAll('time');
  if (times.length > 0 && times.length !== 1 && times.length !== ids.length) {
    reject(10, 'Invalid time parameter count');
  }
  const now = Date.now();
  const maxTime = Date.UTC(9999, 11, 31);
  const timestamps = ids.map((_, index) => {
    const raw = times.length === 1 ? times[0] : times[index];
    if (raw === undefined) return now;
    const ms = parseBoundedMs(raw, 'time', maxTime);
    return ms < 1 ? now : ms;
  });

  const trackMap = await verifiedTracks(db, scope, ids);
  const albumIds = [...new Set([...trackMap.values()].map(t => t.album_id).filter(Boolean))];
  const existingAlbums = albumIds.length
    ? new Set(((await db.prepare('SELECT id FROM albums WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(albumIds)).all()).results ?? []).map(r => r.id))
    : new Set();

  const received = new Date(now).toISOString();
  const accountId = account.accountId;
  const events = await Promise.all(ids.map(async (trackId, index) => {
    const playedAt = new Date(timestamps[index]).toISOString();
    const eventId = `sub_${(await sha256Hex(`${trackId}:${playedAt}`)).slice(0, 32)}`;
    const albumId = trackMap.get(trackId)?.album_id;
    const validAlbum = albumId && existingAlbums.has(albumId) && albumId.startsWith('alb_') ? albumId : null;
    return { eventId, trackId, playedAt, originKind: validAlbum ? 'album' : null, originId: validAlbum };
  }));

  const encoded = JSON.stringify(events);
  // Insert member_play_context BEFORE member_play_events so trg_member_listening_history
  // sees the album origin on insert. Both statements require an active Subsonic grant.
  const results = await db.batch([
    db.prepare(`INSERT INTO member_play_context (account_id, event_id, mode, origin_kind, origin_id)
      SELECT ?, json_extract(value, '$.eventId'), 'auto',
        json_extract(value, '$.originKind'), json_extract(value, '$.originId')
      FROM json_each(?) WHERE ${subsonicActivePredicate}
      ON CONFLICT(account_id, event_id) DO NOTHING`).bind(accountId, encoded, accountId),
    db.prepare(`INSERT INTO member_play_events (account_id, event_id, track_id, played_at, received_at)
      SELECT ?, json_extract(value, '$.eventId'), json_extract(value, '$.trackId'),
        json_extract(value, '$.playedAt'), ?
      FROM json_each(?) WHERE ${subsonicActivePredicate}
      ON CONFLICT(account_id, event_id) DO NOTHING RETURNING event_id`).bind(accountId, received, encoded, accountId),
    db.prepare(`SELECT ${subsonicActivePredicate} AS active`).bind(accountId),
  ]);
  if (results[2]?.results?.[0]?.active !== 1) reject(40, 'Wrong username or password');
  return {};
}

function parseQueueIds(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id) : [];
  } catch {
    return [];
  }
}

export async function handlePlayQueue(method, params, db, account, viewContext) {
  const accountId = account.accountId;
  const byIndex = method.endsWith('ByIndex');

  if (method.startsWith('get')) {
    const row = await db.prepare(`SELECT track_id, position_sec, queue_track_ids_json, queue_index,
      device_id, device_label, updated_at
      FROM member_playback_checkpoint WHERE account_id = ? AND track_id <> ''`).bind(accountId).first();
    if (!row) return {};
    const queueIds = [...new Set(parseQueueIds(row.queue_track_ids_json))];
    if (!queueIds.length && row.track_id) queueIds.push(row.track_id);
    if (!queueIds.length) return {};
    const { results = [] } = await db.prepare(`SELECT t.* FROM json_each(?) j
      JOIN tracks t ON t.id = j.value WHERE (${viewContext.scope.trackSql})
      ORDER BY CAST(j.key AS INTEGER)`).bind(JSON.stringify(queueIds), ...viewContext.scope.trackBindings).all();
    if (!results.length) return {};
    const entry = await enrichSubsonicSongs(db, results, viewContext, accountId);
    const currentIdx = Math.max(0, entry.findIndex(item => item.id === row.track_id));
    const position = Math.max(0, Math.round((Number(row.position_sec) || 0) * 1000));
    const changedMs = Number(row.updated_at);
    const changed = new Date(Number.isFinite(changedMs) && changedMs > 0 ? changedMs : Date.now()).toISOString();
    const changedBy = row.device_label || row.device_id || 'FlareTune';
    const base = { position, username: account.username, changed, changedBy, entry };
    return byIndex
      ? { playQueueByIndex: { ...base, currentIndex: currentIdx } }
      : { playQueue: { ...base, current: entry[currentIdx].id } };
  }

  const rawIds = params.getAll('id');
  const now = Math.trunc(Date.now());
  if (!rawIds.length) {
    const cleared = await db.batch([
      db.prepare(`UPDATE member_playback_checkpoint SET track_id = '', position_sec = 0,
        queue_track_ids_json = '[]', queue_index = 0, device_id = '', device_label = '',
        revision = revision + 1, updated_at = ?
        WHERE account_id = ? AND track_id <> '' AND ${subsonicActivePredicate}`)
        .bind(now, accountId, accountId),
      db.prepare(`SELECT ${subsonicActivePredicate} AS active`).bind(accountId),
    ]);
    if (cleared[1]?.results?.[0]?.active !== 1) reject(40, 'Wrong username or password');
    return {};
  }
  if (rawIds.length > 500) reject(10, 'Too many queue items');

  // Validate index-based target against the raw (possibly duplicated) queue
  // before deduplicating for member_playback_checkpoint storage.
  let currentIdx = 0;
  let ids;
  if (byIndex) {
    const rawIdx = integer(params, 'currentIndex', 0, rawIds.length - 1);
    const targetId = rawIds[rawIdx];
    ids = [...new Set(rawIds)];
    currentIdx = Math.max(0, ids.indexOf(targetId));
  } else {
    ids = [...new Set(rawIds)];
    if (params.has('current')) {
      const currentId = required(params, 'current');
      const found = ids.indexOf(currentId);
      if (found < 0) reject(10, 'current must be included in id');
      currentIdx = found;
    }
  }
  await verifiedTracks(db, viewContext.scope, ids);

  let queueIds = ids;
  if (ids.length > MAX_CHECKPOINT_QUEUE_TRACKS) {
    const half = Math.floor(MAX_CHECKPOINT_QUEUE_TRACKS / 2);
    const start = Math.max(0, Math.min(currentIdx - half, ids.length - MAX_CHECKPOINT_QUEUE_TRACKS));
    queueIds = ids.slice(start, start + MAX_CHECKPOINT_QUEUE_TRACKS);
    currentIdx -= start;
  }
  const trackId = queueIds[currentIdx];
  const positionMs = params.has('position')
    ? parseBoundedMs(params.get('position'), 'position', MAX_CHECKPOINT_POSITION_SEC * 1000)
    : 0;
  const positionSec = Math.round(positionMs) / 1000;
  const client = String(params.get('c') || 'Subsonic').trim().slice(0, 100);
  const deviceId = `subsonic:${client}`.slice(0, 128);

  const saved = await db.prepare(`INSERT INTO member_playback_checkpoint (
      account_id, track_id, position_sec, queue_track_ids_json, queue_index,
      device_id, device_label, revision, updated_at
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, 1, ? WHERE ${subsonicActivePredicate}
    ON CONFLICT(account_id) DO UPDATE SET
      track_id = excluded.track_id,
      position_sec = excluded.position_sec,
      queue_track_ids_json = excluded.queue_track_ids_json,
      queue_index = excluded.queue_index,
      device_id = excluded.device_id,
      device_label = excluded.device_label,
      revision = member_playback_checkpoint.revision + 1,
      updated_at = excluded.updated_at
    RETURNING revision`).bind(
    accountId, trackId, positionSec, JSON.stringify(queueIds), currentIdx,
    deviceId, client, now, accountId,
  ).first();
  if (!saved) reject(40, 'Wrong username or password');
  return {};
}
