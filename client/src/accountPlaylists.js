import { runtimeFetch } from './services/runtimeFetch.js';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { getApiBaseUrl } from './services/apiBase.js';
import { requestAccountJson } from './services/accountApiRequest.js';
import { trackToSong } from './utils.js';
import { clearBrowseSnapshot, currentCatalogRevision, readBrowseSnapshot, writeBrowseSnapshot } from './services/accountBrowseSync.js';
import { D1_QUOTA_CODE, quotaRetryAt } from './services/d1Quota.js';

export class AccountPlaylistRequestError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED', data } = {}) {
    super(message || code);
    this.name = 'AccountPlaylistRequestError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export const ACCOUNT_PLAYLIST_STALE_CODE = 'STALE_ACCOUNT_CONTEXT';
export const isAccountPlaylistStaleError = (error) => error?.code === ACCOUNT_PLAYLIST_STALE_CODE;

const staleAccountPlaylistError = () => new AccountPlaylistRequestError(
  '账号状态已变化，已忽略旧请求结果。',
  { code: ACCOUNT_PLAYLIST_STALE_CODE },
);

export const getAccountPlaylistApiBase = () => getApiBaseUrl();

const initialState = {
  subject: null,
  generation: 0,
  status: 'idle',
  error: null,
  playlists: [],
  details: {},
  shelf: null,
};

const normalizePlaylist = (playlist) => playlist?.kind === 'favorite'
  ? { ...playlist, name: '我的收藏', description: '' }
  : playlist;
const normalizePlaylists = (playlists) => (playlists || []).map(normalizePlaylist);
const withSongs = playlist => normalizePlaylist({
  ...playlist,
  songs: (playlist?.tracks ?? []).map(trackToSong).filter(Boolean),
});

const batchFailureStatus = (code) => {
  if (['REVISION_CONFLICT', 'PLAYLIST_LIMIT_REACHED', 'PLAYLIST_SONG_LIMIT_REACHED'].includes(code)) return 409;
  if (['PLAYLIST_NOT_FOUND', 'TRACK_NOT_FOUND'].includes(code)) return 404;
  return 400;
};

const throwBatchFailure = (data) => {
  if (data?.outcome !== 'failed') return;
  const failure = data.results?.find((item) => item.outcome === 'failed') || {};
  const code = failure.error || 'REQUEST_FAILED';
  throw new AccountPlaylistRequestError('个人歌单未能更新。', {
    status: failure.status ?? batchFailureStatus(code),
    code,
    data,
  });
};

const retainCurrentDetails = (details, playlists) => {
  const currentIds = new Set((playlists || []).map((playlist) => playlist.id));
  return Object.fromEntries(Object.entries(details || {}).filter(([playlistId]) => currentIds.has(playlistId)));
};

export function createAccountPlaylistStore({ fetchImpl = runtimeFetch, apiBase, cacheSnapshots = false } = {}) {
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/$/, '') : getAccountPlaylistApiBase();
  const jsonRequest = async ({ subject }, path, init) => {
    const signal = !init?.method || init.method === 'GET' ? AbortSignal.timeout(10_000) : undefined;
    try {
      return await requestAccountJson({
        fetchImpl,
        base,
        path,
        init: { ...init, signal, headers: { ...init?.headers, 'X-FlareTune-Expected-Account': subject } },
        ErrorType: AccountPlaylistRequestError,
        errorLabel: '个人歌单请求失败',
      });
    } catch (error) {
      if (!signal?.aborted) throw error;
      throw new AccountPlaylistRequestError('音乐库连接超时，请检查网络后重试');
    }
  };
  const store = createStore((set, get) => {
    let listEpoch = 0;
    let catalogEpoch = 0;
    let announcedRevision = null;
    const catalogVersion = () => currentCatalogRevision(base, get().subject) ?? announcedRevision;
    let pendingRefresh;
    const pendingDetails = new Map();
    const isCurrent = (subject, generation) => {
      const state = get();
      return state.subject === subject && state.generation === generation;
    };
    const capture = () => ({ subject: get().subject, generation: get().generation,
      catalogEpoch, catalogRevision: catalogVersion() });
    const requireSubject = () => {
      const current = capture();
      if (!current.subject) throw new AccountPlaylistRequestError('需要登录账号才能管理个人歌单。', { status: 401, code: 'AUTH_REQUIRED' });
      return current;
    };
    const run = async (operation, { availability = false } = {}) => {
      const current = requireSubject();
      try {
        const data = await operation(current);
        if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
        set((state) => availability && state.status === 'error' ? {} : { error: null });
        return data;
      } catch (error) {
        if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
        const unavailable = availability && (error?.status === 0 || error?.status >= 500);
        set({ error, ...(unavailable ? { status: 'error' } : {}) });
        throw error;
      }
    };
    const applyDetail = (playlist, current) => {
      if (!playlist || !isCurrent(current.subject, current.generation)) return;
      const state = get();
      const summary = state.playlists.find(item => item.id === playlist.id);
      if (!summary || summary.revision > playlist.revision || state.details[playlist.id]?.revision > playlist.revision) return;
      const catalogRevision = current.catalogEpoch === catalogEpoch ? current.catalogRevision : -1;
      set((state) => ({ details: { ...state.details, [playlist.id]: normalizePlaylist({ catalogRevision, ...playlist }) } }));
    };
    const applySummary = (playlist, current) => {
      if (!playlist || !isCurrent(current.subject, current.generation)) return;
      const { songs, tracks, ...summary } = normalizePlaylist(playlist);
      if (get().playlists.some(item => item.id === summary.id && item.revision > summary.revision)) return;
      listEpoch += 1;
      set((state) => ({
        playlists: state.playlists.some((item) => item.id === playlist.id)
          ? state.playlists.map((item) => item.id === playlist.id ? normalizePlaylist({ ...item, ...summary }) : item)
          : [...state.playlists, summary],
      }));
    };

    return {
      ...initialState,
      invalidateCatalog(revision) {
        // Keep the last readable tracks for offline use. Fetch only the
        // requested playlist the next time its details are needed.
        catalogEpoch++;
        if (Number.isSafeInteger(revision)) announcedRevision = revision;
        const details = Object.fromEntries(Object.entries(get().details)
          .map(([id, detail]) => [id, { ...detail, catalogRevision: -1 }]));
        if (Object.keys(details).length) set({ details });
      },
      setSubject(subject) {
        const nextSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : null;
        if (get().subject === nextSubject) return false;
        if (cacheSnapshots && !nextSubject) clearBrowseSnapshot(base, get().subject, 'playlists');
        const cached = cacheSnapshots && readBrowseSnapshot(base, nextSubject, 'playlists');
        pendingRefresh = null;
        pendingDetails.clear();
        catalogEpoch++;
        announcedRevision = null;
        set((state) => ({ ...initialState, ...(Array.isArray(cached?.playlists) ? { ...cached, status: 'ready' } : {}),
          subject: nextSubject, generation: state.generation + 1 }));
        return true;
      },
      async refreshLists() {
        return run(async (current) => {
          const epoch = ++listEpoch;
          const data = await jsonRequest(current, '/api/account/playlists');
          if (isCurrent(current.subject, current.generation) && epoch === listEpoch) {
            const state = get();
            const currentById = new Map(state.playlists.map(item => [item.id, item]));
            const playlists = normalizePlaylists(data.playlists).map(item => {
              const previous = currentById.get(item.id);
              return previous?.revision > item.revision ? previous : item;
            });
            set({ playlists, details: retainCurrentDetails(state.details, playlists) });
          }
          return { ...data, playlists: get().playlists };
        });
      },
      async refreshShelf() {
        return run(async (current) => {
          const data = await jsonRequest(current, '/api/account/library');
          const shelf = {
            revision: data.revision,
            updatedAt: data.updatedAt,
            items: (Array.isArray(data.items) ? data.items : [])
              .filter(item => item.kind === 'playlist')
              .map(({ id }) => ({ kind: 'member', id })),
          };
          if (isCurrent(current.subject, current.generation)) set({ shelf });
          return { shelf };
        });
      },
      refresh({ afterCurrent = false } = {}) {
        const current = requireSubject();
        if (pendingRefresh) {
          if (!afterCurrent) return pendingRefresh;
          return pendingRefresh.catch(() => {}).then(() => {
            if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
            return get().refresh();
          });
        }
        if (quotaRetryAt(base)) {
          const error = new AccountPlaylistRequestError('服务暂时不可用，请稍后重试。', { status: 503, code: D1_QUOTA_CODE });
          set({ status: 'error', error });
          return Promise.reject(error);
        }
        set({ status: 'loading', error: null });
        const request = get().refreshLists().then(data => {
          if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
          set({ status: 'ready' });
          return data;
        }).catch(error => {
          if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
          set({ status: 'error', error });
          throw error;
        }).finally(() => { if (pendingRefresh === request) pendingRefresh = null; });
        pendingRefresh = request;
        return request;
      },
      loadDetail(playlistId, { reuse = false, afterCurrent = false } = {}) {
        const state = get();
        const cached = state.details[playlistId];
        const summary = state.playlists.find(item => item.id === playlistId);
        const canFallback = reuse && !afterCurrent && cached && summary?.revision === cached.revision;
        const catalogRevision = catalogVersion();
        if (canFallback && (cached.catalogRevision ?? null) === catalogRevision) return Promise.resolve(cached);
        const pending = pendingDetails.get(playlistId);
        if (pending && pending.catalogEpoch === catalogEpoch && pending.catalogRevision === catalogRevision) {
          if (!afterCurrent) return pending.request;
          return pending.request.catch(() => {}).then(() => {
            if (!isCurrent(state.subject, state.generation)) throw staleAccountPlaylistError();
            return get().loadDetail(playlistId);
          });
        }
        if (quotaRetryAt(base)) return canFallback ? Promise.resolve(cached)
          : Promise.reject(new AccountPlaylistRequestError('服务暂时不可用，请稍后重试。', {
            status: 503, code: D1_QUOTA_CODE,
          }));
        const request = run(async (current) => {
          let data;
          try {
            data = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}`);
          } catch (error) {
            if (canFallback && (!error?.status || error.status >= 500) && get().details[playlistId]) return get().details[playlistId];
            throw error;
          }
          if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
          if (current.catalogEpoch !== catalogEpoch || current.catalogRevision !== catalogVersion()) {
            return get().loadDetail(playlistId, { reuse: true });
          }
          const playlist = withSongs(data.playlist);
          applyDetail(playlist, current);
          return get().details[playlist.id] ?? playlist;
        }, { availability: true }).finally(() => {
          if (pendingDetails.get(playlistId)?.request === request) pendingDetails.delete(playlistId);
        });
        pendingDetails.set(playlistId, { request, catalogEpoch, catalogRevision });
        return request;
      },
      async createPlaylist(input) {
        return run(async (current) => {
          const data = await jsonRequest(current, '/api/account/playlists', { method: 'POST', body: JSON.stringify(input) });
          applySummary(data.playlist, current);
          if (isCurrent(current.subject, current.generation)) set({ shelf: data.shelf || get().shelf });
          return data;
        });
      },
      async updatePlaylist(playlistId, input) {
        return run(async (current) => {
          const data = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}`, { method: 'PATCH', body: JSON.stringify(input) });
          applySummary(data.playlist, current);
          if (get().details[playlistId]) applyDetail({ ...get().details[playlistId], ...data.playlist }, current);
          return data;
        });
      },
      async deletePlaylist(playlistId, expectedRevision) {
        return run(async (current) => {
          const data = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}`, { method: 'DELETE', body: JSON.stringify({ expectedRevision }) });
          if (isCurrent(current.subject, current.generation)) {
            listEpoch += 1;
            set((state) => {
              const details = { ...state.details };
              delete details[playlistId];
              return { playlists: state.playlists.filter((item) => item.id !== playlistId), details, shelf: data.shelf || state.shelf };
            });
          }
          return data;
        });
      },
      async addSongs(targets, songIds) {
        return run(async (current) => {
          const targetsToRefresh = new Set();
          const results = await Promise.all(targets.map(async ({ playlistId, expectedRevision }) => {
            try {
              const result = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
                method: 'POST', body: JSON.stringify({ trackIds: songIds, expectedRevision }),
              });
              if (Array.isArray(result.playlist?.tracks)) {
                applySummary(result.playlist, current);
                applyDetail(withSongs(result.playlist), current);
              } else if (result.outcome !== 'noop' || !get().details[playlistId]
                || get().details[playlistId].revision !== result.playlist?.revision) {
                targetsToRefresh.add(playlistId);
              }
              return { playlistId, outcome: result.outcome, revision: result.playlist?.revision,
                addedSongIds: result.addedTrackIds, noopSongIds: result.noopTrackIds };
            } catch (error) {
              if (error.status === 401 || error.status === 403) throw error;
              if (error.status === 409) targetsToRefresh.add(playlistId);
              return { playlistId, outcome: 'failed', error: error.code, status: error.status,
                revision: error.data?.playlist?.revision };
            }
          }));
          const succeeded = results.filter(item => item.outcome !== 'failed');
          const outcome = succeeded.length === 0 ? 'failed'
            : succeeded.length < results.length ? 'partial'
              : succeeded.some(item => item.outcome === 'applied') ? 'applied' : 'noop';
          const data = { outcome, results };
          let refreshFailed = false;
          if (targetsToRefresh.size && isCurrent(current.subject, current.generation)) {
            try {
              await get().refreshLists();
              await Promise.all([...targetsToRefresh].map(playlistId => get().loadDetail(playlistId)));
            } catch {
              refreshFailed = true;
            }
          }
          throwBatchFailure(data);
          return refreshFailed ? { ...data, refreshFailed: true } : data;
        });
      },
      async removeSong(playlistId, songId, expectedRevision) {
        return get().removeSongs(playlistId, [songId], expectedRevision);
      },
      async removeSongs(playlistId, songIds, expectedRevision) {
        const trackIds = [...new Set((songIds || []).map((id) => String(id)).filter(Boolean))];
        return run(async (current) => {
          const data = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
            method: 'DELETE', body: JSON.stringify({ trackIds, expectedRevision }),
          });
          applyDetail(withSongs(data.playlist), current);
          applySummary(data.playlist, current);
          return data;
        });
      },
      async replaceSongs(playlistId, songIds, expectedRevision, metadata = {}) {
        return run(async (current) => {
          const data = await jsonRequest(current, `/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
            method: 'PUT', body: JSON.stringify({ ...metadata, trackIds: songIds, expectedRevision }),
          });
          applyDetail(withSongs(data.playlist), current);
          applySummary(data.playlist, current);
          return data;
        });
      },
      clearPlaylist(playlistId, expectedRevision) {
        return get().replaceSongs(playlistId, [], expectedRevision);
      },
      async updateShelfOrder(items, expectedRevision) {
        return run(async (current) => {
          const library = await jsonRequest(current, '/api/account/library');
          const currentItems = Array.isArray(library.items) ? library.items : [];
          const playlistById = new Map(currentItems.filter(item => item.kind === 'playlist').map(item => [item.id, item]));
          const wanted = items.map(item => playlistById.get(item.id)).filter(Boolean);
          let cursor = 0;
          const reordered = currentItems.map(item => item.kind === 'playlist'
            ? (wanted[cursor++] || item)
            : item);
          const refs = reordered.map(({ kind, source, id }) => ({ kind, source, id }));
          const saved = await jsonRequest(current, '/api/account/library', {
            method: 'PUT',
            body: JSON.stringify({ items: refs, expectedRevision }),
          });
          const shelf = {
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            items: (Array.isArray(saved.items) ? saved.items : [])
              .filter(item => item.kind === 'playlist')
              .map(({ id }) => ({ kind: 'member', id })),
          };
          if (isCurrent(current.subject, current.generation)) set({ shelf });
          return { shelf };
        });
      },
    };
  });
  if (cacheSnapshots) store.subscribe((state, previous) => {
    const { subject, playlists, details, shelf, status } = state;
    if (subject && status === 'ready' && (status !== previous.status || playlists !== previous.playlists
      || details !== previous.details || shelf !== previous.shelf)) {
      writeBrowseSnapshot(base, subject, 'playlists', { playlists, details, shelf });
    }
  });
  return store;
}

export const accountPlaylistsStore = createAccountPlaylistStore({ cacheSnapshots: true });
export const useAccountPlaylists = (selector = (state) => state) => useStore(accountPlaylistsStore, selector);

export async function refreshAccountBrowsing({ reuse = false, afterCurrent = false, playlistId } = {}, store = accountPlaylistsStore) {
  const before = store.getState();
  if (!before.subject) return;
  if (afterCurrent || !reuse || before.status !== 'ready') await before.refresh({ afterCurrent });
  const current = store.getState();
  if (current.generation !== before.generation) throw staleAccountPlaylistError();
  const relevant = current.playlists.filter(playlist => playlist.kind === 'favorite' || playlist.id === playlistId);
  await Promise.all(relevant.map(playlist => current.loadDetail(playlist.id, { reuse: true, afterCurrent })));
}
