import { InstanceApiError } from '../api.js';

const EMPTY_PUBLISHED_LYRICS = {
  missing: { status: 'not_found' },
  instrumental: { status: 'not_needed' },
};

let activeAction = null;

export function beginPlayerLyricAction(isCurrent) {
  if (activeAction?.isCurrent()) return null;
  const action = { isCurrent };
  activeAction = action;
  return () => { if (activeAction === action) activeAction = null; };
}

export async function loadPlayerLyricAction(api, songId, { replace = false, resultRef } = {}) {
  const { data: workspace } = await api.getLyrics(songId);
  if (!replace) return workspace.lyrics ?? EMPTY_PUBLISHED_LYRICS[workspace.status];
  if (resultRef && workspace.lyrics?.resultRef !== resultRef) {
    throw new InstanceApiError(409, 'LYRIC_RESULT_CHANGED');
  }
  return (await api.rescrapeLyrics(songId, workspace)).data;
}
