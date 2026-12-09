import { create } from 'zustand';
import { t } from '../i18n/index.js';
import { usePlayerStore } from './usePlayerStore.js';
import { showToast, useUIStore } from './useUIStore.js';
import {
  buildPlaybackCheckpointPayload,
  checkpointFingerprint,
  detectPlaybackDeviceLabel,
  fetchPlaybackCheckpoint,
  getOrCreatePlaybackDeviceId,
  planCheckpointRestore,
  putPlaybackCheckpoint,
} from '../services/playbackCheckpoint.js';

function dismissedStorageKey(subject) {
  return `flaretune:checkpoint-dismissed:v1:${subject}`;
}

function readDismissedRevision(subject, storage = globalThis.localStorage) {
  if (!subject) return null;
  try {
    const raw = storage?.getItem?.(dismissedStorageKey(subject));
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeDismissedRevision(subject, revision, storage = globalThis.localStorage) {
  if (!subject) return;
  try {
    if (revision == null) storage?.removeItem?.(dismissedStorageKey(subject));
    else storage?.setItem?.(dismissedStorageKey(subject), String(revision));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function isRemoteCheckpointActionable(summary, { localDeviceId, dismissedRevision } = {}) {
  if (!summary || !summary.trackId) return false;
  if (!Number.isSafeInteger(summary.revision) || summary.revision <= 0) return false;
  if (localDeviceId && summary.deviceId && summary.deviceId === localDeviceId) return false;
  if (dismissedRevision != null && summary.revision <= dismissedRevision) return false;
  return true;
}

export function createPlaybackCheckpointStore({
  storage = globalThis.localStorage,
  navigatorLike = globalThis.navigator,
  getPlayerState = () => usePlayerStore.getState(),
  getAuthSession = () => useUIStore.getState().authSession,
  putImpl = putPlaybackCheckpoint,
  fetchImpl = fetchPlaybackCheckpoint,
  notify = (message, duration = 2600) => showToast(message, duration),
} = {}) {
  const localDeviceId = getOrCreatePlaybackDeviceId(storage);
  const localDeviceLabel = detectPlaybackDeviceLabel(navigatorLike);

  return create((set, get) => {
    const isCurrentSession = (subject, reqGen) => (
      Boolean(subject)
      && get().subject === subject
      && get().generation === reqGen
    );

    return {
      subject: null,
      generation: 0,
      localDeviceId,
      localDeviceLabel,
      remoteSummary: null,
      dismissedRevision: null,
      lastSyncedFingerprint: '',
      pendingSeek: null, // { songId, positionSec }
      syncing: false,
      restoring: false,

      setSubject: (nextSubject) => {
        const normalized = nextSubject || null;
        if (get().subject === normalized) return;
        set({
          subject: normalized,
          generation: get().generation + 1,
          remoteSummary: null,
          dismissedRevision: readDismissedRevision(normalized, storage),
          lastSyncedFingerprint: '',
          pendingSeek: null,
          syncing: false,
          restoring: false,
        });
      },

      ingestSyncSummary: (summary) => {
        const state = get();
        if (!state.subject) return;
        if (!summary || !summary.trackId) {
          set({ remoteSummary: null });
          return;
        }
        set({ remoteSummary: summary });
      },

      dismissRemoteSummary: () => {
        const { subject, remoteSummary } = get();
        if (!subject || !remoteSummary?.revision) return;
        writeDismissedRevision(subject, remoteSummary.revision, storage);
        set({ dismissedRevision: remoteSummary.revision });
      },

      consumePendingSeek: (songId) => {
        const pending = get().pendingSeek;
        if (!pending || pending.songId !== songId) return null;
        set({ pendingSeek: null });
        return pending.positionSec;
      },

      syncCurrentPlayback: async ({ keepalive = false, force = false, silent = false } = {}) => {
        const state = get();
        const authSession = getAuthSession();
        const subject = authSession?.authenticated ? authSession.user?.accountId : null;
        if (!subject || state.subject !== subject) return false;
        if (!force && (state.restoring || state.pendingSeek)) return false;

        const reqGen = state.generation;
        const player = getPlayerState();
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
          if (!saved) {
            if (!silent) notify(t('同步播放进度失败，请稍后重试'), 2600);
            return false;
          }
          set({
            lastSyncedFingerprint: fingerprint,
            remoteSummary: saved,
          });
          if (!silent) notify(t('已同步当前播放进度'), 2200);
          return true;
        } catch {
          if (isCurrentSession(subject, reqGen) && !silent) {
            notify(t('同步播放进度失败，请稍后重试'), 2600);
          }
          return false;
        } finally {
          if (!keepalive && isCurrentSession(subject, reqGen)) {
            set({ syncing: false });
          }
        }
      },

      restoreRemoteCheckpoint: async () => {
        const state = get();
        const authSession = getAuthSession();
        const subject = authSession?.authenticated ? authSession.user?.accountId : null;
        if (!subject || state.subject !== subject || state.restoring) return { restored: false };

        const reqGen = state.generation;
        set({ restoring: true });
        try {
          const checkpoint = await fetchImpl({ authSession });
          if (!isCurrentSession(subject, reqGen)) return { restored: false };
          if (!checkpoint) {
            notify(t('暂无可继续的跨端进度'), 2200);
            return { restored: false };
          }

          const plan = planCheckpointRestore(checkpoint);
          if (!plan.targetSong || plan.playableQueue.length === 0) {
            if (checkpoint.revision) {
              writeDismissedRevision(subject, checkpoint.revision, storage);
              set({ dismissedRevision: checkpoint.revision });
            }
            notify(t('上次播放的曲目当前不可播'), 2800);
            return { restored: false, skippedCount: plan.skippedCount };
          }

          const player = getPlayerState();
          const wasPlaying = Boolean(player.isPlaying);
          const audio = player.audioRef?.current;

          if (typeof player.setPlaylist === 'function') {
            player.setPlaylist(plan.playableQueue);
          }

          const seekPos = plan.positionSec;
          set({
            pendingSeek: { songId: plan.targetSong.id, positionSec: seekPos },
            lastSyncedFingerprint: checkpointFingerprint(buildPlaybackCheckpointPayload({
              currentSong: plan.targetSong,
              playlist: plan.playableQueue,
              progress: seekPos,
              deviceId: state.localDeviceId,
              deviceLabel: state.localDeviceLabel,
            })),
          });

          if (wasPlaying) {
            // Do not silently interrupt an active playback stream; load and seek paused.
            if (audio && typeof audio.pause === 'function') audio.pause();
            player.setShouldAutoPlay?.(false);
            player.setIsPlaying?.(false);
            player.setCurrentSong?.(plan.targetSong);
            player.setProgress?.(seekPos);
          } else if (typeof player.playSong === 'function') {
            player.playSong(plan.targetSong);
            player.setProgress?.(seekPos);
          } else {
            player.setCurrentSong?.(plan.targetSong);
            player.setProgress?.(seekPos);
          }

          if (audio && player.currentSong?.id === plan.targetSong.id && Number.isFinite(seekPos)) {
            try { audio.currentTime = seekPos; } catch { /* wait for loadedmetadata */ }
          }

          if (checkpoint.revision) {
            writeDismissedRevision(subject, checkpoint.revision, storage);
            set({ dismissedRevision: checkpoint.revision });
          }

          if (plan.skippedCount > 0) {
            notify(t('已恢复进度，跳过 {p0} 首不可播曲目', { p0: plan.skippedCount }), 3000);
          } else {
            notify(t('已从上次进度继续'), 2200);
          }
          return {
            restored: true,
            trackId: plan.targetSong.id,
            positionSec: seekPos,
            skippedCount: plan.skippedCount,
          };
        } catch {
          if (isCurrentSession(subject, reqGen)) {
            notify(t('恢复跨端进度失败，请稍后重试'), 2600);
          }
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
