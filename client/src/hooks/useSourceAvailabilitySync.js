import { useEffect } from 'react';
import { readEnabledSources } from '../services/catalogRead.js';
import {
  applyEnabledSourcesSnapshot,
  resetSourceAvailabilityStore,
  sourceAvailabilityStore,
  subscribeSourceAvailabilityChanges,
} from '../services/sourceAvailability.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { isPlayableSong } from '../utils.js';

export function createSourceAvailabilitySync({
  readSources = (signal) => readEnabledSources(signal),
  isAuthenticated = () => true,
  now = Date.now,
  minIntervalMs = 20_000,
} = {}) {
  let controller = null;
  let inFlight = null;
  let lastAttemptAt = -Infinity;

  async function refresh({ force = false } = {}) {
    if (!isAuthenticated()) return false;
    const timestamp = now();
    if (!force && timestamp - lastAttemptAt < minIntervalMs) return false;
    if (inFlight) return inFlight;
    lastAttemptAt = timestamp;
    const startedRevision = sourceAvailabilityStore.getState().revision;
    const abort = new AbortController();
    controller = abort;
    const task = (async () => {
      try {
        const sources = await readSources(abort.signal);
        if (abort.signal.aborted) return false;
        return applyEnabledSourcesSnapshot(sources, { startedRevision });
      } catch {
        // Offline or superseded by a newer local source mutation; keep last known state.
        return false;
      }
    })();
    inFlight = task;
    try {
      return await task;
    } finally {
      if (inFlight === task) inFlight = null;
    }
  }

  return {
    refresh,
    dispose() {
      controller?.abort();
      inFlight = null;
    },
  };
}

let activeRefresh = null;
export function requestSourceAvailabilityRefresh({ force = false } = {}) {
  return activeRefresh ? activeRefresh.refresh({ force }) : Promise.resolve(false);
}

export function reconcileUnavailableCurrentSong() {
  const player = usePlayerStore.getState();
  if (player.currentSong && (player.isPlaying || player.shouldAutoPlay) && !isPlayableSong(player.currentSong)) {
    player.switchToNextPlayable();
  }
}

export function useSourceAvailabilitySync(authenticated) {
  useEffect(() => {
    const sync = createSourceAvailabilitySync();
    activeRefresh = authenticated ? sync : null;

    const unsubscribe = subscribeSourceAvailabilityChanges(() => {
      reconcileUnavailableCurrentSong();
    });

    if (authenticated) void sync.refresh({ force: true });

    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') void sync.refresh();
    };
    const onFocus = () => { void sync.refresh(); };
    const timer = setInterval(() => { void sync.refresh(); }, 60_000);
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
        document.removeEventListener('visibilitychange', onVisibility);
      }
      unsubscribe();
      if (activeRefresh === sync) activeRefresh = null;
      sync.dispose();
      // 账号切换/登出/卸载时清理快照；初始挂载不清空，避免抹掉子组件已写入的本端开关状态。
      resetSourceAvailabilityStore();
    };
  }, [authenticated]);
}
