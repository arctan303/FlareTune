export const MAX_QUEUE_PLAYLIST_TRACKS = 500;
export const MAX_QUEUE_PLAYLIST_NAME_LENGTH = 40;
const VALID_TRACK_ID = /^[A-Za-z0-9_-]{1,256}$/u;

export function extractSaveableQueueTrackIds(playlist, maxTracks = MAX_QUEUE_PLAYLIST_TRACKS) {
  if (!Array.isArray(playlist) || playlist.length === 0) {
    return { trackIds: [], truncatedCount: 0, skippedCount: 0 };
  }
  const seen = new Set();
  const uniqueIds = [];
  let skippedCount = 0;
  for (const song of playlist) {
    const id = typeof song?.id === 'string' ? song.id.trim() : '';
    if (!id || !VALID_TRACK_ID.test(id) || song?.availability?.status === 'deleted') {
      skippedCount += 1;
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    uniqueIds.push(id);
  }
  const trackIds = uniqueIds.slice(0, maxTracks);
  const truncatedCount = Math.max(0, uniqueIds.length - trackIds.length);
  return { trackIds, truncatedCount, skippedCount };
}

export function formatDefaultQueueTimestamp(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function validateQueuePlaylistName(name) {
  const trimmed = String(name ?? '').trim();
  const length = [...trimmed].length;
  if (length < 1 || length > MAX_QUEUE_PLAYLIST_NAME_LENGTH) return null;
  return trimmed;
}

export async function saveQueueAsPlaylist({
  name,
  playlist,
  createPlaylist,
  idempotencyKey,
} = {}) {
  const trimmedName = validateQueuePlaylistName(name);
  if (!trimmedName) {
    const error = new Error('INVALID_NAME');
    error.code = 'INVALID_NAME';
    throw error;
  }
  const { trackIds, truncatedCount, skippedCount } = extractSaveableQueueTrackIds(playlist);
  if (trackIds.length === 0) {
    const error = new Error('EMPTY_QUEUE');
    error.code = 'EMPTY_QUEUE';
    throw error;
  }
  if (typeof createPlaylist !== 'function') {
    throw new TypeError('createPlaylist function is required');
  }
  const payload = {
    name: trimmedName,
    trackIds,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  const result = await createPlaylist(payload);
  return {
    playlist: result?.playlist ?? null,
    outcome: result?.outcome ?? 'applied',
    name: result?.playlist?.name || trimmedName,
    savedCount: trackIds.length,
    truncatedCount,
    skippedCount,
  };
}
