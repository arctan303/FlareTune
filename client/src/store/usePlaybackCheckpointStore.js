import { create } from 'zustand';
import { t } from '../i18n/index.js';
import { usePlayerStore } from './usePlayerStore.js';
import { useUIStore } from './useUIStore.js';
import {
  buildPlaybackCheckpointPayload,
  checkpointFingerprint,
  detectPlaybackDeviceLabel,
  fetchPlaybackCheckpoint,
  getOrCreatePlaybackDeviceId,
  planCheckpointRestore,
  putPlaybackCheckpoint,
} from '../services/playbackCheckpoint.js';

export const CHECKPOINT_SYNC_DEBOUNCE_MS = 1800;

function appliedStorageKey(subject) {
  return `flaretune:checkpoint-applied:v1:${subject}`;
}

function readLastAppliedRevision(subject, storage = globalThis.localStorage) {
  if (!subject) return null;
  try {
    const raw = storage?.getItem?.(appliedStorageKey(subject));
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastAppliedRevision(subject, revision, storage = globalThis.localStorage) {
  if (!subject) return;
  try {
    if (revision == null) storage?.removeItem?.(appliedStorageKey(subject));
    else storage?.setItem?.(appliedStorageKey(subject), String(revision));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function isRemoteCheckpointActionable(summary, { localDeviceId, lastAppliedRevision } = {}) {
  if (!summary || !summary.trackId) return false;
  if (!Number.isSafeInteger(summary.revision) || summary.revision <= 0) return false;
  if (localDeviceId && summary.deviceId && summary.deviceId === localDeviceId) return false;
  if (lastAppliedRevision != null && summary.revision <= lastAppliedRevision) return false;
  return true;
}

export function createPlaybackCheckpointStore({
  storage = globalThis.localStorage,
  navigatorLike = globalThis.navigator,
  getPlayerState = () => usePlayerStore.getState(),
  getAuthSession = () => useUIStore.getState().authSession,
  putImpl = putPlaybackCheckpoint,
  fetchImpl = fetchPlaybackCheckpoint,
  debounceMs = CHECKPOINT_SYNC_DEBOUNCE_MS,
  scheduleTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  const localDeviceId = getOrCreatePlaybackDeviceId(storage);
  const localDeviceLabel = detectPlaybackDeviceLabel(navigatorLike);

  return create((set, get) => {
    let syncDebounceTimer = null;

    const cancelScheduledSync = () => {
      if (syncDebounceTimer != null) {
        clearTimer(syncDebounceTimer);
        syncDebounceTimer = null;
      }
    };

    const isCurrentSession = (subject, reqGen) => {
      if (!subject || get().subject !== subject || get().generation !== reqGen) return false;
      const authSession = getAuthSession();
      return Boolean(authSession?.authenticated && authSession.user?.accountId === subject);
    };

    return {
      subject: null,
      generation: 0,
      localDeviceId,
      localDeviceLabel,
      remoteSummary: null,
      lastAppliedRevision: null,
      syncedSourceLabel: null,
      hasReceivedSyncSummary: false,
      entrySyncConsumed: true,
      localMutationVersion: 0,
      lastSyncedFingerprint: '',
      pendingSeek: null, // { songId, positionSec }
      syncing: false,
      restoring: false,

      setSubject: (nextSubject) => {
        const normalized = nextSubject || null;
        if (get().subject === normalized) return;
        cancelScheduledSync();
        set({
          subject: normalized,
          generation: get().generation + 1,
          remoteSummary: null,
          lastAppliedRevision: readLastAppliedRevision(normalized, storage),
          syncedSourceLabel: null,
          hasReceivedSyncSummary: false,
          entrySyncConsumed: !normalized,
          localMutationVersion: get().localMutationVersion + 1,
          lastSyncedFingerprint: '',
          pendingSeek: null,
          syncing: false,
          restoring: false,
        });
      },

      clearSyncedSourceLabel: () => {
        if (get().syncedSourceLabel !== null) {
          set({ syncedSourceLabel: null });
        }
      },

      cancelScheduledSync,

      scheduleSyncCurrentPlayback: (delay = debounceMs) => {
        const state = get();
        if (!state.subject || state.restoring) return;
        cancelScheduledSync();
        const scheduledSubject = state.subject;
        const scheduledGen = state.generation;
        syncDebounceTimer = scheduleTimer(() => {
          syncDebounceTimer = null;
          if (!isCurrentSession(scheduledSubject, scheduledGen)) return;
          void get().syncCurrentPlayback({ silent: true });
        }, delay);
      },

      noteLocalQueueOrTrackChange: ({ songChanged = false } = {}) => {
        const state = get();
        if (!state.subject || state.restoring) return;
        const patch = {
          syncedSourceLabel: null,
          entrySyncConsumed: true,
          localMutationVersion: state.localMutationVersion + 1,
        };
        if (songChanged && state.pendingSeek) {
          patch.pendingSeek = null;
        }
        set(patch);
        const player = getPlayerState();
        if (player?.currentSong) {
          get().scheduleSyncCurrentPlayback();
        } else {
          cancelScheduledSync();
        }
      },

      ingestSyncSummary: (summary) => {
        const state = get();
        if (!state.subject) return Promise.resolve({ restored: false });
        const normalizedSummary = summary && summary.trackId ? summary : null;
        set({
          remoteSummary: normalizedSummary,
          hasReceivedSyncSummary: true,
        });
        return get().tryEntryAutoSync();
      },

      tryEntryAutoSync: async () => {
        const state = get();
        if (!state.subject || state.entrySyncConsumed || state.restoring || !state.hasReceivedSyncSummary) {
          return { restored: false };
        }
        const player = getPlayerState();
        if (player?.queueContextReady === false) {
          return { restored: false, deferred: true };
        }

        set({ entrySyncConsumed: true });

        if (player?.isPlaying) {
          return { restored: false, skippedReason: 'playing' };
        }
        if (!isRemoteCheckpointActionable(state.remoteSummary, {
          localDeviceId: state.localDeviceId,
          lastAppliedRevision: state.lastAppliedRevision,
        })) {
          return { restored: false };
        }

        return get().restoreRemoteCheckpoint({ summary: state.remoteSummary });
      },

      consumePendingSeek: (songId) => {
        const pending = get().pendingSeek;
        if (!pending || pending.songId !== songId) return null;
        set({ pendingSeek: null });
        return pending.positionSec;
      },

      syncCurrentPlayback: async ({ keepalive = false, force = false } = {}) => {
        cancelScheduledSync();
        const state = get();
        const authSession = getAuthSession();
        const subject = authSession?.authenticated ? authSession.user?.accountId : null;
        if (!subject || state.subject !== subject) return false;
        if (!force && state.restoring) return false;

        const reqGen = state.generation;
        const player = getPlayerState();
        if (!force && state.pendingSeek && state.pendingSeek.songId === player.currentSong?.id) {
          return false;
        }
        const audio = player.audioRef?.current;
        const position = Number.isFinite(audio?.currentTime) ? audio.currentTime : player.progress;
        const payload = buildPlaybackCheckpointPayload({
          currentSong: player.currentSong,
          playlist: player.playlist,
          progress: position,
          deviceId: state.localDeviceId,
          deviceLabel: state.localDeviceLabel,
        });
        if (!payload) return false;

        const fingerprint = checkpointFingerprint(payload);
        if (!force && fingerprint === state.lastSyncedFingerprint) {
          return false;
        }

        if (!keepalive) set({ syncing: true });
        try {
          const saved = await putImpl(payload, { keepalive, authSession });
          if (!isCurrentSession(subject, reqGen)) return false;
          if (!saved) return false;
          set({
            lastSyncedFingerprint: fingerprint,
            remoteSummary: saved,
          });
          return true;
        } catch {
          return false;
        } finally {
          if (!keepalive && isCurrentSession(subject, reqGen)) {
            set({ syncing: false });
          }
        }
      },

      restoreRemoteCheckpoint: async ({ summary = null } = {}) => {
        const state = get();
        const authSession = getAuthSession();
        const subject = authSession?.authenticated ? authSession.user?.accountId : null;
        if (!subject || state.subject !== subject || state.restoring) return { restored: false };
        if (getPlayerState()?.isPlaying) return { restored: false, skippedReason: 'playing' };

        cancelScheduledSync();
        const reqGen = state.generation;
        const reqLocalVersion = state.localMutationVersion;
        set({ restoring: true });
        try {
          const checkpoint = await fetchImpl({ authSession });
          if (!isCurrentSession(subject, reqGen)) return { restored: false };
          if (get().localMutationVersion !== reqLocalVersion) return { restored: false };

          const player = getPlayerState();
          if (player?.isPlaying) return { restored: false, skippedReason: 'playing' };
          if (!checkpoint) return { restored: false };
          if (state.localDeviceId && checkpoint.deviceId && checkpoint.deviceId === state.localDeviceId) {
            return { restored: false };
          }

          const plan = planCheckpointRestore(checkpoint);
          if (!plan.targetSong || plan.playableQueue.length === 0) {
            if (Number.isSafeInteger(checkpoint.revision) && checkpoint.revision > 0) {
              writeLastAppliedRevision(subject, checkpoint.revision, storage);
              set({ lastAppliedRevision: checkpoint.revision });
            }
            return { restored: false, skippedCount: plan.skippedCount };
          }

          const isSameTrack = Boolean(player.currentSong?.id && player.currentSong.id === plan.targetSong.id);
          const rawSource = (typeof checkpoint.deviceLabel === 'string' && checkpoint.deviceLabel.trim())
            || (typeof summary?.deviceLabel === 'string' && summary.deviceLabel.trim())
            || '';
          const syncedSourceLabel = rawSource || t('其他设备');

          const restoredFingerprint = checkpointFingerprint(buildPlaybackCheckpointPayload({
            currentSong: plan.targetSong,
            playlist: plan.playableQueue,
            progress: 0,
            deviceId: state.localDeviceId,
            deviceLabel: state.localDeviceLabel,
          }));

          player.setShouldAutoPlay?.(false);
          player.setIsPlaying?.(false);
          if (typeof player.setPlaylist === 'function') {
            player.setPlaylist(plan.playableQueue);
          }

          const audio = player.audioRef?.current;
          let resultingPosition = 0;

          if (isSameTrack) {
            resultingPosition = Number.isFinite(audio?.currentTime)
              ? audio.currentTime
              : (Number.isFinite(player.progress) ? player.progress : 0);
            set({
              pendingSeek: null,
              lastSyncedFingerprint: restoredFingerprint,
              syncedSourceLabel,
            });
          } else {
            resultingPosition = 0;
            set({
              pendingSeek: { songId: plan.targetSong.id, positionSec: 0 },
              lastSyncedFingerprint: restoredFingerprint,
              syncedSourceLabel,
            });
            player.setCurrentSong?.(plan.targetSong);
            player.setProgress?.(0);
            if (audio) {
              try { audio.currentTime = 0; } catch { /* wait for loadedmetadata */ }
            }
          }

          if (Number.isSafeInteger(checkpoint.revision) && checkpoint.revision > 0) {
            writeLastAppliedRevision(subject, checkpoint.revision, storage);
            set({ lastAppliedRevision: checkpoint.revision });
          }

          return {
            restored: true,
            trackId: plan.targetSong.id,
            preservedLocalProgress: isSameTrack,
            positionSec: resultingPosition,
            syncedSourceLabel,
            skippedCount: plan.skippedCount,
          };
        } catch {
          return { restored: false };
        } finally {
          if (isCurrentSession(subject, reqGen)) {
            set({ restoring: false });
          }
        }
      },
    };
  });
}

export const usePlaybackCheckpointStore = createPlaybackCheckpointStore();
