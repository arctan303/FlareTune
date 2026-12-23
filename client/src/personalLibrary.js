import { useEffect } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { instanceRequest } from './instance/api.js';
import { isGroupArtistId, parseEntitySource } from './utils/musicSource.js';

const initial = { subject: null, data: null, status: 'idle' };
const libraryPath = 'account/library';
const cancelled = () => new DOMException('Library request superseded', 'AbortError');
const authorizationFailed = error => error?.status === 401 || error?.status === 403 || error?.code === 'ACCOUNT_MISMATCH';
export const libraryItemKey = ({ kind, source, id }) => JSON.stringify([kind, source, id]);
export const libraryReference = ({ kind, source, id }) => ({ kind, source, id });

export function libraryEntityReference(kind, item) {
  const id = item?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(id)) return null;
  // Pins keep the exact reference: a group pin opens all sources, a member pin
  // keeps its own source so it can open the group filtered to that source.
  if (kind === 'artist' && isGroupArtistId(id)) return { kind, source: null, id };
  return { kind, source: parseEntitySource(item) || 'local', id };
}

export function libraryShelfEntries(data, playlists) {
  if (!data) return playlists;
  const summaries = new Map(playlists.map(playlist => [playlist.id, playlist]));
  return data.items.map(item => {
    const libraryRef = libraryReference(item);
    if (item.kind !== 'playlist') return { ...item, artist: item.subtitle, libraryRef };
    const playlist = summaries.get(item.id);
    return {
      id: item.id, name: item.title, kind: item.playlistKind ?? 'regular', songCount: item.songCount,
      customCoverUrl: item.coverUrl, previewCovers: item.previewCovers, ...playlist, source: 'member', libraryRef,
    };
  });
}

export function createPersonalLibraryStore(request = instanceRequest) {
  let controller = new AbortController();
  let readController;
  let pendingRead;

  return createStore((set, get) => {
    function resetRequests() {
      controller.abort();
      controller = new AbortController();
      readController = null;
      pendingRead = null;
    }

    function handleFailure(error, signal) {
      if (signal.aborted) throw cancelled();
      if (authorizationFailed(error)) {
        resetRequests();
        set({ data: null, status: 'error' });
      }
    }

    function apply(data, signal) {
      if (signal.aborted) throw cancelled();
      if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.revision)) throw new Error('Invalid library response');
      const previous = get().data;
      const latest = previous && previous.revision > data.revision ? previous : data;
      set({ data: latest, status: 'ready' });
      return latest;
    }

    return {
      ...initial,
      setSubject(subject) {
        if (subject === get().subject) return;
        resetRequests();
        set({ ...initial, subject });
      },
      refresh({ fresh = false } = {}) {
        const expectedAccountId = get().subject;
        if (!expectedAccountId) return Promise.resolve(null);
        if (pendingRead && !fresh) return pendingRead;
        readController?.abort();
        const read = new AbortController();
        readController = read;
        const current = AbortSignal.any([controller.signal, read.signal]);
        const signal = AbortSignal.any([current, AbortSignal.timeout(12_000)]);
        set({ status: 'loading' });
        pendingRead = request(libraryPath, { expectedAccountId, signal }).then(data => apply(data, current))
          .catch(error => {
            handleFailure(error, current);
            set({ status: 'error' });
            throw error;
          }).finally(() => {
            if (readController === read) {
              pendingRead = null;
              readController = null;
            }
          });
        return pendingRead;
      },
      async save(body, session) {
        const expectedAccountId = get().subject;
        if (!expectedAccountId || session?.user?.accountId !== expectedAccountId) {
          throw cancelled();
        }
        const current = controller.signal;
        const signal = AbortSignal.any([current, AbortSignal.timeout(20_000)]);
        try {
          const data = await request(libraryPath, { method: 'PUT', body, expectedAccountId, signal, csrfToken: session.csrfToken });
          return apply(data, current);
        } catch (error) {
          handleFailure(error, current);
          throw error;
        }
      },
    };
  });
}

export const personalLibraryStore = createPersonalLibraryStore();

export function usePersonalLibrary(accountId) {
  const state = useStore(personalLibraryStore);
  const matches = accountId && state.subject === accountId;
  useEffect(() => {
    if (matches && state.status === 'idle') void state.refresh().catch(() => {});
  }, [matches, state.status, state.refresh]);
  return matches ? state : initial;
}
