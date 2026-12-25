import { formatUnifiedTrack } from '../sources/registry.js';
import { resolveRegistry } from './sourceContext.js';

export function unresolvedExternalTrackIds(ids, resolved, registryOrContext = null) {
  const registry = resolveRegistry(registryOrContext);
  return ids.filter(id => !resolved.has(id) && registry.isColdExternalTrackId(id));
}

export async function loadStoredTracksByIds(db, ids, { batchSize = 90 } = {}) {
  const rows = new Map();
  if (!ids.length) return rows;
  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    const { results = [] } = await db.prepare(`SELECT t.*, e.enabled AS extension_enabled, e.status AS extension_status
      FROM tracks t LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
      WHERE t.id IN (${batch.map(() => '?').join(',')}) AND (t.source = 'local' OR t.source_verified_at IS NOT NULL)`)
      .bind(...batch).all();
    for (const row of results) {
      rows.set(row.id, formatUnifiedTrack(row, row.source === 'local' ? undefined : {
        enabled: row.extension_enabled === 1, status: row.extension_status,
      }));
    }
  }
  return rows;
}

export async function resolveUncachedExternalTracks(context, ids, resolved, options) {
  const registry = resolveRegistry(context);
  const bounded = ids.slice(0, 6);
  const results = await Promise.allSettled(bounded.map(id => {
    const match = registry.resolveById(id, 'track');
    if (!match?.provider?.isExternal) return Promise.resolve(null);
    return match.provider.getTrack(context, id, options);
  }));
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value?.id === bounded[index]) {
      resolved.set(bounded[index], result.value);
    }
  });
  return ids.length > bounded.length || results.some(result => result.status === 'rejected');
}

export const unresolvedYouTubeTrackIds = unresolvedExternalTrackIds;
export const resolveUncachedYouTubeTracks = resolveUncachedExternalTracks;
