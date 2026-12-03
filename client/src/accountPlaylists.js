import { runtimeFetch } from './services/runtimeFetch.js';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { getApiBaseUrl } from './services/apiBase.js';
import { requestAccountJson } from './services/accountApiRequest.js';
import { trackToSong } from './utils.js';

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

export function createAccountPlaylistStore({ fetchImpl = runtimeFetch, apiBase } = {}) {
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/$/, '') : getAccountPlaylistApiBase();
  const jsonRequest = (path, init) => requestAccountJson({
    fetchImpl,
    base,
    path,
    init,
    ErrorType: AccountPlaylistRequestError,
    errorLabel: '个人歌单请求失败',
  });
  const store = createStore((set, get) => {
    let listEpoch = 0;
    const isCurrent = (subject, generation) => {
      const state = get();
      return state.subject === subject && state.generation === generation;
    };
    const capture = () => ({ subject: get().subject, generation: get().generation });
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
      set((state) => ({ details: { ...state.details, [playlist.id]: normalizePlaylist(playlist) } }));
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
      setSubject(subject) {
        const nextSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : null;
        if (get().subject === nextSubject) return false;
        set((state) => ({ ...initialState, subject: nextSubject, generation: state.generation + 1 }));
        return true;
      },
      async refreshLists() {
        return run(async (current) => {
          const epoch = ++listEpoch;
          const data = await jsonRequest('/api/account/playlists');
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
          const data = await jsonRequest('/api/account/playlist-shelf');
          if (isCurrent(current.subject, current.generation)) set({ shelf: data.shelf || null });
          return data;
        });
      },
      async refresh() {
        const current = requireSubject();
        set({ status: 'loading', error: null });
        try {
          const data = await get().refreshLists();
          if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
          set({ status: 'ready' });
          return data;
        } catch (error) {
          if (!isCurrent(current.subject, current.generation)) throw staleAccountPlaylistError();
          set({ status: 'error', error });
          throw error;
        }
      },
      async loadDetail(playlistId) {
        return run(async (current) => {
          const data = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}`);
          const playlist = withSongs(data.playlist);
          applyDetail(playlist, current);
          return get().details[playlist.id] ?? playlist;
        }, { availability: true });
      },
      async createPlaylist(input) {
        return run(async (current) => {
          const data = await jsonRequest('/api/account/playlists', { method: 'POST', body: JSON.stringify(input) });
          applySummary(data.playlist, current);
          if (isCurrent(current.subject, current.generation)) set({ shelf: data.shelf || get().shelf });
          return data;
        });
      },
      async updatePlaylist(playlistId, input) {
        return run(async (current) => {
          const data = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}`, { method: 'PATCH', body: JSON.stringify(input) });
          applySummary(data.playlist, current);
          if (get().details[playlistId]) applyDetail({ ...get().details[playlistId], ...data.playlist }, current);
          return data;
        });
      },
      async deletePlaylist(playlistId, expectedRevision) {
        return run(async (current) => {
          const data = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}`, { method: 'DELETE', body: JSON.stringify({ expectedRevision }) });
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
          const results = await Promise.all(targets.map(async ({ playlistId, expectedRevision }) => {
            try {
              const result = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
                method: 'POST', body: JSON.stringify({ trackIds: songIds, expectedRevision }),
              });
              return { playlistId, outcome: result.outcome, revision: result.playlist?.revision,
                addedSongIds: result.addedTrackIds, noopSongIds: result.noopTrackIds };
            } catch (error) {
              if (error.status === 401 || error.status === 403) throw error;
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
          if (isCurrent(current.subject, current.generation)) {
            try {
              await Promise.all([
                get().refreshLists(),
                ...targets.map((target) => get().loadDetail(target.playlistId)),
              ]);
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
          const data = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
            method: 'DELETE', body: JSON.stringify({ trackIds, expectedRevision }),
          });
          applyDetail(withSongs(data.playlist), current);
          applySummary(data.playlist, current);
          return data;
        });
      },
      async replaceSongs(playlistId, songIds, expectedRevision, metadata = {}) {
        return run(async (current) => {
          const data = await jsonRequest(`/api/account/playlists/${encodeURIComponent(playlistId)}/items`, {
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
      reorderSongs(playlistId, songIds, expectedRevision) {
        return get().replaceSongs(playlistId, songIds, expectedRevision);
      },
      async updateShelfOrder(items, expectedRevision) {
        return run(async (current) => {
          const data = await jsonRequest('/api/account/playlist-shelf', { method: 'PUT', body: JSON.stringify({ items, expectedRevision }) });
          if (isCurrent(current.subject, current.generation)) set({ shelf: data.shelf });
          return data;
        });
      },
    };
  });
  return store;
}

export const accountPlaylistsStore = createAccountPlaylistStore();
export const useAccountPlaylists = (selector = (state) => state) => useStore(accountPlaylistsStore, selector);
