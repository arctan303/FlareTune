import { resolveRegistry } from './sourceContext.js';

export function unresolvedExternalTrackIds(ids, resolved, registryOrContext = null) {
  const registry = resolveRegistry(registryOrContext);
  return ids.filter(id => !resolved.has(id) && registry.isColdExternalTrackId(id));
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
