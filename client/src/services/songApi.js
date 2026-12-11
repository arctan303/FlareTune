import { runtimeFetch } from './runtimeFetch.js';
import { getApiBaseUrl } from './apiBase.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { trackToSong } from '../utils.js';

export class SongFetchError extends Error {
  constructor(status) {
    super(`song fetch failed (${status})`);
    this.name = 'SongFetchError';
    this.status = status;
  }
}

export async function fetchSongById(songId, {
  apiBase,
  fetchImpl = runtimeFetch,
  signal,
  expectedAccountId,
} = {}) {
  const normalizedId = String(songId || '').trim();
  if (!normalizedId) return null;

  const resolvedBase = String(apiBase ?? getApiBaseUrl()).replace(/\/$/, '');
  const response = await authenticatedFetch(`${resolvedBase}/api/tracks/${encodeURIComponent(normalizedId)}`, {
    credentials: 'include',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
    ...(expectedAccountId ? { headers: { 'X-FlareTune-Expected-Account': expectedAccountId } } : {}),
  }, fetchImpl);

  if (!response.ok) throw new SongFetchError(response.status);

  const payload = await response.json();
  const song = payload?.ok === true && payload.data?.id === normalizedId
    ? trackToSong(payload.data)
    : null;
  return song?.id ? song : null;
}
