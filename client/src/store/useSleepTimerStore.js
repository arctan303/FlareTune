import { create } from 'zustand';
import { t } from '../i18n/index.js';
import { usePlayerStore } from './usePlayerStore.js';
import { showToast } from './useUIStore.js';

export const SLEEP_TIMER_PRESET_MINUTES = Object.freeze([15, 30, 45, 60]);

export function formatSleepTimerRemaining(ms) {
    const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
    const totalSeconds = Math.ceil(safeMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function createSleepTimerStore({
    now = () => Date.now(),
    setTimeoutImpl = globalThis.setTimeout,
    clearTimeoutImpl = globalThis.clearTimeout,
    setIntervalImpl = globalThis.setInterval,
    clearIntervalImpl = globalThis.clearInterval,
    pausePlayback = () => {
        const player = usePlayerStore.getState();
        const audio = player.audioRef?.current;
        if (audio && typeof audio.pause === 'function') {
            audio.pause();
        }
        player.setShouldAutoPlay(false);
        player.setIsPlaying(false);
    },
    notify = (message, duration = 3000) => showToast(message, duration),
} = {}) {
    let expireTimeoutId = null;
    let tickIntervalId = null;

    const clearScheduledTimers = () => {
        if (expireTimeoutId !== null) {
            clearTimeoutImpl(expireTimeoutId);
            expireTimeoutId = null;
        }
        if (tickIntervalId !== null) {
            clearIntervalImpl(tickIntervalId);
            tickIntervalId = null;
        }
    };

    return create((set, get) => ({
        mode: 'off', // 'off' | 'countdown' | 'end-of-track'
        endsAt: null,
        remainingMs: 0,

        startMinutes: (minutes, { silent = false } = {}) => {
            const safeMinutes = Number(minutes);
            if (!Number.isFinite(safeMinutes) || safeMinutes <= 0) return false;
            clearScheduledTimers();
            const durationMs = Math.round(safeMinutes * 60 * 1000);
            const targetEndsAt = now() + durationMs;
            set({
                mode: 'countdown',
                endsAt: targetEndsAt,
                remainingMs: durationMs,
            });

            const handleExpire = () => {
                clearScheduledTimers();
                set({ mode: 'off', endsAt: null, remainingMs: 0 });
                pausePlayback();
                notify(t('休眠定时已结束，已暂停播放'), 3500);
            };

            expireTimeoutId = setTimeoutImpl(handleExpire, durationMs);
            tickIntervalId = setIntervalImpl(() => {
                const state = get();
                if (state.mode !== 'countdown' || !state.endsAt) {
                    clearScheduledTimers();
                    return;
                }
                const nextRemaining = Math.max(0, state.endsAt - now());
                if (nextRemaining <= 0) {
                    handleExpire();
                    return;
                }
                set({ remainingMs: nextRemaining });
            }, 1000);

            if (!silent) {
                notify(t('已设置 {p0} 分钟后停止播放', { p0: safeMinutes }), 2200);
            }
            return true;
        },

        startEndOfTrack: ({ silent = false } = {}) => {
            clearScheduledTimers();
            set({
                mode: 'end-of-track',
                endsAt: null,
                remainingMs: 0,
            });
            if (!silent) {
                notify(t('已设置播完当前曲目后停止'), 2200);
            }
            return true;
        },

        cancel: ({ silent = false } = {}) => {
            const wasActive = get().mode !== 'off';
            clearScheduledTimers();
            set({
                mode: 'off',
                endsAt: null,
                remainingMs: 0,
            });
            if (wasActive && !silent) {
                notify(t('已取消休眠定时'), 2000);
            }
            return wasActive;
        },

        consumeEndOfTrack: () => {
            if (get().mode !== 'end-of-track') return false;
            clearScheduledTimers();
            set({
                mode: 'off',
                endsAt: null,
                remainingMs: 0,
            });
            pausePlayback();
            notify(t('休眠定时已结束，已暂停播放'), 3500);
            return true;
        },
    }));
}

export const useSleepTimerStore = createSleepTimerStore();
