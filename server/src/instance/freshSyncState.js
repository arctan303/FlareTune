import { historyRevisionSql } from './freshPlayEvents.js';
import { InstanceRequestError } from './freshAuth.js';
import { readPlaybackCheckpointSummary } from './freshPlaybackCheckpoint.js';

export async function readFreshSyncState(db, accountId, { includePlaybackCheckpoint = false, includeHistory = false } = {}) {
  const state = await db.prepare(`SELECT revision AS catalogRevision,
    COALESCE((SELECT revision FROM member_library_sync WHERE account_id = ?), 0) AS libraryRevision
    ${includeHistory ? ', ' + historyRevisionSql + ' AS historyRevision' : ''}
    FROM catalog_sync WHERE id = 1`).bind(accountId, ...(includeHistory ? [accountId, accountId] : [])).first();
  if (!state) throw new InstanceRequestError('INTERNAL_ERROR', 503, 'Sync state unavailable');
  if (!includePlaybackCheckpoint) return state;
  const playbackCheckpoint = await readPlaybackCheckpointSummary(db, accountId);
  return { ...state, playbackCheckpoint };
}
