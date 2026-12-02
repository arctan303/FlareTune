import { getMusicSourcesRevision, assertMusicSourcesRevision, subscribeMusicSources } from './musicSources.js';
import { t } from '../i18n/index.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { getApiBaseUrl } from './apiBase.js';
import { isPlayableSong, trackToSong } from '../utils.js';
import { AUTH_SESSION_INVALIDATED_EVENT, AUTH_SESSION_UPDATED_EVENT } from '../authNavigation.js';

const ALBUM_DETAIL_TTL_MS = 5 * 60_000;
const ALBUM_DETAIL_CACHE_LIMIT = 40;
const albumDetailCache = new Map();

const clearAlbumDetailCache = () => albumDetailCache.clear();
const unsubscribeSources = subscribeMusicSources(clearAlbumDetailCache);
import.meta.hot?.dispose(unsubscribeSources);
if (typeof window !== 'undefined') {
  window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearAlbumDetailCache);
  window.addEventListener(AUTH_SESSION_UPDATED_EVENT, clearAlbumDetailCache);
  window.addEventListener('flaretune:catalog-song-updated', clearAlbumDetailCache);
  import.meta.hot?.dispose(() => {
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearAlbumDetailCache);
    window.removeEventListener(AUTH_SESSION_UPDATED_EVENT, clearAlbumDetailCache);
    window.removeEventListener('flaretune:catalog-song-updated', clearAlbumDetailCache);
  });
}

async function read(path, signal, sourceRevision) {
  const response = await authenticatedFetch(`${getApiBaseUrl()}${path}`, { credentials: 'include', signal });
  if (!response.ok) throw Object.assign(new Error(t("曲库请求失败（{p0}）", { p0: (response.status) })), { status: response.status });
  const body = await response.json();
  if (sourceRevision !== undefined) assertMusicSourcesRevision(sourceRevision);
  if (body?.ok !== true || !body.data) throw new Error('Invalid catalog response');
  return body.data;
}

export async function readCatalog(type, { query = '', language = '', artist = '', sort = '', cursor, limit = 20, signal } = {}) {
  const sourceRevision = getMusicSourcesRevision();
  const resource = type === 'songs' ? 'tracks' : type;
  const params = new URLSearchParams({ limit: String(limit) });
  const searching = Boolean(query.trim());
  if (searching) {
    params.set('q', query.trim());
    params.set('type', resource);
  }
  if (cursor) params.set('cursor', cursor);
  if (artist.trim()) params.set('artist', artist.trim());
  if (language && language !== 'all') params.set('language', language);
  if (!searching && sort) params.set('sort', sort);
  const data = await read(`/api/${searching ? 'tracks/search' : resource}?${params}`, signal, sourceRevision);
  const rows = data[resource] || [];
  const items = resource === 'tracks' ? rows.map(trackToSong).filter(isPlayableSong) : rows;
  return { items, hasMore: Boolean(data.nextCursor), total: data.total ?? null,
    sourceWarnings: data.sourceWarnings || [], nextCursor: data.nextCursor ?? null };
}

export function peekCachedAlbum(id) {
  const cached = albumDetailCache.get(JSON.stringify([getApiBaseUrl(), id]));
  return cached && Date.now() - cached.savedAt < ALBUM_DETAIL_TTL_MS ? cached.album : null;
}

export async function readAlbum(id, signal) {
  const key = JSON.stringify([getApiBaseUrl(), id]);
  const cached = albumDetailCache.get(key);
  if (cached && Date.now() - cached.savedAt < ALBUM_DETAIL_TTL_MS) {
    albumDetailCache.delete(key);
    albumDetailCache.set(key, cached);
    return cached.album;
  }
  albumDetailCache.delete(key);
  const sourceRevision = getMusicSourcesRevision();
  const data = await read(`/api/albums/${encodeURIComponent(id)}`, signal, sourceRevision);
  const album = { ...data, songs: (data.tracks || []).map(trackToSong).filter(isPlayableSong) };
  albumDetailCache.set(key, { album, savedAt: Date.now() });
  if (albumDetailCache.size > ALBUM_DETAIL_CACHE_LIMIT) {
    albumDetailCache.delete(albumDetailCache.keys().next().value);
  }
  return album;
}

export async function readArtist(id, { cursor, limit = 50, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  const data = await read(`/api/artists/${encodeURIComponent(id)}?${params}`, signal, getMusicSourcesRevision());
  return { ...data, hasMore: Boolean(data.nextCursor), songs: (data.tracks || []).map(trackToSong).filter(isPlayableSong) };
}

export async function resolveLocalArtist(name, signal) {
  const params = new URLSearchParams({ name });
  const data = await read(`/api/artists/resolve?${params}`, signal, getMusicSourcesRevision());
  return data.artist ?? null;
}
