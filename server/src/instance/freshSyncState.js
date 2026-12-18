import { historyRevisionSql } from './freshPlayEvents.js';
import { InstanceRequestError } from './freshAuth.js';
import { readPlaybackCheckpointSummary } from './freshPlaybackCheckpoint.js';

const missingSyncTable = /\bno such table:\s*(?:main\.)?(?:catalog_sync|member_library_sync)\b/iu;

export async function readFreshSyncState(db, accountId, { includePlaybackCheckpoint = false, includeHistory = false } = {}) {
  let state;
  try {
    state = await db.prepare(`SELECT revision AS catalogRevision,
      COALESCE((SELECT revision FROM member_library_sync WHERE account_id = ?), 0) AS libraryRevision
      ${includeHistory ? ', ' + historyRevisionSql + ' AS historyRevision' : ''}
      FROM catalog_sync WHERE id = 1`).bind(accountId, ...(includeHistory ? [accountId, accountId] : [])).first();
  } catch (error) {
    if (missingSyncTable.test(error?.message ?? '') || missingSyncTable.test(error?.cause?.message ?? '')) {
      throw new InstanceRequestError('SYNC_STATE_UNAVAILABLE', 404, 'Sync state migration is pending');
    }
    throw error;
  }
  if (!state) throw new InstanceRequestError('INTERNAL_ERROR', 503, 'Sync state unavailable');
  if (!includePlaybackCheckpoint) return state;
  const playbackCheckpoint = await readPlaybackCheckpointSummary(db, accountId);
  return { ...state, playbackCheckpoint };
}
