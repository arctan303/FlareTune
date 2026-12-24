import { getMusicSourcesRevision, assertMusicSourcesRevision, subscribeMusicSources } from './musicSources.js';
import { t } from '../i18n/index.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { getApiBaseUrl } from './apiBase.js';
import { isPlayableSong, trackToSong } from '../utils.js';
import { isExternalEntity, isGroupArtistId, isUnifiedArtistId, parseEntitySource } from '../utils/musicSource.js';
import { AUTH_SESSION_INVALIDATED_EVENT, AUTH_SESSION_UPDATED_EVENT } from '../authNavigation.js';
import { CATALOG_REVISION_EVENT } from './accountBrowseSync.js';
import { quotaRetryAt, D1_QUOTA_CODE } from './d1Quota.js';

const ALBUM_DETAIL_TTL_MS = 5 * 60_000;
const ALBUM_DETAIL_CACHE_LIMIT = 40;
const albumDetailCache = new Map();

const clearAlbumDetailCache = () => albumDetailCache.clear();
const unsubscribeSources = subscribeMusicSources(clearAlbumDetailCache);
import.meta.hot?.dispose(unsubscribeSources);
if (typeof window !== 'undefined') {
  const clearOnRevision = event => { if (event.detail?.changed) clearAlbumDetailCache(); };
  window.addEventListener(CATALOG_REVISION_EVENT, clearOnRevision);
  window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearAlbumDetailCache);
  window.addEventListener(AUTH_SESSION_UPDATED_EVENT, clearAlbumDetailCache);
  window.addEventListener('flaretune:catalog-song-updated', clearAlbumDetailCache);
  import.meta.hot?.dispose(() => {
    window.removeEventListener(CATALOG_REVISION_EVENT, clearOnRevision);
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearAlbumDetailCache);
    window.removeEventListener(AUTH_SESSION_UPDATED_EVENT, clearAlbumDetailCache);
    window.removeEventListener('flaretune:catalog-song-updated', clearAlbumDetailCache);
  });
}

async function read(path, signal, sourceRevision, headers) {
  const url = `${getApiBaseUrl()}${path}`;
  if (quotaRetryAt(url)) throw Object.assign(new Error(t('服务暂时不可用，请稍后重试。')), { status: 503, code: D1_QUOTA_CODE });
  const response = await authenticatedFetch(url, { credentials: 'include', signal, headers });
  if (!response.ok) throw Object.assign(new Error(t("曲库请求失败（{p0}）", { p0: (response.status) })), { status: response.status });
  const body = await response.json();
  if (sourceRevision !== undefined) assertMusicSourcesRevision(sourceRevision);
  if (body?.ok !== true || !body.data) throw new Error('Invalid catalog response');
  return body.data;
}

export async function readEnabledSources(signal) {
  const data = await read('/api/sources', signal, getMusicSourcesRevision());
  return Array.isArray(data?.sources) ? data.sources : [];
}

export async function readCatalog(type, { query = '', language = '', artist = '', sort = '', source, cursor, limit = 20, signal, accountId } = {}) {
  const sourceRevision = getMusicSourcesRevision();
  const resource = type === 'songs' ? 'tracks' : type;
  const params = new URLSearchParams({ limit: String(limit) });
  const searching = Boolean(query.trim());
  if (searching) {
    params.set('q', query.trim());
    params.set('type', resource);
  }
  // Browsing and searching share the same source filter so an admitted external
  // catalog stays reachable without a search keyword.
  if (source) params.set('source', source);
  if (cursor) params.set('cursor', cursor);
  if (artist.trim()) params.set('artist', artist.trim());
  if (language && language !== 'all') params.set('language', language);
  if (!searching && sort) params.set('sort', sort);
  const headers = accountId ? { 'X-FlareTune-Expected-Account': accountId } : undefined;
  const data = await read(`/api/${searching ? 'tracks/search' : resource}?${params}`, signal, sourceRevision, headers);
  const rows = data[resource] || [];
  // Search results stay playable; browsing keeps disabled-source recordings so
  // TrackRow can render them greyed out instead of silently dropping them.
  const items = resource === 'tracks'
    ? rows.map(trackToSong).filter(searching ? isPlayableSong : Boolean)
    : rows;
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
  const sourceRevision = isExternalEntity(id) ? getMusicSourcesRevision() : undefined;
  const data = await read(`/api/albums/${encodeURIComponent(id)}`, signal, sourceRevision);
  const album = { ...data, songs: (data.tracks || []).map(trackToSong).filter(Boolean) };
  albumDetailCache.set(key, { album, savedAt: Date.now() });
  if (albumDetailCache.size > ALBUM_DETAIL_CACHE_LIMIT) {
    albumDetailCache.delete(albumDetailCache.keys().next().value);
  }
  return album;
}

export async function readArtist(id, { cursor, limit = 50, source, signal, visit = false } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  if (source && source !== 'all') params.set('source', source);
  const canonicalId = id.replace(/^yt:artist:(?=UC[\w-]+$)/u, 'art_youtube_');
  if (visit && !cursor && isUnifiedArtistId(canonicalId) && canonicalId.length <= 160) {
    params.set('visit', '1');
  }
  const headers = params.has('visit') ? { 'X-Requested-With': 'FlareTune' } : undefined;
  const data = await read(`/api/artists/${encodeURIComponent(canonicalId)}?${params}`, signal, getMusicSourcesRevision(), headers);
  return { ...data, hasMore: Boolean(data.nextCursor), songs: (data.tracks || []).map(trackToSong).filter(Boolean) };
}

export async function resolveLocalArtist(name, signal) {
  const params = new URLSearchParams({ name });
  const data = await read(`/api/artists/resolve?${params}`, signal, getMusicSourcesRevision());
  return data.artist ?? null;
}

const exactArtistName = name => String(name || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
const comparableArtistName = name => exactArtistName(name).toLowerCase();

export async function resolveArtistByName(name, { source, signal } = {}) {
  if (source === 'local') return resolveLocalArtist(name, signal);
  const exactExpected = exactArtistName(name);
  const expected = exactExpected.toLowerCase();
  if (!expected) return null;
  const matches = new Map();
  const exactMatches = new Map();
  const cursors = new Set();
  let cursor;
  for (let page = 0; page < 3; page++) {
    const result = await readCatalog('artists', { query: name, source, signal, cursor, limit: 50 });
    if (result.sourceWarnings.length) throw new Error('Artist lookup did not include all requested sources');
    for (const item of result.items) {
      if (!item || typeof item.name !== 'string' || comparableArtistName(item.name) !== expected) continue;
      const validIdentity = isUnifiedArtistId(item.id) && parseEntitySource(item.id) === item.source;
      if (validIdentity && (!source || item.source === source)) {
        matches.set(item.id, item);
        if (exactArtistName(item.name) === exactExpected) exactMatches.set(item.id, item);
      }
    }
    // Case-preserving spelling disambiguates case variants such as BESTie vs BESTiE,
    // while two identical spellings still refuse to guess.
    if (exactMatches.size > 1) return null;
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
    if (cursors.has(cursor)) break;
    cursors.add(cursor);
  }
  if (exactMatches.size === 1) return exactMatches.values().next().value;
  return matches.size === 1 ? matches.values().next().value : null;
}

export async function resolveArtistRouteTarget(artist) {
  if (!artist || typeof artist.name !== 'string' || !artist.name.trim()) return artist;
  const id = String(artist.id || '');
  if (isUnifiedArtistId(id) || isGroupArtistId(id) || id.startsWith('yt:artist:')) return artist;
  try {
    const resolved = await resolveArtistByName(artist.name, { source: artist.source || undefined });
    if (resolved && (isUnifiedArtistId(resolved.id) || isGroupArtistId(resolved.id))) {
      return { ...artist, ...resolved };
    }
  } catch { /* Fall back to name-based navigation; the detail view retries resolution. */ }
  return artist;
}
