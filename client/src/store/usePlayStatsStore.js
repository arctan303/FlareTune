import { canReferenceAccountSong, songSourceMetadata } from '../utils/musicSource.js';
import { stripAudioQuality } from '../../../shared/audioQuality.js';
import { create } from 'zustand';
import { getApiBaseUrl } from '../services/apiBase.js';
import { listeningEventFields } from './listeningSession.js';
import { D1_QUOTA_CODE, quotaRetryAt } from '../services/d1Quota.js';
import {
  fetchAccountPlayStats,
  submitAccountPlayStats,
} from '../services/accountPlayStats.js';

const EVENT_MAX_DELAY_MS = 600_000;
const STATS_REFRESH_INTERVAL_MS = 3_600_000;
const EVENT_BATCH_THRESHOLD = 10;
const MAX_SYNC_BATCH_SIZE = 25;
const TOP_SONG_LIMIT = 50;
const INITIAL_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 300_000;

let scheduledFlushTimer = null;
let scheduledRefreshTimer = null;
let flushPromise = null;
let flushSubject = null;
let syncPromise = null;
let syncSubject = null;
let syncSummaryOnly = false;
let consecutiveFailures = 0;
let nextAllowedSyncTime = 0;
let nextRetryTime = 0;
let consecutiveRefreshFailures = 0;
let nextRefreshTime = 0;
let previewLoadedFor = null;
let acknowledgedUploadEpoch = 0;

// Lightweight online in-memory pending event queues keyed by accountId.
const pendingByAccount = new Map();

export function resetSyncBackoff() {
  consecutiveFailures = 0;
  nextAllowedSyncTime = 0;
  nextRetryTime = 0;
  consecutiveRefreshFailures = 0;
  nextRefreshTime = 0;
  previewLoadedFor = null;
  if (scheduledFlushTimer) clearTimeout(scheduledFlushTimer);
  if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
  scheduledFlushTimer = null;
  scheduledRefreshTimer = null;
}

function getPendingMap(subject) {
  if (!subject) return new Map();
  let map = pendingByAccount.get(subject);
  if (!map) {
    map = new Map();
    pendingByAccount.set(subject, map);
  }
  return map;
}

function readPendingEvents(subject) {
  if (!subject) return [];
  return [...getPendingMap(subject).values()].sort((a, b) => a.played_at - b.played_at);
}

function createEventId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function pageIsVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function cleanSongMeta(songId, song, fallbackPlayedAt = Date.now()) {
  const playedAt = Number(fallbackPlayedAt) || Date.now();
  return {
    id: songId,
    title: String(song?.title || ''),
    artist: String(song?.artist || ''),
    album: String(song?.album || ''),
    cover_url: String(song?.cover_url || ''),
    audio_url: stripAudioQuality(song?.audio_url || ''),
    duration: Number(song?.duration) || 0,
    last_played_at: Number(song?.last_played_at) || playedAt,
    language: song?.language || null,
    ...songSourceMetadata({ ...song, id: songId }),
  };
}

function buildTopSongs(playCounts, songMetaMap, remoteSongs = []) {
  const songsById = new Map();
  for (const song of remoteSongs) {
    const id = String(song?.id || '').trim();
    if (!id) continue;
    songsById.set(id, cleanSongMeta(id, song, song.last_played_at));
  }
  for (const [id, song] of Object.entries(songMetaMap)) {
    const existing = songsById.get(id) || {};
    const merged = cleanSongMeta(id, { ...existing, ...song }, song?.last_played_at || existing.last_played_at);
    if (!merged.language && existing.language) merged.language = existing.language;
    songsById.set(id, { ...existing, ...merged });
  }
  return Object.entries(playCounts)
    .filter(([, count]) => Number(count) > 0)
    .map(([id, count]) => ({
      ...(songsById.get(id) || cleanSongMeta(id, null)),
      id,
      play_count: Number(count) || 0,
    }))
    .sort((a, b) => (
      b.play_count - a.play_count
      || Number(b.last_played_at || 0) - Number(a.last_played_at || 0)
      || a.id.localeCompare(b.id)
    ))
    .slice(0, TOP_SONG_LIMIT);
}

function emptyIdentityState(ownerSubject = null, identityReady = false) {
  return {
    ownerSubject,
    identityReady,
    historyRevision: null,
    playCounts: {},
    pendingQueue: [],
    songMetaMap: {},
    topSongs: [],
    listeningPreview: [],
    detailViewActive: false,
    totalPlays: 0,
    totalUniqueSongs: 0,
    isSyncing: false,
    lastSyncedAt: 0,
  };
}

function applyPendingEvents(state, events, eventMetaMap) {
  if (!events.length) return state;
  const playCounts = { ...state.playCounts };
  const songMetaMap = { ...state.songMetaMap };
  let totalPlays = state.totalPlays;
  let totalUniqueSongs = state.totalUniqueSongs;
  for (const event of events) {
    const songId = event.song_id;
    const currentCount = playCounts[songId] || 0;
    playCounts[songId] = currentCount + 1;
    songMetaMap[songId] = cleanSongMeta(songId, eventMetaMap[songId] || songMetaMap[songId], event.played_at);
    totalPlays += 1;
    if (currentCount === 0) totalUniqueSongs += 1;
  }
  return {
    ...state,
    playCounts,
    pendingQueue: [...events],
    songMetaMap,
    topSongs: buildTopSongs(playCounts, songMetaMap, state.topSongs),
    totalPlays,
    totalUniqueSongs,
  };
}

function rebuildFromRemote(data, state) {
  const countEntries = new Map();
  const metaEntries = new Map();
  const hasCompleteCounts = data.playCounts && typeof data.playCounts === 'object' && !Array.isArray(data.playCounts);
  if (hasCompleteCounts) {
    for (const [id, rawCount] of Object.entries(data.playCounts)) {
      const count = Number(rawCount);
      if (id && Number.isSafeInteger(count) && count > 0) {
        countEntries.set(id, count);
        if (Object.hasOwn(state.songMetaMap, id)) metaEntries.set(id, cleanSongMeta(id, state.songMetaMap[id]));
      }
    }
  }
  for (const song of data.songs || []) {
    const id = String(song?.id || '').trim();
    if (!id) continue;
    if (hasCompleteCounts && !countEntries.has(id)) continue;
    if (!hasCompleteCounts) countEntries.set(id, Number(song.play_count) || 0);
    metaEntries.set(id, cleanSongMeta(id, song, song.last_played_at));
  }
  const playCounts = Object.fromEntries(countEntries);
  const songMetaMap = Object.fromEntries(metaEntries);
  const remoteState = {
    ...state,
    playCounts,
    songMetaMap,
    topSongs: buildTopSongs(playCounts, songMetaMap, data.songs || []),
    totalPlays: Number(data.totalPlays) || 0,
    totalUniqueSongs: Number(data.totalUniqueSongs) || 0,
    pendingQueue: [],
  };
  return applyPendingEvents(remoteState, state.pendingQueue, state.songMetaMap);
}

function scheduleNextFlush() {
  if (scheduledFlushTimer) clearTimeout(scheduledFlushTimer);
  scheduledFlushTimer = null;
  const state = usePlayStatsStore.getState();
  if (!state.identityReady || !state.ownerSubject || !pageIsVisible() || !state.pendingQueue.length) return;
  const oldest = Number(state.pendingQueue[0].played_at) || Date.now();
  const due = Math.max(
    state.pendingQueue.length >= EVENT_BATCH_THRESHOLD ? Date.now() : oldest + EVENT_MAX_DELAY_MS,
    nextAllowedSyncTime,
    nextRetryTime,
  );
  scheduledFlushTimer = setTimeout(() => {
    scheduledFlushTimer = null;
    const store = usePlayStatsStore.getState();
    if (store.identityReady && store.ownerSubject && pageIsVisible()) void store.flushQueue();
  }, Math.max(0, due - Date.now()));
}

function scheduleNextRefresh() {
  if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
  scheduledRefreshTimer = null;
  const state = usePlayStatsStore.getState();
  if (!state.identityReady || !state.ownerSubject || !pageIsVisible()) return;
  const due = nextRefreshTime || Date.now() + STATS_REFRESH_INTERVAL_MS;
  scheduledRefreshTimer = setTimeout(() => {
    scheduledRefreshTimer = null;
    const store = usePlayStatsStore.getState();
    if (store.identityReady && store.ownerSubject && pageIsVisible()) {
      void store.refreshRemoteStats(TOP_SONG_LIMIT, {
        summaryOnly: !store.detailViewActive,
        requireDetailView: store.detailViewActive,
      });
    }
  }, Math.max(0, due - Date.now()));
}

function scheduleNextWork() {
  scheduleNextFlush();
  scheduleNextRefresh();
}

export const usePlayStatsStore = create((set, get) => ({
  ...emptyIdentityState(),

  getPlayCount: (songId) => {
    const cleanId = String(songId || '').trim();
    return cleanId ? (Number(get().playCounts[cleanId]) || 0) : 0;
  },

  patchSongMetadata: (songsInput) => {
    const items = Array.isArray(songsInput) ? songsInput : [songsInput];
    if (!items.length) return;
    set((state) => {
      const nextMetaMap = { ...state.songMetaMap };
      let changed = false;
      for (const song of items) {
        const id = String(song?.id || '').trim();
        if (!id || !nextMetaMap[id]) continue;
        nextMetaMap[id] = cleanSongMeta(id, { ...nextMetaMap[id], ...song }, nextMetaMap[id].last_played_at);
        changed = true;
      }
      if (!changed) return {};
      return {
        songMetaMap: nextMetaMap,
        topSongs: buildTopSongs(state.playCounts, nextMetaMap, state.topSongs),
      };
    });
  },

  markIdentityUnconfirmed: () => {
    resetSyncBackoff();
    set((state) => ({ ...state, identityReady: false }));
  },

  reconcilePending: () => {
    const state = get();
    if (!state.ownerSubject) return [];
    const events = readPendingEvents(state.ownerSubject);
    if (events.length !== state.pendingQueue.length
      || events.some((event, index) => event.event_id !== state.pendingQueue[index]?.event_id)) {
      set({ pendingQueue: events });
    }
    return events;
  },

  setSubject: (subjectInput) => {
    const nextSubject = subjectInput ? String(subjectInput).trim() : null;
    const state = get();
    if (state.ownerSubject === nextSubject && state.identityReady === Boolean(nextSubject)) {
      scheduleNextWork();
      return { changed: false };
    }
    resetSyncBackoff();
    const pending = nextSubject ? readPendingEvents(nextSubject) : [];
    const nextState = applyPendingEvents(
      emptyIdentityState(nextSubject, Boolean(nextSubject)),
      pending,
      {},
    );
    set(nextState);
    scheduleNextWork();
    return { changed: state.ownerSubject !== nextSubject };
  },

  recordQualifiedPlay: (songOrId, songMeta = null, session = {}) => {
    const isObject = Boolean(songOrId && typeof songOrId === 'object');
    const cleanId = String(isObject ? songOrId.id : songOrId || '').trim();
    const meta = isObject ? songOrId : songMeta;
    if (!canReferenceAccountSong(cleanId) || (meta && !canReferenceAccountSong({ ...meta, id: cleanId }))) return undefined;

    const state = get();
    if (!state.identityReady || !state.ownerSubject) return undefined;
    const now = Date.now();
    const event = {
      event_id: createEventId(),
      song_id: cleanId,
      played_at: now,
      ...listeningEventFields({ mode: session.mode, originKind: session.origin?.kind, originId: session.origin?.id }),
    };
    getPendingMap(state.ownerSubject).set(event.event_id, event);
    set((current) => {
      if (!current.identityReady || !current.ownerSubject) return {};
      const currentCount = current.playCounts[cleanId] || 0;
      const nextCounts = { ...current.playCounts, [cleanId]: currentCount + 1 };
      const nextMetaMap = {
        ...current.songMetaMap,
        [cleanId]: cleanSongMeta(cleanId, meta || current.songMetaMap[cleanId], now),
      };
      return {
        playCounts: nextCounts,
        pendingQueue: [...current.pendingQueue, event],
        songMetaMap: nextMetaMap,
        topSongs: buildTopSongs(nextCounts, nextMetaMap, current.topSongs),
        totalPlays: current.totalPlays + 1,
        totalUniqueSongs: current.totalUniqueSongs + (currentCount > 0 ? 0 : 1),
      };
    });
    scheduleNextFlush();
    return event;
  },

  flushQueue: ({ keepalive = false, force = false } = {}) => {
    if (syncPromise && !force && !keepalive) {
      return syncPromise.then(() => get().flushQueue({ keepalive, force }));
    }
    if (flushPromise) {
      if (flushSubject === get().ownerSubject) return flushPromise;
      return flushPromise.then(() => get().flushQueue({ keepalive, force }));
    }
    const now = Date.now();
    if (!force && now < nextAllowedSyncTime) {
      return Promise.resolve({
        ok: false,
        submitted: 0,
        remaining: get().pendingQueue.length,
        reason: 'cooling-down',
        retryAfterMs: nextAllowedSyncTime - now,
      });
    }
    flushSubject = get().ownerSubject;
    if (scheduledFlushTimer) clearTimeout(scheduledFlushTimer);
    scheduledFlushTimer = null;

    flushPromise = (async () => {
      get().reconcilePending();
      const initial = get();
      if (!initial.identityReady) {
        return { ok: false, submitted: 0, remaining: initial.pendingQueue.length, reason: 'identity-unconfirmed' };
      }
      if (!initial.ownerSubject || initial.pendingQueue.length === 0) {
        return { ok: true, submitted: 0, remaining: initial.pendingQueue.length };
      }
      const quotaRetry = quotaRetryAt(getApiBaseUrl());
      if (quotaRetry) {
        nextRetryTime = Math.max(nextRetryTime, quotaRetry);
        return { ok: false, submitted: 0, remaining: initial.pendingQueue.length, reason: D1_QUOTA_CODE };
      }

      const subject = initial.ownerSubject;
      const pendingMap = getPendingMap(subject);
      let submitted = 0;
      let rejected = 0;
      let historyRevision = null;
      const attemptedIds = new Set();
      set({ isSyncing: true });

      try {
        do {
          const current = get();
          if (!current.identityReady || current.ownerSubject !== subject) {
            return { ok: false, submitted, remaining: readPendingEvents(subject).length, reason: 'identity-changed' };
          }
          const batch = readPendingEvents(subject)
            .filter((event) => !attemptedIds.has(event.event_id))
            .slice(0, MAX_SYNC_BATCH_SIZE);
          if (!batch.length) break;
          for (const event of batch) attemptedIds.add(event.event_id);

          const result = await submitAccountPlayStats(batch, { keepalive, expectedSubject: subject });
          if (get().ownerSubject !== subject) {
            return { ok: false, submitted, remaining: readPendingEvents(subject).length, reason: 'identity-changed' };
          }
          const accepted = new Set(Array.isArray(result?.acceptedEventIds) ? result.acceptedEventIds : []);
          const rejectedIds = new Set(Array.isArray(result?.rejectedEventIds) ? result.rejectedEventIds : []);
          for (const id of accepted) pendingMap.delete(id);
          for (const id of rejectedIds) pendingMap.delete(id);
          submitted += accepted.size;
          rejected += rejectedIds.size;
          if (accepted.size > 0) acknowledgedUploadEpoch += 1;
          if (Number.isSafeInteger(result?.historyRevision) && result.historyRevision >= 0) {
            historyRevision = Math.max(historyRevision ?? 0, result.historyRevision);
          }
          set((state) => {
            if (state.ownerSubject !== subject) return {};
            return {
              pendingQueue: readPendingEvents(subject),
              lastSyncedAt: Date.now(),
              ...(historyRevision !== null ? { historyRevision: Math.max(state.historyRevision ?? 0, historyRevision) } : {}),
            };
          });
          if (accepted.size === 0 && rejectedIds.size === 0) break;
        } while (!keepalive && readPendingEvents(subject).some((event) => !attemptedIds.has(event.event_id)));

        consecutiveFailures = 0;
        nextRetryTime = 0;
        return {
          ok: true,
          submitted,
          rejected,
          remaining: readPendingEvents(subject).length,
          ...(historyRevision !== null ? { historyRevision } : {}),
        };
      } catch (error) {
        consecutiveFailures += 1;
        nextRetryTime = Date.now() + Math.min(INITIAL_BACKOFF_MS * 2 ** (consecutiveFailures - 1), MAX_BACKOFF_MS);
        return { ok: false, submitted, remaining: readPendingEvents(subject).length, error };
      } finally {
        set({ isSyncing: false });
        flushPromise = null;
        flushSubject = null;
        scheduleNextFlush();
      }
    })();
    return flushPromise;
  },

  setDetailViewActive: (active) => {
    set({ detailViewActive: Boolean(active) });
  },

  refreshRemoteStats: (limit = 20, { summaryOnly = false, requireDetailView = false } = {}) => {
    const initial = get();
    if (!initial.identityReady || !initial.ownerSubject) {
      return Promise.resolve({ ok: false, reason: 'identity-unconfirmed' });
    }
    if (requireDetailView && !initial.detailViewActive) {
      return Promise.resolve({ ok: false, reason: 'detail-inactive' });
    }
    const subject = initial.ownerSubject;
    if (syncPromise && syncSubject === subject && (summaryOnly || !syncSummaryOnly)) return syncPromise;
    const priorSync = syncPromise && syncSubject === subject ? syncPromise : null;

    const currentPromise = (async () => {
      syncSubject = subject;
      syncSummaryOnly = summaryOnly;
      try {
        if (priorSync) await priorSync.catch(() => {});
        if (flushPromise && flushSubject === subject) await flushPromise.catch(() => {});
        if (!get().identityReady || get().ownerSubject !== subject) {
          return { ok: false, reason: 'identity-changed' };
        }
        if (requireDetailView && !get().detailViewActive) {
          return { ok: false, reason: 'detail-inactive' };
        }
        const uploadEpoch = acknowledgedUploadEpoch;
        const data = await fetchAccountPlayStats({ limit, summaryOnly, expectedSubject: subject });
        if (!data) throw new Error('播放统计服务未返回数据。');
        if (!get().identityReady || get().ownerSubject !== subject) {
          return { ok: false, reason: 'identity-changed' };
        }
        set((state) => {
          if (state.ownerSubject !== subject) return {};
          const listeningPreview = (data.songs || []).slice(0, TOP_SONG_LIMIT)
            .filter((song) => song?.id)
            .map((song) => ({
              ...cleanSongMeta(String(song.id), song, song.last_played_at),
              play_count: Number(song.play_count) || 0,
            }));
          if (summaryOnly) {
            const revision = data.historyRevision;
            return {
              listeningPreview,
              ...(Number.isSafeInteger(revision) && revision >= 0 ? {
                historyRevision: Math.max(state.historyRevision ?? 0, revision),
              } : {}),
            };
          }
          if (uploadEpoch !== acknowledgedUploadEpoch) return { listeningPreview };
          return {
            ...rebuildFromRemote(data, {
              ...state,
              pendingQueue: readPendingEvents(subject),
            }),
            listeningPreview,
          };
        });
        consecutiveRefreshFailures = 0;
        previewLoadedFor = subject;
        nextRefreshTime = Date.now() + STATS_REFRESH_INTERVAL_MS;
        scheduleNextRefresh();
        return { ok: true, data };
      } catch (error) {
        if (get().ownerSubject === subject) {
          consecutiveRefreshFailures += 1;
          nextRefreshTime = Date.now() + Math.min(INITIAL_BACKOFF_MS * 2 ** (consecutiveRefreshFailures - 1), MAX_BACKOFF_MS);
          scheduleNextRefresh();
        }
        console.warn('拉取云端播放统计失败:', error);
        return { ok: false, error };
      }
    })();
    syncPromise = currentPromise;
    const clearFlight = () => {
      if (syncPromise === currentPromise) {
        syncPromise = null;
        syncSubject = null;
        scheduleNextRefresh();
      }
    };
    currentPromise.then(clearFlight, clearFlight);
    return currentPromise;
  },

  synchronizeAccountStats: (limit = 50) => get().refreshRemoteStats(limit),
  synchronizeListeningPreview: (limit = 50, { reuse = false } = {}) => {
    if (reuse && previewLoadedFor === get().ownerSubject && Date.now() < nextRefreshTime) return Promise.resolve({ ok: true });
    return get().refreshRemoteStats(limit, { summaryOnly: true });
  },
}));

export function clearPendingPlayEventsForTests(subject) {
  if (subject) pendingByAccount.delete(subject);
  else pendingByAccount.clear();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const pauseSyncTimer = () => {
    if (scheduledFlushTimer) clearTimeout(scheduledFlushTimer);
    if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
    scheduledFlushTimer = null;
    scheduledRefreshTimer = null;
  };
  window.addEventListener('pagehide', pauseSyncTimer);
  window.addEventListener('pageshow', () => scheduleNextWork());
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') pauseSyncTimer();
      else scheduleNextWork();
    });
  }
  window.addEventListener('online', () => scheduleNextWork());
}
