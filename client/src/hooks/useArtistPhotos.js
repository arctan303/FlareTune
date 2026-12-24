import React from 'react';
import { getApiBaseUrl } from '../services/apiBase.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { readArtist } from '../services/catalogRead.js';
import { useUIStore } from '../store/useUIStore.js';
import { isPageVisible, usePageVisibility } from './usePageVisibility.js';
import { createArtistImagePreloader, ExpiringLruMap } from '../utils/artistPhotoResources.js';
import { isExternalEntity, parseEntitySource } from '../utils/musicSource.js';
import { upgradeKugouSoftheadUrl } from '../../../shared/kugouArtwork.js';

export const ARTIST_PHOTO_ROTATE_INTERVAL = 16000; // 16 秒平滑轮播下一张写真
export const ARTIST_PHOTO_CACHE = new ExpiringLruMap({ maxEntries: 64, ttlMs: 30 * 60 * 1000 });
export const ARTIST_PHOTO_IMAGE_CACHE = new ExpiringLruMap({ maxEntries: 128, ttlMs: 5 * 60 * 1000 });
export const ARTIST_PHOTO_PLAYBACK_PROGRESS = new ExpiringLruMap({ maxEntries: 64, ttlMs: 24 * 60 * 60 * 1000 });

export const getArtistPhotoApiBase = () => getApiBaseUrl();

export function publishArtistPhotoUpdate(artistName, photos, artistId) {
    const name = artistName.trim();
    ARTIST_PHOTO_CACHE.set(name, photos);
    if (artistId) ARTIST_PHOTO_CACHE.set(artistId, photos);
    globalThis.window?.dispatchEvent(new CustomEvent('flaretune:artist-photo', { detail: { name, artistId } }));
}

// 全站写真请求共享两路加载/解码，布尔缓存仅表示近期成功，不持有位图。
export const preloadAndDecodeImage = createArtistImagePreloader(ARTIST_PHOTO_IMAGE_CACHE);

/**
 * 歌手写真加载与轮播 Hook：
 * 管理写真预加载、预解码、轮播定时器、双层景深推拉转场栈 (Zoom In/Out + Blur Dissolve) 与跨生命周期进度记忆。
 */
export function useArtistPhotos({
    artistName = '',
    artistId = null,
    artistSource = 'local',
    enabled = true,
    isPlaying = true,
    isBuffering = false,
    suspendEffects = false,
}) {
    const pageVisible = usePageVisibility();
    const authenticated = useUIStore((state) => Boolean(state.authSession?.authenticated));
    const canLoadPhotos = enabled && authenticated;
    const [artistPhotos, setArtistPhotos] = React.useState([]);
    const [photoIndex, setPhotoIndex] = React.useState(0);
    const [photoLayers, setPhotoLayers] = React.useState([]);
    const [isPhotoLoading, setIsPhotoLoading] = React.useState(false);
    const [readyArtist, setReadyArtist] = React.useState('');
    const [photoRevision, setPhotoRevision] = React.useState(0);
    React.useEffect(() => {
        const target = globalThis.window;
        if (!target?.addEventListener) return undefined;
        const refresh = event => {
            const matchedId = artistId && event.detail?.artistId === artistId;
            const matchedName = artistSource === 'local' && !artistId && event.detail?.name === artistName.trim();
            if (matchedId || matchedName) setPhotoRevision(value => value + 1);
        };
        target.addEventListener('flaretune:artist-photo', refresh);
        return () => target.removeEventListener('flaretune:artist-photo', refresh);
    }, [artistId, artistName, artistSource]);
    const rotationTimerRef = React.useRef(null);
    const crossFadeTimerRef = React.useRef(null);
    const fadeOutRafRef = React.useRef(null);
    const layerIdRef = React.useRef(0);
    const photoIndexRef = React.useRef(0);
    const requestGenerationRef = React.useRef(0);
    const shownPhotoRef = React.useRef(null);

    const clearPhotoTransition = React.useCallback(() => {
        if (crossFadeTimerRef.current) clearTimeout(crossFadeTimerRef.current);
        if (fadeOutRafRef.current) cancelAnimationFrame(fadeOutRafRef.current);
        crossFadeTimerRef.current = null;
        fadeOutRafRef.current = null;
    }, []);

    React.useEffect(() => clearPhotoTransition, [clearPhotoTransition]);

    // 保持 photoIndexRef 同步
    React.useEffect(() => {
        photoIndexRef.current = photoIndex;
    }, [photoIndex]);

    const showPhoto = React.useCallback((url, index = 0) => {
        if (!url) return;
        if (shownPhotoRef.current?.url === url) return;
        shownPhotoRef.current = { url };
        clearPhotoTransition();
        const id = ++layerIdRef.current;

        const isEven = index % 2 === 0;
        const initialTransform = isEven
            ? 'scale(1.08) translate3d(0, 1.2%, 0)'
            : 'scale(0.94) translate3d(0, -1.2%, 0)';
        const exitTransform = isEven
            ? 'scale(0.95) translate3d(0, -1%, 0)'
            : 'scale(1.05) translate3d(0, 1%, 0)';

        setPhotoLayers((prev) => {
            const top = prev[prev.length - 1];
            return [
                ...prev.slice(0, Math.max(0, prev.length - 1)),
                ...(top ? [{
                    ...top,
                    opacity: 0,
                    transform: exitTransform,
                    filter: 'blur(6px)',
                }] : []),
                {
                    id,
                    url,
                    opacity: 0,
                    transform: initialTransform,
                    filter: 'blur(10px)',
                    index,
                },
            ];
        });

        const reveal = () => {
            setPhotoLayers((prev) => prev.map((layer) => (
                layer.id === id
                    ? {
                        ...layer,
                        opacity: 1,
                        transform: 'scale(1) translate3d(0, 0, 0)',
                        filter: 'blur(0px)',
                    }
                    : layer
            )));
        };
        fadeOutRafRef.current = requestAnimationFrame(() => {
            fadeOutRafRef.current = requestAnimationFrame(() => {
                fadeOutRafRef.current = null;
                reveal();
            });
        });

        if (crossFadeTimerRef.current) clearTimeout(crossFadeTimerRef.current);
        crossFadeTimerRef.current = setTimeout(() => {
            crossFadeTimerRef.current = null;
            setPhotoLayers((prev) => prev.filter((layer) => layer.id === id));
        }, 1600);
    }, [clearPhotoTransition]);

    const preloadNextPhoto = React.useCallback((photos, index, isCurrent) => {
        if (!isCurrent() || photos.length <= 1) return;
        void preloadAndDecodeImage(photos[(index + 1) % photos.length]?.url, { isCurrent, priority: 'prefetch' });
    }, []);

    const applyInitialPhoto = React.useCallback(async (photos, initialIndex, isCurrent, artist) => {
        if (!isCurrent()) return;
        if (!photos || photos.length === 0) {
            clearPhotoTransition();
            shownPhotoRef.current = null;
            setPhotoLayers([]);
            return;
        }
        const idx = (initialIndex >= 0 && initialIndex < photos.length) ? initialIndex : 0;
        // 只加载当前候选；坏图依次跳过，成功后再准备下一张。
        for (let offset = 0; offset < photos.length; offset++) {
            const nextIdx = (idx + offset) % photos.length;
            const ready = await preloadAndDecodeImage(photos[nextIdx]?.url, { isCurrent });
            if (!isCurrent()) return;
            if (ready) {
                photoIndexRef.current = nextIdx;
                setPhotoIndex(nextIdx);
                setReadyArtist(artist);
                ARTIST_PHOTO_PLAYBACK_PROGRESS.set(artist, nextIdx);
                showPhoto(photos[nextIdx].url, nextIdx);
                preloadNextPhoto(photos, nextIdx, isCurrent);
                return;
            }
        }
        clearPhotoTransition();
        shownPhotoRef.current = null;
        setPhotoLayers([]);
    }, [clearPhotoTransition, preloadNextPhoto, showPhoto]);

    // 请求歌手写真数据
    React.useEffect(() => {
        const generation = ++requestGenerationRef.current;
        let isCancelled = false;
        const isCurrent = () => !isCancelled && requestGenerationRef.current === generation && isPageVisible();
        const cancel = () => { isCancelled = true; };
        const isExternalArtist = isExternalEntity({ id: artistId, source: artistSource });
        if (!canLoadPhotos || !artistName.trim() || (isExternalArtist && !artistId)) {
            setArtistPhotos([]);
            clearPhotoTransition();
            shownPhotoRef.current = null;
            setPhotoLayers([]);
            setReadyArtist('');
            setIsPhotoLoading(false);
            return cancel;
        }

        if (!pageVisible) { setIsPhotoLoading(false); return cancel; }

        const trimmedArtist = artistName.trim();
        const cacheKey = artistId || trimmedArtist;
        setReadyArtist('');
        const getSavedIndex = (count) => {
            if (!count) return 0;
            const saved = ARTIST_PHOTO_PLAYBACK_PROGRESS.get(trimmedArtist);
            return (typeof saved === 'number' && saved >= 0) ? (saved % count) : 0;
        };

        if (ARTIST_PHOTO_CACHE.has(cacheKey)) {
            const cached = ARTIST_PHOTO_CACHE.get(cacheKey);
            setArtistPhotos(cached);
            const initialIdx = getSavedIndex(cached.length);
            setPhotoIndex(initialIdx);
            photoIndexRef.current = initialIdx;
            setIsPhotoLoading(false);
            void applyInitialPhoto(cached, initialIdx, isCurrent, trimmedArtist);
            return cancel;
        }

        setArtistPhotos([]);
        setIsPhotoLoading(true);

        const apiBase = getArtistPhotoApiBase();
        // 惰性函数：只有真正选定走接口分支时才发起请求，避免未合并 YouTube 预先发出 ?id= 查询。
        const apiLookup = () => (artistId
            ? authenticatedFetch(`${apiBase}/api/artist-photo?id=${encodeURIComponent(artistId)}`, { credentials: 'include' })
            : authenticatedFetch(`${apiBase}/api/artist-photo?name=${encodeURIComponent(trimmedArtist)}`, { credentials: 'include' }))
            .then(res => res.json()).then(data => data?.data?.photos || []).catch(() => []);
        // 外部歌手（除 YouTube）优先尝试 /api/artist-photo（酷狗可返回 1920×1080 高清写真），取不到再退回歌手头像。
        // 未合并 YouTube（yt: / art_youtube_ / source=youtube）不查写真库，直接读源歌手封面。
        const isYouTubeArtist = parseEntitySource({ id: artistId, source: artistSource }) === 'youtube';
        const sourceCoverLookup = () => readArtist(artistId, { limit: 1 }).then(artist => {
            const cover = upgradeKugouSoftheadUrl(artist.coverUrl || '', 800);
            return cover ? [{ url: cover }] : [];
        }).catch(() => []);
        const lookup = !isExternalArtist ? apiLookup()
            : isYouTubeArtist ? sourceCoverLookup()
            : apiLookup().then(photos => (Array.isArray(photos) && photos.length ? photos : sourceCoverLookup()));
        lookup
            .then((photos) => {
                if (!isCurrent()) return;
                ARTIST_PHOTO_CACHE.set(cacheKey, photos);
                setArtistPhotos(photos);
                const initialIdx = getSavedIndex(photos.length);
                setPhotoIndex(initialIdx);
                photoIndexRef.current = initialIdx;

                void applyInitialPhoto(photos, initialIdx, isCurrent, trimmedArtist);
            })
            .catch(err => {
                console.error('Failed to fetch artist photos:', err);
                if (isCurrent()) void applyInitialPhoto([], 0, isCurrent, trimmedArtist);
            })
            .finally(() => {
                if (isCurrent()) setIsPhotoLoading(false);
            });

        return cancel;
    }, [canLoadPhotos, artistName, artistId, artistSource, applyInitialPhoto, clearPhotoTransition, pageVisible, photoRevision]);

    // 歌手写真多图自动轮播：严格在后台完全下载与完全解码位图后再触发 showPhoto 动画
    React.useEffect(() => {
        if (!canLoadPhotos || !pageVisible || readyArtist !== artistName.trim() || artistPhotos.length <= 1 || !isPlaying || isBuffering || suspendEffects) {
            if (rotationTimerRef.current) clearInterval(rotationTimerRef.current);
            return;
        }

        const trimmedArtist = artistName.trim();
        const generation = requestGenerationRef.current;
        let isCancelled = false;
        let rotationPending = false;
        const isCurrent = () => !isCancelled && requestGenerationRef.current === generation && isPageVisible();

        rotationTimerRef.current = setInterval(async () => {
            if (rotationPending || !isCurrent()) return;
            rotationPending = true;
            const currentIdx = photoIndexRef.current;
            try {
                for (let offset = 1; offset < artistPhotos.length; offset++) {
                    const nextIdx = (currentIdx + offset) % artistPhotos.length;
                    const nextPhoto = artistPhotos[nextIdx];
                    const success = await preloadAndDecodeImage(nextPhoto?.url, { isCurrent });
                    if (!isCurrent()) return;
                    if (success) {
                        ARTIST_PHOTO_PLAYBACK_PROGRESS.set(trimmedArtist, nextIdx);
                        photoIndexRef.current = nextIdx;
                        setPhotoIndex(nextIdx);
                        showPhoto(nextPhoto.url, nextIdx);
                        preloadNextPhoto(artistPhotos, nextIdx, isCurrent);
                        return;
                    }
                }
            } finally { rotationPending = false; }
        }, ARTIST_PHOTO_ROTATE_INTERVAL);

        return () => {
            isCancelled = true;
            if (rotationTimerRef.current) clearInterval(rotationTimerRef.current);
        };
    }, [canLoadPhotos, artistName, artistPhotos, isPlaying, isBuffering, suspendEffects, showPhoto, preloadNextPhoto, pageVisible, readyArtist]);

    return {
        artistPhotos,
        photoIndex,
        photoLayers,
        activePhoto: artistPhotos[photoIndex],
        isPhotoLoading,
        hasPhotos: artistPhotos.length > 0,
        showPhotos: canLoadPhotos && photoLayers.length > 0,
    };
}
