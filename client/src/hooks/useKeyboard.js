import { t } from '../i18n/index.js';
import { useEffect } from 'react';
import { isInteractiveKeyboardTarget } from '../utils/keyboardActivation.js';
import { getTopmostModal } from '../components/drawers/drawerFocus.js';

export const SEEK_STEP_SECONDS = 5;

const TYPING_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="slider"]';

export function isTypingKeyboardTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(target.closest?.(TYPING_SELECTOR));
}

export function routeGlobalKeyboardShortcut(e, handlers = {}, { doc = globalThis.document } = {}) {
    if (!e || e.defaultPrevented) return null;
    if (e.isComposing || e.keyCode === 229) return null;

    const modal = getTopmostModal(doc);
    // The player remains searchable and controllable; edit dialogs and drawers
    // own their keyboard interaction until they have explicitly closed.
    if (modal && !modal.classList?.contains('app-player-surface')) return null;

    const isTyping = isTypingKeyboardTarget(e.target);
    const isInteractive = isInteractiveKeyboardTarget(e.target);

    // Ctrl+K / Cmd+K 全局呼出搜索
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        handlers.onOpenSearch?.();
        return 'search';
    }

    // '/' 键快捷唤起搜索（当非输入状态时）
    if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !isTyping && !isInteractive) {
        e.preventDefault();
        handlers.onOpenSearch?.();
        return 'search';
    }

    // '?' 键（美式键盘为 Shift+/）开关快捷键说明弹窗
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey && !isTyping && !isInteractive) {
        e.preventDefault();
        handlers.onToggleShortcutsHelp?.();
        return 'toggle-shortcuts-help';
    }

    if (isTyping || isInteractive) return null;
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;

    const code = e.code || '';
    const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';

    if (code === 'Space' || key === ' ') {
        e.preventDefault();
        handlers.togglePlay?.();
        handlers.showToast?.(!handlers.isPlaying ? t('继续播放') : t('已暂停'), 1500);
        return 'toggle-play';
    }

    if (code === 'ArrowLeft' || key === 'arrowleft') {
        e.preventDefault();
        if (typeof handlers.seekBy === 'function') {
            if (handlers.seekBy(-SEEK_STEP_SECONDS) !== false) {
                handlers.showToast?.(t('快退 5 秒'), 1200);
            }
            return 'seek-backward';
        }
        handlers.playPrev?.();
        handlers.showToast?.(t('⏮ 上一首'), 1500);
        return 'prev';
    }

    if (code === 'ArrowRight' || key === 'arrowright') {
        e.preventDefault();
        if (typeof handlers.seekBy === 'function') {
            if (handlers.seekBy(SEEK_STEP_SECONDS) !== false) {
                handlers.showToast?.(t('快进 5 秒'), 1200);
            }
            return 'seek-forward';
        }
        handlers.playNext?.();
        handlers.showToast?.(t('⏭ 下一首'), 1500);
        return 'next';
    }

    if (code === 'ArrowUp' || key === 'arrowup') {
        e.preventDefault();
        const currentVolume = Number.isFinite(handlers.volume) ? handlers.volume : 0;
        const vUp = Math.min(1, Math.round((currentVolume + 0.1) * 10) / 10);
        handlers.setVolume?.(vUp);
        handlers.showToast?.(t('🔊 音量: {p0}%', { p0: Math.round(vUp * 100) }), 1500);
        return 'volume-up';
    }

    if (code === 'ArrowDown' || key === 'arrowdown') {
        e.preventDefault();
        const currentVolume = Number.isFinite(handlers.volume) ? handlers.volume : 0;
        const vDown = Math.max(0, Math.round((currentVolume - 0.1) * 10) / 10);
        handlers.setVolume?.(vDown);
        handlers.showToast?.(t('🔉 音量: {p0}%', { p0: Math.round(vDown * 100) }), 1500);
        return 'volume-down';
    }

    if (code === 'KeyJ' || key === 'j') {
        e.preventDefault();
        handlers.playNext?.();
        handlers.showToast?.(t('⏭ 下一首'), 1500);
        return 'next';
    }

    if (code === 'KeyK' || key === 'k') {
        e.preventDefault();
        handlers.playPrev?.();
        handlers.showToast?.(t('⏮ 上一首'), 1500);
        return 'prev';
    }

    if (code === 'KeyL' || key === 'l') {
        e.preventDefault();
        handlers.onToggleLyrics?.();
        return 'toggle-lyrics';
    }

    if (code === 'KeyF' || key === 'f') {
        e.preventDefault();
        handlers.onToggleFavorite?.();
        return 'toggle-favorite';
    }

    return null;
}

export function useGlobalKeyboardShortcuts({
    togglePlay,
    isPlaying,
    playPrev,
    playNext,
    seekBy,
    volume,
    setVolume,
    showToast,
    onOpenSearch,
    onToggleLyrics,
    onToggleFavorite,
    onToggleShortcutsHelp,
}) {
    useEffect(() => {
        const handleKeyDown = (e) => {
            routeGlobalKeyboardShortcut(e, {
                togglePlay,
                isPlaying,
                playPrev,
                playNext,
                seekBy,
                volume,
                setVolume,
                showToast,
                onOpenSearch,
                onToggleLyrics,
                onToggleFavorite,
                onToggleShortcutsHelp,
            });
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [togglePlay, playPrev, playNext, seekBy, volume, setVolume, isPlaying, showToast, onOpenSearch, onToggleLyrics, onToggleFavorite, onToggleShortcutsHelp]);
}
