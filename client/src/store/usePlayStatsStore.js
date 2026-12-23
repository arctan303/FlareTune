import { canReferenceAccountSong, songSourceMetadata } from '../utils/musicSource.js';
import { stripAudioQuality } from '../../../shared/audioQuality.js';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createResilientStorage } from '../utils/browserStorage.js';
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
const storageScope = getApiBaseUrl() ? ':' + encodeURIComponent(getApiBaseUrl()) : '';
const PENDING_EVENT_PREFIX = 'music-play-stats-pending-v1' + storageScope + ':';
const STATS_STORAGE_KEY = 'music-play-stats-v2' + storageScope;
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
const volatilePending = new Map();
const statsStorage = createResilientStorage();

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

function getLocalStorage() {
  if (!globalThis.localStorage) throw new Error('localStorage is unavailable');
  return globalThis.localStorage;
}

function pendingStorageKey(subject, eventId) {
  return `${PENDING_EVENT_PREFIX}${encodeURIComponent(subject)}:${encodeURIComponent(eventId)}`;
}

function validPendingEvent(event) {
  const playedAt = Number(event?.played_at);
  return typeof event?.event_id === 'string'
    && event.event_id.length <= 128
    && /^[A-Za-z0-9_-]+$/.test(event.event_id)
    && typeof event.song_id === 'string'
    && event.song_id.length > 0
    && canReferenceAccountSong(event.song_id)
    && event.song_id.length <= 256
    && Number.isSafeInteger(playedAt)
    && playedAt > 0;
}

function savePendingEvent(subject, event) {
  try {
    getLocalStorage().setItem(pendingStorageKey(subject, event.event_id), JSON.stringify(event));
    return true;
  } catch (error) {
    const pending = volatilePending.get(subject) || new Map();
    pending.set(event.event_id, event);
    volatilePending.set(subject, pending);
    console.warn('播放事件本地持久化失败；本次页面仍会尝试同步:', error);
    return false;
  }
}

function readPendingEvents(subject) {
  if (!subject) return [];
  const events = new Map();
  let storage;
  try { storage = getLocalStorage(); } catch { /* Pending session events remain usable below. */ }
  const prefix = `${PENDING_EVENT_PREFIX}${encodeURIComponent(subject)}:`;
  for (let index = 0; storage && index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const event = JSON.parse(storage.getItem(key));
      if (validPendingEvent(event) && key === pendingStorageKey(subject, event.event_id)) {
        events.set(event.event_id, event);
      }
    } catch {
      // An invalid key is ignored; it is never sent as another account's event.
    }
  }
  for (const [id, event] of volatilePending.get(subject) || []) events.set(id, event);
  return [...events.values()].sort((a, b) => (
    Number(a.played_at) - Number(b.played_at) || a.event_id.localeCompare(b.event_id)
  ));
}

function removePendingEvents(subject, ids) {
  const volatile = volatilePending.get(subject);
  for (const id of ids) {
    try { getLocalStorage().removeItem(pendingStorageKey(subject, id)); } catch { /* Disabled storage has no durable event to remove. */ }
    volatile?.delete(id);
  }
  if (volatile?.size === 0) volatilePending.delete(subject);
}

function pageIsVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function createEventId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `play_${globalThis.crypto.randomUUID().replaceAll('-', '_')}`;
  }
  return `play_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function cleanSongMeta(songId, song, playedAt = Date.now()) {
  return {
    id: songId,
    title: song?.title || '未知曲目',
    artist: song?.artist || '未知艺术家',
    album: song?.album || '',
    cover_url: song?.cover_url || '',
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
    if (!merged.language && existing.language) {
      merged.language = existing.language;
    }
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
    pendingBySubject: {},
    legacyUnownedPending: [],
    legacyMigrationComplete: true,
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
    songMetaMap[songId] = cleanSongMeta(
      songId,
      eventMetaMap[songId] || songMetaMap[songId],
      event.played_at,
    );
    totalPlays += 1;
    if (currentCount === 0) totalUniqueSongs += 1;
  }

  return {
    ...state,
    playCounts,
    pendingQueue: [...state.pendingQueue, ...events],
    songMetaMap,
    topSongs: buildTopSongs(playCounts, songMetaMap, state.topSongs),
    totalPlays,
    totalUniqueSongs,
  };
}

function rebuildFromRemote(data, state) {
  const countEntries = new Map();
  const metaEntries = new Map();
  const hasCompleteCounts = data.playCounts && typeof data.playCounts === 'object'
    && !Array.isArray(data.playCounts);
  if (hasCompleteCounts) {
    for (const [id, rawCount] of Object.entries(data.playCounts)) {
      const count = Number(rawCount);
      if (id && Number.isSafeInteger(count) && count > 0) {
        countEntries.set(id, count);
        if (Object.hasOwn(state.songMetaMap, id)) {
          metaEntries.set(id, cleanSongMeta(id, state.songMetaMap[id]));
        }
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
    if (store.identityReady && store.ownerSubject && pageIsVisible()) {
      void store.flushQueue();
    }
  }, Math.max(0, due - Date.now()));
  scheduledFlushTimer.unref?.();
}

function scheduleNextRefresh() {
  if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
  scheduledRefreshTimer = null;
  const state = usePlayStatsStore.getState();
  if (!state.identityReady || !state.ownerSubject || !pageIsVisible()) return;
  scheduledRefreshTimer = setTimeout(() => {
    scheduledRefreshTimer = null;
    const store = usePlayStatsStore.getState();
    if (store.identityReady && store.ownerSubject && pageIsVisible()) {
      if (store.detailViewActive) void store.refreshRemoteStats(50, { requireDetailView: true });
      else void store.synchronizeListeningPreview();
    }
  }, Math.max(0, nextRefreshTime - Date.now()));
  scheduledRefreshTimer.unref?.();
}

function scheduleNextWork() {
  scheduleNextFlush();
  scheduleNextRefresh();
}

export const usePlayStatsStore = create(
  persist(
    (set, get) => ({
      ...emptyIdentityState(),

      getPlayCount: (songId) => {
        if (!songId) return 0;
        return get().playCounts[String(songId)] || 0;
      },

      patchSongMetadata: (songsInput) => {
        if (!songsInput) return;
        const list = Array.isArray(songsInput)
          ? songsInput
          : typeof songsInput === 'object'
            ? Object.values(songsInput)
            : [];
        if (list.length === 0) return;

        set((state) => {
          let hasChange = false;
          const nextMetaMap = { ...state.songMetaMap };
          for (const item of list) {
            const id = String(item?.id || '').trim();
            if (!id) continue;
            const existing = nextMetaMap[id] || {};
            if (existing.id && ['title', 'artist', 'artistId', 'artists', 'album', 'albumId', 'cover_url', 'language']
              .some(field => Object.hasOwn(item, field) && JSON.stringify(existing[field]) !== JSON.stringify(item[field]))) {
              nextMetaMap[id] = cleanSongMeta(id, { ...existing, ...item }, existing.last_played_at);
              hasChange = true;
            }
          }
          if (!hasChange) return {};
          return {
            songMetaMap: nextMetaMap,
            topSongs: buildTopSongs(state.playCounts, nextMetaMap, state.topSongs),
          };
        });
      },

      markIdentityUnconfirmed: () => {
        if (scheduledFlushTimer) clearTimeout(scheduledFlushTimer);
        if (scheduledRefreshTimer) clearTimeout(scheduledRefreshTimer);
        scheduledFlushTimer = null;
        scheduledRefreshTimer = null;
        set({ identityReady: false, isSyncing: false });
      },

      migrateLegacyPending: (legacy) => {
        const current = get();
        let saved = true;
        const currentEvents = Array.isArray(legacy.pendingQueue) ? legacy.pendingQueue : [];
        const unownedEvents = Array.isArray(legacy.legacyUnownedPending)
          ? legacy.legacyUnownedPending : [];
        if (unownedEvents.length || (currentEvents.length && !current.ownerSubject)) saved = false;
        if (current.ownerSubject) {
          for (const event of currentEvents) {
            if (validPendingEvent(event)) saved = savePendingEvent(current.ownerSubject, event) && saved;
            else saved = false;
          }
        }
        for (const [subject, events] of Object.entries(legacy.pendingBySubject || {})) {
          if (!subject.trim() || subject.trim() !== subject || !Array.isArray(events)) {
            saved = false;
            continue;
          }
          for (const event of events) {
            if (validPendingEvent(event)) saved = savePendingEvent(subject, event) && saved;
            else saved = false;
          }
        }
        if (!saved) {
          const quarantined = [...unownedEvents];
          if (!current.ownerSubject) {
            for (const event of currentEvents) {
              if (!quarantined.some((item) => JSON.stringify(item) === JSON.stringify(event))) {
                quarantined.push(event);
              }
            }
          }
          set({
            legacyMigrationComplete: false,
            legacyUnownedPending: quarantined,
          });
          return false;
        }
        set({
          pendingQueue: [], pendingBySubject: {}, legacyUnownedPending: [],
          legacyMigrationComplete: true,
        });
        return true;
      },

      reconcilePending: () => {
        const state = get();
        if (!state.identityReady || !state.ownerSubject) return [];
        const stored = readPendingEvents(state.ownerSubject);
        const storedIds = new Set(stored.map((event) => event.event_id));
        const existingIds = new Set(state.pendingQueue.map((event) => event.event_id));
        const added = stored.filter((event) => !existingIds.has(event.event_id));
        if (added.length || state.pendingQueue.some((event) => !storedIds.has(event.event_id))) {
          set((current) => {
            if (current.ownerSubject !== state.ownerSubject) return {};
            const next = applyPendingEvents(current, added, current.songMetaMap);
            return { ...next, pendingQueue: stored };
          });
          scheduleNextFlush();
        }
        return stored;
      },

      setSubject: (subjectInput) => {
        const nextSubject = subjectInput ? String(subjectInput).trim() : null;
        const state = get();
        let nextState;

        if (nextSubject && state.ownerSubject === nextSubject) {
          nextState = {
            ...state,
            identityReady: true,
            // The persisted count already includes this tab's unsent plays.
            pendingQueue: state.identityReady ? state.pendingQueue : readPendingEvents(nextSubject),
          };
        } else {
          resetSyncBackoff();
          // App starts the first read after confirming the account; this timer handles later reads.
          nextRefreshTime = nextSubject ? Date.now() + STATS_REFRESH_INTERVAL_MS : 0;
          const restored = nextSubject ? readPendingEvents(nextSubject) : [];
          const legacyPendingBySubject = state.legacyMigrationComplete
            ? {}
            : { ...state.pendingBySubject };
          if (!state.legacyMigrationComplete && state.ownerSubject && state.pendingQueue.length) {
            const existing = legacyPendingBySubject[state.ownerSubject] || [];
            const byId = new Map([...existing, ...state.pendingQueue].map((event) => [event.event_id, event]));
            legacyPendingBySubject[state.ownerSubject] = [...byId.values()];
          }
          nextState = applyPendingEvents(
            {
              ...emptyIdentityState(nextSubject, true),
              pendingBySubject: legacyPendingBySubject,
              legacyUnownedPending: state.legacyUnownedPending,
              legacyMigrationComplete: state.legacyMigrationComplete,
            },
            restored,
            {},
          );
        }

        set(nextState);
        if (nextSubject) get().reconcilePending();
        scheduleNextWork();
        return {
          changed: state.ownerSubject !== nextSubject,
        };
      },

      recordQualifiedPlay: (songOrId, songMeta = null, session = {}) => {
        let cleanId = '';
        let meta = null;
        if (songOrId && typeof songOrId === 'object') {
          cleanId = String(songOrId.id || '').trim();
          meta = songOrId;
        } else {
          cleanId = String(songOrId || '').trim();
          meta = songMeta;
        }
        if (!canReferenceAccountSong(cleanId) || (meta && !canReferenceAccountSong({ ...meta, id: cleanId }))) return;

        const state = get();
        if (!state.identityReady || !state.ownerSubject) return;
        const now = Date.now();
        const event = { event_id: createEventId(), song_id: cleanId, played_at: now,
          ...listeningEventFields({ mode: session.mode, originKind: session.origin?.kind, originId: session.origin?.id }) };
        const durable = savePendingEvent(state.ownerSubject, event);
        set((state) => {
          if (!state.identityReady || !state.ownerSubject) return {};
          const currentCount = state.playCounts[cleanId] || 0;
          const nextCounts = { ...state.playCounts, [cleanId]: currentCount + 1 };
          const nextMetaMap = {
            ...state.songMetaMap,
            [cleanId]: cleanSongMeta(cleanId, meta || state.songMetaMap[cleanId], now),
          };
          return {
            playCounts: nextCounts,
            pendingQueue: [
              ...state.pendingQueue,
              event,
            ],
            legacyMigrationComplete: state.legacyMigrationComplete && durable,
            songMetaMap: nextMetaMap,
            topSongs: buildTopSongs(nextCounts, nextMetaMap, state.topSongs),
            totalPlays: state.totalPlays + 1,
            totalUniqueSongs: state.totalUniqueSongs + (currentCount > 0 ? 0 : 1),
          };
        });

        if (!durable) void get().flushQueue({ force: true });
        else scheduleNextFlush();
        return event;
      },

      flushQueue: ({ keepalive = false, force = false } = {}) => {
        // A failed local write must attempt its emergency upload immediately.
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

          const syncSubject = initial.ownerSubject;
          let submitted = 0;
          let unconfirmed = 0;
          let rejected = 0;
          let historyRevision = null;
          const attemptedIds = new Set();
          set({ isSyncing: true });

          try {
            do {
              get().reconcilePending();
              const current = get();
              if (!current.identityReady || current.ownerSubject !== syncSubject) {
                return { ok: false, submitted, remaining: current.pendingQueue.length, reason: 'identity-changed' };
              }

              const snapshot = current.pendingQueue.filter(event => !attemptedIds.has(event.event_id)).slice(0, MAX_SYNC_BATCH_SIZE);
              if (snapshot.length === 0) break;
              for (const event of snapshot) attemptedIds.add(event.event_id);
              const response = await submitAccountPlayStats(snapshot, {
                keepalive,
                expectedSubject: syncSubject,
              });
              if (Number.isSafeInteger(response?.historyRevision) && response.historyRevision >= 0) {
                historyRevision = Math.max(historyRevision ?? 0, response.historyRevision);
              }
              const acknowledgedIds = new Set(Array.isArray(response?.acceptedEventIds) ? response.acceptedEventIds : []);
              const refusedIds = new Set(Array.isArray(response?.rejectedEventIds) ? response.rejectedEventIds : []);
              // An acknowledgement can retire only ids actually sent by this owner.
              const acceptedIds = new Set(snapshot.filter(event => acknowledgedIds.has(event.event_id)).map(event => event.event_id));
              const rejectedIds = new Set(snapshot.filter(event => !acceptedIds.has(event.event_id) && refusedIds.has(event.event_id))
                .map(event => event.event_id));
              const retiredIds = new Set([...acceptedIds, ...rejectedIds]);
              rejected += rejectedIds.size;
              unconfirmed += snapshot.length - retiredIds.size;
              removePendingEvents(syncSubject, retiredIds);
              if (retiredIds.size) acknowledgedUploadEpoch += 1;

              set((state) => {
                const legacyPendingBySubject = { ...state.pendingBySubject };
                if (!state.legacyMigrationComplete && legacyPendingBySubject[syncSubject]) {
                  const held = legacyPendingBySubject[syncSubject].filter(
                    (event) => !retiredIds.has(event.event_id),
                  );
                  if (held.length) legacyPendingBySubject[syncSubject] = held;
                  else delete legacyPendingBySubject[syncSubject];
                }
                if (state.ownerSubject !== syncSubject) {
                  return state.legacyMigrationComplete ? {} : { pendingBySubject: legacyPendingBySubject };
                }
                const correction = {};
                if (rejectedIds.size) {
                  const playCounts = { ...state.playCounts };
                  let totalPlays = state.totalPlays;
                  let totalUniqueSongs = state.totalUniqueSongs;
                  for (const event of state.pendingQueue) {
                    const count = playCounts[event.song_id] || 0;
                    if (!rejectedIds.has(event.event_id) || count === 0) continue;
                    if (count === 1) {
                      delete playCounts[event.song_id];
                      totalUniqueSongs = Math.max(0, totalUniqueSongs - 1);
                    } else playCounts[event.song_id] = count - 1;
                    totalPlays = Math.max(0, totalPlays - 1);
                  }
                  Object.assign(correction, { playCounts, totalPlays, totalUniqueSongs,
                    topSongs: buildTopSongs(playCounts, state.songMetaMap, state.topSongs) });
                }
                return {
                  ...correction,
                  pendingQueue: state.pendingQueue.filter((event) => !retiredIds.has(event.event_id)),
                  ...(!state.legacyMigrationComplete ? { pendingBySubject: legacyPendingBySubject } : {}),
                  lastSyncedAt: acceptedIds.size ? Date.now() : state.lastSyncedAt,
                };
              });
              submitted += acceptedIds.size;
              if (keepalive) break;
            } while (get().pendingQueue.length > 0);

            if (!get().identityReady || get().ownerSubject !== syncSubject) {
              return { ok: false, submitted, remaining: get().pendingQueue.length, reason: 'identity-changed' };
            }
            if (rejected > 0) {
              nextRefreshTime = Date.now();
              scheduleNextRefresh();
            }
            if (unconfirmed > 0) {
              // Expected partial acknowledgements must neither drop pending YT
              // plays nor immediately resend the same unconfirmed batch forever.
              consecutiveFailures += 1;
              const delay = Math.min(INITIAL_BACKOFF_MS * 2 ** (consecutiveFailures - 1), MAX_BACKOFF_MS);
              nextAllowedSyncTime = Date.now() + delay;
              nextRetryTime = nextAllowedSyncTime;
              return { ok: false, partial: submitted > 0, submitted, remaining: get().pendingQueue.length,
                reason: 'unconfirmed-events', retryAfterMs: delay };
            }

            // 成功提交：重置失败计数与退避时间
            consecutiveFailures = 0;
            nextAllowedSyncTime = 0;
            nextRetryTime = 0;

            if (rejected > 0) return { ok: false, partial: submitted > 0, submitted, rejected,
              remaining: get().pendingQueue.length, reason: 'rejected-events' };
            return { ok: true, submitted, remaining: get().pendingQueue.length };
          } catch (error) {
            const stillCurrent = get().ownerSubject === syncSubject;
            if (stillCurrent) consecutiveFailures += 1;
            const delay = stillCurrent ? Math.min(
              INITIAL_BACKOFF_MS * Math.pow(2, consecutiveFailures - 1),
              MAX_BACKOFF_MS,
            ) : 0;
            if (stillCurrent) nextAllowedSyncTime = Date.now() + delay;
            if (stillCurrent) nextRetryTime = nextAllowedSyncTime;
            console.warn(`播放统计后台同步失败，将在 ${Math.round(delay / 1000)} 秒后重试:`, error);
            return { ok: false, submitted, remaining: get().pendingQueue.length, error, retryAfterMs: delay };
          } finally {
            const current = get();
            if (current.ownerSubject === syncSubject) {
              set({ isSyncing: false, ...(historyRevision === null ? {} : {
                historyRevision: Math.max(current.historyRevision ?? 0, historyRevision),
              }) });
            }
            scheduleNextFlush();
          }
        })();

        const clearFlight = () => {
          flushPromise = null;
          flushSubject = null;
        };
        flushPromise.then(clearFlight, clearFlight);
        return flushPromise;
      },

      setDetailViewActive: (active) => {
        set({ detailViewActive: Boolean(active) });
      },

      refreshRemoteStats: (limit = 20, { summaryOnly = false, requireDetailView = false } = {}) => {
        if (requireDetailView && !get().detailViewActive) return Promise.resolve({ ok: false, reason: 'detail-hidden' });
        if (syncPromise) {
          if (syncSubject === get().ownerSubject && (summaryOnly || !syncSummaryOnly)) return syncPromise;
          const expectedSubject = get().ownerSubject;
          return syncPromise.then(() => expectedSubject === get().ownerSubject
            ? get().refreshRemoteStats(limit, { summaryOnly, requireDetailView })
            : { ok: false, reason: 'identity-changed' });
        }
        const initial = get();
        const subject = initial.ownerSubject;
        syncSubject = subject;
        syncSummaryOnly = summaryOnly;
        const currentPromise = (async () => {
          if (!initial.identityReady) return { ok: false, reason: 'identity-unconfirmed' };
          if (!subject) return { ok: false, reason: 'unauthenticated' };
          if (!pageIsVisible()) return { ok: false, reason: 'page-hidden' };
          if (flushPromise) await flushPromise;
          if (!get().identityReady || get().ownerSubject !== subject) {
            return { ok: false, reason: 'identity-changed' };
          }
          if (requireDetailView && !get().detailViewActive) return { ok: false, reason: 'detail-hidden' };
          const quotaRetry = quotaRetryAt(getApiBaseUrl());
          if (quotaRetry) {
            nextRefreshTime = Math.max(nextRefreshTime, quotaRetry);
            return { ok: false, reason: D1_QUOTA_CODE };
          }
          try {
            const fetchEpoch = acknowledgedUploadEpoch;
            let data = await fetchAccountPlayStats({ limit, summaryOnly, expectedSubject: subject });
            if (!summaryOnly && fetchEpoch !== acknowledgedUploadEpoch) {
              // An emergency or keepalive upload may finish during the GET. Its older
              // response must not replace the immediately updated local count.
              if (flushPromise) await flushPromise;
              const retryEpoch = acknowledgedUploadEpoch;
              if (requireDetailView && !get().detailViewActive) return { ok: false, reason: 'detail-hidden' };
              data = await fetchAccountPlayStats({ limit, expectedSubject: subject });
              if (retryEpoch !== acknowledgedUploadEpoch) {
                nextRefreshTime = Date.now() + INITIAL_BACKOFF_MS;
                scheduleNextRefresh();
                return { ok: false, reason: 'upload-raced' };
              }
            }
            if (!data) throw new Error('播放统计服务未返回数据。');
            if (!get().identityReady || get().ownerSubject !== subject) {
              return { ok: false, reason: 'identity-changed' };
            }

            set((state) => {
              if (state.ownerSubject !== subject) return {};
              // A limited preview is never a replacement for the full count
              // ledger. In particular, it must not replay or remove pending plays.
              const listeningPreview = (data.songs || []).slice(0, TOP_SONG_LIMIT)
                .filter((song) => song?.id).map((song) => ({
                  ...cleanSongMeta(String(song.id), song, song.last_played_at),
                  // Retain only the limited ranking weights used by top artists.
                  play_count: Number(song.play_count) || 0,
                }));
              if (summaryOnly) {
                // The preview can be newer than the seven-minute browsing snapshot.
                // An older response must not undo a receipt acknowledged in flight.
                const revision = data.historyRevision;
                return { listeningPreview, ...(Number.isSafeInteger(revision) && revision >= 0 && {
                  historyRevision: Math.max(state.historyRevision ?? 0, revision),
                }) };
              }
              return { ...rebuildFromRemote(data, {
                ...state,
                pendingQueue: readPendingEvents(subject),
              }), listeningPreview };
            });
            consecutiveRefreshFailures = 0;
            previewLoadedFor = subject;
            nextRefreshTime = Date.now() + STATS_REFRESH_INTERVAL_MS;
            scheduleNextRefresh();
            return { ok: true, data };
          } catch (error) {
            if (get().ownerSubject === subject) {
              consecutiveRefreshFailures += 1;
              nextRefreshTime = Date.now() + Math.min(
                INITIAL_BACKOFF_MS * 2 ** (consecutiveRefreshFailures - 1),
                MAX_BACKOFF_MS,
              );
              scheduleNextRefresh();
            }
            console.warn('拉取云端播放统计失败:', error);
            return { ok: false, error };
          }
        })();
        syncPromise = currentPromise;
        const clearSyncFlight = () => {
          if (syncPromise === currentPromise) {
            syncPromise = null;
            syncSubject = null;
            // A detail read may have been skipped after waiting for an upload.
            // Keep the hourly preview alive when the user has already left.
            scheduleNextRefresh();
          }
        };
        currentPromise.then(clearSyncFlight, clearSyncFlight);
        return currentPromise;
      },

      synchronizeAccountStats: (limit = 50) => get().refreshRemoteStats(limit),
      synchronizeListeningPreview: (limit = 50, { reuse = false } = {}) => {
        if (reuse && previewLoadedFor === get().ownerSubject && Date.now() < nextRefreshTime) return Promise.resolve({ ok: true });
        return get().refreshRemoteStats(limit, { summaryOnly: true });
      },
    }),
    {
      name: STATS_STORAGE_KEY,
      version: 2,
      storage: createJSONStorage(() => statsStorage),
      partialize: (state) => ({
        ownerSubject: state.ownerSubject,
        playCounts: state.playCounts,
        ...(!state.legacyMigrationComplete ? {
          pendingQueue: state.pendingQueue,
          pendingBySubject: state.pendingBySubject,
          legacyUnownedPending: state.legacyUnownedPending,
        } : {}),
        songMetaMap: state.songMetaMap,
        topSongs: state.topSongs,
        listeningPreview: state.listeningPreview,
        totalPlays: state.totalPlays,
        totalUniqueSongs: state.totalUniqueSongs,
        lastSyncedAt: state.lastSyncedAt,
      }),
      onRehydrateStorage: () => (state, error) => {
        if (error || !state) return;
        try {
          const persisted = JSON.parse(getLocalStorage().getItem(STATS_STORAGE_KEY) || '{}').state || {};
          if (
            persisted.pendingQueue?.length
            || persisted.legacyUnownedPending?.length
            || Object.keys(persisted.pendingBySubject || {}).length
          ) {
            state.migrateLegacyPending(persisted);
          }
        } catch (migrationError) {
          console.warn('旧播放事件队列迁移失败:', migrationError);
        }
      },
    },
  ),
);

if (
  typeof window !== 'undefined'
  && typeof window.addEventListener === 'function'
) {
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
  window.addEventListener('storage', (event) => {
    if (event.key?.startsWith(PENDING_EVENT_PREFIX)) {
      usePlayStatsStore.getState().reconcilePending();
    }
  });
  window.addEventListener('online', () => scheduleNextWork());
}
