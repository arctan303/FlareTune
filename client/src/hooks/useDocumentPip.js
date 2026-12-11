import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { usePrivateMediaSource } from './usePrivateMediaSource.js';
import { localizeUnknownArtist, localizeUnknownTitle, t, useLocale } from '../i18n/index.js';
import {
    createDocumentPipController,
    getActiveLyricLineText,
    isDocumentPipSupported,
} from '../utils/documentPip.js';

export function useDocumentPip() {
    const supported = useMemo(() => isDocumentPipSupported(), []);
    const [isOpen, setIsOpen] = useState(false);
    const locale = useLocale();

    const {
        currentSong,
        isPlaying,
        lyrics,
        currentLyricIndex,
        translationEnabled,
    } = usePlayerStore(useShallow((state) => ({
        currentSong: state.currentSong,
        isPlaying: state.isPlaying,
        lyrics: state.lyrics,
        currentLyricIndex: state.currentLyricIndex,
        translationEnabled: state.translationEnabled,
    })));

    const rawCoverUrl = currentSong?.cover_url || '/placeholder-album.svg';
    const resolvedCoverUrl = usePrivateMediaSource(rawCoverUrl);
    const coverUrl = resolvedCoverUrl || rawCoverUrl || '/placeholder-album.svg';

    const controllerRef = useRef(null);
    if (!controllerRef.current) {
        controllerRef.current = createDocumentPipController({
            onPrev: () => usePlayerStore.getState().playPrev(),
            onTogglePlay: () => usePlayerStore.getState().togglePlay(),
            onNext: () => usePlayerStore.getState().playNext(),
            onOpenChange: (nextOpen) => setIsOpen(nextOpen),
        });
    }

    const buildSnapshot = useCallback(() => {
        const { primary, secondary } = getActiveLyricLineText({
            lyrics,
            currentLyricIndex,
            translationEnabled,
        });
        return {
            title: currentSong?.title ? localizeUnknownTitle(currentSong.title) : t('未知歌曲'),
            artist: localizeUnknownArtist(currentSong?.artist),
            coverUrl,
            lyricPrimary: primary,
            lyricSecondary: secondary,
            isPlaying,
            labels: {
                prev: t('上一首'),
                next: t('下一首'),
                play: t('播放'),
                pause: t('暂停'),
                noLyrics: t('暂无同步歌词'),
            },
        };
    }, [coverUrl, currentLyricIndex, currentSong?.artist, currentSong?.title, isPlaying, locale, lyrics, translationEnabled]);

    useEffect(() => {
        if (!isOpen) return;
        if (!currentSong) {
            controllerRef.current?.close();
            return;
        }
        controllerRef.current?.update(buildSnapshot());
    }, [buildSnapshot, currentSong, isOpen]);

    useEffect(() => () => {
        controllerRef.current?.close();
    }, []);

    const togglePip = useCallback(async () => {
        if (!supported || !currentSong) return false;
        const controller = controllerRef.current;
        if (!controller) return false;
        if (controller.isOpen()) {
            controller.close();
            return false;
        }
        const result = await controller.open(buildSnapshot());
        return result.opened;
    }, [buildSnapshot, currentSong, supported]);

    const closePip = useCallback(() => {
        controllerRef.current?.close();
    }, []);

    return {
        supported,
        isOpen,
        togglePip,
        closePip,
    };
}
