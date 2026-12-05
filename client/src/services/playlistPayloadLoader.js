import { t } from '../i18n/index.js';
import { runtimeFetch } from './runtimeFetch.js';
import { accountPlaylistsStore } from '../accountPlaylists.js';
import { useUIStore } from '../store/useUIStore.js';
import { hydrateSong, trackToSong } from '../utils.js';
import {
  createExpiringAsyncCache,
  revalidateExpiringCache,
} from '../utils/expiringAsyncCache.js';
import { getApiBaseUrl } from './apiBase.js';
import { authenticatedFetch } from './authenticatedFetch.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const libraryPayloadCache = createExpiringAsyncCache({ ttlMs: CACHE_TTL_MS });

export const invalidateLibraryPayloadCache = () => libraryPayloadCache.clear();
if (typeof window !== 'undefined') {
  window.addEventListener('flaretune:catalog-song-updated', invalidateLibraryPayloadCache);
}

const formatDate = (ts) => {
  if (!ts) return '';
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

export const createMemberPlaylistInfo = (playlist, currentUser) => ({
  description: playlist?.description || '',
  creator: currentUser?.name?.trim() || '用户',
  createdAt: formatDate(playlist?.createdAt),
});

export const createPlaylistPayloadLoader = ({
  getApiBaseUrl: resolveApiBase = getApiBaseUrl,
  getAuthenticated = () => Boolean(useUIStore.getState().authSession?.authenticated),
  getAccountId = () => useUIStore.getState().authSession?.user?.accountId || null,
  hydrateSong: hydrate = hydrateSong,
  loadMemberDetail = (id, options) => accountPlaylistsStore.getState().loadDetail(id, options),
  fetchImpl = runtimeFetch,
  cache = libraryPayloadCache,
} = {}) => async (
  playlist,
  currentUser,
  { revalidate = false, staleWhileRevalidate = false, onRefresh = null } = {},
) => {
  if (playlist.source === 'member') {
    const detail = await loadMemberDetail(playlist.id, { reuse: staleWhileRevalidate || !revalidate });
    return {
      playlist: { ...playlist, ...detail, source: 'member' },
      songs: (detail.songs || []).map((song) => hydrate(song)).filter(Boolean),
      info: createMemberPlaylistInfo(detail, currentUser),
    };
  }
  if (playlist.type === 'library' || playlist.id?.startsWith('lang-')) {
    const isAuthed = getAuthenticated();
    if (!isAuthed) {
      throw new Error('曲库探索仅对登录用户开放，请先登录');
    }
    const langKey = playlist.langKey || playlist.id.replace('lang-', '');
    const sort = playlist.sort || 'desc';
    const page = playlist.page || 1;
    const cursor = playlist.cursor ?? null;
    const limit = playlist.limit || 30;
    const apiBase = resolveApiBase();
    const cacheKey = JSON.stringify([apiBase, getAccountId(), langKey, sort, cursor, limit]);
    const loader = async () => {
      const params = new URLSearchParams();
      if (langKey !== 'all') params.set('language', langKey);
      params.set('limit', String(limit));
      params.set('sort', sort);
      if (cursor) params.set('cursor', cursor);
      const apiUrl = `${apiBase}/api/tracks?${params}`;
      const response = await authenticatedFetch(apiUrl, { credentials: 'include', cache: 'no-store' }, fetchImpl);
      if (!response.ok) throw new Error(t("曲库加载失败（{p0}）", { p0: (response.status) }));
      const json = await response.json();
      if (json?.ok !== true || !Array.isArray(json.data?.tracks)) throw new Error('曲库数据格式无效');
      const songs = json.data.tracks.map(trackToSong).filter(Boolean);
      const langLabelMap = { zh: '中文', en: '英语', ja: '日语', ko: '韩语', instrumental: '纯音乐', other: '其他' };
      const label = t(langLabelMap[langKey] || langKey);
      const nextCursor = json.data.nextCursor ?? null;
      return {
        playlist: {
          ...playlist,
          id: `lang-${langKey}`,
          name: t("{p0}歌曲", { p0: (label) }),
          type: 'library',
          langKey,
          cover_url: songs[0]?.cover_url || playlist.cover_url,
          previewCovers: songs.slice(0, 4).map((song) => song.cover_url).filter(Boolean),
          pagination: {
            page,
            pageSize: limit,
            hasMore: Boolean(nextCursor),
            nextCursor,
            sort,
            langKey,
          },
        },
        songs,
        info: {
          description: '',
          creator: '官方曲库',
          createdAt: sort === 'desc' ? '按最新收录' : '按最早收录',
        },
      };
    };
    if (!revalidate) return cache.load(cacheKey, loader);
    // Navigation can reuse a fresh value. Identity changes pass required
    // revalidation without staleWhileRevalidate and still fetch from D1.
    const fresh = staleWhileRevalidate ? cache.peek(cacheKey) : null;
    if (fresh !== null) return fresh;
    return revalidateExpiringCache(cache, cacheKey, loader, {
      staleWhileRevalidate,
      onRefresh,
    });
  }
  if (playlist.preloadedSongs) {
    return {
      songs: playlist.preloadedSongs,
      info: playlist.info || (playlist.description ? {
        description: playlist.description,
        creator: playlist.creator || '每日推荐',
      } : null),
    };
  }
  if (playlist.songs) {
    return {
      songs: playlist.songs,
      info: null,
    };
  }

  throw new Error('歌单不存在');
};

export const loadPlaylistPayload = createPlaylistPayloadLoader();
