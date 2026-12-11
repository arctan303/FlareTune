import { create } from 'zustand';
import { t } from '../i18n/index.js';
import { usePlayerStore } from './usePlayerStore.js';
import { useUIStore } from './useUIStore.js';
import { quotaRetryAt } from '../services/d1Quota.js';
import { getApiBaseUrl } from '../services/apiBase.js';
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
  // A newly restored queue must not make an old failed close look intentional on the next entry.
  return `flaretune:checkpoint-applied:v3:${subject}`;
}

function closedStorageKey(subject) {
  return `flaretune:checkpoint-closed:v2:${subject}`;
}

const validRevision = value => Number.isSafeInteger(value) && value > 0 ? value : 0;

function parseAppliedReceipt(value) {
  try { return JSON.parse(value ?? 'null'); }
  catch { return null; }
}

function readAppliedCheckpoint(subject, storage) {
  if (!subject) return null;
  try {
    const legacy = validRevision(Number(storage?.getItem?.(`flaretune:checkpoint-applied:v1:${subject}`)));
    const previous = parseAppliedReceipt(storage?.getItem?.(`flaretune:checkpoint-applied:v2:${subject}`));
    const legacyApplied = Math.max(legacy, validRevision(previous?.revision));
    const legacyClosed = validRevision(Number(storage?.getItem?.(`flaretune:checkpoint-closed:v1:${subject}`)));
    const stored = parseAppliedReceipt(storage?.getItem?.(appliedStorageKey(subject)));
    const explicitClose = validRevision(Number(storage?.getItem?.(closedStorageKey(subject))));
    const revision = Math.max(legacyApplied, legacyClosed, validRevision(stored?.revision), explicitClose);
    if (!revision) return null;
    if (explicitClose === revision || (legacyClosed === revision && legacyClosed === legacyApplied)) {
      return { revision, fingerprint: null };
    }
    const applied = [stored, previous].find(receipt => receipt?.revision === revision && typeof receipt.fingerprint === 'string');
    if (applied) return applied;
    // A legacy close without an applied queue may be a failed restore. Keep the revision as a retryable floor.
    return { revision };
  } catch {
    return null;
  }
}

function writeAppliedCheckpoint(subject, receipt, storage) {
  if (!subject) return;
  try {
    if (receipt.fingerprint === null) {
      // Keep a local action separate so a delayed restore in another tab cannot erase it.
      const previous = validRevision(Number(storage?.getItem?.(closedStorageKey(subject))));
      if (receipt.revision > previous) {
        storage?.setItem?.(closedStorageKey(subject), String(receipt.revision));
      }
    } else {
      storage?.setItem?.(appliedStorageKey(subject), JSON.stringify(receipt));
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function isRemoteCheckpointActionable(summary, { localDeviceId, lastAppliedRevision, retryAppliedRevision = false } = {}) {
  if (!summary || !summary.trackId) return false;
  if (!Number.isSafeInteger(summary.revision) || summary.revision <= 0) return false;
  if (localDeviceId && summary.deviceId && summary.deviceId === localDeviceId) return false;
  if (lastAppliedRevision != null && (summary.revision < lastAppliedRevision
    || (summary.revision === lastAppliedRevision && !retryAppliedRevision))) return false;
  return true;
}

function selectionFingerprint(song, queue) {
  return JSON.stringify([song?.id ?? null, (queue ?? []).map(item => item.id)]);
}

function sourceLabel(checkpoint, summary) {
  return [checkpoint?.deviceLabel, summary?.deviceLabel].find(text => typeof text === 'string' && text.trim())?.trim()
    || t('其他设备');
}

function latestAppliedCheckpoint(state, storage) {
  const current = state.appliedCheckpoint;
  const saved = readAppliedCheckpoint(state.subject, storage);
  if (saved && (!current || saved.revision > current.revision
    || (saved.revision === current.revision && (saved.fingerprint === null || current.fingerprint === undefined)))) {
    return saved;
  }
  return current;
}

function canCheckRemoteCheckpoint(summary, localDeviceId, receipt) {
  return isRemoteCheckpointActionable(summary, {
    localDeviceId,
    lastAppliedRevision: receipt?.revision,
    retryAppliedRevision: receipt?.fingerprint !== null,
  });
}

export function createPlaybackCheckpointStore({
  storage = globalThis.localStorage,
  navigatorLike = globalThis.navigator,
  getPlayerState = () => usePlayerStore.getState(),
  getAuthSession = () => useUIStore.getState().authSession,
  putImpl = putPlaybackCheckpoint,
  fetchImpl = fetchPlaybackCheckpoint,
  fetchSummaryImpl = fetchPlaybackCheckpoint,
  debounceMs = CHECKPOINT_SYNC_DEBOUNCE_MS,
  scheduleTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  const localDeviceId = getOrCreatePlaybackDeviceId(storage);
  const localDeviceLabel = detectPlaybackDeviceLabel(navigatorLike);

  return create((set, get) => {
    let syncDebounceTimer = null;
    let readingSummaryGeneration = null;
    let writingGeneration = null;
    let applyingRemote = false;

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
      appliedCheckpoint: null,
      syncedSourceLabel: null,
      hasReceivedSyncSummary: false,
      entrySyncConsumed: true,
      localMutationVersion: 0,
      savedMutationVersion: 0,
      lastSyncedFingerprint: '',
      pendingSeek: null, // { songId, positionSec }
      syncing: false,
      restoring: false,

      setSubject: (nextSubject) => {
        const normalized = nextSubject || null;
        if (get().subject === normalized) return;
        cancelScheduledSync();
        const mutationVersion = get().localMutationVersion + 1;
        set({
          subject: normalized,
          generation: get().generation + 1,
          remoteSummary: null,
          appliedCheckpoint: readAppliedCheckpoint(normalized, storage),
          syncedSourceLabel: null,
          hasReceivedSyncSummary: false,
          entrySyncConsumed: !normalized,
          localMutationVersion: mutationVersion,
          savedMutationVersion: mutationVersion,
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
        if (!state.subject || applyingRemote) return;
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
        if (!isCurrentSession(state.subject, state.generation) || applyingRemote) return;
        const patch = {
          syncedSourceLabel: null,
          entrySyncConsumed: true,
          localMutationVersion: state.localMutationVersion + 1,
        };
        const receipt = latestAppliedCheckpoint(state, storage);
        if (receipt) {
          patch.appliedCheckpoint = { revision: receipt.revision, fingerprint: null };
          if (receipt.fingerprint !== null) writeAppliedCheckpoint(state.subject, patch.appliedCheckpoint, storage);
        }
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

      checkEntryCheckpoint: async () => {
        const { subject, generation, entrySyncConsumed, hasReceivedSyncSummary } = get();
        if (entrySyncConsumed || hasReceivedSyncSummary || readingSummaryGeneration === generation
            || !isCurrentSession(subject, generation) || quotaRetryAt(getApiBaseUrl())) return;
        readingSummaryGeneration = generation;
        try {
          const summary = await fetchSummaryImpl({ authSession: getAuthSession(), summaryOnly: true });
          if (isCurrentSession(subject, generation)) return get().ingestSyncSummary(summary);
        } catch { /* A visible/online event can retry the entry check. */ }
        finally {
          if (readingSummaryGeneration === generation) readingSummaryGeneration = null;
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
        const summary = state.remoteSummary;
        const receipt = latestAppliedCheckpoint(state, storage);
        if (!canCheckRemoteCheckpoint(summary, state.localDeviceId, receipt)) {
          return { restored: false };
        }
        if (summary.revision === receipt?.revision
            && receipt.fingerprint === selectionFingerprint(player.currentSong, player.playlist)) {
          set({ appliedCheckpoint: receipt, syncedSourceLabel: sourceLabel(summary) });
          return { restored: false };
        }

        return get().restoreRemoteCheckpoint({ summary });
      },

      consumePendingSeek: (songId) => {
        const pending = get().pendingSeek;
        if (!pending || pending.songId !== songId) return null;
        set({ pendingSeek: null });
        return pending.positionSec;
      },

      syncCurrentPlayback: async ({ keepalive = false, force = false } = {}) => {
        const state = get();
        const authSession = getAuthSession();
        const subject = authSession?.authenticated ? authSession.user?.accountId : null;
        if (!subject || state.subject !== subject) return false;
        if (!force && state.restoring) return false;

        const reqGen = state.generation;
        const player = getPlayerState();
        if (player?.queueContextReady === false || writingGeneration === reqGen) return false;
        if (!force && state.savedMutationVersion === state.localMutationVersion) return false;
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
          set({ savedMutationVersion: state.localMutationVersion });
          return false;
        }

        cancelScheduledSync();
        writingGeneration = reqGen;
        if (!keepalive) set({ syncing: true });
        try {
          const saved = await putImpl(payload, { keepalive, authSession });
          if (!isCurrentSession(subject, reqGen)) return false;
          if (!saved) return false;
          set({
            lastSyncedFingerprint: fingerprint,
            remoteSummary: saved,
            savedMutationVersion: state.localMutationVersion,
          });
          return true;
        } catch {
          return false;
        } finally {
          if (writingGeneration === reqGen) writingGeneration = null;
          if (isCurrentSession(subject, reqGen)) {
            if (!keepalive) set({ syncing: false });
            if (get().localMutationVersion !== state.localMutationVersion && syncDebounceTimer == null) {
              get().scheduleSyncCurrentPlayback();
            }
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
          const receipt = latestAppliedCheckpoint(get(), storage);
          if (!canCheckRemoteCheckpoint(checkpoint, state.localDeviceId, receipt) || (summary && checkpoint.revision < summary.revision)) {
            return { restored: false };
          }

          const plan = planCheckpointRestore(checkpoint);
          if (!plan.targetSong || plan.playableQueue.length === 0) {
            return { restored: false, skippedCount: plan.skippedCount };
          }

          const isSameTrack = Boolean(player.currentSong?.id && player.currentSong.id === plan.targetSong.id);
          const syncedSourceLabel = sourceLabel(checkpoint, summary);

          const restoredFingerprint = checkpointFingerprint(buildPlaybackCheckpointPayload({
            currentSong: plan.targetSong,
            playlist: plan.playableQueue,
            progress: 0,
            deviceId: state.localDeviceId,
            deviceLabel: state.localDeviceLabel,
          }));

          applyingRemote = true;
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

          const appliedCheckpoint = {
            revision: checkpoint.revision,
            fingerprint: selectionFingerprint(plan.targetSong, plan.playableQueue),
          };
          writeAppliedCheckpoint(subject, appliedCheckpoint, storage);
          set({ appliedCheckpoint });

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
          applyingRemote = false;
          if (isCurrentSession(subject, reqGen)) {
            set({ restoring: false });
            if (get().localMutationVersion !== reqLocalVersion && syncDebounceTimer == null) {
              get().scheduleSyncCurrentPlayback();
            }
          }
        }
      },
    };
  });
}

export const usePlaybackCheckpointStore = createPlaybackCheckpointStore();

export function useSyncedPlaybackSourceLabel() {
  const accountId = useUIStore(state => state.authSession?.authenticated ? state.authSession.user?.accountId : null);
  return usePlaybackCheckpointStore(state => accountId && state.subject === accountId ? state.syncedSourceLabel : null);
}
