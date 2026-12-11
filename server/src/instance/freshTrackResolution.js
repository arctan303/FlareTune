import { TRACK_ID_PREFIX } from '../sources/youtube/core.js';

export function unresolvedYouTubeTrackIds(ids, resolved) {
  return ids.filter(id => !resolved.has(id) && id.startsWith(TRACK_ID_PREFIX)
    && /^[A-Za-z0-9_-]{11}$/u.test(id.slice(TRACK_ID_PREFIX.length)));
}

export async function resolveUncachedYouTubeTracks(context, ids, resolved, options) {
  const bounded = ids.slice(0, 6);
  const results = await Promise.allSettled(bounded.map(id => context.youtube.getTrack(context, id, options)));
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value?.id === bounded[index]) {
      resolved.set(bounded[index], result.value);
    }
  });
  return ids.length > bounded.length || results.some(result => result.status === 'rejected');
}
