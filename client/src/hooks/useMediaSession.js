import { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { resolveCoverUrl } from '../utils.js';
import { stopSessionPlayback } from '../utils/playerSessionCleanup.js';
import { usePrivateMediaSource } from './usePrivateMediaSource.js';
import { imageLoadRegistry } from '../utils/imageLoadRegistry.js';
import { localizeUnknownArtist, t, useLocale } from '../i18n/index.js';

export const MEDIA_SESSION_ACTIONS = Object.freeze([
    'play',
    'pause',
    'previoustrack',
    'nexttrack',
    'seekto',
    'seekforward',
    'seekbackward',
    'stop',
]);

const MEDIA_ERROR_SENTINEL = '__flaretune_media_error__';

export function selectMediaSessionArtwork(coverUrl, resolvedCoverUrl, registry = imageLoadRegistry) {
    if (!registry.isPrivateMediaUrl(coverUrl)) return coverUrl || '/favicon.png';
    if (!resolvedCoverUrl) return '/favicon.png';
    if (registry.getReadySource(coverUrl) === resolvedCoverUrl) return resolvedCoverUrl;
    if (registry.shouldLoadPrivately?.(coverUrl) === false && resolvedCoverUrl === coverUrl) {
        return registry.getReadySource(coverUrl, MEDIA_ERROR_SENTINEL) === MEDIA_ERROR_SENTINEL
            ? '/favicon.png'
            : resolvedCoverUrl;
    }
    return '/favicon.png';
}

export function buildMediaSessionMetadata(
    currentSong,
    {
        coverUrl = currentSong?.cover_url || '',
        resolvedCoverUrl = '',
        registry = imageLoadRegistry,
        MediaMetadataImpl = globalThis.MediaMetadata,
        translate = t,
        formatArtist = localizeUnknownArtist,
    } = {},
) {
    if (!currentSong || typeof MediaMetadataImpl !== 'function') return null;
    const cover = selectMediaSessionArtwork(coverUrl, resolvedCoverUrl, registry);
    return new MediaMetadataImpl({
        title: currentSong.title || translate('未知歌曲'),
        artist: formatArtist(currentSong.artist),
        album: currentSong.album || '',
        artwork: [
            { src: cover, sizes: '96x96' },
            { src: cover, sizes: '128x128' },
            { src: cover, sizes: '192x192' },
            { src: cover, sizes: '256x256' },
            { src: cover, sizes: '384x384' },
            { src: cover, sizes: '512x512' },
        ],
    });
}

export function syncMediaSessionPositionState(mediaSession, { duration, position = 0, playbackRate = 1 } = {}) {
    if (!mediaSession || typeof mediaSession.setPositionState !== 'function') return false;
    if (!Number.isFinite(duration) || duration <= 0) return false;
    const clampedPosition = Math.max(0, Math.min(duration, Number.isFinite(position) ? position : 0));
    const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    try {
        mediaSession.setPositionState({
            duration,
            playbackRate: safeRate,
            position: clampedPosition,
        });
        return true;
    } catch {
        return false;
    }
}

export function registerMediaSessionActionHandlers(mediaSession, handlers = {}) {
    if (!mediaSession || typeof mediaSession.setActionHandler !== 'function') return () => {};
    const setHandler = (action, handler) => {
        try {
            mediaSession.setActionHandler(action, handler);
        } catch {
            // 部分旧浏览器可能不支持特定 action
        }
    };

    for (const action of MEDIA_SESSION_ACTIONS) {
        if (typeof handlers[action] === 'function') {
            setHandler(action, handlers[action]);
        }
    }

    return () => {
        for (const action of MEDIA_SESSION_ACTIONS) {
            setHandler(action, null);
        }
    };
}

export function useMediaSession({ currentSong, isPlaying }) {
    // A restored paused queue is not a playback action in this new session.
    const hasPlayedInSession = useRef(false);
    useEffect(() => {
        const unsubscribe = useUIStore.subscribe((next, previous) => {
            const before = previous.authSession?.authenticated ? previous.authSession.user?.accountId : null;
            const after = next.authSession?.authenticated ? next.authSession.user?.accountId : null;
            if (before && before !== after) {
                hasPlayedInSession.current = false;
                stopSessionPlayback(usePlayerStore);
            }
        });
        return () => { unsubscribe(); hasPlayedInSession.current = false; stopSessionPlayback(usePlayerStore); };
    }, []);
    const locale = useLocale();
    const coverUrl = resolveCoverUrl(currentSong?.cover_url || '');
    const resolvedCoverUrl = usePrivateMediaSource(coverUrl);
    const [registryRevision, setRegistryRevision] = useState(0);
    useEffect(() => imageLoadRegistry.subscribeVisibility(() => {
        setRegistryRevision((value) => value + 1);
    }), []);
    useEffect(() => {
        if (!('mediaSession' in navigator)) return;
        if (isPlaying) hasPlayedInSession.current = true;

        if (currentSong && hasPlayedInSession.current) {
            try {
                navigator.mediaSession.metadata = buildMediaSessionMetadata(currentSong, {
                    coverUrl,
                    resolvedCoverUrl,
                });
            } catch (err) {
                console.error('MediaSession metadata error:', err);
            }
        } else {
            navigator.mediaSession.metadata = null;
        }
    }, [currentSong?.id, currentSong?.title, currentSong?.artist, currentSong?.album, coverUrl, resolvedCoverUrl, locale, isPlaying, registryRevision]);

    useEffect(() => {
        if (!('mediaSession' in navigator)) return;

        navigator.mediaSession.playbackState = currentSong && hasPlayedInSession.current
            ? (isPlaying ? 'playing' : 'paused')
            : 'none';

        if (currentSong && hasPlayedInSession.current) {
            const state = usePlayerStore.getState();
            const audio = state.audioRef?.current;
            syncMediaSessionPositionState(navigator.mediaSession, {
                duration: state.duration || audio?.duration,
                position: audio?.currentTime ?? state.progress,
                playbackRate: audio?.playbackRate || 1,
            });
        }
    }, [isPlaying, currentSong]);

    useEffect(() => {
        if (!('mediaSession' in navigator)) return undefined;
        if (!hasPlayedInSession.current) return undefined;

        const applySeek = (target) => {
            const state = usePlayerStore.getState();
            const audio = state.audioRef?.current;
            if (!audio) return;
            const duration = Number.isFinite(audio.duration) && audio.duration > 0
                ? audio.duration
                : (state.duration || Infinity);
            const clamped = Math.max(0, Math.min(duration, target));
            audio.currentTime = clamped;
            state.setProgress(clamped);
            syncMediaSessionPositionState(navigator.mediaSession, {
                duration: Number.isFinite(duration) ? duration : state.duration,
                position: clamped,
                playbackRate: audio.playbackRate || 1,
            });
        };

        return registerMediaSessionActionHandlers(navigator.mediaSession, {
            play: () => {
                const state = usePlayerStore.getState();
                if (!state.isPlaying) state.togglePlay();
            },
            pause: () => {
                const state = usePlayerStore.getState();
                if (state.isPlaying) state.togglePlay();
            },
            previoustrack: () => usePlayerStore.getState().playPrev(),
            nexttrack: () => usePlayerStore.getState().playNext(),
            seekto: (details) => {
                if (details && Number.isFinite(details.seekTime)) {
                    applySeek(details.seekTime);
                }
            },
            seekforward: (details) => {
                const audio = usePlayerStore.getState().audioRef?.current;
                if (audio) {
                    const offset = Number.isFinite(details?.seekOffset) ? details.seekOffset : 10;
                    applySeek(audio.currentTime + offset);
                }
            },
            seekbackward: (details) => {
                const audio = usePlayerStore.getState().audioRef?.current;
                if (audio) {
                    const offset = Number.isFinite(details?.seekOffset) ? details.seekOffset : 10;
                    applySeek(audio.currentTime - offset);
                }
            },
            stop: () => {
                const audio = usePlayerStore.getState().audioRef?.current;
                if (audio) {
                    audio.pause();
                    audio.currentTime = 0;
                }
                usePlayerStore.getState().setIsPlaying(false);
                usePlayerStore.getState().setProgress(0);
            },
        });
    }, [isPlaying]);
}
