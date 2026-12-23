import { projectCatalog } from './catalogProjection.js';
import { formatUnifiedTrack } from '../sources/registry.js';
import { InstanceRequestError, liveNormalSession } from './freshAuth.js';
import { resolveUncachedExternalTracks, unresolvedExternalTrackIds } from './freshTrackResolution.js';
import { withStoredExternalArtwork } from './freshVisitedArtists.js';
import { hasInjectedExternalSource, resolveRegistry } from './sourceContext.js';

export const MAX_CHECKPOINT_QUEUE_TRACKS = 50;
export const MAX_CHECKPOINT_POSITION_SEC = 86_400;
const MAX_DEVICE_ID_LENGTH = 128;
const MAX_DEVICE_LABEL_LENGTH = 120;
const TRACK_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/u;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const missingCheckpointTable = /\bno such table:\s*(?:main\.)?member_playback_checkpoint\b/iu;

const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);

function isMissingTableError(error) {
  return missingCheckpointTable.test(error?.message ?? '') || missingCheckpointTable.test(error?.cause?.message ?? '');
}

function normalizeBoundedText(value, maxLength, fieldName) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid(`Invalid ${fieldName}`);
  const trimmed = value.trim();
  if (CONTROL_CHARS.test(trimmed) || [...trimmed].length > maxLength) {
    throw invalid(`Invalid ${fieldName}`);
  }
  return trimmed;
}

function parseStoredQueueIds(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const ids = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!TRACK_ID_PATTERN.test(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      ids.push(trimmed);
      if (ids.length >= MAX_CHECKPOINT_QUEUE_TRACKS) break;
    }
    return ids;
  } catch {
    return [];
  }
}

export function normalizeCheckpointInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('Invalid playback checkpoint payload');
  }
  if (typeof body.trackId !== 'string') throw invalid('Invalid trackId');
  const trackId = body.trackId.trim();
  if (!TRACK_ID_PATTERN.test(trackId)) throw invalid('Invalid trackId');

  let positionSec = 0;
  if (body.positionSec !== undefined && body.positionSec !== null) {
    if (typeof body.positionSec !== 'number' || !Number.isFinite(body.positionSec) || body.positionSec < 0) {
      throw invalid('Invalid positionSec');
    }
    positionSec = Math.min(Math.round(body.positionSec * 1000) / 1000, MAX_CHECKPOINT_POSITION_SEC);
  }

  let rawQueue = null;
  if (body.queueTrackIds !== undefined && body.queueTrackIds !== null) {
    if (!Array.isArray(body.queueTrackIds)) throw invalid('Invalid queueTrackIds');
    rawQueue = body.queueTrackIds;
  }

  const seen = new Set();
  const queueTrackIds = [];
  if (rawQueue) {
    for (const entry of rawQueue) {
      if (typeof entry !== 'string') throw invalid('Invalid queueTrackIds');
      const trimmed = entry.trim();
      if (!TRACK_ID_PATTERN.test(trimmed)) throw invalid('Invalid queueTrackIds');
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        if (queueTrackIds.length < MAX_CHECKPOINT_QUEUE_TRACKS) queueTrackIds.push(trimmed);
      }
    }
  }
  if (queueTrackIds.length === 0) queueTrackIds.push(trackId);

  let queueIndex;
  if (body.queueIndex !== undefined && body.queueIndex !== null) {
    if (!Number.isSafeInteger(body.queueIndex) || body.queueIndex < 0) {
      throw invalid('Invalid queueIndex');
    }
    if (rawQueue && rawQueue.length > 0 && body.queueIndex >= rawQueue.length) {
      throw invalid('Invalid queueIndex');
    }
    if (!rawQueue && body.queueIndex > 0) {
      throw invalid('Invalid queueIndex');
    }
    queueIndex = Math.min(body.queueIndex, queueTrackIds.length - 1);
  } else {
    const found = queueTrackIds.indexOf(trackId);
    queueIndex = found >= 0 ? found : 0;
  }

  const deviceId = normalizeBoundedText(body.deviceId, MAX_DEVICE_ID_LENGTH, 'deviceId');
  const deviceLabel = normalizeBoundedText(body.deviceLabel, MAX_DEVICE_LABEL_LENGTH, 'deviceLabel');

  return { trackId, positionSec, queueTrackIds, queueIndex, deviceId, deviceLabel };
}

function formatSummary(row) {
  if (!row) return null;
  return {
    revision: Number(row.revision),
    updatedAt: Number(row.updated_at),
    trackId: row.track_id,
    positionSec: Number(row.position_sec),
    deviceId: row.device_id ?? '',
    deviceLabel: row.device_label ?? '',
  };
}

function formatStoredCheckpoint(row) {
  if (!row) return null;
  const queueTrackIds = parseStoredQueueIds(row.queue_track_ids_json);
  const queueIndex = queueTrackIds.length > 0
    ? Math.min(Math.max(0, Number(row.queue_index) || 0), queueTrackIds.length - 1)
    : 0;
  return {
    trackId: row.track_id,
    positionSec: Number(row.position_sec),
    queueTrackIds,
    queueIndex,
    deviceId: row.device_id ?? '',
    deviceLabel: row.device_label ?? '',
    revision: Number(row.revision),
    updatedAt: Number(row.updated_at),
  };
}

export async function readPlaybackCheckpointSummary(db, accountId) {
  let row;
  try {
    row = await db.prepare(`SELECT track_id, position_sec, device_id, device_label, revision, updated_at
      FROM member_playback_checkpoint WHERE account_id = ? AND track_id <> ''`).bind(accountId).first();
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
  return formatSummary(row);
}

async function resolveCheckpointTracks(db, ids, sourceContext) {
  if (!ids.length) return new Map();
  const { results = [] } = await db.prepare(`SELECT t.*, e.enabled AS extension_enabled, e.status AS extension_status
    FROM tracks t LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
    WHERE t.id IN (${ids.map(() => '?').join(',')})
      AND (t.source = 'local' OR t.source_verified_at IS NOT NULL)`)
    .bind(...ids).all();

  const registry = resolveRegistry(sourceContext);
  const remoteIds = unresolvedExternalTrackIds(ids, new Set(results.map(row => row.id)), registry);
  const externalSources = new Set(results.filter(row => row.source !== 'local').map(row => row.source));
  for (const id of remoteIds) {
    const match = registry.resolveById(id, 'track');
    if (match?.provider?.isExternal) externalSources.add(match.provider.id);
  }
  const unavailableMap = new Map();
  if (externalSources.size && sourceContext) {
    await Promise.all([...externalSources].map(async sourceId => {
      const provider = registry.get(sourceId);
      if (!provider?.isExternal) return;
      try {
        const states = await registry.resolveUnavailableStates(sourceContext, [sourceId]);
        if (states.has(sourceId)) unavailableMap.set(sourceId, states.get(sourceId));
      } catch {
        unavailableMap.set(sourceId, {
          status: 'temporarily_unavailable',
          reason: `${provider.displayName || sourceId} is temporarily unavailable`,
        });
      }
    }));
  }

  const formatted = results.map(row => formatUnifiedTrack(
    row,
    row.source === 'local'
      ? undefined
      : unavailableMap.get(row.source) || {
        enabled: row.extension_enabled === 1,
        status: row.extension_status,
      },
  ));

  let resolved = new Map(formatted.map(track => [track.id, track]));
  const resolvableRemoteIds = remoteIds.filter(id => {
    const match = registry.resolveById(id, 'track');
    return match?.provider?.isExternal && !unavailableMap.has(match.provider.id);
  });
  if (resolvableRemoteIds.length && hasInjectedExternalSource(sourceContext)) {
    await resolveUncachedExternalTracks(sourceContext, resolvableRemoteIds, resolved, { signal: sourceContext.signal });
  }
  if ([...resolved.values()].some(track => track.source && track.source !== 'local')) {
    try {
      const enriched = await withStoredExternalArtwork(db, { tracks: [...resolved.values()] });
      if (Array.isArray(enriched?.tracks)) resolved = new Map(enriched.tracks.map(track => [track.id, track]));
    } catch {
      // Keep resolved tracks if optional artwork lookup fails.
    }
  }

  const { tracks } = await projectCatalog(db, { tracks: [...resolved.values()] });
  return new Map(tracks.map(track => [track.id, track]));
}

export async function readPlaybackCheckpoint(db, accountId, sourceContext) {
  let row;
  try {
    row = await db.prepare(`SELECT track_id, position_sec, queue_track_ids_json, queue_index,
      device_id, device_label, revision, updated_at
      FROM member_playback_checkpoint WHERE account_id = ? AND track_id <> ''`).bind(accountId).first();
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new InstanceRequestError('CHECKPOINT_UNAVAILABLE', 404, 'Playback checkpoint migration is pending');
    }
    throw error;
  }
  if (!row) return { checkpoint: null };

  const base = formatStoredCheckpoint(row);
  const allIds = [...new Set([base.trackId, ...base.queueTrackIds])];
  const resolvedById = await resolveCheckpointTracks(db, allIds, sourceContext);
  const track = resolvedById.get(base.trackId) ?? null;
  const queueTracks = base.queueTrackIds.flatMap(id => (resolvedById.has(id) ? [resolvedById.get(id)] : []));
  const unavailableTrackIds = allIds.filter(id => {
    const resolved = resolvedById.get(id);
    return !resolved || resolved.availability?.status !== 'available';
  });

  return {
    checkpoint: {
      ...base,
      track,
      queueTracks,
      unavailableTrackIds,
    },
  };
}

// A returned row already proves the session was active at the write. Only a
// no-op needs another read to distinguish a revoked writer from an empty queue.
async function guardedCheckpointChange(db, sql, values, active) {
  let row;
  try {
    row = await db.prepare(sql).bind(...values, ...active).first();
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new InstanceRequestError('CHECKPOINT_UNAVAILABLE', 404, 'Playback checkpoint migration is pending');
    }
    throw error;
  }
  if (row) return row;
  const check = await db.prepare(`SELECT ${liveNormalSession} AS allowed`).bind(...active).first();
  if (check?.allowed !== 1) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
  }
  return null;
}

export async function deletePlaybackCheckpoint(db, session, now = Date.now()) {
  const { accountId } = session.account;
  const updatedAt = Math.trunc(now);
  const active = [session.tokenHash, accountId, new Date(updatedAt).toISOString()];
  // Keep the account's revision so a later queue is newer for every client.
  await guardedCheckpointChange(db, `UPDATE member_playback_checkpoint SET track_id = '', position_sec = 0,
      queue_track_ids_json = '[]', queue_index = 0, device_id = '', device_label = '',
      revision = revision + 1, updated_at = ?
    WHERE account_id = ? AND track_id <> '' AND ${liveNormalSession}
    RETURNING revision`, [updatedAt, accountId], active);
  return { cleared: true, checkpoint: null };
}

export async function writePlaybackCheckpoint(db, session, body, now = Date.now()) {
  if (body && typeof body === 'object' && !Array.isArray(body) && body.clear === true) {
    return deletePlaybackCheckpoint(db, session, now);
  }
  const input = normalizeCheckpointInput(body);
  const { accountId } = session.account;
  const updatedAt = Math.trunc(now);
  const active = [session.tokenHash, accountId, new Date(updatedAt).toISOString()];
  const saved = await guardedCheckpointChange(db, `INSERT INTO member_playback_checkpoint (
      account_id, track_id, position_sec, queue_track_ids_json, queue_index,
      device_id, device_label, revision, updated_at
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, 1, ?
    WHERE ${liveNormalSession}
    ON CONFLICT(account_id) DO UPDATE SET
      track_id = excluded.track_id,
      position_sec = excluded.position_sec,
      queue_track_ids_json = excluded.queue_track_ids_json,
      queue_index = excluded.queue_index,
      device_id = excluded.device_id,
      device_label = excluded.device_label,
      revision = member_playback_checkpoint.revision + 1,
      updated_at = excluded.updated_at
    RETURNING track_id, position_sec, queue_track_ids_json, queue_index,
      device_id, device_label, revision, updated_at`, [
    accountId, input.trackId, input.positionSec, JSON.stringify(input.queueTrackIds),
    input.queueIndex, input.deviceId, input.deviceLabel, updatedAt,
  ], active);
  if (!saved) {
    throw new InstanceRequestError('INTERNAL_ERROR', 503, 'Playback checkpoint unavailable');
  }
  return { checkpoint: formatStoredCheckpoint(saved) };
}
